// 弹出窗口（子窗口）这一侧和主窗口之间的消息通道。子窗口为原生弹出窗口，没有 __TAURI__，
// 所有要 C2 做的事都经原生通道的 win.post 交给主窗口办（主窗口那一侧见 popout.ts）。
// 消息体统一是 { j: JSON 字符串 }，避开 WKScriptMessage 对象转换的各种边角。
import * as native from "./native";

export type PopMsg =
  | { t: "ready" }
  | { t: "host-ready" }
  | { t: "invoke"; id: number; cmd: string; args: Record<string, unknown>; timeoutMs: number }
  | { t: "act"; id: number; name: string; args: unknown[] }
  | { t: "reply"; id: number; ok: boolean; value?: unknown; error?: string }
  | { t: "pv-query"; id: number; op: string; args: Record<string, unknown> }
  | { t: "pv-reply"; id: number; ok: boolean; value?: unknown; error?: string }
  | { t: "state"; full: boolean; patch: Record<string, unknown>; theme?: unknown }
  | { t: "event"; name: string; payload: unknown }
  | { t: "artifact"; id: string }
  | { t: "close" };

/** URL 上的 ?popout=<面板>；只在顶层窗口里算数（主界面在 C2 页面的 iframe 里，永远不是弹出窗口）。 */
export const popoutTab: string = (() => {
  try {
    return window.parent === window ? new URLSearchParams(location.search).get("popout") || "" : "";
  } catch {
    return "";
  }
})();
export const isPopout = !!popoutTab;

export const encode = (m: PopMsg) => ({ j: JSON.stringify(m) });
export function decode(raw: unknown): PopMsg | null {
  try {
    const j = (raw as { j?: unknown })?.j;
    return typeof j === "string" ? (JSON.parse(j) as PopMsg) : null;
  } catch {
    return null;
  }
}

let selfP: Promise<number> | null = null;
/** 子窗口先 win.hello 登记自己，主窗口的 win.post 才送得到；返回自己的窗口 id。 */
export function selfId(): Promise<number> {
  if (!selfP) selfP = native.call<{ win: number }>("win.hello").then((r) => r.win);
  return selfP;
}

const waits = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; timer: number }>();
const listeners = new Set<(m: PopMsg) => void>();
let seq = 0;
let hooked = false;

function hook() {
  if (hooked) return;
  hooked = true;
  native.on("win.message", (ev) => {
    if (ev.from !== 0) return;
    const m = decode(ev.msg);
    if (!m) return;
    if (m.t === "reply") {
      const w = waits.get(m.id);
      if (!w) return;
      waits.delete(m.id);
      clearTimeout(w.timer);
      if (m.ok) w.ok(m.value);
      else w.fail(new Error(m.error || "主窗口没办成"));
      return;
    }
    listeners.forEach((f) => {
      try {
        f(m);
      } catch (e) {
        console.error("[popout]", e);
      }
    });
  });
}

export async function postHost(m: PopMsg): Promise<void> {
  hook();
  await selfId();
  await native.call("win.post", { to: 0, msg: encode(m) });
}

/** 请主窗口办一件事，等它回话。 */
export function askHost<T>(
  m:
    | { t: "invoke"; cmd: string; args: Record<string, unknown>; timeoutMs: number }
    | { t: "act"; name: string; args: unknown[] },
  timeoutMs = 65_000,
): Promise<T> {
  hook();
  const id = ++seq;
  return new Promise<T>((ok, fail) => {
    const timer = window.setTimeout(() => {
      waits.delete(id);
      fail(new Error("主窗口没有回应"));
    }, timeoutMs);
    waits.set(id, { ok: ok as (v: unknown) => void, fail, timer });
    postHost({ ...m, id } as PopMsg).catch((e) => {
      waits.delete(id);
      clearTimeout(timer);
      fail(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

export function onHost(f: (m: PopMsg) => void): () => void {
  hook();
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}
