// 远程终端：原版 Claude Code 全屏跑在你的云端容器里（服务器的 term.rs 给它一个真终端），这里用 xterm 画。
// 关掉窗口、关掉电脑它都接着跑；再打开时接回去，服务器重放画面。
// - 一个对话一个终端：term_open 带 session 是用 Claude Code 接着这个对话；对话正在聊天里跑时开一个新的。
// - 输出 term_out 是 base64；按键原样发（Ctrl+C 也发过去）。
// - 断线重连后要重新 term_open（带 term 接回）：服务器只把画面发给打开它的那条连接。
// - 输出是你的屏幕内容，不进任何日志。
// 规则照原版 term.js（c2-frontend-cloud）。
import { useSyncExternalStore } from "react";
import type { Terminal as XTerm } from "@xterm/xterm";
import type { FitAddon as XFit } from "@xterm/addon-fit";
import { transport } from "../bridge";
import { createXterm, refreshXtermTheme } from "../terminal";
import { b64bytes, isOnline, newId, onReconnect } from "./files";

export type CloudTermStatus = "opening" | "live" | "exited" | "moved" | "failed";

export interface CloudTermView {
  key: string;
  /** 服务器给的终端编号（打开后才有） */
  term: string;
  /** 接着哪个对话（"" 是新的 Claude Code） */
  session: string;
  status: CloudTermStatus;
  /** 终端下面那行说明：正在打开、输入没送达、已在别处打开…… */
  note: string;
  /** 没登录 Claude 订阅，打不开 */
  signIn: boolean;
}

interface Entry extends CloudTermView {
  x: XTerm | null;
  fit: XFit | null;
  release: () => void;
  host: HTMLDivElement;
  opened: boolean;
  mounted: boolean;
  /** 等 term_opened 的那次请求 */
  ask: string;
  noteTimer: number;
  /** 对话正在聊天里跑，所以开的是新的：打开后说明一下 */
  fresh: boolean;
}

const entries = new Map<string, Entry>();
let active = "";
let seq = 0;
let listAsked = false;
let accountVersion = 0;
const cancelledOpens = new Map<string, ReturnType<typeof setTimeout>>();

const NOTE = {
  opening: "正在打开…",
  busy: "这个对话正在聊天里运行，所以打开了一个新的终端",
  keysWait: "终端还没读完前面输入的内容，这次输入没有送达，请稍等再试",
  ended: "Claude Code 已退出",
  endedNote: "已结束，点「重新打开」可以再开一个",
  moved: "这个终端已在另一个窗口打开",
  reconnecting: "正在重新连接服务器，连上后终端会自动恢复",
  offline: "还没连上服务器",
  signIn: "终端要先登录 Claude 订阅：登录后再点「重新打开」。",
};

// ---- 给 React 的快照 ----
let snap: { list: CloudTermView[]; active: string } = { list: [], active };
const subs = new Set<() => void>();
function changed() {
  snap = {
    list: [...entries.values()].map(({ key, term, session, status, note, signIn }) => ({
      key,
      term,
      session,
      status,
      note,
      signIn,
    })),
    active,
  };
  subs.forEach((f) => f());
}
export const cloudTermSnapshot = () => snap;
export function useCloudTerms() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => snap,
  );
}

const send = (msg: any) => transport.invoke("control", { msg });
const byTerm = (term: string) => [...entries.values()].find((e) => e.term && e.term === term);
function note(e: Entry, text: string, ms = 0) {
  clearTimeout(e.noteTimer);
  e.note = text;
  if (ms)
    e.noteTimer = window.setTimeout(() => {
      if (e.note === text) {
        e.note = "";
        changed();
      }
    }, ms);
  changed();
}

function make(session: string, term = ""): Entry {
  const host = document.createElement("div");
  host.className = "term-host";
  const e: Entry = {
    key: `ct${Date.now().toString(36)}${++seq}`,
    term,
    session,
    status: "opening",
    note: NOTE.opening,
    signIn: false,
    x: null,
    fit: null,
    release: () => {},
    host,
    opened: false,
    mounted: false,
    ask: "",
    noteTimer: 0,
    fresh: false,
  };
  entries.set(e.key, e);
  return e;
}

async function ensureX(e: Entry): Promise<XTerm | null> {
  if (e.x) return e.x;
  const { term, fit, release } = await createXterm({ macOptionIsMeta: true });
  if (!entries.has(e.key) || e.x) {
    release();
    term.dispose();
    return e.x;
  }
  term.onData((data) => {
    if (e.status !== "live" || !e.term) return;
    // 离线时不悄悄吞掉按键：说明连上后会恢复
    if (!isOnline()) {
      note(e, NOTE.reconnecting);
      return;
    }
    send({ t: "term_input", term: e.term, data }).catch(() => note(e, NOTE.reconnecting));
  });
  term.onResize(({ cols, rows }) => {
    if (e.status === "live" && e.term) send({ t: "term_resize", term: e.term, cols, rows }).catch(() => {});
  });
  e.x = term;
  e.fit = fit;
  e.release = release;
  return term;
}

/** 发 term_open：有 term 就接回去（服务器重放画面），没有就开新的（带 session 接着那个对话）。 */
function open(e: Entry) {
  const x = e.x;
  e.ask = newId("t");
  e.status = "opening";
  e.signIn = false;
  note(e, isOnline() ? NOTE.opening : NOTE.offline);
  const ask = e.ask;
  send({
    t: "term_open",
    id: ask,
    term: e.term,
    session: e.term ? "" : e.session,
    cols: x?.cols || 80,
    rows: x?.rows || 24,
  }).catch((err) => {
    if (e.ask === ask) {
      e.ask = "";
      e.status = "failed";
      note(e, err instanceof Error ? err.message : String(err));
    }
  });
}

/** 打开对话 conv 的终端：已经有在跑的就选中它，没有就开一个。running：这个对话正在聊天里跑。 */
export function openCloudTerm(conv: string, running: boolean): string {
  askList();
  const had = conv ? [...entries.values()].find((e) => e.session === conv && e.status !== "exited") : undefined;
  if (had) {
    select(had.key);
    return had.key;
  }
  // 正在聊天里跑的对话不再开第二份：开一个新的 Claude Code
  const e = make(running ? "" : conv);
  if (running && conv) {
    e.note = NOTE.busy;
    e.fresh = true;
  }
  active = e.key;
  changed();
  if (e.mounted && e.opened) open(e); // 没挂进页面时，量好尺寸再开（mount 里）
  return e.key;
}

/** 刷新界面后：问服务器还有哪些终端在跑，列出来，点开就接回去。 */
export function askList() {
  if (listAsked || !isOnline()) return;
  listAsked = true;
  const version = accountVersion;
  send({ t: "term_list" }).catch(() => {
    if (version === accountVersion) listAsked = false;
  });
}

export function select(key: string) {
  if (!entries.has(key)) return;
  active = key;
  changed();
  requestAnimationFrame(() => entries.get(key)?.x?.focus());
}

/** 已退出 / 被别处接走 / 打开失败的终端：在原标签里重开（被接走的接回来，退出的开新的）。 */
export async function reopenCloudTerm(key: string) {
  const e = entries.get(key);
  if (!e || e.status === "opening" || e.status === "live") return;
  if (e.status === "exited") e.term = "";
  const x = await ensureX(e);
  if (!x || !entries.has(e.key)) return;
  x.reset();
  open(e);
}

/** 结束终端里的 Claude Code（调用方先问过）。 */
export function endCloudTerm(key: string) {
  const e = entries.get(key);
  if (!e) return;
  if (e.status === "live" || e.status === "opening") {
    if (e.term) send({ t: "term_close", term: e.term }).catch(() => {});
    else if (e.ask) {
      const id = e.ask;
      cancelledOpens.set(
        id,
        setTimeout(() => cancelledOpens.delete(id), 60_000),
      );
    }
  }
  drop(e);
}

function drop(e: Entry) {
  clearTimeout(e.noteTimer);
  e.ask = "";
  e.release();
  e.x?.dispose();
  e.host.remove();
  entries.delete(e.key);
  if (active === e.key) active = [...entries.keys()].pop() || "";
  changed();
}

/** 切账号只释放本窗口的视图，原账号容器里的终端继续运行。 */
export function resetCloudTerms() {
  accountVersion++;
  listAsked = false;
  for (const timer of cancelledOpens.values()) clearTimeout(timer);
  cancelledOpens.clear();
  for (const e of entries.values()) drop(e);
}

export const cloudTermLive = (key: string) => {
  const e = entries.get(key);
  return !!e && (e.status === "live" || e.status === "opening");
};

/** 挂进容器；返回卸载函数（只挪走 DOM，终端在服务器上照跑）。 */
export function mountCloudTerm(key: string, container: HTMLElement): () => void {
  const e = entries.get(key);
  if (!e) return () => {};
  let gone = false,
    raf = 0;
  e.mounted = true;
  container.appendChild(e.host);
  const fitNow = () => {
    if (gone || !e.fit || !e.opened || !e.host.isConnected || e.host.clientWidth < 20 || e.host.clientHeight < 20)
      return;
    try {
      e.fit.fit();
    } catch {
      /* */
    }
  };
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(fitNow);
  });
  ro.observe(container);
  void (async () => {
    const x = await ensureX(e);
    if (!x || gone || !entries.has(key)) return;
    if (!e.opened) {
      try {
        await document.fonts.ready;
      } catch {
        /* */
      }
      if (gone || !entries.has(key)) return;
      x.open(e.host);
      e.opened = true;
    } else refreshXtermTheme(x);
    fitNow();
    x.refresh(0, x.rows - 1);
    if (e.status === "opening" && !e.ask) open(e);
    if (!gone) x.focus();
  })();
  return () => {
    gone = true;
    e.mounted = false;
    cancelAnimationFrame(raf);
    ro.disconnect();
    if (e.host.parentElement === container) e.host.remove();
  };
}

// ---- 服务器说的话（term_*） ----
export const isTermEvent = (kind: string) => /^term_/.test(kind);
export function onTermEvent(kind: string, text: string) {
  let v: any = {};
  try {
    v = JSON.parse(text);
  } catch {
    /* */
  }
  switch (kind) {
    case "term_opened": {
      const cancelled = cancelledOpens.get(v.id);
      if (cancelled !== undefined) {
        clearTimeout(cancelled);
        cancelledOpens.delete(v.id);
        if (v.term) send({ t: "term_close", term: v.term }).catch(() => {});
        return;
      }
      const e = [...entries.values()].find((x) => x.ask && x.ask === v.id);
      if (!e) return;
      e.ask = "";
      e.term = String(v.term || "");
      e.status = "live";
      if (v.session) e.session = v.session;
      if (e.fresh) {
        e.fresh = false;
        note(e, NOTE.busy, 8000);
      } else note(e, "");
      return;
    }
    case "term_out": {
      const e = byTerm(v.term);
      if (e?.x && e.status === "live") e.x.write(b64bytes(v.data || ""));
      return;
    }
    case "term_busy": {
      // 终端里的程序还没读走前面的输入：这次按键没送到
      const e = byTerm(v.term);
      if (e) note(e, NOTE.keysWait, 4000);
      return;
    }
    case "term_exit": {
      const e = byTerm(v.term);
      if (!e) return;
      e.status = "exited";
      e.ask = "";
      e.x?.write("\r\n\x1b[90m" + NOTE.ended + "\x1b[0m\r\n");
      note(e, NOTE.endedNote);
      return;
    }
    case "term_moved": {
      const e = byTerm(v.term);
      if (!e) return;
      e.status = "moved";
      note(e, NOTE.moved);
      return;
    }
    case "term_error": {
      const e = v.id ? [...entries.values()].find((x) => x.ask === v.id) : entries.get(active);
      if (!e) return;
      e.ask = "";
      e.status = "failed";
      e.signIn = !!v.sign_in;
      note(e, v.sign_in ? NOTE.signIn : String(v.error || "终端没有打开"));
      return;
    }
    case "term_list": {
      if (!listAsked) return;
      // 还在跑的终端（上次打开、刷新前的）：列出来，挂进页面时接回去
      for (const k of Array.isArray(v.terms) ? v.terms : []) {
        if (!k?.term || byTerm(k.term)) continue;
        const e = make(String(k.session || ""), String(k.term));
        e.note = "";
      }
      if (!active || !entries.has(active)) active = [...entries.keys()].pop() || "";
      changed();
      return;
    }
  }
}

// 连回来以后：看着的终端重新接上（重放画面），后台的等点开时再接
onReconnect(() => {
  listAsked = false;
  for (const e of entries.values()) {
    if (e.status !== "live" && e.status !== "opening") continue;
    if (!e.x || !e.opened) {
      e.status = "opening";
      e.ask = "";
      continue;
    } // 还没画过：挂进页面时再开
    e.x.reset();
    open(e);
  }
  changed();
});
