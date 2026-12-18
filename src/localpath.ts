// 回复里的本机路径：识别（markdown.ts 用）、点击后怎么打开、本机图片怎么显示（Chat 用）。
// 规则见 docs/计划-C2桌面能力实施.md「阶段 0.5」。
// 识别出来的路径渲染成 <a class="local-link" data-path data-line>，不放 href，DOMPurify 和「链接在浏览器里开」都不碰它；
// 本机图片渲染成 <span class="local-img" data-path> 占位，渲染完由 hydrateLocalImages 用 fs.read 读字节填 blob URL。
import * as native from "./native";
import { IMAGE_MIME } from "./attach/image";
import { IMAGE_EXTS, viewKind } from "./file-kind";
import { esc } from "./highlight";
import { FILE_MANAGER, IS_WIN, baseName, extOf, isAbs, relTo, trimSlash } from "./paths";
import type { C2State } from "./store/types";

export interface LocalRef {
  path: string;
  line?: number;
  col?: number;
}

const attr = (s: string) => esc(s).replace(/"/g, "&quot;");

// 绝对路径只认这些开头（行内代码、裸路径里）；/api/xx 这种接口地址不算
const ABS_ROOTS = IS_WIN
  ? /^(~[\\/]|[A-Za-z]:[\\/])/
  : /^(~\/|\/(Users|tmp|private|Applications|Volumes|Library|System|opt|usr|etc|var)\/)/;
// Markdown 链接里 / 开头的：macOS 上，或项目在云端容器里（Windows 客户端开的云端对话）才认这些开头
const POSIX_ROOTS = /^\/(Users|tmp|private|Applications|Volumes|Library|System|opt|usr|etc|var)\//;
// 裸路径更保守：只认 /Users/、~/、/tmp/（Windows 上认盘符和 ~）
const BARE_START = IS_WIN ? /(^|[^\w/\\.~\-])([A-Za-z]:[\\/]|~[\\/])/ : /(^|[^\w/.~\-])(\/Users\/|~\/|\/tmp\/)/;
// 到空白、引号、括号、尖括号、反引号或中文标点为止
const BARE_BODY = IS_WIN
  ? /^(?:[A-Za-z]:[\\/]|~[\\/])[^\s"'`<>|*?()[\]{}，。；：！？、）（【】「」『』《》“”‘’]+/
  : /^(?:\/Users\/|~\/|\/tmp\/)[^\s"'`<>()[\]{}，。；：！？、）（【】「」『』《》“”‘’]+/;
// 行内代码里的相对路径：带常见扩展名
const FILE_EXTS = new Set(
  (
    "ts tsx js jsx mjs cjs json jsonc md mdx txt css scss less html htm vue svelte py rb go rs java kt swift m mm h hpp c cc cpp cs php sh zsh bash " +
    "yml yaml toml ini conf cfg env xml plist sql graphql proto lock gradle mk cmake dockerfile " +
    "png jpg jpeg gif webp svg avif heic bmp ico tif tiff pdf doc docx xls xlsx ppt pptx key pages numbers csv tsv rtf epub " +
    "mp3 mp4 mov wav m4a zip gz tar dmg pkg app command bat cmd ps1 exe msi"
  ).split(" "),
);
// 没有斜杠的单个文件名，排除容易和代码撞的扩展名（console.log、obj.map…）
const AMBIGUOUS_BARE = new Set(["m", "h", "c", "app", "key", "env", "lock", "command", "pages", "numbers", "cmd"]);

/** C:\ 或 C:/ 开头（只在 Windows 上认） */
const isDrive = (p: string) => IS_WIN && /^[A-Za-z]:[\\/]/.test(p);
/** 写全了的路径，不用按项目文件夹补 */
const isFull = (p: string) => isAbs(p) || p.startsWith("~/") || (IS_WIN && p.startsWith("~\\"));

/** 拆出末尾的 :行、:行:列 或 #L行 */
function splitLine(s: string): LocalRef {
  let m = /^(.*?)#L(\d+)(?:C(\d+))?$/.exec(s);
  if (!m) m = /^(.*?):(\d+)(?::(\d+))?$/.exec(s);
  if (m && m[1]) return { path: m[1], line: +m[2], col: m[3] ? +m[3] : undefined };
  return { path: s };
}

/** 去掉尾部的句读（裸路径「见 /tmp/a.txt。」「/tmp/a.txt, 」） */
const trimTail = (s: string) => s.replace(/[.,;:!?]+$/, "");

/** Markdown 链接的目标：/、~/、file:// 开头算本机（Windows 上还有 C:\ 和 C:/） */
export function parseLinkTarget(href: string): LocalRef | null {
  let s = (href || "").trim();
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.host && u.host !== "localhost") return null;
      s = decodeURIComponent(u.pathname) + (u.hash || "");
    } catch {
      return null;
    }
    if (isDrive(s.slice(1))) s = s.slice(1); // file:///C:/x 的 pathname 是 /C:/x
  } else if (s.startsWith("/") || s.startsWith("~/") || isDrive(s) || (IS_WIN && s.startsWith("~\\"))) {
    if (s.startsWith("//")) return null; // //host/x 是协议相对网址
    try {
      s = decodeURIComponent(s);
    } catch {
      /* 原样用 */
    }
    // / 开头的只认常见的开头（/Users/、/tmp/…）和项目文件夹里的（云端容器里是 /home/claude/…）；
    // [API](/api/v1)、[手册](/docs/guide.pdf) 这种网页的根相对链接照旧是网页链接。
    // Windows 上的本机项目里 / 开头的不是本机路径；项目文件夹是 / 开头的（云端）才按上面认
    const root = projectRoot(),
      posix = root.startsWith("/");
    if (s.startsWith("/") && !((posix || !IS_WIN) && POSIX_ROOTS.test(s)) && !(posix && s.startsWith(root + "/")))
      return null;
  } else {
    // 项目里的相对路径（[说明.md](docs/说明.md)，照官方 0.1.58 的 fileLink）：要带认识的扩展名。
    // 链接是明写的，不像行内代码那样只认 ASCII；网址、mailto:（有协议）、#锚点、带查询串的不算
    try {
      s = decodeURIComponent(s);
    } catch {
      /* 原样用 */
    }
    const r = splitLine(s),
      p = r.path.replace(/^\.[\\/]/, "");
    if (!p || /^[a-z][\w+.-]*:/i.test(p) || /[\s#?]/.test(p) || /^\.\.[\\/]/.test(p) || /[\\/]$/.test(p)) return null;
    const ext = extOf(p);
    return ext && FILE_EXTS.has(ext) ? { ...r, path: p } : null;
  }
  const r = splitLine(s);
  return r.path ? r : null;
}

/** 行内代码的内容像不像路径 */
export function parseCodePath(text: string): LocalRef | null {
  const s = text.trim();
  if (!s || s.length > 1024 || /[\n\t]/.test(s) || /^[a-z][\w+.-]*:\/\//i.test(s)) return null;
  const r = splitLine(s);
  if (ABS_ROOTS.test(r.path)) return /\s{2}/.test(r.path) ? null : r;
  // 相对路径：不许空格，不以 / 结尾，扩展名要认识；./ 开头也行
  const p = (IS_WIN ? r.path.replace(/\\/g, "/") : r.path).replace(/^\.\//, "");
  if (/\s/.test(p) || p.endsWith("/") || p.startsWith("../") || p.startsWith("-")) return null;
  if (!/^[\w@.+-][\w@.+\-/]*$/.test(p)) return null;
  const ext = extOf(p);
  if (!ext || !FILE_EXTS.has(ext)) return null;
  if (!p.includes("/") && AMBIGUOUS_BARE.has(ext)) return null;
  return { ...r, path: p };
}

/** 本机图片地址：绝对路径、~/、file://，或相对路径（按项目文件夹算） */
export function parseImageSrc(src: string): string | null {
  const s = (src || "").trim();
  if (!s || /^(https?|data|blob):/i.test(s) || s.startsWith("//")) return null;
  const r = parseLinkTarget(s);
  if (r) return r.path;
  if (/^[a-z][\w+.-]*:/i.test(s)) return null;
  try {
    return decodeURIComponent(s.replace(/^\.\//, ""));
  } catch {
    return s;
  }
}

export function linkHtml(ref: LocalRef, inner: string): string {
  const full = ref.path + (ref.line ? `:${ref.line}${ref.col ? `:${ref.col}` : ""}` : "");
  return (
    `<a class="local-link" role="link" tabindex="0" data-path="${attr(ref.path)}"` +
    (ref.line ? ` data-line="${ref.line}"` : "") +
    ` title="${attr(full)}">${inner}</a>`
  );
}

export function imageHtml(path: string, alt: string): string {
  return `<span class="local-img" data-path="${attr(path)}" data-alt="${attr(alt)}"><span class="local-img-ph">${esc(alt || baseName(path))}</span></span>`;
}

/** marked 行内扩展：正文里裸写的 /Users/…、~/…、/tmp/… */
export const barePathExtension = {
  name: "localpath",
  level: "inline" as const,
  start(src: string) {
    const m = BARE_START.exec(src);
    return m ? m.index + m[1].length : undefined;
  },
  tokenizer(src: string, tokens?: { raw?: string }[]) {
    const m = BARE_BODY.exec(src);
    if (!m) return undefined;
    // 前一个字符是字母数字或 / . ~ -，说明路径是别的词的一部分（a/Users/x、http://h/tmp/x）
    const prev = tokens?.length ? (tokens[tokens.length - 1].raw || "").slice(-1) : "";
    if (prev && /[\w/\\.~\-]/.test(prev)) return undefined;
    const raw = trimTail(m[0]);
    if (raw.length < 4) return undefined;
    return { type: "localpath", raw, text: raw };
  },
  renderer(token: { text?: string }) {
    const text = token.text || "";
    return linkHtml(splitLine(text), esc(text));
  },
};

// ---------------------------------------------------------------------------
// 打开
// ---------------------------------------------------------------------------

// 独立成品也用 Markdown，但不能因此加载会启动连接的聊天 store。
let chat: (() => C2State) | undefined;
let root = () => "";
export function bindLocalPaths(get: () => C2State, folder: () => string) {
  chat = get;
  root = folder;
}
const projectRoot = () => trimSlash(root());
/** Markdown 链接按哪个项目文件夹认（md 的缓存要分开存） */
export const linkRoot = projectRoot;
const note = (text: string, tone?: "err" | "warn") => chat?.().localNote(text, tone);
const copy = (s: string) => navigator.clipboard.writeText(s).catch(() => {});

/** 相对路径按项目文件夹补全；~/ 和绝对路径原样交给原生层展开 */
export function absPath(p: string): string {
  if (isFull(p)) return p;
  const root = projectRoot();
  return root ? `${root}/${p.replace(/^\.\//, "")}` : p;
}

/** 绝对路径在当前项目里时，返回相对项目的路径 */
function inProject(p: string): string | null {
  const root = projectRoot();
  if (!root) return null;
  if (!isFull(p)) return p.replace(/^\.\//, "");
  return relTo(root, p) || null;
}

/**
 * 点了本机链接。项目里的文件，右侧文件页能看的在那里打开；
 * 其他的用默认程序打开（1.1.3 起应用、脚本、安装包也直接打开）；只有设备文件、套接字这类非普通文件在文件管理器里选中。
 */
export async function openLocal(ref: LocalRef): Promise<void> {
  const rel = inProject(ref.path);
  if (rel && viewKind(ref.path) !== "none" && !/[\\/]$/.test(ref.path)) {
    // 相对路径不确认存在：openPanelFile 会用 find_file 在项目里找
    if (!isFull(ref.path)) {
      await chat?.().openPanelFile(rel, ref.line ?? null);
      return;
    }
    const st = (await native.available()) ? await native.stat(ref.path).catch(() => null) : null;
    if (!st || st.type === "file") {
      await chat?.().openPanelFile(rel, ref.line ?? null);
      return;
    }
  }
  await openDefault(ref.path);
}

/** 用系统默认的程序打开 */
export async function openDefault(p: string): Promise<void> {
  const path = absPath(p);
  if (!(await native.has("ws.open"))) {
    copy(path);
    note(`这个文件在项目外，打开它需要给 C2 重新打补丁（原生通道不可用）。路径已复制：${path}`, "warn");
    return;
  }
  try {
    const c = await native.call<{ action: "open" | "reveal"; reason?: string; path: string }>("ws.classify", { path });
    if (c.action === "open") await native.call("ws.open", { path: c.path });
    else {
      await native.call("ws.reveal", { path: c.path });
      note(`${c.reason || "这类文件不直接运行"}，已在 ${FILE_MANAGER} 里选中：${baseName(c.path)}`);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("不存在")) {
      copy(path);
      note(`文件不存在：${path}（路径已复制）`, "warn");
    } else note(`打开失败：${msg}`, "err");
  }
}

export async function revealLocal(p: string): Promise<void> {
  const path = absPath(p);
  if (!(await native.has("ws.reveal"))) {
    copy(path);
    note(`在 ${FILE_MANAGER} 中显示需要原生通道（给 C2 重新打补丁）。路径已复制：${path}`, "warn");
    return;
  }
  try {
    await native.call("ws.reveal", { path });
  } catch (e) {
    note(`在 ${FILE_MANAGER} 中显示失败：${e instanceof Error ? e.message : String(e)}`, "err");
  }
}

export function copyLocalPath(p: string) {
  copy(absPath(p));
}

// ---------------------------------------------------------------------------
// 本机图片
// ---------------------------------------------------------------------------

type ImgState =
  | { kind: "img"; url: string; mtimeMs: number; size: number; checkedAt: number }
  | { kind: "card"; reason: "missing" | "big" | "type" | "native" | "error"; size?: number; checkedAt: number };

const READ_CAP = 8 * 1024 * 1024;
const RECHECK_MS = 5000;
const imgCache = new Map<string, ImgState>(); // 键：补全后的路径；Map 的顺序当 LRU 用
const pending = new Map<string, Promise<ImgState>>();
const MAX_URLS = 48;

function remember(key: string, st: ImgState) {
  const old = imgCache.get(key);
  if (old?.kind === "img" && (st.kind !== "img" || st.url !== old.url)) URL.revokeObjectURL(old.url);
  imgCache.delete(key);
  imgCache.set(key, st);
  let n = 0;
  for (const [k, v] of imgCache) if (v.kind === "img") n++;
  for (const [k, v] of imgCache) {
    if (n <= MAX_URLS) break;
    if (v.kind === "img") {
      URL.revokeObjectURL(v.url);
      imgCache.delete(k);
      n--;
    }
  }
}

async function loadImage(key: string): Promise<ImgState> {
  const now = Date.now();
  const old = imgCache.get(key);
  if (!(await native.has("fs.read"))) return { kind: "card", reason: "native", checkedAt: now };
  const st = await native.stat(key).catch(() => null);
  if (!st || !st.exists || st.type !== "file")
    return { kind: "card", reason: st && st.exists ? "type" : "missing", checkedAt: now };
  if (old?.kind === "img" && old.mtimeMs === st.mtimeMs && old.size === st.size) return { ...old, checkedAt: now };
  if ((st.size ?? 0) > READ_CAP) return { kind: "card", reason: "big", size: st.size, checkedAt: now };
  const ext = extOf(key);
  if (!IMAGE_EXTS.has(ext)) return { kind: "card", reason: "type", size: st.size, checkedAt: now };
  const bytes = await native.readFile(key, READ_CAP);
  const url = URL.createObjectURL(
    new Blob([bytes as BlobPart], { type: IMAGE_MIME[ext] || "application/octet-stream" }),
  );
  return { kind: "img", url, mtimeMs: st.mtimeMs ?? 0, size: st.size ?? bytes.length, checkedAt: now };
}

function ensure(key: string): Promise<ImgState> {
  let p = pending.get(key);
  if (!p) {
    p = loadImage(key)
      .catch((): ImgState => ({ kind: "card", reason: "error", checkedAt: Date.now() }))
      .then((st) => {
        remember(key, st);
        pending.delete(key);
        return st;
      });
    pending.set(key, p);
  }
  return p;
}

const fmtSize = (n?: number) =>
  n === undefined
    ? ""
    : n >= 1 << 20
      ? `${(n / (1 << 20)).toFixed(1)} MB`
      : n >= 1024
        ? `${Math.round(n / 1024)} KB`
        : `${n} B`;
const CARD_TEXT: Record<Extract<ImgState, { kind: "card" }>["reason"], string> = {
  missing: "文件不存在",
  big: "图片超过 8 MB，不在回复里显示",
  type: "不是能显示的图片",
  native: "显示本机图片需要给 C2 重新打补丁",
  error: "读取失败",
};

function paint(el: HTMLElement, st: ImgState) {
  const path = el.dataset.path || "";
  const alt = el.dataset.alt || "";
  const sig = st.kind === "img" ? `img:${st.url}` : `card:${st.reason}`;
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  el.dataset.state = st.kind;
  el.replaceChildren();
  if (st.kind === "img") {
    const img = document.createElement("img");
    img.src = st.url;
    img.alt = alt || baseName(path);
    img.title = absPath(path);
    img.className = "local-img-el";
    img.decoding = "async";
    img.addEventListener(
      "error",
      () => paint(el, { kind: "card", reason: "type", size: st.size, checkedAt: Date.now() }),
      { once: true },
    );
    el.append(img);
    return;
  }
  // 文件卡片：文件名、大小或原因、打开按钮（本身也是 local-link，点击走同一套分派）
  const card = document.createElement("span");
  card.className = "local-card";
  const name = document.createElement("span");
  name.className = "local-card-name";
  name.textContent = baseName(path);
  const meta = document.createElement("span");
  meta.className = "local-card-meta";
  meta.textContent = [CARD_TEXT[st.reason], fmtSize(st.size)].filter(Boolean).join(" · ");
  const pathEl = document.createElement("span");
  pathEl.className = "local-card-path";
  pathEl.textContent = path;
  card.append(name, meta, pathEl);
  if (st.reason === "big" || st.reason === "type") {
    const open = document.createElement("a");
    open.className = "local-link local-card-open";
    open.dataset.path = path;
    open.tabIndex = 0;
    open.setAttribute("role", "link");
    open.textContent = "打开";
    card.append(open);
  }
  el.append(card);
}

/** 填过的占位块。内容没变的旧行不会再被填一次，靠这里跟上磁盘：图后来才写出来、被覆盖、被删，或项目文件夹后到 */
const placed = new Set<HTMLElement>();

function fill(el: HTMLElement) {
  const key = absPath(el.dataset.path || "");
  const hit = imgCache.get(key);
  if (hit) paint(el, hit);
  if (hit && Date.now() - hit.checkedAt < RECHECK_MS) return;
  ensure(key).then((st) => {
    if (el.isConnected) paint(el, st);
  });
}

/** 给容器里的本机图片占位块填内容。innerHTML 每次重写后调用；已缓存的同步填，没缓存的读完再填。 */
export function hydrateLocalImages(root: HTMLElement | null) {
  if (!root) return;
  for (const el of root.querySelectorAll<HTMLElement>(".local-img")) {
    placed.add(el);
    fill(el);
  }
}

/** 对话来了新内容时调：把还挂着的占位块按复查间隔再对一遍磁盘。只走填过的这些，不扫整列 */
export function recheckLocalImages() {
  for (const el of placed) {
    if (el.isConnected) fill(el);
    else placed.delete(el);
  }
}
