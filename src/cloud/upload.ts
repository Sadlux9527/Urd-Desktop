// 把这台电脑上的文件发到云端容器：一块 512 KB，每块带 sha256，答了再发下一块；一次只传一个文件。
// 断线丢的是回答不是文件：同一块再发（服务器只写一次），离线时等重连。重试从头来、id 不变，服务器会丢掉半截。
// 规则照原版 app.js 的 runUpload / sendPart / uploadsSettled（c2-frontend-cloud）。
// 读本机文件优先走原生通道 fs.read（拖进来、选的、面板里点的都能读），没有再退回原版的 file_read。
import { create } from "zustand";
import { transport } from "../bridge";
import * as native from "../native";
import { accountWorkSignal, b64bytes, cloudAsk, newId, sha256hex } from "./files";

export const UP_CHUNK = 512 * 1024;

export interface Upload {
  id: string;
  /** 属于哪个输入框（账号 + 对话），面板上传是 "panel" */
  scope: string;
  path?: string;
  file?: File;
  name: string;
  size: number;
  sent: number;
  state: "waiting" | "sending" | "done" | "error";
  /** 传完后在容器里的路径 */
  remote?: string;
  error?: string;
  /** 从文件面板传的：只放进容器，不写进下一条消息 */
  panel?: boolean;
}

/** list：正在传 / 传完还没随消息发出的文件；landed：每落地一个文件加一，文件面板看它刷新。 */
export const useUploads = create<{ list: Upload[]; landed: number }>(() => ({ list: [], landed: 0 }));

const patch = (id: string, p: Partial<Upload>) =>
  useUploads.setState((s) => ({ list: s.list.map((u) => (u.id === id ? { ...u, ...p } : u)) }));
const get = (id: string) => useUploads.getState().list.find((u) => u.id === id);

const inFlight = new Map<string, AbortController>();
let chain: Promise<void> = Promise.resolve();
let onError: (name: string, error: string) => void = () => {};
/** store 告诉这里出错时怎么提示（避免 cloud/ 反过来依赖 store）。 */
export function setUploadNote(f: (name: string, error: string) => void) {
  onError = f;
}

/** 没有原生通道（不是读不了）：退回原版的命令 */
export const noNative = (e: unknown) => e instanceof native.NativeError && /不可用/.test(e.message);

/** 从 offset 起读一块（最多 UP_CHUNK） */
export async function readPart(up: Pick<Upload, "path" | "file">, offset: number): Promise<Uint8Array> {
  if (up.file) return new Uint8Array(await up.file.slice(offset, offset + UP_CHUNK).arrayBuffer());
  try {
    const r = await native.call<native.FsReadResult>("fs.read", { path: up.path, offset, length: UP_CHUNK });
    return native.b64ToBytes(r.b64);
  } catch (e) {
    if (!noNative(e)) throw e;
    return b64bytes(await transport.invoke<string>("file_read", { path: up.path, offset, len: UP_CHUNK }));
  }
}
export async function fileSize(path: string): Promise<number> {
  try {
    const st = await native.stat(path);
    if (st.type === "dir") throw new Error("这是一个文件夹。");
    return st.size ?? 0;
  } catch (e) {
    if (!noNative(e)) throw e;
    return (await transport.invoke<{ size: number }>("file_stat", { path })).size;
  }
}

async function run(id: string) {
  const up0 = get(id);
  if (!up0 || up0.state !== "waiting") return;
  patch(id, { state: "sending", sent: 0 });
  const ctrl = new AbortController();
  inFlight.set(id, ctrl);
  const live = () => !ctrl.signal.aborted && get(id)?.state === "sending";
  try {
    for (let offset = 0, seq = 0; ; seq++) {
      const bytes = await readPart(up0, offset);
      if (!live()) return;
      const last = offset + bytes.length >= up0.size;
      const msg: any = { t: "file_put", id, seq, data: native.bytesToB64(bytes), sum: await sha256hex(bytes), last };
      if (!live()) return;
      if (seq === 0) {
        msg.name = up0.name;
        msg.size = up0.size;
      }
      const a = await cloudAsk(
        msg,
        ["file_part", "file_done"],
        (x, kind) => kind === "file_done" || x.seq === seq,
        ctrl.signal,
      );
      if (!live()) return;
      offset += bytes.length;
      if (a.kind === "file_done") {
        if (up0.panel) useUploads.setState((s) => ({ list: s.list.filter((u) => u.id !== id), landed: s.landed + 1 }));
        else
          useUploads.setState((s) => ({
            landed: s.landed + 1,
            list: s.list.map((u) =>
              u.id === id
                ? { ...u, state: "done", sent: offset, remote: String(a.path || ""), name: String(a.name || u.name) }
                : u,
            ),
          }));
        return;
      }
      if (last || !bytes.length) throw new Error("文件大小和开始时说的不一样（传的时候被改过？）");
      patch(id, { sent: offset });
    }
  } catch (e) {
    if (!live()) return;
    const error = e instanceof Error ? e.message : String(e);
    patch(id, { state: "error", error });
    onError(up0.name, error);
  } finally {
    inFlight.delete(id);
  }
}

/** 加一个要传的文件：本机路径或拖进来的 File。返回 upload id；读不到文件信息时提示并返回 null。 */
export async function addUpload(
  scope: string,
  src: { path?: string; file?: File },
  panel = false,
): Promise<string | null> {
  const account = accountWorkSignal();
  let name = "",
    size = 0;
  try {
    if (src.file) {
      name = src.file.name;
      size = src.file.size;
    } else if (src.path) {
      name =
        src.path
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .pop() || src.path;
      try {
        const st = await native.stat(src.path);
        if (st.type === "dir") throw new Error(`${name}：文件夹不能直接上传，请选里面的文件。`);
        size = st.size ?? 0;
      } catch (e) {
        if (!noNative(e)) throw e;
        const info = await transport.invoke<{ name: string; size: number }>("file_stat", { path: src.path });
        name = info.name || name;
        size = info.size;
      }
    } else return null;
  } catch (e) {
    if (account.aborted) return null;
    onError(name || "文件", e instanceof Error ? e.message : String(e));
    return null;
  }
  if (account.aborted) return null;
  const id = newId("f");
  useUploads.setState((s) => ({
    list: [...s.list, { id, scope, path: src.path, file: src.file, name, size, sent: 0, state: "waiting", panel }],
  }));
  chain = chain.then(() => run(id));
  return id;
}

/** 没传上去的从头再来，id 不变。 */
export function retryUpload(id: string) {
  if (get(id)?.state !== "error") return;
  patch(id, { state: "waiting", sent: 0, error: undefined });
  chain = chain.then(() => run(id));
}

/** 去掉：还在传的告诉服务器别要了。 */
export function dropUpload(id: string) {
  const up = get(id);
  if (!up) return;
  inFlight.get(id)?.abort();
  if (up.state === "sending") transport.invoke("control", { msg: { t: "file_cancel", id } }).catch(() => {});
  useUploads.setState((s) => ({ list: s.list.filter((u) => u.id !== id) }));
}

export function resetUploads() {
  for (const ctrl of inFlight.values()) ctrl.abort();
  inFlight.clear();
  chain = Promise.resolve();
  useUploads.setState((s) => ({ list: [], landed: s.landed + 1 }));
}

export const scopeUploads = (list: Upload[], scope: string) => list.filter((u) => u.scope === scope && !u.panel);
/** 这个输入框的文件：busy 还在传，error 有没传上去的，ok 都到了（或者没有）。 */
export function uploadsState(list: Upload[]): "busy" | "error" | "ok" {
  if (list.some((u) => u.state === "waiting" || u.state === "sending")) return "busy";
  return list.some((u) => u.state === "error") ? "error" : "ok";
}
/** 随消息发出后清掉。 */
export function clearScope(scope: string) {
  useUploads.setState((s) => ({ list: s.list.filter((u) => u.panel || u.scope !== scope) }));
}
