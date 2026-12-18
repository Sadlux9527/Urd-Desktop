// 选中文字后浮出的小工具条：「引用」「复制」，回答里还有「记到项目」（计划-优化第二期 阶段 3）。
// 出现在选中的字上方，上面放不下就放下面，左右不出窗口。鼠标拖着选的时候不出来，松开再出；键盘选中也出。
// Esc、滚动、窗口变大小时收起，选区留着，⌘C 照常。按工具条上的按钮不会丢掉选区。
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Picked } from "../quote";
import { BookmarkIcon, CopyIcon, QuoteIcon } from "./icons";
import { ownsEscape } from "./ui";

interface At {
  top: number;
  bottom: number;
  cx: number;
  picked: Picked;
  key: string;
}

const GAP = 6,
  EDGE = 8;

export function SelectionBar({
  host,
  pick,
  onQuote,
  onRemember,
}: {
  /** 只认这里面的选区 */
  host: RefObject<HTMLElement | null>;
  /** 选区能不能引用、引用什么；null 就不出工具条 */
  pick: (r: Range, text: string) => Picked | null;
  onQuote: (p: Picked) => void;
  /** 回答里才有；第二个参数是选区所在的元素 */
  onRemember?: (p: Picked, el: Element) => void;
}) {
  const [at, setAt] = useState<At | null>(null);
  const [said, setSaid] = useState("");
  const bar = useRef<HTMLDivElement>(null);
  const down = useRef(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 收起后同一个选区不再出来，选区变了才出 */
  const muted = useRef("");
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const atRef = useRef(at);
  atRef.current = at;

  const measure = useCallback(() => {
    const sel = getSelection(),
      h = host.current;
    if (!h || !sel || sel.isCollapsed || !sel.rangeCount) {
      muted.current = "";
      return setAt(null);
    }
    const r = sel.getRangeAt(0);
    if (!h.contains(r.commonAncestorContainer)) return setAt(null);
    // 选区的 toString 会按显示换行（段落之间有空行），Range 的不会。
    // WebKit 里字还在渐显时选区的 toString 是空的，退回 Range 的
    const picked = pickRef.current(r, sel.toString() || r.toString());
    if (!picked || !picked.text.trim()) return setAt(null);
    const rects = [...r.getClientRects()].filter((x) => x.width || x.height);
    const box = r.getBoundingClientRect();
    if (!rects.length) return setAt(null);
    const key = `${picked.text}\n${picked.src?.path ?? ""}:${picked.src?.from ?? ""}`;
    if (key !== atRef.current?.key && copyTimer.current) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
    if (key === muted.current) return setAt(null);
    // 第一行的上沿、最后一行的下沿；横向对着第一行（往上放时离它最近）
    setAt({
      top: rects[0].top,
      bottom: rects[rects.length - 1].bottom,
      cx: rects[0].left + Math.min(rects[0].width, box.width) / 2,
      picked,
      key,
    });
  }, [host]);

  const hide = useCallback(() => {
    if (atRef.current) muted.current = atRef.current.key;
    setAt(null);
    setSaid("");
  }, []);

  useEffect(() => {
    let raf = 0;
    const soon = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    const inBar = (t: EventTarget | null) => t instanceof Node && !!bar.current?.contains(t);
    const onSel = () => {
      if (!down.current) soon();
    };
    const onDown = (e: PointerEvent) => {
      if (inBar(e.target)) return;
      if (e.button !== 0) return;
      down.current = true;
      muted.current = "";
      setAt(null);
      setSaid("");
    };
    // 双击、三击选中的字在 pointerup 之后才定下来
    const onUp = (e: PointerEvent) => {
      down.current = false;
      if (!inBar(e.target)) setTimeout(soon, 0);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !atRef.current || e.isComposing || ownsEscape(e)) return;
      e.preventDefault();
      e.stopPropagation();
      hide();
    };
    // 选中的字真的跟着滚走了才收起；排版时冒出来的 scroll 事件（位置没变）不算
    const onScroll = (e: Event) => {
      const cur = atRef.current,
        sel = getSelection();
      if (!cur || inBar(e.target)) return;
      const top = sel?.rangeCount
        ? [...sel.getRangeAt(0).getClientRects()].find((x) => x.width || x.height)?.top
        : undefined;
      if (top === undefined || Math.abs(top - cur.top) > 2) hide();
    };
    document.addEventListener("selectionchange", onSel);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onUp, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("scroll", onScroll, true);
    addEventListener("resize", hide);
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
      cancelAnimationFrame(raf);
      document.removeEventListener("selectionchange", onSel);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onUp, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("scroll", onScroll, true);
      removeEventListener("resize", hide);
    };
  }, [measure, hide]);

  // 量好自己的大小再摆：上面放得下放上面，否则放下面；左右夹在窗口里
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el || !at) return;
    const w = el.offsetWidth,
      h = el.offsetHeight;
    let top = at.top - GAP - h;
    if (top < EDGE) top = Math.min(at.bottom + GAP, innerHeight - h - EDGE);
    el.style.left = `${Math.round(Math.min(Math.max(at.cx - w / 2, EDGE), innerWidth - w - EDGE))}px`;
    el.style.top = `${Math.round(Math.max(top, EDGE))}px`;
  }, [at]);

  if (!at) return null;
  const done = () => {
    getSelection()?.removeAllRanges();
    muted.current = "";
    setAt(null);
    setSaid("");
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(at.picked.text);
      setSaid("已复制");
    } catch {
      setSaid("复制失败");
    }
    if (copyTimer.current) clearTimeout(copyTimer.current);
    const copiedKey = at.key;
    copyTimer.current = setTimeout(() => {
      copyTimer.current = null;
      if (atRef.current?.key === copiedKey) hide();
    }, 900);
  };
  const remember =
    onRemember &&
    (() => {
      const sel = getSelection();
      const node = sel?.rangeCount ? sel.getRangeAt(0).startContainer : null;
      const el = node instanceof Element ? node : node?.parentElement;
      if (el) onRemember(at.picked, el);
      done();
    });
  // 左右键在按钮间移动（工具条的键盘习惯）
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    const bs = [...e.currentTarget.querySelectorAll("button")];
    const i = bs.indexOf(document.activeElement as HTMLButtonElement);
    const n =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? bs.length - 1
          : (i + (e.key === "ArrowRight" ? 1 : -1) + bs.length) % bs.length;
    e.preventDefault();
    bs[n]?.focus();
  };

  return createPortal(
    <div
      ref={bar}
      className="sel-bar"
      role="toolbar"
      aria-label="选中的文字"
      onMouseDown={(e) => e.preventDefault() /* 别让按钮抢走选区 */}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        onClick={() => {
          onQuote(at.picked);
          done();
        }}
        title="放到输入框上方，和下一条消息一起发"
      >
        <QuoteIcon size={14} />
        引用
      </button>
      <button type="button" onClick={copy}>
        <CopyIcon size={14} />
        {said === "已复制" ? "已复制" : "复制"}
      </button>
      {remember && (
        <button type="button" onClick={remember} title="先编辑再保存到项目的决定里">
          <BookmarkIcon size={14} />
          记到项目
        </button>
      )}
      <span className="sr-only" role="status">
        {said}
      </span>
    </div>,
    document.body,
  );
}
