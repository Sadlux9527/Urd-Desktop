// 终端标签：shell 跑在原生通道的 PTY 里（pty.*，见 tools/c2ui/c2native.m），界面用 xterm.js。
// - xterm 实例放在这个模块里常驻：切侧栏标签、收起侧栏都不销毁，只把它的 DOM 挪开再挂回来，滚动历史和进程都在。
// - 按项目文件夹分组；打开的 PTY id 和 pid 记在 localStorage。界面刷新（Cmd+R）后用 pty.list 核对，
//   还在的 pty.attach 接回来（回放最近 64 KB 输出），不在的标成「已结束」，可以「重新打开」。
// - PTY 不跨应用重启：退出时原生层会给所有 shell 发 SIGHUP。
// - 关标签用 SIGHUP（交互式 zsh 不理 SIGTERM），1.5 秒后还没退再 SIGKILL。
// - Claude 的命令走 C2 的设备工具，和这里不是同一个 shell。
import { useSyncExternalStore } from "react";
import type { Terminal as XTerm } from "@xterm/xterm";
import type { FitAddon as XFit } from "@xterm/addon-fit";
import * as native from "./native";
import { IS_WIN } from "./paths";

export type TermStatus = "starting" | "live" | "exited" | "lost" | "failed";

export interface TermView {
  key: string;
  folder: string;
  n: number;
  label: string; // 标签上显示的名字：shell 设的标题，没有就「终端 n」
  status: TermStatus;
  code: number | null;
  error: string;
}

interface Entry extends TermView {
  /** 开发服务器这类有固定名字的终端：标签上用它，不跟 shell 的标题走 */
  fixed: string;
  /** 开好 shell 以后要输入的命令（开发服务器）；「重新打开」时再输一次 */
  run: string;
  /** 实际启动目录（如 launch.json 的 cwd），默认等于 folder */
  cwd: string;
  /** 仅驻留内存的环境变量（如 launch.json 的 env），绝不落盘到 localStorage */
  env?: Record<string, string>;
  decoder: TextDecoder;
  id: number | null;
  pid: number;
  oscTitle: string;
  term: XTerm | null;
  fit: XFit | null;
  host: HTMLDivElement;
  opened: boolean;
  pending: Uint8Array[]; // xterm 还没建好时先到的输出
  outputTail: string;
  termPromise: Promise<XTerm> | null;
  killTimer: number;
  spawning: boolean;
  /** 关闭标签时立即置位，防止 pty.open 在途返回后漏出孤儿 shell */
  closed: boolean;
  /** 正在回放刷新前的输出：里面可能有 vim 等发的终端查询，xterm 的应答不能当成输入写回 shell */
  replaying: boolean;
}

interface Saved {
  key: string;
  id: number | null;
  pid: number;
  folder: string;
  n: number;
  fixed?: string;
  run?: string;
}

type OutFn = (text: string) => void;
type ExitFn = (code: number) => void;
const outSubs = new Map<string, Set<OutFn>>();
const exitSubs = new Map<string, Set<ExitFn>>();
function sub<F>(m: Map<string, Set<F>>, key: string, fn: F): () => void {
  let s = m.get(key);
  if (!s) m.set(key, (s = new Set()));
  s.add(fn);
  return () => {
    s!.delete(fn);
    if (!s!.size) m.delete(key);
  };
}
/** 订阅某个终端的输出（已解码的文字，含终端控制符）。开发服务器靠它从日志里认端口。 */
export const onTerminalOutput = (key: string, fn: OutFn) => {
  const off = sub(outSubs, key, fn);
  const entry = entries.get(key);
  if (entry?.outputTail) {
    try {
      fn(entry.outputTail);
    } catch {
      /* */
    }
  }
  return off;
};
/** 订阅某个终端的 shell 退出。 */
export const onTerminalExit = (key: string, fn: ExitFn) => sub(exitSubs, key, fn);

const LS = "c2-refresh-terminals";
const LS_ACTIVE = "c2-refresh-terminal-active";

const entries = new Map<string, Entry>();
const byId = new Map<number, Entry>();
let active: Record<string, string> = (() => {
  try {
    return JSON.parse(localStorage.getItem(LS_ACTIVE) || "{}");
  } catch {
    return {};
  }
})();
type Support = "unknown" | "yes" | "no";
let support = "unknown" as Support;
let initP: Promise<void> | null = null;
let keySeq = 0;

// ---- 给 React 的快照 ----
let snap: { list: TermView[]; active: Record<string, string>; support: Support } = { list: [], active, support };
const subs = new Set<() => void>();
function changed() {
  snap = {
    list: [...entries.values()].map((e) => ({
      key: e.key,
      folder: e.folder,
      n: e.n,
      label: e.label,
      status: e.status,
      code: e.code,
      error: e.error,
    })),
    active: { ...active },
    support,
  };
  subs.forEach((f) => f());
}
export const terminalSnapshot = () => snap;
export function useTerminals() {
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

function persist() {
  const list: Saved[] = [...entries.values()].map((e) => ({
    key: e.key,
    id: e.id,
    pid: e.pid,
    folder: e.folder,
    n: e.n,
    ...(e.fixed ? { fixed: e.fixed } : {}),
    ...(e.run ? { run: e.run } : {}),
  }));
  try {
    localStorage.setItem(LS, JSON.stringify(list));
    localStorage.setItem(LS_ACTIVE, JSON.stringify(active));
  } catch {
    /* */
  }
}

const labelOf = (e: Entry) => (e.fixed || e.oscTitle.trim() || `终端 ${e.n}`).slice(0, 60);

/** 事件是不是发生在终端里：全局快捷键（Ctrl+K、Ctrl+O、Alt+↑ 等）遇到终端要让给 shell。 */
export function inTerminal(t: EventTarget | null): boolean {
  return t instanceof Element && !!t.closest(".xterm");
}

// ---- xterm 懒加载，不进首屏 ----
type Libs = { Terminal: typeof XTerm; FitAddon: typeof XFit };
let libsP: Promise<Libs> | null = null;
function libs(): Promise<Libs> {
  if (!libsP) {
    libsP = Promise.all([
      import("@xterm/xterm"),
      import("@xterm/addon-fit"),
      import("@xterm/xterm/css/xterm.css"),
    ]).then(([a, b]) => ({ Terminal: a.Terminal, FitAddon: b.FitAddon }));
  }
  return libsP;
}

// ---- 配色：从页面的 CSS 变量取，浅色、深色各一套 ANSI 色 ----
function resolve(prop: "color" | "fontFamily", value: string): string {
  const probe = document.createElement("span");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  if (prop === "color") probe.style.color = value;
  else probe.style.fontFamily = value;
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const out = prop === "color" ? cs.color : cs.fontFamily;
  probe.remove();
  return out;
}

function luminance(rgb: string): number {
  const m = rgb.match(/[\d.]+/g);
  if (!m || m.length < 3) return 1;
  const [r, g, b] = m.slice(0, 3).map((x) => Number(x) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const ANSI_LIGHT = {
  black: "#1f1f1f",
  red: "#c4314b",
  green: "#2e7d32",
  yellow: "#9a6700",
  blue: "#1f5fbf",
  magenta: "#8f3fa8",
  cyan: "#0f7b85",
  white: "#6e6e6e",
  brightBlack: "#5c5c5c",
  brightRed: "#d6455d",
  brightGreen: "#3a8f3e",
  brightYellow: "#b07800",
  brightBlue: "#2f6fd0",
  brightMagenta: "#a24fbb",
  brightCyan: "#168f99",
  brightWhite: "#8a8a8a",
};
const ANSI_DARK = {
  black: "#2b2b2b",
  red: "#f0707e",
  green: "#8cc88f",
  yellow: "#e5c07b",
  blue: "#7aa7f0",
  magenta: "#c792ea",
  cyan: "#6fc6cf",
  white: "#d4d4d4",
  brightBlack: "#7a7a7a",
  brightRed: "#ff8a96",
  brightGreen: "#a5d9a7",
  brightYellow: "#f0d28f",
  brightBlue: "#94baf5",
  brightMagenta: "#d6a8f0",
  brightCyan: "#8ad6de",
  brightWhite: "#f2f2f2",
};

function theme() {
  const background = resolve("color", "var(--code-block)");
  const foreground = resolve("color", "var(--ink)");
  const dark = luminance(background) < 0.45;
  return {
    background,
    foreground,
    cursor: resolve("color", "var(--ink)"),
    cursorAccent: background,
    selectionBackground: dark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.14)",
    ...(dark ? ANSI_DARK : ANSI_LIGHT),
  };
}

function fontFamily(): string {
  const f = resolve("fontFamily", "var(--font-code)");
  return f && f !== "serif" ? f : "ui-monospace, Menlo, monospace";
}

let themeHooked = false;
/** 别的模块建的 xterm（云端终端），换主题时一起换色 */
const guests = new Set<XTerm>();
function hookTheme() {
  if (themeHooked) return;
  themeHooked = true;
  const re = () =>
    requestAnimationFrame(() => {
      const t = theme();
      for (const e of entries.values()) if (e.term) e.term.options.theme = t;
      for (const x of guests) x.options.theme = t;
    });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", re);
  new MutationObserver(re).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme", "data-mode"],
  });
}

// ---- 原生事件 ----
let evHooked = false;
function hookEvents() {
  if (evHooked) return;
  evHooked = true;
  native.on("pty.data", (ev) => {
    const e = byId.get(ev.id);
    if (!e) return;
    const bytes = native.b64ToBytes(ev.b64);
    if (e.term) e.term.write(bytes);
    else e.pending.push(bytes);
    const text = e.decoder.decode(bytes, { stream: true });
    if (text) {
      e.outputTail = (e.outputTail + text).slice(-65536);
      for (const f of [...(outSubs.get(e.key) ?? [])]) {
        try {
          f(text);
        } catch {
          /* */
        }
      }
    }
  });
  native.on("pty.exit", (ev) => {
    const e = byId.get(ev.id);
    if (!e) return;
    clearTimeout(e.killTimer);
    e.status = "exited";
    e.code = ev.code;
    e.term?.write(`\r\n\x1b[2m[进程已结束，退出码 ${ev.code}]\x1b[0m\r\n`);
    for (const f of [...(exitSubs.get(e.key) ?? [])]) {
      try {
        f(ev.code);
      } catch {
        /* */
      }
    }
    changed();
  });
}

function killPtyReliable(id: number) {
  void native.call("pty.kill", { id, sig: 1 }).catch(() => {});
  setTimeout(() => {
    void native
      .call<{ id: number; exited: boolean }[]>("pty.list")
      .then((list) => {
        if (list.some((x) => x.id === id && !x.exited)) void native.call("pty.kill", { id, sig: 9 }).catch(() => {});
      })
      .catch(() => {});
  }, 1500);
}

function makeEntry(
  folder: string,
  n: number,
  key = `t${Date.now().toString(36)}${++keySeq}`,
  fixed = "",
  run = "",
  cwd = "",
  env?: Record<string, string>,
): Entry {
  const host = document.createElement("div");
  host.className = "term-host";
  const e: Entry = {
    key,
    folder,
    n,
    label: "",
    status: "starting",
    code: null,
    error: "",
    fixed,
    run,
    cwd: cwd || folder,
    env,
    decoder: new TextDecoder(),
    id: null,
    pid: 0,
    oscTitle: "",
    term: null,
    fit: null,
    host,
    opened: false,
    pending: [],
    outputTail: "",
    termPromise: null,
    killTimer: 0,
    spawning: false,
    closed: false,
    replaying: false,
  };
  e.label = labelOf(e);
  return e;
}

function xtermOptions() {
  return {
    fontFamily: fontFamily(),
    fontSize: 12,
    lineHeight: 1.15,
    cursorBlink: true,
    scrollback: 5000,
    theme: theme(),
    allowTransparency: false,
    macOptionClickForcesSelection: true,
  };
}

/** Windows 上复制粘贴和终端用的是同一个 Ctrl：选中了文字时 Ctrl+C 是复制（没选中仍是中断），Ctrl+V 走浏览器的粘贴。 */
function winCopyPaste(term: XTerm) {
  if (!IS_WIN) return;
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== "keydown" || !ev.ctrlKey || ev.shiftKey || ev.altKey || ev.metaKey) return true;
    const k = ev.key.toLowerCase();
    if (k === "c" && term.hasSelection()) {
      ev.preventDefault();
      void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
      term.clearSelection();
      return false;
    }
    return k !== "v";
  });
}
/** 和本机终端同样字体、配色的 xterm（云端终端用）；dispose 前调 release。 */
export async function createXterm(
  opts: { macOptionIsMeta?: boolean } = {},
): Promise<{ term: XTerm; fit: XFit; release: () => void }> {
  const { Terminal, FitAddon } = await libs();
  hookTheme();
  const term = new Terminal({ ...xtermOptions(), ...opts });
  winCopyPaste(term);
  const fit = new FitAddon();
  term.loadAddon(fit);
  guests.add(term);
  return {
    term,
    fit,
    release: () => {
      guests.delete(term);
    },
  };
}
/** 挂进页面后换上当前主题（创建后主题可能变过）。 */
export function refreshXtermTheme(term: XTerm) {
  term.options.theme = theme();
}

async function ensureTerm(e: Entry): Promise<XTerm> {
  if (e.term) return e.term;
  if (!e.termPromise)
    e.termPromise = (async () => {
      const { Terminal, FitAddon } = await libs();
      const term = new Terminal(xtermOptions());
      if (e.closed || !entries.has(e.key)) {
        term.dispose();
        throw new Error("terminal closed");
      }
      hookTheme();
      winCopyPaste(term);
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.onData((text) => {
        if (e.id != null && e.status === "live" && !e.replaying)
          void native.call("pty.write", { id: e.id, text }).catch(() => {});
      });
      term.onBinary((bin) => {
        if (e.id == null || e.status !== "live" || e.replaying) return;
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0) & 0xff);
        void native.call("pty.write", { id: e.id, b64: native.bytesToB64(bytes) }).catch(() => {});
      });
      term.onResize(({ cols, rows }) => {
        if (e.id != null && e.status === "live")
          void native.call("pty.resize", { id: e.id, rows, cols }).catch(() => {});
      });
      term.onTitleChange((t) => {
        e.oscTitle = t;
        const l = labelOf(e);
        if (l !== e.label) {
          e.label = l;
          changed();
        }
      });
      e.term = term;
      e.fit = fit;
      for (const b of e.pending.splice(0)) term.write(b);
      return term;
    })();
  return e.termPromise;
}

async function spawn(e: Entry) {
  if (e.spawning || e.closed || !entries.has(e.key)) return;
  e.spawning = true;
  e.status = "starting";
  e.error = "";
  changed();
  try {
    const term = await ensureTerm(e);
    if (e.closed || !entries.has(e.key)) return;
    const r = await native.call<{ id: number; pid: number }>("pty.open", {
      cwd: e.cwd || e.folder || undefined,
      rows: term.rows,
      cols: term.cols,
      ...(e.env ? { env: e.env } : {}),
    });
    // 启动请求在途期间标签被关：绝不登记为运行中，也不输命令，立即可靠终止并回收
    if (e.closed || !entries.has(e.key)) {
      killPtyReliable(r.id);
      return;
    }
    e.id = r.id;
    e.pid = r.pid;
    e.status = "live";
    e.decoder = new TextDecoder();
    byId.set(r.id, e);
    // 命令直接输进交互 shell（不是 zsh -c）：服务器停了以后 shell 还在，上箭头能再跑一次。
    // shell 还没初始化完时输入先留在 PTY 的缓冲里，zsh 起来后照样读到。
    if (e.run) await native.call("pty.write", { id: r.id, text: e.run + "\r" }).catch(() => {});
  } catch (err) {
    if (e.closed || !entries.has(e.key)) return;
    e.status = "failed";
    e.error = err instanceof Error ? err.message : String(err);
    e.term?.write(`\x1b[31m终端没有打开：${e.error}\x1b[0m\r\n`);
  } finally {
    e.spawning = false;
  }
  if ((e.closed || !entries.has(e.key)) && e.id != null) {
    byId.delete(e.id);
    killPtyReliable(e.id);
    e.id = null;
    return;
  }
  persist();
  changed();
}

/** 第一次用到终端时调：确认原生通道有 PTY，接回上次（刷新前）还开着的终端。 */
export function initTerminals(): Promise<void> {
  if (!initP) {
    initP = (async () => {
      support = (await native.has("pty.attach")) ? "yes" : "no";
      if (support === "no") {
        changed();
        return;
      }
      hookEvents();
      let saved: Saved[] = [];
      try {
        saved = JSON.parse(localStorage.getItem(LS) || "[]");
      } catch {
        /* */
      }
      if (!Array.isArray(saved) || !saved.length) {
        changed();
        return;
      }
      let alive: { id: number; pid: number; exited: boolean; code: number }[] = [];
      try {
        alive = await native.call("pty.list");
      } catch {
        /* */
      }
      for (const s of saved) {
        if (!s || typeof s.key !== "string") continue;
        const e = makeEntry(
          String(s.folder || ""),
          Number(s.n) || 1,
          s.key,
          typeof s.fixed === "string" ? s.fixed : "",
          typeof s.run === "string" ? s.run : "",
        );
        entries.set(e.key, e);
        const hit = s.id != null ? alive.find((x) => x.id === s.id && x.pid === s.pid) : undefined;
        if (!hit) {
          e.status = "lost";
          continue;
        }
        e.id = hit.id;
        e.pid = hit.pid;
        byId.set(hit.id, e);
        try {
          const r = await native.call<{ exited: boolean; code: number; replay: string }>("pty.attach", { id: hit.id });
          e.status = r.exited ? "exited" : "live";
          e.code = r.exited ? r.code : null;
          const term = await ensureTerm(e);
          if (r.replay) {
            e.replaying = true;
            term.write(native.b64ToBytes(r.replay), () => {
              e.replaying = false;
            });
          }
          if (r.exited) term.write(`\r\n\x1b[2m[进程已结束，退出码 ${r.code}]\x1b[0m\r\n`);
        } catch {
          e.status = "lost";
          byId.delete(hit.id);
        }
      }
      persist();
      changed();
    })();
  }
  return initP;
}

/**
 * 新终端。带 run 的（开发服务器）马上开 shell 并输入命令，不等挂进页面：用户可能根本没打开终端标签。
 * 先按 80×24 开，挂进页面量好尺寸后经 pty.resize 改过来。
 */
export async function newTerminal(
  folder: string,
  opts: { run?: string; cwd?: string; env?: Record<string, string>; label?: string; focus?: boolean } = {},
): Promise<string> {
  await initTerminals();
  if (support !== "yes") throw new Error("这个窗口连不上本机，开不了终端");
  const n = Math.max(0, ...[...entries.values()].filter((e) => e.folder === folder).map((e) => e.n)) + 1;
  const e = makeEntry(
    folder,
    n,
    undefined,
    (opts.label || "").trim(),
    (opts.run || "").trim(),
    (opts.cwd || "").trim(),
    opts.env,
  );
  e.label = labelOf(e);
  entries.set(e.key, e);
  if (opts.focus !== false) active[folder] = e.key;
  persist();
  changed();
  await ensureTerm(e);
  // 普通终端：真正 spawn 放到挂进页面、量好尺寸以后（mount 里），这样 shell 一开始拿到的就是对的行列数
  if (e.run) await spawn(e);
  return e.key;
}

/** 往终端里输入（开发服务器的「停止」发 Ctrl+C）。 */
export function writeTerminal(key: string, text: string) {
  const e = entries.get(key);
  if (e?.id != null && e.status === "live") void native.call("pty.write", { id: e.id, text }).catch(() => {});
}

export function terminalStatus(key: string): TermStatus | null {
  return entries.get(key)?.status ?? null;
}

export function selectTerminal(folder: string, key: string) {
  active[folder] = key;
  persist();
  changed();
  requestAnimationFrame(() => entries.get(key)?.term?.focus());
}

/** 标签上的 × ：进程还在时由调用方先问过再调。 */
export function closeTerminal(key: string) {
  const e = entries.get(key);
  if (!e) return;
  e.closed = true;
  if (e.id != null && e.status === "live") {
    killPtyReliable(e.id);
  }
  if (e.id != null) byId.delete(e.id);
  e.term?.dispose();
  e.term = null;
  e.fit = null;
  e.host.remove();
  entries.delete(key);
  if (active[e.folder] === key) {
    const rest = [...entries.values()].filter((x) => x.folder === e.folder);
    if (rest.length) active[e.folder] = rest[rest.length - 1].key;
    else delete active[e.folder];
  }
  persist();
  changed();
}

/** 已结束 / C2 重启后丢了的终端，在原标签里重新开一个 shell。 */
export async function reopenTerminal(key: string) {
  const e = entries.get(key);
  if (!e || e.status === "live" || e.status === "starting") return;
  if (e.id != null) byId.delete(e.id);
  e.id = null;
  e.pid = 0;
  e.code = null;
  e.oscTitle = "";
  e.label = labelOf(e);
  const term = await ensureTerm(e);
  term.reset();
  if (e.opened || e.run) await spawn(e);
  else {
    e.status = "starting";
    changed();
  }
}

/** 给测试页用：拿到某个终端的 xterm 实例和 PTY 编号。 */
export function terminalDebug(key: string) {
  const e = entries.get(key);
  return e ? { term: e.term, id: e.id, pid: e.pid, status: e.status, host: e.host } : null;
}

export function isLive(key: string): boolean {
  return entries.get(key)?.status === "live";
}

/** 把终端挂进容器；返回卸载函数（只是把 DOM 挪走，进程和内容都保留）。 */
export function mountTerminal(key: string, container: HTMLElement): () => void {
  const e = entries.get(key);
  if (!e) return () => {};
  let disposed = false;
  let raf = 0;
  container.appendChild(e.host);
  const fitNow = () => {
    if (disposed || !e.fit || !e.opened || !e.host.isConnected) return;
    if (e.host.clientWidth < 20 || e.host.clientHeight < 20) return;
    try {
      e.fit.fit();
    } catch {
      /* 尺寸为 0 时 */
    }
  };
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(fitNow);
  });
  ro.observe(container);

  void (async () => {
    const term = await ensureTerm(e);
    if (disposed) return;
    if (!e.opened) {
      // 字体没加载好就量字宽，列数会算错
      try {
        await document.fonts.ready;
      } catch {
        /* */
      }
      if (disposed) return;
      term.open(e.host);
      e.opened = true;
    } else {
      term.options.theme = theme();
    }
    fitNow();
    term.refresh(0, term.rows - 1);
    if (e.status === "starting" && e.id == null && !e.spawning) await spawn(e);
    if (!disposed) term.focus();
  })();

  return () => {
    disposed = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    if (e.host.parentElement === container) e.host.remove();
  };
}
