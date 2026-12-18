// 照 DSH shared/swapping-text.ts、shared/sweep-band.ts、chat-fold 摘要数字滚动做的三个小动效件。样式在 styles.css 的 .swap / .sweep / .step-count。
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { motionMs as css } from "../motion";

// 这一行是不是刚到的（不是打开旧对话或往前翻页装进来的历史）。只有刚到的行播 enter，见 Chat.tsx 的 useArrivals
export const Arrive = createContext(false);
export const useArrive = () => (useContext(Arrive) ? " arrive" : "");

// 扫光带：原字照常显示，上面盖一扇带遮罩的窗，窗里是同样的字（data-text 生成，读屏不会念两遍）
export function Sweep({ text, className = "", on = true }: { text: string; className?: string; on?: boolean }) {
  return (
    <span className={(className ? className + " " : "") + "sweep"}>
      {text}
      {on && (
        <span className="sweep-band" aria-hidden="true">
          <span className="sweep-glyphs" data-text={text} />
        </span>
      )}
    </span>
  );
}

// 换词：旧词向上带模糊淡出，新词隔一小段从下面升上来，外框宽度跟着滑到新词的宽度。
// dir=-1 时整套反过来走（旧词往下、新词从上面落下），推理强度往弱调时用；shift 是换档版：新旧同时交叉、只走 4px（DSH effort name-swap）
export function SwapText({
  text,
  sweep = false,
  dir = 1,
  shift = false,
}: {
  text: string;
  sweep?: boolean;
  dir?: 1 | -1;
  shift?: boolean;
}) {
  const [cur, setCur] = useState(text);
  const [old, setOld] = useState<{ text: string; n: number } | null>(null);
  const [width, setWidth] = useState<number>();
  const n = useRef(0);
  const shown = useRef(text);
  const curRef = useRef<HTMLSpanElement>(null);

  // 只跟 text 走；当前显示的词放 ref 里，免得 setCur 触发二次执行把清理旧词的定时器取消掉
  useEffect(() => {
    if (text === shown.current) return;
    n.current += 1;
    setOld({ text: shown.current, n: n.current });
    shown.current = text;
    setCur(text);
    const ms = css("--dsh-claude-duration-swap", 150) * 2 + css("--dsh-claude-duration-swap-gap", 50);
    const t = setTimeout(() => setOld(null), ms);
    return () => clearTimeout(t);
  }, [text]);

  // 量新词的自然宽度，写到外框上，让宽度变化走 transition；字号或字体变化时跟着更新，避免截断
  useLayoutEffect(() => {
    const el = curRef.current;
    if (!el) return;
    const sync = () => setWidth(el.offsetWidth);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [cur]);

  return (
    <span className={"swap" + (shift ? " shift" : "")} style={{ width, "--swap-dir": dir } as CSSProperties}>
      {old && (
        <span className="swap-old" key={"o" + old.n} aria-hidden="true">
          {old.text}
        </span>
      )}
      <span className={"swap-cur" + (n.current ? " is-new" : "")} key={"c" + n.current} ref={curRef}>
        {sweep ? <Sweep text={cur} /> : cur}
      </span>
    </span>
  );
}

// 数字滚动：值变了，旧值向上滚出，新值从下面滚进来
export function RollCount({ value, title }: { value: string; title?: string }) {
  const [prev, setPrev] = useState<{ v: string; n: number } | null>(null);
  const [cur, setCur] = useState(value);
  const n = useRef(0);
  const shown = useRef(value);
  useEffect(() => {
    if (value === shown.current) return;
    n.current += 1;
    setPrev({ v: shown.current, n: n.current });
    shown.current = value;
    setCur(value);
    const t = setTimeout(() => setPrev(null), css("--dsh-claude-duration-roll", 160) + 40);
    return () => clearTimeout(t);
  }, [value]);
  return (
    <span className="step-count" title={title}>
      {prev && (
        <span className="roll-out" key={"o" + prev.n} aria-hidden="true">
          {prev.v}
        </span>
      )}
      <span className={n.current ? "roll-in" : undefined} key={"c" + n.current}>
        {cur}
      </span>
    </span>
  );
}
