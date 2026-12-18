import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  firstRowInView,
  matchRange,
  olderHits,
  timelineFinder,
  type FindHit,
  type FindRequest,
  type FindStep,
} from "../chat-find";
import type { Item } from "../timeline";
import { ChevronDownIcon, ChevronUpIcon, CloseIcon, SearchIcon } from "./icons";
import { stepFindSources } from "./Steps";

interface Props {
  request: FindRequest;
  items: Item[];
  box: RefObject<HTMLDivElement | null>;
  leading: number;
  hasMore: boolean;
  loading: boolean;
  loadOlder: () => void;
  continueOlder?: () => boolean;
  onClose: () => void;
  onReveal: (step: FindStep | undefined) => void;
  onJump: (row: Element, range?: Range) => void;
}

const currentHighlight = "chat-find-current";
const sameHit = (a: FindHit, b: FindHit) =>
  a.item.id === b.item.id &&
  a.step === b.step &&
  a.part.selector === b.part.selector &&
  a.part.index === b.part.index &&
  a.occurrence === b.occurrence;

export function ChatFind({
  request,
  items,
  box,
  leading,
  hasMore,
  loading,
  loadOlder,
  continueOlder,
  onClose,
  onReveal,
  onJump,
}: Props) {
  const [query, setQuery] = useState(request.seed?.query ?? "");
  const [includeSteps, setIncludeSteps] = useState(!!request.seed);
  // 正在往更早的内容里找。older：点「加载并继续找」之后新翻出来的命中才算；从 ⌘K 进来的没有，已加载的都算
  const [seek, setSeek] = useState<{ older?: ReturnType<typeof olderHits> } | undefined>(request.seed ? {} : undefined);
  const [picked, setPicked] = useState<FindHit>();
  // 换了要找的字以后从哪一条找起（条目 id）：先看眼前的，不一下跳回对话开头
  const [anchor, setAnchor] = useState<number>();
  const input = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const jumped = useRef("");
  const term = query.trim();
  const find = useMemo(() => timelineFinder(term, includeSteps ? stepFindSources : undefined), [term, includeSteps]);
  const hits = useMemo(() => find(items), [find, items]);
  let index = picked
    ? Math.max(
        0,
        hits.findIndex((hit) => sameHit(hit, picked)),
      )
    : 0;
  if (!picked && hits.length) {
    if (anchor !== undefined) {
      const from = items.findIndex((it) => it.id === anchor);
      const next = hits.findIndex((hit) => hit.row >= from);
      index = next < 0 ? hits.length - 1 : next;
    }
    // 定下来以后不跟着后面新到的内容换
    setPicked(hits[index]);
  }
  const active = hits[index];
  const rowIndex = active?.row;
  const itemId = active?.item.id;
  const step = active?.step;
  const part = active?.part;
  const occurrence = active?.occurrence;

  useLayoutEffect(() => {
    const previous = document.activeElement;
    if (previous instanceof HTMLElement && !bar.current?.contains(previous)) origin.current = previous;
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [request.focus]);

  const close = () => {
    (origin.current?.isConnected && origin.current !== document.body ? origin.current : box.current)?.focus({
      preventScroll: true,
    });
    onClose();
  };
  const move = (n: number) => {
    if (hits.length) setPicked(hits[(index + n + hits.length) % hits.length]);
  };
  const restart = () => {
    const rows = box.current?.querySelector(".col")?.children;
    // 视口顶边已经在最后一条下面时，从最后一条算起
    setAnchor(
      active?.item.id ??
        (box.current && rows
          ? items[Math.min(firstRowInView(box.current, rows, leading, items.length), items.length - 1)]?.id
          : undefined),
    );
    setPicked(undefined);
    setSeek(undefined);
  };

  useEffect(() => {
    if (!seek || loading) return;
    const fresh = seek.older ? seek.older(items, hits) : hits;
    if (fresh.length) {
      // 接着往上找：停在离刚才最近的那一处
      if (seek.older) setPicked(fresh[fresh.length - 1]);
      setSeek(undefined);
    } else if (!hasMore || !continueOlder?.()) setSeek(undefined);
  }, [seek, loading, hasMore, hits, items, continueOlder]);

  useLayoutEffect(() => () => onReveal(undefined), [onReveal]);
  useLayoutEffect(() => {
    // 换了一处命中才展开步骤、才跳过去。还是同一处时（上面多了一页、别的条目变了）只把标记重新画上：
    // 人可能已经滚到别处在看，或者自己把步骤收起来了
    const key =
      part && occurrence !== undefined ? [itemId, step, part.selector, part.index, occurrence, term].join("\n") : "";
    const moved = jumped.current !== key;
    if (moved)
      onReveal(itemId !== undefined && step !== undefined && part ? { item: { id: itemId }, step, part } : undefined);
    if (!key) jumped.current = key;
    if (rowIndex === undefined || !part || occurrence === undefined) return;
    let row: Element | undefined, flash: Element | undefined;
    const frame = requestAnimationFrame(() => {
      const col = box.current?.querySelector(".col");
      row = col?.children[leading + rowIndex];
      if (!row) return;
      row.setAttribute("data-chat-find-row", "");
      const section = step === undefined ? row : row.querySelector("[data-chat-find-step]");
      const target = part.selector ? section?.querySelectorAll(part.selector)[part.index ?? 0] : section;
      const range = target ? matchRange(target, term, occurrence) : undefined;
      if (moved) onJump(target ?? row, range);
      jumped.current = key;
      if (range && CSS.highlights && typeof Highlight === "function") {
        CSS.highlights.set(currentHighlight, new Highlight(range));
      } else if (moved) {
        flash = range?.startContainer.parentElement?.closest("p, pre, .bubble, .step") ?? target ?? row;
        flash.setAttribute("data-chat-find-flash", "");
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      CSS.highlights?.delete(currentHighlight);
      flash?.removeAttribute("data-chat-find-flash");
      row?.removeAttribute("data-chat-find-row");
    };
  }, [box, leading, itemId, rowIndex, step, part, occurrence, term, onReveal, onJump]);

  return (
    <div
      className="chat-find"
      role="search"
      aria-label="在对话里查找"
      data-owns-escape
      ref={bar}
      onKeyDown={(e) => {
        if (e.key !== "Escape" && (e.key !== "Enter" || e.target !== input.current)) return;
        // 选字时这个键留给输入法，但不让 window 上的监听收到
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        if (e.key === "Escape") close();
        else move(e.shiftKey ? -1 : 1);
      }}
    >
      <div className="chat-find-controls">
        <label className="chat-find-field">
          <SearchIcon size={15} />
          <input
            ref={input}
            type="search"
            aria-label="在对话里查找"
            placeholder="在对话里查找"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              restart();
            }}
          />
        </label>
        <output className="chat-find-count" aria-live="polite">
          {active ? index + 1 : 0} / {hits.length}
        </output>
        <button
          type="button"
          className="ghost icon"
          disabled={!hits.length}
          aria-label="上一个匹配"
          title="上一个匹配（Shift+Enter）"
          onClick={() => move(-1)}
        >
          <ChevronUpIcon size={15} />
        </button>
        <button
          type="button"
          className="ghost icon"
          disabled={!hits.length}
          aria-label="下一个匹配"
          title="下一个匹配（Enter）"
          onClick={() => move(1)}
        >
          <ChevronDownIcon size={15} />
        </button>
        <label className="chat-find-steps">
          <input
            type="checkbox"
            checked={includeSteps}
            onChange={(e) => {
              setIncludeSteps(e.target.checked);
              restart();
            }}
          />
          包括步骤
        </label>
        <button type="button" className="ghost icon" aria-label="关闭查找" title="关闭查找（Esc）" onClick={close}>
          <CloseIcon size={15} />
        </button>
      </div>
      {hasMore && !!term && (
        <div className="chat-find-older">
          <span>更早的内容还没加载</span>
          <button
            type="button"
            className="p-btn"
            disabled={loading || !!seek}
            onClick={() => {
              setSeek({ older: olderHits(items) });
              loadOlder();
            }}
          >
            {seek ? "正在往前找…" : loading ? "加载中…" : "加载并继续找"}
          </button>
        </div>
      )}
    </div>
  );
}
