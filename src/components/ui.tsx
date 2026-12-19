// 共用控件：弹层、分段控件、开关、提示气泡、对话框。
// 尺寸和动效照 DSH 的 shared/（popover、segment-control、sliding-pill、pointer-hint、modal-host、motion）和
// settings 里的开关；样式在 styles.css「共用控件」一节，数值都读 tokens.css。
import { CheckIcon } from "./icons";
import { composing, inTopLayer, onLayerPush, ownsEscape, useModalLayer } from "../modal-layer";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

// ---------- 弹层 ----------
// 同时只开一个：打开时关掉别的（DSH registerPopover / closeOtherPopovers）
const openPopovers = new Map<string, () => void>();
const popoverListeners = new Set<() => void>();
const notifyPopovers = () => {
  popoverListeners.forEach((fn) => fn());
};
export function closeAllPopovers(except?: string) {
  for (const [k, close] of openPopovers) if (k !== except) close();
}
// 弹窗入栈时关掉背景的弹层，不然 Esc 先被它吃掉
onLayerPush(() => closeAllPopovers());
export { composing, ownsEscape };
/** 当前是否有任何打开的弹层（供侧栏悬停预览判断是否暂缓收起） */
export function hasOpenPopovers(): boolean {
  return openPopovers.size > 0;
}
/** 订阅弹层开关变化（供 Hover Peek 在弹层关闭后立即重新判定是否收起） */
export function subscribePopovers(fn: () => void): () => void {
  popoverListeners.add(fn);
  return () => {
    popoverListeners.delete(fn);
  };
}

// 最近一次输入是不是在按钮这类控件上按的键：是就算键盘打开，菜单把焦点放进第一项。
// 不看「焦点在不在触发按钮上」（Chromium 点按钮会聚焦，WebKit 不会），也不靠 :focus-visible（Safari 15.0～15.3 不认）。
// 在输入框里打字不算：打完字程序自己打开的菜单（交接摘要好了弹「用哪个助手」）不能把焦点从输入框抢走
let byKeyboard = false;
const typingIn = (t: EventTarget | null) =>
  t instanceof HTMLTextAreaElement ||
  (t instanceof HTMLInputElement && !/^(button|checkbox|radio|submit|reset|range|color|file)$/.test(t.type)) ||
  (t instanceof HTMLElement && t.isContentEditable);
if (typeof window !== "undefined") {
  // 挂 window 捕获：比各个 Popover 自己在 window 上拦 Esc 的监听先到
  addEventListener("keydown", (e) => (byKeyboard = !typingIn(e.target)), true);
  addEventListener("pointerdown", () => (byKeyboard = false), true);
  // VoiceOver（VO+空格）直接派发 detail 为 0 的 click，不经过 keydown
  addEventListener(
    "click",
    (e) => {
      if (e.detail === 0 && e.target instanceof Element && e.target.closest('button, [role="button"]'))
        byKeyboard = true;
    },
    true,
  );
}
/** 菜单里先给焦点的：有搜索框先给搜索框（工作区菜单的搜索框在菜单上面），没有就第一个能用的项 */
const firstInMenu = (card: HTMLElement, menu: HTMLElement) =>
  card.querySelector<HTMLElement>('input[type="search"]:not(:disabled)') ??
  menu.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)");

export type Side = "above" | "above-left" | "below-left" | "below-right" | "right";
const MARGIN = 8;

/** 当前页面缩放倍率（#root { zoom: var(--page-zoom, 1) }）；用于把视口坐标换算回弹层所在的 CSS 坐标系 */
export function pageZoom(): number {
  const z = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--page-zoom"));
  return Number.isFinite(z) && z > 0.2 ? z : 1;
}

/** 弹层的位置：照 DSH resolveAnchoredPosition + clampToViewport + page-zoom。放不下就翻到另一边，最后夹在窗口里。 */
export function placeCard(rect: DOMRect, w: number, h: number, side: Side, gap: number, zoom = pageZoom()) {
  const r = zoom === 1 ? rect : new DOMRect(rect.left / zoom, rect.top / zoom, rect.width / zoom, rect.height / zoom);
  const vw = innerWidth / zoom,
    vh = innerHeight / zoom;
  let x: number, y: number;
  if (side === "right") {
    x = r.right + gap;
    if (x + w > vw - MARGIN) x = Math.max(MARGIN, r.left - gap - w);
    y = Math.min(Math.max(MARGIN, r.bottom - h), Math.max(MARGIN, vh - h - MARGIN));
  } else {
    const above = r.top - gap - h,
      below = r.bottom + gap;
    const fitsAbove = above >= MARGIN,
      fitsBelow = below + h <= vh - MARGIN;
    const roomAbove = r.top - gap - MARGIN,
      roomBelow = vh - MARGIN - below;
    if (side === "below-left" || side === "below-right")
      y = fitsBelow ? below : fitsAbove ? above : roomBelow >= roomAbove ? Math.max(MARGIN, vh - h - MARGIN) : MARGIN;
    else
      y = fitsAbove ? above : fitsBelow ? below : roomAbove >= roomBelow ? MARGIN : Math.max(MARGIN, vh - h - MARGIN);
    x = side === "above" || side === "below-right" ? r.right - w : r.left;
  }
  x = Math.max(MARGIN, Math.min(x, vw - w - MARGIN));
  y = Math.max(MARGIN, Math.min(y, vh - h - MARGIN));
  // 从触发点那一角长出来
  const ox =
    side === "right"
      ? x >= r.right
        ? "left"
        : "right"
      : side === "above" || side === "below-right"
        ? "right"
        : "left";
  const oy = side === "right" ? "bottom" : y + h <= r.top + 1 ? "bottom" : "top";
  return { x: Math.round(x), y: Math.round(y), origin: `${ox} ${oy}` };
}

/**
 * 锚在触发按钮（anchor）或一个点（at，右键菜单）上的弹层卡片。
 * 关着的时候也留在页面里（visibility: hidden），这样关闭动画能播完、下次打开从同一处长出来。
 * Esc、点外面、打开别的弹层都会关掉它。
 */
export function Popover({
  open,
  onClose,
  anchor,
  fit,
  at,
  side = "above-left",
  gap = 6,
  className = "",
  label,
  hover,
  children,
}: {
  open: boolean;
  onClose: () => void;
  anchor?: RefObject<HTMLElement | null>;
  at?: { x: number; y: number };
  /** 给了就按这个元素定位，卡片和它一样宽（DSH 账号抽屉跟账号行等宽）；anchor 仍管点击外面关闭和 Esc 回焦 */
  fit?: RefObject<HTMLElement | null>;
  side?: Side;
  gap?: number;
  className?: string;
  label?: string;
  children: ReactNode;
  /** 悬停打开的弹层（useHoverPopover 的 pop）：鼠标在卡片里也算停着，Esc 关掉时不动输入框的焦点 */
  hover?: { onPointerEnter: (e: ReactPointerEvent) => void; onPointerLeave: (e: ReactPointerEvent) => void };
}) {
  const id = useId(),
    isHover = !!hover;
  const card = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState<{ x: number; y: number; origin: string } | null>(null);
  // 键盘打开的菜单：这次打开还没把焦点放进去（菜单项晚到的，到了再放）
  const wantFocus = useRef(false);

  useEffect(() => {
    if (!open) return;
    wantFocus.current = byKeyboard && !isHover;
    // 焦点进过卡片：获焦的项随关闭被卸载时焦点掉到 body，没有 focusout 可听，靠这个认出来
    let inCard = false;
    const focusIn = (e: FocusEvent) => (inCard = !!card.current?.contains(e.target as Node));
    openPopovers.set(id, () => close.current());
    closeAllPopovers(id);
    notifyPopovers();
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (card.current?.contains(t) || anchor?.current?.contains(t)) return;
      close.current();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      // 弹窗开着时只有放在最上层弹窗里的弹层接 Esc
      if (e.key !== "Escape" || composing(e) || ownsEscape(e) || !inTopLayer(card.current)) return;
      e.stopPropagation();
      close.current();
      if (!isHover || card.current?.contains(document.activeElement)) anchor?.current?.focus();
    };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    addEventListener("focusin", focusIn, true);
    return () => {
      openPopovers.delete(id);
      notifyPopovers();
      removeEventListener("pointerdown", down, true);
      removeEventListener("keydown", key, true);
      removeEventListener("focusin", focusIn, true);
      wantFocus.current = false;
      // 键盘关掉时焦点还在卡片里，或者获焦的项跟着关闭没了（掉到 body）：还给触发按钮。
      // 选中的项已经把焦点拿走了（重命名框、确认框）就不动；
      // 鼠标点的不还（Chromium 点菜单项会聚焦它，还给按钮会让后面的确认框关掉后回不到输入框）
      const now = document.activeElement;
      if (byKeyboard && (card.current?.contains(now) || (inCard && (!now || now === document.body))))
        anchor?.current?.focus({ preventScroll: true });
    };
  }, [open, id, anchor, isHover]);

  // 位置算好（data-open，之前 visibility: hidden 聚焦会落空）才放焦点；一次打开只放一次，菜单项晚到的到了再放
  useEffect(() => {
    if (!open || !pos || !wantFocus.current || !card.current) return;
    // 只有菜单才放；不是菜单的弹层（强度、外观）不放，也不再每次重画都找一遍
    const menu = card.current.querySelector<HTMLElement>('[role="menu"]');
    if (!menu) {
      wantFocus.current = false;
      return;
    }
    const first = firstInMenu(card.current, menu);
    if (!first) return;
    wantFocus.current = false;
    first.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    const el = card.current;
    if (!open || !el) return;
    const measure = () => {
      const z = pageZoom();
      const rect = at ? new DOMRect(at.x, at.y, 0, 0) : (fit?.current ?? anchor?.current)?.getBoundingClientRect();
      if (rect && fit?.current && !at) el.style.width = `${Math.round(rect.width / z)}px`;
      if (rect) setPos(placeCard(rect, el.offsetWidth, el.offsetHeight, at ? "below-left" : side, at ? 2 : gap, z));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      removeEventListener("resize", measure);
    };
  }, [open, at?.x, at?.y, side, gap, anchor, fit]);

  return (
    <div
      ref={card}
      className={"pop " + className}
      data-open={open && pos ? "true" : undefined}
      aria-label={label}
      aria-hidden={!open}
      {...hover}
      style={pos ? { left: pos.x, top: pos.y, transformOrigin: pos.origin } : undefined}
    >
      {children}
    </div>
  );
}

/**
 * 鼠标停在按钮上就打开弹层，移开就关（都等 100ms，路过不闪）；鼠标可以移进卡片里。
 * 点一下按钮（或键盘回车、触屏点）是固定住：移开不关，再点一下、Esc、点外面才关。
 * 别的弹层开着时，路过不抢。trigger 摊在按钮上，pop 摊在 Popover 上。
 */
export function useHoverPopover() {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false),
    timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const set = (v: boolean, pin = false) => {
    clearTimeout(timer.current);
    pinned.current = v && pin;
    setOpen(v);
  };
  const hover = {
    onPointerEnter: (e: ReactPointerEvent) => {
      clearTimeout(timer.current);
      if (e.pointerType === "mouse" && !open)
        timer.current = window.setTimeout(() => {
          if (!openPopovers.size) set(true);
        }, 100);
    },
    onPointerLeave: (e: ReactPointerEvent) => {
      clearTimeout(timer.current);
      if (e.pointerType === "mouse" && !pinned.current) timer.current = window.setTimeout(() => set(false), 100);
    },
  };
  const close = () => set(false);
  return {
    close,
    trigger: { ...hover, "aria-expanded": open, onClick: () => set(!pinned.current, true) },
    pop: { open, hover, onClose: close },
  };
}

/** 弹层里的一行。tick 为真时右边画强调色的勾（单选列表）。 */
export function PopItem({
  onClick,
  children,
  desc,
  danger,
  tick,
  disabled,
  icon,
  title,
}: {
  onClick: () => void;
  children: ReactNode;
  desc?: ReactNode;
  danger?: boolean;
  tick?: boolean;
  disabled?: boolean;
  /** 行首小图标（icons.tsx 里的） */
  icon?: ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      className={"pop-item" + (danger ? " is-danger" : "")}
      onClick={onClick}
      disabled={disabled}
      title={title}
      role={tick === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={tick}
    >
      {icon && <span className="pop-ico">{icon}</span>}
      {desc ? (
        <span className="pop-col">
          <span className="pop-text">{children}</span>
          <span className="pop-desc">{desc}</span>
        </span>
      ) : (
        <span className="pop-text">{children}</span>
      )}
      {tick && <CheckIcon size={14} className="pop-check" />}
    </button>
  );
}

/** 弹层菜单里的方向键：上下、Home、End 在可用的行之间移动焦点 */
export function menuKeys(e: KeyboardEvent<HTMLElement>) {
  const list = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const i = list.indexOf(document.activeElement as HTMLButtonElement);
  const go = ({ ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: list.length - 1 } as Record<string, number>)[e.key];
  if (go === undefined || !list.length) return;
  e.preventDefault();
  list[(go + list.length) % list.length].focus();
}

// ---------- 分段控件 ----------
/**
 * 一组互斥的按钮，选中的那个底下有一块滑动高亮（240ms，glide 曲线）。
 * 高亮的位置和大小量的是选中按钮的盒子，换行时也盖得住。减弱动效时它照样滑（DSH 说这是功能性的）。
 * small 是顶栏视图切换用的小号。
 */
export function Segments<T extends string>({
  value,
  options,
  onChange,
  small,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  small?: boolean;
  label?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const sync = () => {
      const a = el.querySelector<HTMLElement>('[aria-checked="true"]');
      if (!a) return;
      el.style.setProperty("--pill-x", a.offsetLeft + "px");
      el.style.setProperty("--pill-y", a.offsetTop + "px");
      el.style.setProperty("--pill-w", a.offsetWidth + "px");
      el.style.setProperty("--pill-h", a.offsetHeight + "px");
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, options.length]);
  // 第一次放好位置以后才打开过渡，免得一出现就从左上角滑过来
  useEffect(() => {
    const r = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(r);
  }, []);
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key as string];
    if (!step) return;
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const next = options[(i + step + options.length) % options.length];
    onChange(next.value);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  };
  return (
    <div
      ref={box}
      role="radiogroup"
      aria-label={label}
      className={small ? "seg seg-sm" : "seg"}
      data-ready={ready || undefined}
      onKeyDown={keys}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------- 开关 ----------
/** 36×20 的开关。只有按过的才播两下回弹（350ms，spring 曲线）；页面刚打开时画出来的就停在原位。 */
export function Switch({
  on,
  onChange,
  label,
  disabled,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  const [moved, setMoved] = useState(false);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className="switch"
      data-on={on || undefined}
      data-moved={moved || undefined}
      onClick={() => {
        setMoved(true);
        onChange(!on);
      }}
    >
      <span className="switch-knob" />
    </button>
  );
}

// ---------- 提示气泡 ----------
/**
 * 包住一个控件，指针停 80ms 后在它上方（或下方）出现说明，离开 50ms 消失。键盘聚焦时也出现。
 * 用在只有图标的按钮上；有文字的按钮不需要。外层容器 overflow 会裁掉它，所以别放进会滚动的列表里。
 */
export function Tip({ text, below, children }: { text: string; below?: boolean; children: ReactNode }) {
  return (
    <span className={"tip-host" + (below ? " below" : "")}>
      {children}
      <span className="tip" role="tooltip">
        {text}
      </span>
    </span>
  );
}

// ---------- 对话框 ----------
// 替代系统的 confirm / prompt / alert：从中心长出来（scale 0.96，250ms），关闭 120ms 收回去。
// 用法：if (await ask({ title, body, ok: "删除", danger: true })) …；const name = await askText({ title, value })。
interface DialogReq {
  /** danger："ok" 只把确定标红，第三个按钮是安全的那条路 */
  title: string;
  body?: ReactNode;
  ok?: string;
  cancel?: string | false;
  danger?: boolean | "ok";
  /** 第三个按钮（注意：放在取消和确定中间），点了得到 "extra" */
  extra?: string;
  input?: { value: string; placeholder?: string };
  resolve: (v: string | boolean | null) => void;
}
let current: DialogReq | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function open(req: Omit<DialogReq, "resolve">) {
  return new Promise<string | boolean | null>((resolve) => {
    current?.resolve(current.input ? null : false); // 一次只开一个；旧的当作取消
    current = { ...req, resolve };
    emit();
  });
}
function settle(req: DialogReq, v: string | boolean | null) {
  if (current !== req) return;
  current = null;
  emit();
  req.resolve(v);
}
const cancelReq = (req: DialogReq) => settle(req, req.input ? null : false);

export const ask = (o: { title: string; body?: ReactNode; ok?: string; cancel?: string; danger?: boolean }) =>
  open(o) as Promise<boolean>;
export const tell = (o: { title: string; body?: ReactNode; ok?: string }) =>
  open({ ...o, cancel: false }).then(() => undefined);
/** 三选一：确定 → "ok"，第三个按钮 → "extra"，取消 / Esc / 点外面 → "cancel"。 */
export const choose = (o: {
  title: string;
  body?: ReactNode;
  ok: string;
  extra: string;
  cancel?: string | false;
  danger?: boolean | "ok";
}) =>
  open(o).then((v) => (v === "extra" ? "extra" : v === true ? "ok" : "cancel")) as Promise<"ok" | "extra" | "cancel">;
export const askText = (o: { title: string; body?: ReactNode; value?: string; placeholder?: string; ok?: string }) =>
  open({ ...o, input: { value: o.value || "", placeholder: o.placeholder } }) as Promise<string | null>;

/** 挂在 App 最外层，全局只放一个 */
export function DialogHost() {
  const req = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => current,
  );
  const [shown, setShown] = useState<DialogReq | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [text, setText] = useState("");
  const panel = useRef<HTMLFormElement>(null);
  // 表单画出来（shown）才入栈；请求一结束（req 为空）就出栈还焦点，不等离场动画。被新请求顶替时重新进焦
  useModalLayer(panel, {
    open: !!req && !!shown,
    onEscape: () => req && cancelReq(req),
    initialFocus: "input, [data-autofocus]",
    focusKey: shown,
    takeover: true,
  });

  useLayoutEffect(() => {
    if (req) {
      setShown(req);
      setLeaving(false);
      setText(req.input?.value || "");
    } else if (shown) setLeaving(true);
  }, [req]);
  useLayoutEffect(() => {
    if (!shown || leaving) return;
    const el = panel.current?.querySelector("input");
    if (el === document.activeElement) el?.select();
  }, [shown, leaving]);

  if (!shown) return null;
  const finish = (v: string | boolean | null) => settle(shown, v);
  const cancel = () => cancelReq(shown);
  const submit = () => finish(shown.input ? (text.trim() ? text : null) : true);
  return (
    <div
      className="dlg-host"
      data-leaving={leaving || undefined}
      onAnimationEnd={(e) => {
        if (leaving && e.target === e.currentTarget) {
          setShown(null);
          setLeaving(false);
        }
      }}
    >
      <div className="dlg-scrim" onPointerDown={cancel} />
      <form
        ref={panel}
        className="dlg"
        role="dialog"
        aria-modal="true"
        aria-label={shown.title}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>{shown.title}</h2>
        {shown.body && <div className="dlg-body">{shown.body}</div>}
        {shown.input && (
          <input
            className="dlg-input"
            value={text}
            placeholder={shown.input.placeholder}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
            }}
          />
        )}
        <div className="dlg-actions">
          {shown.cancel !== false && (
            <button type="button" className="ghost" onClick={cancel} data-autofocus={shown.danger || undefined}>
              {shown.cancel || "取消"}
            </button>
          )}
          {shown.extra && (
            <button
              type="button"
              className={shown.danger === true ? "danger" : "ghost"}
              onClick={() => finish("extra")}
            >
              {shown.extra}
            </button>
          )}
          <button
            type="submit"
            className={shown.danger ? "danger solid" : "primary"}
            data-autofocus={!shown.danger || undefined}
          >
            {shown.ok || "确定"}
          </button>
        </div>
      </form>
    </div>
  );
}
