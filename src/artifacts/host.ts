// 宿主这边接成品页面的 postMessage：存储、下载和单向报错。
// 核对：消息来自这个 iframe（event.source）、origin 是 "null"（sandbox 页面；跳到别的网站后就不是了）、带着这次载入的 token。
import * as native from "../native";
import { readData, setData } from "./store";

const TYPES = new Set(["storage.get", "storage.set", "download", "error"]);
const DOWNLOAD_MAX = 8 * 1024 * 1024;

export interface HostOpts {
  frame: () => HTMLIFrameElement | null;
  token: () => string;
  artId: () => string;
  onError?: (message: string, detail: string) => void;
  /** 每回复一条请求回调一次（界面显示「已保存」之类、测试计数） */
  onEvent?: (ev: { type: string; ok: boolean; detail?: string }) => void;
}

/** 装上监听，返回卸载函数。 */
export function attachHost(o: HostOpts): () => void {
  const onMessage = (e: MessageEvent) => {
    const f = o.frame();
    const win = f?.contentWindow;
    if (!win || e.source !== win) return;
    if (e.origin !== "null") return;
    const token = o.token();
    const artId = o.artId();
    const d = e.data as Record<string, unknown> | null;
    if (
      !token ||
      !artId ||
      !d ||
      typeof d !== "object" ||
      d.c2art !== token ||
      typeof d.id !== "number" ||
      typeof d.type !== "string" ||
      !TYPES.has(d.type)
    )
      return;
    const id = d.id;
    const type = d.type;
    if (type === "error") {
      if (typeof d.message !== "string" || !d.message) return;
      const stack = typeof d.stack === "string" ? d.stack.slice(0, 4000) : "";
      const positive = (x: unknown) => typeof x === "number" && Number.isInteger(x) && x > 0;
      const pos = positive(d.line) ? `第 ${d.line} 行${positive(d.col) ? `，第 ${d.col} 列` : ""}` : "";
      o.onError?.(d.message.slice(0, 2000), [pos, stack].filter(Boolean).join("\n"));
      return;
    }
    const reply = (value: unknown, error?: string) => {
      // 回之前再核一次：处理期间 iframe 换了页面（切成品、切版本、刷新）就不回
      if (o.frame()?.contentWindow !== win || o.token() !== token || o.artId() !== artId) return;
      win.postMessage({ c2art: token, id, value, error }, "*");
      o.onEvent?.({ type, ok: !error, detail: error });
    };
    (async () => {
      if (type === "storage.get" || type === "storage.set") {
        if (typeof d.key !== "string" || !d.key || d.key.length > 200) throw new Error("key 不对");
        if (type === "storage.get") {
          const data = await readData(artId);
          return Object.prototype.hasOwnProperty.call(data, d.key) ? data[d.key] : null;
        }
        await setData(artId, d.key, d.value);
        return true;
      }
      // download：弹系统「存储」框（原生要求 3 秒内有过点击，成品里的点击也算）
      const name = typeof d.name === "string" ? d.name.split(/[\\/]/).pop()!.slice(0, 120) || "download" : "download";
      const args: Record<string, unknown> = { name };
      if (typeof d.text === "string") {
        if (d.text.length > DOWNLOAD_MAX) throw new Error("文件太大（上限 8 MB）");
        args.text = d.text;
      } else if (typeof d.b64 === "string") {
        if (d.b64.length > Math.ceil(DOWNLOAD_MAX / 3) * 4) throw new Error("文件太大（上限 8 MB）");
        args.b64 = d.b64;
      } else throw new Error("没有要下载的内容");
      const r = await native.call<{ path?: string; cancelled?: boolean }>("fs.saveAs", args, 300_000);
      return r.cancelled ? { cancelled: true } : { path: r.path ?? null };
    })().then(
      (v) => reply(v),
      (err) => reply(undefined, err instanceof Error ? err.message : String(err)),
    );
  };
  addEventListener("message", onMessage);
  return () => removeEventListener("message", onMessage);
}
