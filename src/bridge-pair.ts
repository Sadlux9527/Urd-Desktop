// 连官方 C2 Cloud 的本机桥接，到登录完为止。规矩见官方仓 docs/bridge.md：
//   第 2 版（0.1.48 起，bridge.json 里有 bridge: 2）：第一次用 token 申请配对，用户在官方窗口里点允许，拿到自己的 key，以后用 key 登录。
//   第 1 版：直接用 token 登录。
// key 存系统钥匙串（src-tauri/src/c2/bridge_key.rs），不落盘、不写日志。供「从官方导入」复用。
import { invoke } from "@tauri-apps/api/core";

/** kernel_info 里连接要用的几项。age 是 bridge.json 写下多久了（毫秒），也就是官方开了多久 */
export interface BridgeInfo {
  port?: number;
  token?: string;
  bridge?: number;
  age?: number;
}
export interface Hello {
  version?: string;
  scope?: string;
  state?: { name: string; payload: unknown }[];
}

/** 用户点了拒绝，或者 2 分钟没回应。不要自己再去问 */
export class BridgeDenied extends Error {
  constructor() {
    super("C2 Cloud 没有允许 Urd 连接（点了拒绝，或者 2 分钟内没有回应）。");
  }
}

let mem: string | null = null;
async function loadKey() {
  mem ??= await invoke<string | null>("bridge_key").catch((e) => {
    console.warn("[bridge]", e);
    return null;
  });
  return mem;
}
/** 空串是删掉。存不进钥匙串时这次照用，下次启动要重新配对 */
async function saveKey(key: string) {
  mem = key || null;
  await invoke("bridge_key", { next: key }).catch((e) => console.warn("[bridge]", e));
}

/** 官方刚打开时窗口里的页面还没好，这时申请配对，弹窗出不来 */
const WINDOW_READY = 5000;

/** 连上并登录。pairing：开始等用户在官方窗口里点允许了。返回后由调用方接管 onmessage 和 onclose。 */
export async function openBridge(
  k: BridgeInfo,
  pairing: () => void,
  signal?: AbortSignal,
): Promise<{ ws: WebSocket; hello: Hello }> {
  const v2 = (k.bridge ?? 0) >= 2;
  const key = v2 ? await loadKey() : null;
  const pair = v2 && !key;
  if (pair) {
    pairing();
    await new Promise((ok) => setTimeout(ok, Math.max(0, WINDOW_READY - (k.age ?? WINDOW_READY))));
  }
  signal?.throwIfAborted();
  const got = await new Promise<{ ws: WebSocket; hello: Hello } | "unknown">((ok, fail) => {
    const ws = new WebSocket(`ws://127.0.0.1:${k.port}/`);
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };
    const end = (e: Error) => {
      done();
      fail(e);
      ws.close();
    };
    const stop = () => end(new Error("已取消"));
    const timer = setTimeout(() => end(new Error("C2 Cloud 没有回应")), pair ? 130_000 : 10_000);
    signal?.addEventListener("abort", stop);
    ws.onopen = () =>
      ws.send(
        JSON.stringify(
          !v2
            ? { t: "hello", token: k.token }
            : key
              ? { t: "hello", key }
              : { t: "pair", token: k.token, name: "Urd Desktop", scope: "full" },
        ),
      );
    ws.onclose = () => end(new Error("与 C2 的连接断开了"));
    ws.onmessage = ({ data }) => {
      let m: any;
      try {
        m = JSON.parse(String(data));
      } catch {
        return;
      }
      if (m.t === "paired") void saveKey(String(m.key));
      else if (m.t === "hello") {
        done();
        ok({ ws, hello: m });
      } else if (m.t === "error") {
        if (/unknown key/.test(m.error)) {
          done();
          ok("unknown");
          ws.close();
        } else end(/did not allow/.test(m.error) ? new BridgeDenied() : new Error(String(m.error)));
      }
    };
  });
  if (got !== "unknown") return got;
  // 用户在官方的设置里把 Urd 移除了：旧 key 作废，重新申请
  await saveKey("");
  return openBridge(k, pairing, signal);
}
