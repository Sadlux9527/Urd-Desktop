// 弹窗共用一层（决策/0075）：一个模块级的栈加一个钩子。
// - 栈顶才处理 Esc，全模块只挂一个 window keydown（冒泡阶段，层里自己消费 Esc 的控件先 preventDefault）。
// - 打开时进焦并记下原焦点和选区，关闭时没被目的地接管就还回去；div 弹窗圈住 Tab（原生 dialog 浏览器自己圈）。
// - 栈顶是确认框一类（takeover）时，打开别的界面的全局快捷键不生效。
import { useLayoutEffect, useRef, type RefObject } from "react";

/** 输入法正在选字：这时的 Esc、回车是给输入法的。WebKit 常在选字结束之后才报，只剩 keyCode 229 */
export const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

// 捕获阶段的监听跑在前面，这时有焦点的控件还来不及 preventDefault，所以另认一个标记
export function ownsEscape(e: KeyboardEvent): boolean {
  return e.defaultPrevented || (e.target instanceof Element && !!e.target.closest("[data-owns-escape]"));
}

type Saved = { el: HTMLElement; sel?: [number, number, "forward" | "backward" | "none"] };
interface Layer {
  el: HTMLElement | null;
  escape: () => (() => void) | undefined;
  takeover: boolean;
  back: Saved | null;
  skip: boolean;
}

const stack: Layer[] = [];
// 刚出栈的那层：同一拍里接着打开的新层从它那里接过原焦点
let justPopped: Layer | null = null;
let fallback: () => HTMLElement | null = () => null;
const pushListeners = new Set<() => void>();

/** App 注册：记下的焦点没了时给谁（当前窗格的主输入框） */
export function setFallbackFocus(get: () => HTMLElement | null) {
  fallback = get;
}
/** 有层入栈时调（弹层模块用它关掉背景的弹层） */
export function onLayerPush(fn: () => void) {
  pushListeners.add(fn);
  return () => {
    pushListeners.delete(fn);
  };
}
export const hasLayers = () => stack.length > 0;
/** 栈顶是确认框一类：打开别的界面的快捷键不该在它背后生效 */
export const takeoverOnTop = () => !!stack.at(-1)?.takeover;
/** 这个元素在不在栈顶那层里；栈空时都算在 */
export function inTopLayer(node: Node | null) {
  const top = stack.at(-1);
  return !top || (!!node && !!top.el?.contains(node));
}

const isText = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;

function snapshot(el: Element | null): Saved | null {
  if (!(el instanceof HTMLElement) || el === document.body) return null;
  if (isText(el) && el.selectionStart != null && el.selectionEnd != null)
    return { el, sel: [el.selectionStart, el.selectionEnd, el.selectionDirection ?? "none"] };
  return { el };
}
// autoFocus 在 layout effect 之前就把焦点挪进了弹窗：原焦点从这里找（失焦那一刻的选区还在）。
// 记下焦点去了哪：只有当前焦点正是从它那儿接过来的才算，先点空白再 autoFocus 时不认旧控件
let lastBlurred: { saved: Saved | null; to: EventTarget | null } | null = null;
if (typeof document !== "undefined")
  document.addEventListener(
    "focusout",
    (e) => (lastBlurred = { saved: snapshot(e.target as Element), to: e.relatedTarget }),
    true,
  );

function remember(el: HTMLElement | null): Saved | null {
  const active = document.activeElement;
  const handed = lastBlurred?.to === active ? lastBlurred.saved : null;
  const saved = el && active && el.contains(active) ? handed : snapshot(active);
  const from = justPopped;
  if (from && (!saved || from.el?.contains(saved.el))) return from.back;
  return saved && !el?.contains(saved.el) ? saved : null;
}

/** 看得见、点得到：收起的弹层（visibility: hidden、aria-hidden）里的按钮还在 DOM 里，但聚不上焦 */
const shown = (n: HTMLElement) =>
  n.isConnected &&
  n.getClientRects().length > 0 &&
  getComputedStyle(n).visibility !== "hidden" &&
  !n.closest('[aria-hidden="true"], [inert]');
const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex], [contenteditable="true"]';
// tabIndex < 0 的不算：分段控件未选中的项靠方向键切，Tab 只停一次
const focusables = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.tabIndex >= 0 && shown(n));

function enter(el: HTMLElement | null, initialFocus?: string) {
  if (!el || el.contains(document.activeElement)) return;
  const target = (initialFocus && el.querySelector<HTMLElement>(initialFocus)) || focusables(el)[0] || el;
  if (target === el && !el.hasAttribute("tabindex")) el.tabIndex = -1;
  target.focus({ preventScroll: true });
}

function restore(layer: Layer) {
  if (layer.skip) return;
  const active = document.activeElement;
  const back = layer.back;
  // 别处已经接管了焦点就不动；原生 dialog 关闭时浏览器自己还了焦点但没还选区，这种照样补上选区
  if (active && active !== document.body && !layer.el?.contains(active) && active !== back?.el) return;
  // 原来的元素没了、藏起来了（从菜单项打开的，菜单已经收起）或聚不上：交给主输入框
  if (back && shown(back.el)) {
    back.el.focus({ preventScroll: true });
    if (document.activeElement === back.el) {
      if (back.sel && isText(back.el)) back.el.setSelectionRange(...back.sel);
      return;
    }
  }
  fallback()?.focus({ preventScroll: true });
}

/** div 弹窗里自己一格格挪：WebKit 默认 Tab 跳过按钮，交给浏览器会从最后一个输入框直接跑出弹窗 */
function tabWithin(e: KeyboardEvent, el: HTMLElement) {
  if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || el instanceof HTMLDialogElement) return;
  const list = focusables(el);
  if (!list.length) return;
  const i = list.indexOf(document.activeElement as HTMLElement);
  const n = list.length;
  // 不在列表里（i = -1）时：Tab 去第一个，Shift+Tab 去最后一个
  const step = e.shiftKey ? n - 1 : 1;
  const next = (Math.max(i, e.shiftKey ? 0 : -1) + step) % n;
  e.preventDefault();
  list[next].focus();
}

function onKey(e: KeyboardEvent) {
  const top = stack.at(-1);
  if (!top) return;
  if (e.key === "Escape") {
    const escape = top.escape();
    if (!escape || composing(e) || ownsEscape(e)) return;
    e.preventDefault();
    escape();
  } else if (e.key === "Tab" && top.el) tabWithin(e, top.el);
}

export function useModalLayer(
  ref: RefObject<HTMLElement | null>,
  opts: {
    open: boolean;
    /** 不给：这层不处理 Esc（原生 dialog 走自己的 cancel） */
    onEscape?: () => void;
    /** 选择器；不给：第一个可聚焦控件；容器自身兜底（tabIndex=-1） */
    initialFocus?: string;
    /** 变了就重新进焦（DialogHost 的请求被新请求顶替时） */
    focusKey?: unknown;
    /** 确认框一类：最上层是它时，打开别的界面的全局快捷键不生效 */
    takeover?: boolean;
  },
): { skipRestore(): void } {
  const { open, initialFocus, focusKey, takeover = false } = opts;
  const escape = useRef(opts.onEscape);
  escape.current = opts.onEscape;
  const layer = useRef<Layer | null>(null);
  const firstKey = useRef(focusKey);
  const api = useRef({
    skipRestore() {
      if (layer.current) layer.current.skip = true;
    },
  }).current;

  // layout effect：WebKit 的 effect 会晚一拍，刚打开就按 Esc 会落空
  useLayoutEffect(() => {
    if (!open) return;
    const el = ref.current;
    pushListeners.forEach((fn) => fn());
    const me: Layer = { el, escape: () => escape.current, takeover, back: remember(el), skip: false };
    if (!stack.length) addEventListener("keydown", onKey);
    stack.push(me);
    layer.current = me;
    firstKey.current = focusKey;
    if (el instanceof HTMLDialogElement && !el.open) el.showModal();
    enter(el, initialFocus);
    return () => {
      stack.splice(stack.indexOf(me), 1);
      if (!stack.length) removeEventListener("keydown", onKey);
      layer.current = null;
      if (el instanceof HTMLDialogElement && el.open) el.close();
      justPopped = me;
      // 等这次提交做完再还：层的元素还在页面上时（DialogHost 播离场动画），React 提交末尾会把焦点挪回提交前那个控件
      queueMicrotask(() => {
        restore(me);
        if (justPopped === me) justPopped = null;
      });
    };
  }, [open]); // 依赖故意没列全：只跟开关走

  useLayoutEffect(() => {
    if (!open || focusKey === firstKey.current) return;
    firstKey.current = focusKey;
    const el = ref.current;
    const target = el && ((initialFocus && el.querySelector<HTMLElement>(initialFocus)) || focusables(el)[0]);
    target?.focus({ preventScroll: true });
  }, [focusKey]); // 依赖故意没列全

  return api;
}
