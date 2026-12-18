// 和本地转发服务 /c2 的连接。协议见 ../docs/Bridge协议.md：
//   下行 {state:[{name,payload}]} 握手快照；{t:"event",name,payload} 事件；{t:"reply",id,ok,value} 回包；
//        {t:"relay",state,detail?} 转发服务自己的状态（ready / window_closed / window_ok / c2_not_running / switching / restarting / disconnected）。
//   上行 {t:"invoke",id,cmd,args}。
// 断线后每 2 秒重连；重连后快照会把状态补齐。
//
// 页面其他部分只通过 C2Transport 这组方法碰连接；以后换成别的通道（比如直接连 Bridge）只要另写一个实现。

export type ConnState =
  | "connecting"
  | "ready"
  | "window_closed" // C2 在运行，但它的窗口被关了：事件照常收，命令发不出去
  | "c2_not_running"
  | "disconnected"
  | "switching" // 正在切换账号
  | "restarting" // 正在打开或重启 C2
  | "pairing" // 等用户在官方窗口里允许 Urd 连接（官方 0.1.48 起）
  | "denied"; // 没被允许。不自己重试，等用户点「重新请求」
import { askHost, isPopout, onHost } from "./popout-link";
import { isTauri } from "@tauri-apps/api/core";

import { createCoreTransport, readCorePrefs, writeCorePrefs } from "./core/transport";

type Handler = (payload: unknown) => void;
type ConnListener = (s: ConnState, detail?: string) => void;
/** 当前核心或转发服务报告的版本信息。 */
export interface C2Info {
  version: string;
  tested: boolean;
}

export interface C2Transport {
  start(): void;
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  on(name: string, h: Handler): () => void;
  onConn(f: ConnListener): () => void;
  onInfo(f: (i: C2Info) => void): () => void;
  state(): ConnState;
}

const handlers = new Map<string, Set<Handler>>();
const pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; timer: number }>();
const connListeners = new Set<ConnListener>();
const infoListeners = new Set<(i: C2Info) => void>();
let ws: WebSocket | null = null;
let nextId = 1;
let state: ConnState = "connecting";
let info: C2Info | null = null;

function setState(s: ConnState, detail?: string) {
  state = s;
  connListeners.forEach((f) => f(s, detail));
}

function emit(name: string, payload: unknown) {
  handlers.get(name)?.forEach((h) => {
    try {
      h(payload);
    } catch (e) {
      console.error(name, e);
    }
  });
}

// 事件 payload 有的是 JSON 字符串（c2ly-chat / usage …），有的是对象（c2ly-consent）。
function parsePayload(p: unknown) {
  if (typeof p !== "string") return p;
  const s = p.trim();
  if (s.startsWith("{") || s.startsWith("[")) {
    try {
      return JSON.parse(s);
    } catch {
      /* 原样 */
    }
  }
  return p;
}

function connect() {
  setState("connecting");
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/c2`;
  const sock = new WebSocket(url);
  ws = sock;
  sock.onmessage = (e) => {
    let m: any;
    try {
      m = JSON.parse(String(e.data));
    } catch {
      return;
    }
    if (m.t === "relay") {
      if (m.state === "ready") {
        // 等 C2 的快照到了才算真的连上；这里只记下版本
        info = { version: String(m.version || ""), tested: m.tested !== false };
        infoListeners.forEach((f) => f(info!));
        return;
      }
      if (m.state === "window_ok") {
        if (state === "window_closed") setState("ready");
        return;
      }
      setState(m.state, m.detail);
      return;
    }
    if (Array.isArray(m.state)) {
      if (state !== "window_closed") setState("ready");
      for (const x of m.state) emit(x.name, parsePayload(x.payload));
      return;
    }
    if (m.t === "event") {
      emit(m.name, parsePayload(m.payload));
      return;
    }
    if (m.t === "reply") {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.ok(m.value);
      else
        p.fail(
          new Error(/window is not open/i.test(String(m.value)) ? "C2 的窗口被关了，命令发不出去" : String(m.value)),
        );
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.fail(new Error("与 C2 的连接断开了"));
      pending.delete(id);
    }
    if (state === "ready" || state === "connecting" || state === "window_closed") setState("disconnected");
    setTimeout(connect, state === "switching" || state === "restarting" ? 1000 : 2000);
  };
}

function start() {
  if (!ws) connect();
}

function invoke<T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 60000): Promise<T> {
  return new Promise((ok, fail) => {
    if (state === "window_closed") {
      fail(new Error("C2 的窗口被关了，命令发不出去"));
      return;
    }
    if (!ws || ws.readyState !== WebSocket.OPEN || state !== "ready") {
      fail(new Error("还没连上 C2"));
      return;
    }
    const id = nextId++;
    const timer = window.setTimeout(() => {
      pending.delete(id);
      fail(new Error(`${cmd} 超时`));
    }, timeoutMs);
    pending.set(id, { ok: ok as (v: unknown) => void, fail, timer });
    ws.send(JSON.stringify({ t: "invoke", id, cmd, args }));
  });
}

function on(name: string, h: Handler) {
  if (!handlers.has(name)) handlers.set(name, new Set());
  handlers.get(name)!.add(h);
  return () => {
    handlers.get(name)!.delete(h);
  };
}

function onConn(f: ConnListener) {
  connListeners.add(f);
  f(state);
  return () => {
    connListeners.delete(f);
  };
}

function onInfo(f: (i: C2Info) => void) {
  infoListeners.add(f);
  if (info) f(info);
  return () => {
    infoListeners.delete(f);
  };
}

function getParentTauri(): any {
  try {
    if (window.parent && window.parent !== window && window.location.protocol === "tauri:") {
      return (window.parent as any).__TAURI__ || null;
    }
  } catch {
    /* 非同源 */
  }
  return null;
}

/** 老做法：直接运行在 C2.app 的同源 iframe 里。 */
export const isFrame = !!getParentTauri();
/** Urd 的 Tauri 外壳。 */
export const isShell = !isFrame && isTauri();
/** 桌面端始终使用内置核心。 */
export const isCoreMode = isShell;
/**
 * 直连 C2（不经 Node 转发服务）：老 iframe 或壳的主窗口。很多地方拿它判断“有没有 /api 本地服务”，
 * 壳里同样没有，所以算进来；碰 window.parent 的地方在壳里 parent 就是自己，都会自然落空。
 */
export const isEmbedded = isFrame || (isShell && !isPopout);

interface ParentPrefsApi {
  get(): any;
  save(): boolean;
}

/** 父页面 boot.js 挂的 __c2uiPrefs；旧版 boot.js 没有它时，退到用父窗口自己的 Function 取（受 CSP 影响，可能失败）。 */
function parentPrefsApi(): ParentPrefsApi | null {
  if (!isFrame) return null;
  try {
    const pw = window.parent as any;
    if (pw.__c2uiPrefs && typeof pw.__c2uiPrefs.get === "function") return pw.__c2uiPrefs;
    const get = new pw.Function(
      "try { return typeof prefs === 'object' && prefs ? prefs : null; } catch (_) { return null; }",
    );
    return {
      get,
      save: () => {
        if (typeof pw.savePrefs !== "function") return false;
        pw.savePrefs();
        return true;
      },
    };
  } catch {
    return null;
  }
}

/** 父页面 boot.js 记下的最近一条 c2ly-update（iframe 刷新期间推来的也在）；没有时返回 null。 */
export function readParentLastUpdate(): unknown {
  if (!isFrame) return null;
  try {
    const v = (window.parent as any).__c2uiLastUpdate;
    return v == null ? null : parsePayload(v);
  } catch {
    return null;
  }
}

/**
 * 原版 app.js 记下的最近一次额度（lastUsage）。c2ly-usage 只在有变化时推，iframe 刷新后要靠这里补上；
 * 新版 boot.js 挂了 __c2uiUsage，旧版父页面还没刷新时退到父窗口的 Function 去读（受 CSP 影响，可能失败）。
 */
export function readParentUsage(): unknown {
  if (!isFrame) return null;
  try {
    const pw = window.parent as any;
    const raw =
      pw.__c2uiUsage && typeof pw.__c2uiUsage.get === "function"
        ? pw.__c2uiUsage.get()
        : new pw.Function(
            "try { return typeof lastUsage === 'object' && lastUsage ? JSON.stringify(lastUsage) : null; } catch (_) { return null; }",
          )();
    return raw == null ? null : parsePayload(raw);
  } catch {
    return null;
  }
}

/** 原版 C2 窗口内存里的 prefs 对象（只读用途）；拿不到时返回 null。 */
export function readParentPrefs(): any | null {
  if (isCoreMode) return readCorePrefs();
  try {
    const p = parentPrefsApi()?.get();
    return p && typeof p === "object" ? p : null;
  } catch {
    return null;
  }
}

/**
 * 把改动写进原版 C2 的 prefs：改它内存里的对象，再调原版的 savePrefs() 落盘。
 * 不能直接写 localStorage["c2ly-prefs"]：原版下次 savePrefs() 会用内存里的旧值盖回去。
 * 值先在父窗口的 realm 里重建一份，iframe 刷新后对象仍然可用。
 * 返回 false 表示没写进去（不在 C2 里、拿不到原版 prefs，或者官方版本不支持从外面写）。
 */
export async function writeParentPrefs(patch: Record<string, unknown>): Promise<boolean> {
  if (isCoreMode) return writeCorePrefs(patch);
  const api = parentPrefsApi();
  if (!api) return false;
  try {
    const p = api.get();
    if (!p || typeof p !== "object") return false;
    const PJSON = (window.parent as any).JSON as JSON;
    for (const [k, v] of Object.entries(patch)) p[k] = v === undefined ? undefined : PJSON.parse(JSON.stringify(v));
    return api.save();
  } catch {
    return false;
  }
}

function createFrameTransport(): C2Transport {
  const fHandlers = new Map<string, Set<Handler>>();
  const fConnListeners = new Set<ConnListener>();
  const fInfoListeners = new Set<(i: C2Info) => void>();
  const subscribed = new Set<string>();
  const unlisteners: (() => void)[] = [];
  let fState: ConnState = "connecting";
  let fInfo: C2Info | null = null;
  let started = false;
  let disposed = false;

  const setFState = (s: ConnState, detail?: string) => {
    fState = s;
    fConnListeners.forEach((f) => f(s, detail));
  };

  const emitF = (name: string, payload: unknown) => {
    fHandlers.get(name)?.forEach((h) => {
      try {
        h(payload);
      } catch (e) {
        console.error(name, e);
      }
    });
  };

  const subscribe = (name: string): Promise<void> => {
    if (disposed || subscribed.has(name)) return Promise.resolve();
    const tauri = getParentTauri();
    if (!tauri?.event?.listen) return Promise.resolve();
    subscribed.add(name);
    return Promise.resolve(
      tauri.event.listen(name, (ev: any) => {
        if (!disposed) emitF(name, parsePayload(ev?.payload));
      }),
    )
      .then((unlisten: () => void) => {
        if (disposed) {
          try {
            unlisten();
          } catch {
            /* */
          }
          return;
        }
        unlisteners.push(unlisten);
      })
      .catch((err: unknown) => {
        subscribed.delete(name);
        console.error("listen failed:", name, err);
      });
  };

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    for (const u of unlisteners.splice(0)) {
      try {
        u();
      } catch {
        /* */
      }
    }
    subscribed.clear();
  };
  window.addEventListener("pagehide", cleanup);
  window.addEventListener("beforeunload", cleanup);

  const fStart = () => {
    if (started) return;
    started = true;
    const subs = [...fHandlers.keys()].map((name) => subscribe(name));
    const tauri = getParentTauri();
    Promise.resolve(tauri?.app?.getVersion?.())
      .then((ver: unknown) => {
        if (disposed) return;
        fInfo = { version: String(ver || ""), tested: true };
        fInfoListeners.forEach((f) => f(fInfo!));
      })
      .catch(() => {});
    // 等所有 event.listen 在 Rust 侧注册完成再通知 ready：
    // 1. 避免在 Zustand create() 同步执行期间被初始 conn: "connecting" 覆盖；
    // 2. 保证 chat_list 发出前 c2ly-chat / c2ly-status 监听已经就绪，不丢首包。
    Promise.allSettled(subs).then(() => {
      if (!disposed) setFState("ready");
    });
  };

  const fInvoke = <T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 60000): Promise<T> => {
    const tauri = getParentTauri();
    if (!tauri) return Promise.reject(new Error("C2 原生通道不可用"));
    if (cmd === "__prefs") {
      const value: Record<string, string> = {};
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith("c2ly-")) value[k] = localStorage.getItem(k) || "";
        }
      } catch {
        /* */
      }
      // 以原版内存里的 prefs 为准，localStorage 可能还没落盘
      const live = readParentPrefs();
      if (live) {
        try {
          value["c2ly-prefs"] = JSON.stringify(live);
        } catch {
          /* */
        }
      }
      return Promise.resolve(value as unknown as T);
    }
    if (cmd === "__version") return Promise.resolve(tauri.app.getVersion()) as Promise<T>;
    if (cmd === "__recent") return Promise.resolve([] as unknown as T);

    return new Promise<T>((ok, fail) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        fail(new Error(`${cmd} 超时`));
      }, timeoutMs);
      Promise.resolve(tauri.core.invoke(cmd, args)).then(
        (v: T) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            ok(v);
          }
        },
        (e: unknown) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            fail(e instanceof Error ? e : new Error(String(e)));
          }
        },
      );
    });
  };

  const fOn = (name: string, h: Handler) => {
    if (!fHandlers.has(name)) fHandlers.set(name, new Set());
    fHandlers.get(name)!.add(h);
    if (started) subscribe(name);
    return () => {
      fHandlers.get(name)?.delete(h);
    };
  };

  const fOnConn = (f: ConnListener) => {
    fConnListeners.add(f);
    f(fState);
    return () => {
      fConnListeners.delete(f);
    };
  };

  const fOnInfo = (f: (i: C2Info) => void) => {
    fInfoListeners.add(f);
    if (fInfo) f(fInfo);
    return () => {
      fInfoListeners.delete(f);
    };
  };

  return { start: fStart, invoke: fInvoke, on: fOn, onConn: fOnConn, onInfo: fOnInfo, state: () => fState };
}

/**
 * 弹出窗口里的实现：子窗口没有 __TAURI__，组件直接调的几个只读命令（list_dir、read_text 等）经主窗口转办。
 * 连接状态永远停在 connecting：这样 store 初始化时不会自己去拉会话列表，所有状态都由主窗口推过来（popout.ts）。
 * CloudPanel 所需的异步回包经主窗口转发；其他状态仍由主窗口镜像。
 */
const popoutTransport: C2Transport = {
  start() {},
  invoke: <T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 60000) =>
    askHost<T>({ t: "invoke", cmd, args, timeoutMs }, timeoutMs + 5000),
  on: (name, h) =>
    onHost((m) => {
      if (m.t === "event" && m.name === name) h(m.payload);
    }),
  onConn: (f) => {
    f("connecting");
    return () => {};
  },
  onInfo: () => () => {},
  state: () => "connecting",
};

/** 经本地转发服务 /c2 的实现（token 留在服务里）。 */
export const relayTransport: C2Transport = { start, invoke, on, onConn, onInfo, state: () => state };
/** 在 C2.app 同源 iframe 内直连 parent.__TAURI__ 的实现。 */
export const frameTransport: C2Transport = createFrameTransport();
/** 页面用的通道：壳的主窗口使用内置核心；弹出窗口里经主窗口转办；老 iframe 直连原生；浏览器 pnpm dev 时走转发服务。 */
export const transport: C2Transport = isPopout
  ? popoutTransport
  : isFrame
    ? frameTransport
    : isCoreMode
      ? createCoreTransport()
      : relayTransport;
/** 能不能让 C2 做本机动作（open_url 等）：内嵌或弹出窗口里都行。 */
export const hostNative = isEmbedded || isPopout;
export function openLink(url: string) {
  if (hostNative) transport.invoke("open_url", { url }).catch(() => {});
  else window.open(url, "_blank", "noopener");
}
/** 发给 C2 后端的 control 消息（chat_send / chat_list / chat_history …）。 */
export const control = (msg: Record<string, unknown>) => transport.invoke("control", { msg });
