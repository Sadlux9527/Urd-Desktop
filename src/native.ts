// 原生通道：由 src-tauri/src/native 实现（invoke("native", { op, args })）。
// 功能按 hello 返回的 ops 判断（has(op)），不要按版本号猜；比如 Windows 上没有 win.chrome。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { IS_WIN, slash } from "./paths";

export interface NativeHello {
  version: string;
  ops: string[];
  win: number | null; // 0 = 主窗口，>0 = 弹出面板，独立窗口没有编号
  test: boolean;
  pid: number;
  macos: string;
  dataDir: string;
  /** 壳的 identifier 和版本（老补丁里是所在内核的 bundle id） */
  bundleId?: string;
  /** 壳跑在哪个系统：macos / windows / linux */
  os?: string;
  appVersion?: string;
  limits: { readMax: number; writeMax: number; ptyMax: number; ptyReplay: number; renderMax: number };
}

export type NativeEvent =
  | { type: "pty.data"; id: number; b64: string }
  | { type: "pty.exit"; id: number; code: number }
  | { type: "win.message"; from: number; msg: unknown }
  | { type: "win.closed"; id: number }
  | {
      type: "win.chrome";
      fullscreen: boolean;
      lights: { left: number; right: number; top: number; bottom: number } | null;
    }
  | { type: "preview.blockedNav"; url: string; user: boolean; frame?: string; nav?: number };

export interface FsStat {
  exists: boolean;
  path: string;
  type?: "file" | "dir" | "other";
  isLink?: boolean;
  broken?: boolean;
  size?: number;
  mtimeMs?: number;
  mode?: number;
  realpath?: string;
  isPackage?: boolean;
}
export interface FsReadResult {
  b64: string;
  offset: number;
  length: number;
  size: number;
  eof: boolean;
  mtimeMs: number;
}
export interface ProcResult {
  code: number;
  signal: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  ms: number;
}
export interface PdfInfo {
  pageCount: number;
  truncated: boolean;
  title: string;
  encrypted: boolean;
  pages: { page: number; chars: number; w: number; h: number; rotation: number; text?: string }[];
}
export interface OcrResult {
  text: string;
  avgConfidence: number;
  width: number;
  height: number;
  page: number;
  ms: number;
  blank?: boolean; // 整页空白（只有 PDF 的页会判断）
  lines: { text: string; conf: number; box: [number, number, number, number] }[]; // box：归一化，左上原点 [x, y, w, h]
}

interface ReplyHandler {
  postMessage(body: unknown): Promise<unknown>;
}

const shellHandler: ReplyHandler = {
  postMessage(body) {
    const { op, ...args } = body as Record<string, unknown>;
    return invoke("native", { op, args });
  },
};

function handler(): ReplyHandler | null {
  if (isTauri()) return shellHandler;
  const w = window as unknown as { webkit?: { messageHandlers?: Record<string, ReplyHandler | undefined> } };
  return w.webkit?.messageHandlers?.c2native ?? null;
}

// ---- 事件：原生层调 window.__c2native.emit(ev)，只推给订阅它的窗口 ----
type Listener = (ev: NativeEvent) => void;
const listeners = new Map<string, Set<Listener>>();
function installEmitter() {
  const w = window as unknown as { __c2native?: { emit(ev: NativeEvent): void } };
  if (w.__c2native) return;
  // 壳里的事件经 Tauri 的 "c2native" 事件发给本窗口，转给 emit
  if (isTauri()) void getCurrentWebviewWindow().listen<NativeEvent>("c2native", (e) => w.__c2native?.emit(e.payload));
  w.__c2native = {
    emit(ev) {
      for (const key of [ev.type, "*"]) {
        for (const f of listeners.get(key) ?? []) {
          try {
            f(ev);
          } catch (e) {
            console.error("[native] listener", e);
          }
        }
      }
    },
  };
}

// 壳里一加载就订阅，免得第一次 pty.open 的开头输出在订阅生效前就到了
if (isTauri()) installEmitter();

/** 订阅原生事件；type 为 "*" 时收全部。返回取消函数。 */
export function on<T extends NativeEvent["type"] | "*">(
  type: T,
  fn: (ev: T extends "*" ? NativeEvent : Extract<NativeEvent, { type: T }>) => void,
): () => void {
  installEmitter();
  let set = listeners.get(type);
  if (!set) listeners.set(type, (set = new Set()));
  set.add(fn as Listener);
  return () => {
    set!.delete(fn as Listener);
  };
}

export class NativeError extends Error {
  op: string;
  constructor(op: string, message: string) {
    super(message);
    this.name = "NativeError";
    this.op = op;
  }
}

/** 调一个原生操作。超时（默认 60 秒）或原生报错都抛 NativeError。 */
export async function call<R = unknown>(
  op: string,
  args: Record<string, unknown> = {},
  timeoutMs = 60_000,
): Promise<R> {
  const h = handler();
  if (!h) throw new NativeError(op, "原生通道不可用");
  installEmitter();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NativeError(op, `原生操作超时（${timeoutMs}ms）`)), timeoutMs);
  });
  try {
    // 壳里的 doc.* 在前端用 pdfjs 做（见 nativeDoc.ts），OCR 再转给原生 ocr.image
    const p =
      h === shellHandler && DOC_OPS.has(op)
        ? import("./nativeDoc").then((m) => m.run(op, args, timeoutMs))
        : h.postMessage({ ...args, op });
    return (await Promise.race([p, timeout])) as R;
  } catch (e) {
    if (e instanceof NativeError) throw e;
    throw new NativeError(op, e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
}

const DOC_OPS = new Set(["doc.pdf", "doc.render", "doc.ocr"]);

let helloP: Promise<NativeHello | null> | null = null;

/** 握手并缓存结果；没有原生通道或被拒（不在 /claude/ 下）时得到 null。 */
export function hello(): Promise<NativeHello | null> {
  if (!helloP) {
    helloP = handler()
      ? call<NativeHello>("hello", {}, 5000)
          .then((h) =>
            isTauri() && h
              ? { ...h, ops: [...h.ops, "doc.pdf", "doc.render", ...(h.ops.includes("ocr.image") ? ["doc.ocr"] : [])] }
              : h,
          )
          .catch(() => null)
      : Promise.resolve(null);
  }
  return helloP;
}

/** 启动时握手一次，把结果写进 c2ui.log（[js] [native] …），排查补丁是否生效时看这一行。 */
export async function announce(): Promise<void> {
  const h = await hello();
  const w = window as unknown as {
    webkit?: { messageHandlers?: Record<string, { postMessage(b: unknown): void } | undefined> };
  };
  const msg = h ? `[native] 原生通道 ${h.version}，${h.ops.length} 个操作，win=${h.win}` : "[native] 原生通道不可用";
  try {
    w.webkit?.messageHandlers?.c2uiLog?.postMessage(msg);
  } catch {
    /* 不在 C2 里 */
  }
}

export async function available(): Promise<boolean> {
  return (await hello()) !== null;
}
export async function has(op: string): Promise<boolean> {
  return !!(await hello())?.ops.includes(op);
}

// ---- 便捷封装 ----
export const b64ToBytes = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
export function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * 画布编码成 base64，编不出来（画布太大）返回空串。
 * 不用 toBlob：Chromium 要等主线程空闲才编 PNG / JPEG，对话正在输出时每张图干等约 1 秒；WebKit 的 toBlob 本来就是当场编。
 */
export const canvasB64 = (c: HTMLCanvasElement, mime = "image/png", quality?: number): string =>
  c.toDataURL(mime, quality).split(",")[1] ?? "";

export const stat = (path: string) => call<FsStat>("fs.stat", { path });

/** 分块读整个文件（每块不超过 readMax）；maxBytes 防止误读超大文件。 */
export async function readFile(path: string, maxBytes = 64 * 1024 * 1024): Promise<Uint8Array> {
  const info = await hello();
  const chunk = info?.limits.readMax ?? 8 * 1024 * 1024;
  const first = await call<FsReadResult>("fs.read", { path, offset: 0, length: chunk });
  if (first.size > maxBytes) throw new NativeError("fs.read", `文件太大（${first.size} 字节，上限 ${maxBytes}）`);
  const out = new Uint8Array(first.size);
  out.set(b64ToBytes(first.b64), 0);
  let off = first.length;
  let eof = first.eof;
  while (!eof && off < first.size) {
    const r = await call<FsReadResult>("fs.read", { path, offset: off, length: chunk });
    if (r.mtimeMs !== first.mtimeMs) throw new NativeError("fs.read", "读取期间文件被改过");
    out.set(b64ToBytes(r.b64), off);
    off += r.length;
    eof = r.eof || r.length === 0;
  }
  return off === out.length ? out : out.subarray(0, off);
}

export async function readText(path: string, maxBytes?: number): Promise<string> {
  return new TextDecoder().decode(await readFile(path, maxBytes));
}

/** 写 C2Refresh 数据目录下的文件（相对路径），其他地方会被拒。 */
export const writeData = (rel: string, text: string, append = false) =>
  call<{ path: string; length: number }>("fs.write", { path: rel, text, append });

/** 跑 git。写的是 macOS 的路径，Windows 上这个文件不存在，原生层会拿「git」按 PATH 和 Git 的默认安装目录去找（proc.rs 的 resolve）。 */
export const runGit = (
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number; maxOutput?: number } = {},
) => call<ProcResult>("proc.run", { exe: "/usr/bin/git", args, ...opts }, (opts.timeoutMs ?? 30_000) + 5_000);

/** 跑任意程序，不经过 shell。exe 可以是绝对路径，也可以只写名字（按 PATH 找，Windows 上会试 .exe / .cmd）。 */
export const runProc = (
  exe: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number; maxOutput?: number } = {},
) => call<ProcResult>("proc.run", { exe, args, ...opts }, (opts.timeoutMs ?? 30_000) + 5_000);

let nodeP: Promise<string> | null = null;
/** 本机 Node 的完整路径，找不到是空。先看常见安装位置，再按 PATH 问一次（nvm、volta、scoop 之类）。 */
export function findNode(): Promise<string> {
  nodeP ??= (async () => {
    for (const p of IS_WIN
      ? ["C:/Program Files/nodejs/node.exe"]
      : ["~/.local/node/bin/node", "/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]) {
      const st = await stat(p).catch(() => null);
      if (st?.exists) return st.realpath || st.path;
    }
    const r = await runProc("node", ["-p", "process.execPath"], { timeoutMs: 10_000 }).catch(() => null);
    return r?.code === 0 ? slash(r.stdout.trim()) : "";
  })().then((p) => {
    if (!p) nodeP = null;
    return p;
  }); // 没找到不缓存，装好后再点就行
  return nodeP;
}
/** 拼给内核注册 MCP 用的命令：路径里有空格（C:/Program Files/…）才加引号。 */
export const cmdPath = (p: string) => (/\s/.test(p) ? `"${p}"` : p);

export const pdfInfo = (path: string, opts: { from?: number; to?: number; text?: boolean } = {}) =>
  call<PdfInfo>("doc.pdf", { path, ...opts });
/** label：写在图片上方的一行字；maxSide：最长边，小页面也会放大到 scale 倍为止 */
export const renderPage = (path: string, page: number, scale = 1.5, opts: { maxSide?: number; label?: string } = {}) =>
  call<{ page: number; pageCount: number; width: number; height: number; png: string }>(
    "doc.render",
    { path, page, scale, ...opts },
    60_000,
  );
export const ocr = (path: string, page?: number) => call<OcrResult>("doc.ocr", { path, page }, 120_000);
export interface SnapshotResult {
  png: string;
  width: number;
  height: number;
  bytes: number;
}
export const snapshot = (
  opts: { rect?: { x: number; y: number; width: number; height: number }; maxWidth?: number; win?: number } = {},
) => call<SnapshotResult>("win.snapshot", opts, 15_000);

export interface PickFilesOptions {
  multiple?: boolean;
  title?: string;
  dirsOnly?: boolean;
}

export type PickFilesResult =
  { status: "picked"; paths: string[] } | { status: "cancelled" } | { status: "unavailable" };

/** 调原生选文件 / 选文件夹对话框。这个窗口没有原生通道时返回 unavailable（由调用方决定要不要退回网页的文件框），取消返回 cancelled。
 *  有通道就直接问，不先看握手：握手没成、或者这个操作不认识，都照 call 原样抛出来。 */
export async function pickFiles(opts: PickFilesOptions = {}, timeoutMs = 600_000): Promise<PickFilesResult> {
  if (!handler()) return { status: "unavailable" };
  const r = await call<{ paths?: string[]; cancelled?: boolean }>("dlg.open", { ...opts }, timeoutMs);
  if (r.cancelled || !r.paths?.length) return { status: "cancelled" };
  return { status: "picked", paths: r.paths };
}
