// 阶段 4.2 / 4.3 共用：预览 iframe 认证桥接、点选改代码、控制台日志环形缓冲、防遮挡截图与只读页面查询。
// 安全边界：
// - 宿主先向精确 origin 的预览 iframe 发送含随机 nonce 的 hello 握手；iframe 仅认 tauri://localhost 父窗口。
// - 双方所有 postMessage 均固定精确 origin（绝不用 "*"），每笔请求绑定 tabId + nonce + docId + 期望响应类型。
// - 文档重载/卸载时立即撤销旧 nonce/docId、清掉挂起请求和旧日志。
// - 截屏前后双重检测宿主遮挡（9 点采样）与布局偏移，目标元素离屏或交集为空则拒绝；没有桥接时带选择器的截图由 preview-bus 退回整页并附说明。
// - 点选卡片按「账号 + 项目 + 会话」分草稿隔离，绝不串会话。
import { useSyncExternalStore } from "react";
import * as native from "./native";
import { isSafeLocalUrl } from "./devflow";
import { relTo, trimSlash } from "./paths";
import { rawBlock, type SentAttachment } from "./attach/format";
import { setPreviewInfo, previewSnapshot } from "./preview";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ConsoleEntry {
  level: "error" | "warn";
  kind: "console" | "exception" | "rejection" | "resource" | "network";
  text: string;
  source: string;
  time: number;
}

export interface HoverInfo {
  url: string;
  title: string;
  tag: string;
  text: string;
  selector: string;
  rect: Rect;
  src: string;
  file: string;
  line: number;
  col: number;
  inspTag: string;
  shared: boolean;
}

export interface PickedElement {
  id: string;
  scope: string;
  url: string;
  title: string;
  tag: string;
  text: string;
  selector: string;
  src: string;
  file: string;
  line: number;
  col: number;
  inspTag: string;
  shared: boolean;
  hasBridge: boolean;
  note: string;
  withImage: boolean;
  png?: string;
  pngW?: number;
  pngH?: number;
}

const MAX_CONSOLE = 200;

interface TabLink {
  iframe: HTMLIFrameElement;
  origin: string;
  nonce: string;
  docId: string;
  ready: boolean;
  timers: number[];
}

interface PendingReq {
  tabId: string;
  nonce: string;
  docId: string;
  expectedType: string;
  resolve: (v: unknown) => void;
  timer: number;
}

const links = new Map<string, TabLink>();
const consoles = new Map<string, ConsoleEntry[]>();
const hoverSubs = new Map<string, (info: HoverInfo | null) => void>();
const pending = new Map<string, PendingReq>();
let reqSeq = 0;

function randomNonce(): string {
  const buf = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(buf);
  else for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function originOf(url: string): string {
  try {
    if (!isSafeLocalUrl(url)) return "";
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function nextReqId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${++reqSeq}`;
}

function cancelPendingFor(tabId: string) {
  for (const [id, p] of pending.entries()) {
    if (p.tabId !== tabId) continue;
    pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(null);
  }
}

function clearTimers(link: TabLink) {
  for (const t of link.timers) clearTimeout(t);
  link.timers = [];
}

function sendHello(tabId: string) {
  const link = links.get(tabId);
  if (!link || link.ready || !link.origin) return;
  try {
    link.iframe.contentWindow?.postMessage({ c2pv: "hello", nonce: link.nonce }, link.origin);
  } catch {
    /* iframe 可能还没加载完 */
  }
}

function scheduleHandshakes(tabId: string) {
  const link = links.get(tabId);
  if (!link) return;
  clearTimers(link);
  sendHello(tabId);
  for (const delay of [60, 200, 500, 1100, 2200]) {
    link.timers.push(window.setTimeout(() => sendHello(tabId), delay));
  }
}

function sanitizeRect(r: unknown): Rect | null {
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  const x = Number(o.x),
    y = Number(o.y),
    w = Number(o.width),
    h = Number(o.height);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) };
}

function sanitizeHoverInfo(raw: unknown): HoverInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const rect = sanitizeRect(o.rect);
  if (!rect) return null;
  const url = typeof o.url === "string" && isSafeLocalUrl(o.url) ? o.url.slice(0, 2048) : "";
  return {
    url,
    title: typeof o.title === "string" ? o.title.slice(0, 200) : "",
    tag: typeof o.tag === "string" ? o.tag.slice(0, 40) : "",
    text: typeof o.text === "string" ? o.text.slice(0, 200) : "",
    selector: typeof o.selector === "string" ? o.selector.slice(0, 300) : "",
    rect,
    src: typeof o.src === "string" ? o.src.slice(0, 400) : "",
    file: typeof o.file === "string" ? o.file.slice(0, 400) : "",
    line: Number.isFinite(Number(o.line)) ? Math.max(0, Math.floor(Number(o.line))) : 0,
    col: Number.isFinite(Number(o.col)) ? Math.max(0, Math.floor(Number(o.col))) : 0,
    inspTag: typeof o.inspTag === "string" ? o.inspTag.slice(0, 80) : "",
    shared: !!o.shared,
  };
}

let listening = false;
function ensureListener() {
  if (listening) return;
  listening = true;
  addEventListener("message", (e: MessageEvent) => {
    const d = e.data;
    if (!d || typeof d !== "object" || typeof d.c2pv !== "string") return;
    if (!e.origin || !isSafeLocalUrl(e.origin)) return;

    let hitId: string | null = null;
    let link: TabLink | null = null;
    for (const [id, l] of links.entries()) {
      if (l.iframe.contentWindow === e.source) {
        hitId = id;
        link = l;
        break;
      }
    }
    if (!hitId || !link) return;
    // 严格核对 origin 和随机 nonce，防跨源/伪造/旧文档消息
    if (e.origin !== link.origin || typeof d.nonce !== "string" || d.nonce !== link.nonce) return;

    const msgDoc = typeof d.docId === "string" ? d.docId.trim().slice(0, 64) : "";

    if (d.c2pv === "unload") {
      if (link.ready && link.docId && msgDoc === link.docId) {
        link.ready = false;
        link.docId = "";
        cancelPendingFor(hitId);
      }
      return;
    }

    if (d.c2pv === "ready") {
      // 必须建立非空文档身份 docId，拒绝缺 docId 的伪造 ready
      if (!msgDoc) return;
      if (link.docId && msgDoc !== link.docId) {
        consoles.delete(hitId);
        cancelPendingFor(hitId);
      }
      link.ready = true;
      link.docId = msgDoc;
      clearTimers(link);
      const url = typeof d.url === "string" && isSafeLocalUrl(d.url) ? d.url.slice(0, 2048) : undefined;
      const title = typeof d.title === "string" ? d.title.slice(0, 200) : undefined;
      setPreviewInfo(hitId, { url, title });
      return;
    }

    // 卸载后到下次 ready 之前一律拒绝所有普通消息与挂起响应，且严格要求非空 docId 相等
    if (!link.ready || !link.docId || !msgDoc || msgDoc !== link.docId) return;

    if (d.c2pv === "info") {
      const url = typeof d.url === "string" && isSafeLocalUrl(d.url) ? d.url.slice(0, 2048) : undefined;
      const title = typeof d.title === "string" ? d.title.slice(0, 200) : undefined;
      setPreviewInfo(hitId, { url, title });
      return;
    }

    if (d.c2pv === "console" && d.entry && typeof d.entry === "object") {
      const e0 = d.entry as Partial<ConsoleEntry>;
      let list = consoles.get(hitId);
      if (!list) consoles.set(hitId, (list = []));
      list.push({
        level: e0.level === "warn" ? "warn" : "error",
        kind:
          e0.kind === "exception" || e0.kind === "rejection" || e0.kind === "resource" || e0.kind === "network"
            ? e0.kind
            : "console",
        text: String(e0.text || "").slice(0, 2000),
        source: String(e0.source || "").slice(0, 300),
        time: typeof e0.time === "number" && Number.isFinite(e0.time) ? e0.time : Date.now(),
      });
      if (list.length > MAX_CONSOLE) list.splice(0, list.length - MAX_CONSOLE);
      return;
    }

    if (d.c2pv === "pick-hover-res") {
      hoverSubs.get(hitId)?.(sanitizeHoverInfo(d.info));
      return;
    }

    if (typeof d.reqId === "string" && pending.has(d.reqId)) {
      const p = pending.get(d.reqId)!;
      if (p.tabId !== hitId || p.nonce !== link.nonce || d.c2pv !== p.expectedType) return;
      if (p.docId && p.docId !== msgDoc) return;
      pending.delete(d.reqId);
      clearTimeout(p.timer);
      p.resolve(d);
    }
  });
}

export function registerPreviewFrame(tabId: string, el: HTMLIFrameElement | null, tabUrl?: string) {
  ensureListener();
  const prev = links.get(tabId);
  if (prev) {
    clearTimers(prev);
    cancelPendingFor(tabId);
  }
  if (!el) {
    links.delete(tabId);
    hoverSubs.delete(tabId);
    return;
  }
  const url = tabUrl || previewSnapshot().tabs.find((t) => t.id === tabId)?.src || "";
  const origin = originOf(url);
  const link: TabLink = { iframe: el, origin, nonce: randomNonce(), docId: "", ready: false, timers: [] };
  links.set(tabId, link);
  consoles.delete(tabId);
  scheduleHandshakes(tabId);
}

/** iframe 触发 load 时撤销旧文档身份并重新认证握手。 */
export function onPreviewFrameLoad(tabId: string, tabUrl?: string) {
  const link = links.get(tabId);
  if (!link) return;
  clearTimers(link);
  cancelPendingFor(tabId);
  const url = tabUrl || previewSnapshot().tabs.find((t) => t.id === tabId)?.src || "";
  const o = originOf(url);
  if (o) link.origin = o;
  link.nonce = randomNonce();
  link.docId = "";
  link.ready = false;
  consoles.delete(tabId);
  scheduleHandshakes(tabId);
}

/** 刷新标签时清掉旧的桥接标记、挂起请求和控制台日志。 */
export function resetPreviewBridge(tabId: string) {
  const link = links.get(tabId);
  if (link) {
    clearTimers(link);
    link.ready = false;
    link.docId = "";
    link.nonce = randomNonce();
  }
  cancelPendingFor(tabId);
  consoles.delete(tabId);
}

export function isBridgeReady(tabId: string): boolean {
  return !!links.get(tabId)?.ready;
}

export function getPreviewConsole(tabId: string): ConsoleEntry[] {
  return [...(consoles.get(tabId) ?? [])];
}

export function getPreviewFrame(tabId: string): HTMLIFrameElement | null {
  return links.get(tabId)?.iframe ?? null;
}

function askFrame<T>(
  tabId: string,
  msg: Record<string, unknown>,
  expectedType: string,
  timeoutMs = 800,
): Promise<T | null> {
  ensureListener();
  const link = links.get(tabId);
  const cw = link?.iframe.contentWindow;
  if (!link || !cw || !link.origin) return Promise.resolve(null);
  // 若还没完成握手，先补发一次 hello
  if (!link.ready) sendHello(tabId);
  const reqId = nextReqId(String(msg.c2pv || "q"));
  const nonce = link.nonce;
  const docId = link.docId;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pending.delete(reqId);
      resolve(null);
    }, timeoutMs);
    pending.set(reqId, { tabId, nonce, docId, expectedType, resolve: (v) => resolve(v as T), timer });
    try {
      cw.postMessage({ ...msg, reqId, nonce }, link.origin);
    } catch {
      pending.delete(reqId);
      clearTimeout(timer);
      resolve(null);
    }
  });
}

export async function pingPreviewTab(
  tabId: string,
  timeoutMs = 500,
): Promise<{ ok: boolean; hasInspector: boolean; url?: string; title?: string }> {
  const link = links.get(tabId);
  if (link && !link.ready) {
    sendHello(tabId);
    await new Promise((r) => setTimeout(r, 80));
  }
  const r = await askFrame<{ url?: string; title?: string; hasInspector?: boolean }>(
    tabId,
    { c2pv: "ping" },
    "pong",
    timeoutMs,
  );
  if (!r) return { ok: false, hasInspector: false };
  return {
    ok: true,
    hasInspector: !!r.hasInspector,
    url: typeof r.url === "string" && isSafeLocalUrl(r.url) ? r.url : undefined,
    title: typeof r.title === "string" ? r.title.slice(0, 200) : undefined,
  };
}

export async function queryPreviewText(
  tabId: string,
  maxChars = 12000,
): Promise<{
  ok: boolean;
  url: string;
  title: string;
  headings: { level: number; text: string }[];
  text: string;
  truncated: boolean;
} | null> {
  const cap = Math.min(Math.max(Number(maxChars) || 12000, 500), 40000);
  const r = await askFrame<{ url?: unknown; title?: unknown; headings?: unknown; text?: unknown; truncated?: unknown }>(
    tabId,
    { c2pv: "query-text", maxChars: cap },
    "query-text-res",
    2000,
  );
  if (!r) return null;
  const headings = Array.isArray(r.headings)
    ? r.headings.slice(0, 80).map((h: any) => ({
        level: Math.min(6, Math.max(1, Number(h?.level) || 1)),
        text: String(h?.text || "").slice(0, 200),
      }))
    : [];
  const rawText = typeof r.text === "string" ? r.text : "";
  const text = rawText.slice(0, cap);
  return {
    ok: true,
    url: typeof r.url === "string" && isSafeLocalUrl(r.url) ? r.url.slice(0, 2048) : "",
    title: typeof r.title === "string" ? r.title.slice(0, 200) : "",
    headings,
    text,
    truncated: !!r.truncated || rawText.length > cap,
  };
}

/** 查元素位置。scroll=true 时元素不在视口里就先滚过去再量。 */
export async function queryPreviewElementRect(
  tabId: string,
  selector: string,
  scroll = false,
): Promise<{ found: boolean; rect: Rect | null; scrolled?: boolean } | null> {
  const r = await askFrame<{ found?: unknown; rect?: unknown; scrolled?: unknown }>(
    tabId,
    { c2pv: "query-rect", selector: selector.slice(0, 400), scroll },
    "query-rect-res",
    1500,
  );
  if (!r) return null;
  return { found: !!r.found, rect: sanitizeRect(r.rect), scrolled: !!r.scrolled };
}

/** 预览页里的动作（点击 / 填写 / 执行 JS）。没有桥接脚本或超时返回 null。 */
export async function actPreview(
  tabId: string,
  act:
    | { c2pv: "act-click"; selector: string }
    | { c2pv: "act-fill"; selector: string; value: unknown; submit?: boolean }
    | { c2pv: "act-eval"; code: string; maxChars?: number },
  timeoutMs = 5000,
): Promise<Record<string, unknown> | null> {
  const link = links.get(tabId);
  if (link && !link.ready) {
    sendHello(tabId);
    await new Promise((r) => setTimeout(r, 80));
  }
  const r = await askFrame<Record<string, unknown>>(tabId, act as Record<string, unknown>, "act-res", timeoutMs);
  if (!r) return null;
  const { c2pv: _t, reqId: _r, nonce: _n, docId: _d, ...rest } = r;
  return rest;
}

/** 检测目标截屏区域是否被 C2 宿主界面遮挡：9 点采样。 */
function isOccludedByHost(iframe: HTMLIFrameElement, rect: Rect): boolean {
  if (typeof document.elementsFromPoint === "function") {
    const dx = Math.min(4, Math.max(1, Math.floor(rect.width / 4)));
    const dy = Math.min(4, Math.max(1, Math.floor(rect.height / 4)));
    const x0 = rect.x + dx,
      x1 = rect.x + rect.width - dx,
      xm = rect.x + rect.width / 2;
    const y0 = rect.y + dy,
      y1 = rect.y + rect.height - dy,
      ym = rect.y + rect.height / 2;
    const pts: [number, number][] = [
      [x0, y0],
      [xm, y0],
      [x1, y0],
      [x0, ym],
      [xm, ym],
      [x1, ym],
      [x0, y1],
      [xm, y1],
      [x1, y1],
    ];
    for (const [px, py] of pts) {
      const stack = document.elementsFromPoint(px, py);
      if (!stack.length || stack[0] !== iframe) return true;
    }
  }
  // 不再扫所有浮层的包围盒：界面上任何一个和预览区沞边的弹层都会让截图失败，误拒太多；9 点采样已覆盖弹窗、设置页、菜单这类大面积遮挡
  return false;
}

/** 截某个预览标签的图（整张或标签内局部区域）。严格校验遮挡、离屏交集和布局稳定性。 */
export async function snapshotPreviewTab(
  tabId: string,
  opts: { innerRect?: Rect; pad?: number; maxWidth?: number; win?: number } = {},
): Promise<{ png: string; width: number; height: number } | { error: string }> {
  if (!(await native.has("win.snapshot"))) return { error: "这个窗口不能截预览的图" };
  const el = links.get(tabId)?.iframe;
  if (!el || !el.isConnected) return { error: "这个预览标签没有挂在当前窗口里" };
  const fr = el.getBoundingClientRect();
  if (fr.width < 2 || fr.height < 2) return { error: "这个预览标签目前没有显示（可能切到了别的标签或收起了侧栏）" };

  let rect: Rect = {
    x: Math.round(fr.left),
    y: Math.round(fr.top),
    width: Math.round(fr.width),
    height: Math.round(fr.height),
  };
  if (opts.innerRect) {
    const ir = opts.innerRect;
    if (ir.width <= 0 || ir.height <= 0) return { error: "目标元素尺寸为 0，无法截取" };
    // 元素自身与 iframe 可视区没有交集时报错（调用方已经先让页面滚到元素，还不在只可能是被页面自己裁掉了）
    const rawX1 = Math.max(fr.left, fr.left + ir.x);
    const rawY1 = Math.max(fr.top, fr.top + ir.y);
    const rawX2 = Math.min(fr.right, fr.left + ir.x + ir.width);
    const rawY2 = Math.min(fr.bottom, fr.top + ir.y + ir.height);
    if (rawX2 - rawX1 < 2 || rawY2 - rawY1 < 2) {
      return {
        error: "滚动之后目标元素仍不在预览可视区域内（可能被页面自己的滚动容器裁掉），可以不带 selector 截整页",
      };
    }
    const pad = opts.pad ?? 12;
    const x1 = Math.max(fr.left, fr.left + ir.x - pad);
    const y1 = Math.max(fr.top, fr.top + ir.y - pad);
    const x2 = Math.min(fr.right, fr.left + ir.x + ir.width + pad);
    const y2 = Math.min(fr.bottom, fr.top + ir.y + ir.height + pad);
    if (x2 - x1 < 4 || y2 - y1 < 4) return { error: "目标元素截屏区域过小" };
    rect = { x: Math.round(x1), y: Math.round(y1), width: Math.round(x2 - x1), height: Math.round(y2 - y1) };
  }

  // 视口越界检查（防宿主窗口缩小后 iframe 一部分在视口外）
  const vw = window.innerWidth,
    vh = window.innerHeight;
  if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > vw + 1 || rect.y + rect.height > vh + 1) {
    const cx1 = Math.max(0, rect.x),
      cy1 = Math.max(0, rect.y);
    const cx2 = Math.min(vw, rect.x + rect.width),
      cy2 = Math.min(vh, rect.y + rect.height);
    if (cx2 - cx1 < 4 || cy2 - cy1 < 4) return { error: "预览区域超出窗口可视范围，无法截图" };
    rect = { x: Math.round(cx1), y: Math.round(cy1), width: Math.round(cx2 - cx1), height: Math.round(cy2 - cy1) };
  }

  if (isOccludedByHost(el, rect)) {
    return { error: "预览区域当前被 C2 弹窗、设置页或菜单遮挡，为避免泄露宿主界面已拒绝截图" };
  }

  try {
    const r = await native.snapshot({ rect, maxWidth: opts.maxWidth ?? 1600, ...(opts.win ? { win: opts.win } : {}) });
    const frAfter = el.getBoundingClientRect();
    if (
      !el.isConnected ||
      Math.abs(frAfter.left - fr.left) > 2 ||
      Math.abs(frAfter.top - fr.top) > 2 ||
      Math.abs(frAfter.width - fr.width) > 2 ||
      Math.abs(frAfter.height - fr.height) > 2
    ) {
      return { error: "截屏期间预览布局发生变化，已丢弃本次截图，请重试" };
    }
    if (isOccludedByHost(el, rect)) {
      return { error: "截屏期间预览区域被 C2 弹窗或遮罩覆盖，已丢弃本次截图" };
    }
    return { png: r.png, width: r.width, height: r.height };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

// ---- 点选悬停与点击 ----

export function setPickHoverListener(tabId: string, fn: ((info: HoverInfo | null) => void) | null) {
  ensureListener();
  if (fn) hoverSubs.set(tabId, fn);
  else hoverSubs.delete(tabId);
}

export function sendPickHover(tabId: string, x: number, y: number) {
  const link = links.get(tabId);
  if (!link || !link.origin) return;
  if (!link.ready) sendHello(tabId);
  try {
    link.iframe.contentWindow?.postMessage(
      { c2pv: "pick-hover", nonce: link.nonce, x: Math.round(x), y: Math.round(y) },
      link.origin,
    );
  } catch {
    /* */
  }
}

export function sendPickClear(tabId: string) {
  const link = links.get(tabId);
  if (!link || !link.origin) return;
  try {
    link.iframe.contentWindow?.postMessage({ c2pv: "pick-clear", nonce: link.nonce }, link.origin);
  } catch {
    /* */
  }
}

/** 按「账号 + 项目 + 会话」划分草稿作用域，避免点选卡片串会话。 */
export function pickScopeKey(
  account: string | null | undefined,
  folder: string | null | undefined,
  session: string | null | undefined,
): string {
  return `${account || ""}|${folder || ""}|${session || "__new__"}`;
}

/**
 * 在预览标签的 (x, y)（相对 iframe 左上角的 CSS 像素）点选一个元素：
 * - 接了 Vite 包装配置的页面：拿到 data-insp-path、元素文字、位置、是否共用组件，并按元素位置截局部图。
 * - 没接插件的页面（非 Vite 项目）：降级为围绕点击处的局部截图 + 页面地址，不给行号。
 */
export async function pickAt(tabId: string, x: number, y: number, scope = ""): Promise<PickedElement | null> {
  const tab = previewSnapshot().tabs.find((t) => t.id === tabId);
  if (!tab) return null;
  const res = await askFrame<{ info?: unknown }>(
    tabId,
    { c2pv: "pick-at", x: Math.round(x), y: Math.round(y) },
    "pick-res",
    700,
  );
  const info = res ? sanitizeHoverInfo(res.info) : null;
  const hasBridge = !!res;

  let innerRect: Rect;
  if (info && info.rect.width > 0 && info.rect.height > 0) {
    innerRect = info.rect;
  } else {
    innerRect = { x: Math.max(0, Math.round(x) - 130), y: Math.max(0, Math.round(y) - 80), width: 260, height: 160 };
  }
  const snap = await snapshotPreviewTab(tabId, { innerRect, pad: info ? 14 : 0, maxWidth: 1200 });
  const png = "png" in snap ? snap.png : undefined;

  const normDir = trimSlash(tab.folder || "");
  const relFile = (f: string) => {
    if (!f || !normDir) return f;
    return relTo(normDir, f) ?? relTo(`/private${normDir}`, f) ?? f;
  };
  const dispFile = relFile(info?.file || "");
  const dispSrc =
    dispFile && info?.line
      ? info.col
        ? `${dispFile}:${info.line}:${info.col}`
        : `${dispFile}:${info.line}`
      : info?.src || "";

  return {
    id: `pk${Date.now().toString(36)}${++reqSeq}`,
    scope,
    url: info?.url || tab.url,
    title: info?.title || tab.title,
    tag: info?.tag || "",
    text: info?.text || "",
    selector: info?.selector || "",
    src: dispSrc,
    file: info?.file || "",
    line: info?.line || 0,
    col: info?.col || 0,
    inspTag: info?.inspTag || "",
    shared: !!info?.shared,
    hasBridge,
    note: "",
    withImage: !!png,
    png,
    pngW: "png" in snap ? snap.width : undefined,
    pngH: "png" in snap ? snap.height : undefined,
  };
}

// ---- 输入框里的点选附件卡片（按 scope 分草稿存储，绝不串会话） ----

const EMPTY: PickedElement[] = [];
let byScope: Record<string, PickedElement[]> = {};
const cardSubs = new Set<() => void>();
function emitCards() {
  byScope = { ...byScope };
  cardSubs.forEach((f) => f());
}

export const pickedCardsSnapshot = (scope = "") => byScope[scope] ?? EMPTY;
export function usePickedCards(scope: string): PickedElement[] {
  return useSyncExternalStore(
    (f) => {
      cardSubs.add(f);
      return () => {
        cardSubs.delete(f);
      };
    },
    () => byScope[scope] ?? EMPTY,
  );
}
export function addPickedCard(p: PickedElement, scope = p.scope) {
  const list = byScope[scope] ?? EMPTY;
  byScope[scope] = [...list, { ...p, scope }];
  emitCards();
}
export function updatePickedCard(id: string, patch: Partial<PickedElement>, scope?: string) {
  const keys = scope !== undefined ? [scope] : Object.keys(byScope);
  let changed = false;
  for (const k of keys) {
    const list = byScope[k];
    if (!list?.some((c) => c.id === id)) continue;
    byScope[k] = list.map((c) => (c.id === id ? { ...c, ...patch } : c));
    changed = true;
  }
  if (changed) emitCards();
}
export function removePickedCard(id: string, scope?: string) {
  const keys = scope !== undefined ? [scope] : Object.keys(byScope);
  let changed = false;
  for (const k of keys) {
    const list = byScope[k];
    if (!list?.some((c) => c.id === id)) continue;
    const next = list.filter((c) => c.id !== id);
    if (next.length) byScope[k] = next;
    else delete byScope[k];
    changed = true;
  }
  if (changed) emitCards();
}
export function clearPickedCards(scope?: string) {
  if (scope !== undefined) {
    if (!byScope[scope]?.length) return;
    delete byScope[scope];
    emitCards();
    return;
  }
  if (!Object.keys(byScope).length) return;
  byScope = {};
  emitCards();
}

/** 把一张点选卡片格式化成 <c2-attachment type="pick"> 块，随消息发送。 */
export function buildPickBlock(p: PickedElement): SentAttachment {
  const lines: string[] = [];
  if (p.src) {
    lines.push(`源码位置：${p.src}${p.shared ? "（这是使用处，组件定义在别处）" : ""}`);
  } else {
    lines.push("源码位置：未接入 Vite 点选插件，仅提供页面地址与截图（无行号）");
  }
  lines.push(`页面地址：${p.url}`);
  if (p.tag) lines.push(`元素：<${p.tag}>${p.selector ? `（${p.selector}）` : ""}`);
  if (p.text) lines.push(`元素文字：${p.text}`);
  if (p.note.trim()) lines.push(`修改说明：${p.note.trim()}`);
  if (p.withImage && p.png) lines.push("［已附局部截图］");

  const name = p.src || (p.text ? p.text.slice(0, 28) : p.url.replace(/^https?:\/\//, "").slice(0, 32));
  const range = p.src ? (p.shared ? "使用处（共用组件）" : "页面元素") : "仅截图与地址";
  return rawBlock({ name, type: "pick", path: p.file || undefined, range }, lines.join("\n"));
}
