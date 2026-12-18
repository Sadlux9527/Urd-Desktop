// Excel、CSV：只画看得见的几段行，列往右滚再加。点单元格在顶上看公式或全文。
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { decodeText, loadOffice } from "../../attach/extract";
import * as native from "../../native";
import { extOf } from "../../paths";
import { Loaded, useLoaded, type ViewProps } from "./load";

type Office = typeof import("../../attach/office");
type Book = ReturnType<Office["readBook"]>;
type Sheet = Book["book"]["Sheets"][string];
type Range = NonNullable<Sheet["!merges"]>[number];
/** 一段多少行、一行多高（styles.css 的 .fv-sheet 也是这么高）、一次加多少列 */
const ROWS = 50,
  ROW_H = 24,
  COLS = 50;

export default function SheetView({ path, rel, size, rev }: ViewProps) {
  const got = useLoaded(async () => {
    const [bytes, off] = await Promise.all([native.readFile(path), loadOffice()]);
    const e = extOf(rel);
    return {
      off,
      book:
        e === "csv" || e === "tsv"
          ? off.readBook(decodeText(bytes).text, e === "tsv" ? "\t" : undefined)
          : off.readBook(bytes),
    };
  }, [path, rev]);
  const [name, setName] = useState("");
  return (
    <Loaded got={got} rel={rel} size={size}>
      {({ off, book }) => {
        const list = book.sheets,
          cur = list.find((s) => s.name === name) ?? list.find((s) => !s.hidden && s.ref) ?? list[0];
        return (
          <>
            {cur?.ref ? (
              <Grid key={cur.name} off={off} ws={book.book.Sheets[cur.name]} full={cur.ref} label={cur.name} />
            ) : (
              <div className="p-empty">这张表是空的。</div>
            )}
            {list.length > 1 && (
              <div className="term-tabs fv-tabs" role="tablist" aria-label="工作表">
                {list.map((s) => (
                  <div key={s.name} className="term-chip" role="presentation" data-on={s === cur || undefined}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={s === cur}
                      className="term-chip-main"
                      onClick={() => setName(s.name)}
                    >
                      <span className="term-chip-label">
                        {s.name}
                        {s.hidden ? "（隐藏）" : ""}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        );
      }}
    </Loaded>
  );
}

/** 估一下要多宽：中文算两格 */
const wide = (s: string) => {
  let n = 0;
  for (const c of s) n += c > "⹿" ? 2 : 1;
  return n;
};

function Grid({ off, ws, full, label }: { off: Office; ws: Sheet; full: string; label: string }) {
  const U = off.XLSX.utils;
  const r = useMemo(() => U.decode_range(full), [U, full]);
  const total = { rows: r.e.r - r.s.r + 1, cols: r.e.c - r.s.c + 1 };
  const [shown, setShown] = useState(COLS);
  const cols = Math.min(shown, total.cols),
    chunks = Math.ceil(total.rows / ROWS);
  /** 画第几段到第几段，上下各多一段 */
  const [[first, last], setSpan] = useState([0, 1]);
  const [sel, setSel] = useState("");
  const box = useRef<HTMLDivElement>(null);

  const widths = useMemo(
    () =>
      Array.from({ length: cols }, (_, i) => {
        let n = 5;
        for (let R = r.s.r; R <= Math.min(r.e.r, r.s.r + 99); R++) {
          const c = ws[U.encode_cell({ r: R, c: r.s.c + i })];
          if (c) n = Math.max(n, wide(textOf(c)));
        }
        return Math.min(280, n * 7.5 + 20);
      }),
    [U, ws, r, cols],
  );

  const look = () => {
    const el = box.current!,
      top = el.scrollTop / (ROWS * ROW_H),
      tall = el.clientHeight / (ROWS * ROW_H);
    // 文件变短了，滚的位置可能在末尾以后
    const a = Math.max(0, Math.min(chunks, Math.floor(top)) - 1),
      b = Math.min(chunks - 1, Math.floor(top + tall) + 1);
    setSpan((old) => (old[0] === a && old[1] === b ? old : [a, b]));
    if (cols < total.cols && el.scrollWidth - el.scrollLeft - el.clientWidth < 400) setShown(cols + COLS);
  };
  useLayoutEffect(() => {
    look();
    const ro = new ResizeObserver(look);
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, [cols, chunks]); // eslint-disable-line react-hooks/exhaustive-deps

  const cell = sel ? ws[sel] : undefined;
  const head = 14 + String(r.e.r + 1).length * 7;
  return (
    <>
      <div className="fv-cell" aria-live="polite">
        {sel ? (
          <>
            <b>{sel}</b>
            <span>{cell?.f ? `=${cell.f}` : textOf(cell)}</span>
          </>
        ) : (
          <span className="p-muted">点单元格看公式和完整内容</span>
        )}
      </div>
      <div
        className="fv-scroll fv-sheet"
        ref={box}
        onScroll={look}
        tabIndex={0}
        aria-label={label}
        onClick={(e) => {
          const a = (e.target as Element).closest<HTMLElement>("td[data-a]")?.dataset.a;
          if (a && getSelection()?.isCollapsed !== false) setSel(a);
        }}
      >
        <table style={{ width: widths.reduce((a, b) => a + b, head) }}>
          <colgroup>
            <col style={{ width: head }} />
            {widths.map((w, i) => (
              <col key={i} style={{ width: w }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th />
              {widths.map((_, i) => (
                <th key={i} scope="col">
                  {U.encode_col(r.s.c + i)}
                </th>
              ))}
            </tr>
          </thead>
          <Gap rows={first * ROWS} />
          {Array.from({ length: Math.min(last, chunks - 1) - first + 1 }, (_, i) => {
            const from = r.s.r + (first + i) * ROWS,
              to = Math.min(from + ROWS - 1, r.e.r);
            return (
              <Chunk
                key={from}
                off={off}
                ws={ws}
                from={from}
                to={to}
                left={r.s.c}
                right={r.s.c + cols - 1}
                sel={sel && U.decode_cell(sel).r >= from && U.decode_cell(sel).r <= to ? sel : ""}
              />
            );
          })}
          <Gap rows={total.rows - (last + 1) * ROWS} />
        </table>
      </div>
      <div className="fv-foot">
        共 {total.rows} 行，{total.cols} 列
      </div>
    </>
  );
}

const textOf = (c: Sheet[string] | undefined): string =>
  c ? (c.w ?? (c.v instanceof Date ? c.v.toISOString().slice(0, 10) : String(c.v ?? ""))) : "";

/** 没画的那些行占的地方 */
const Gap = ({ rows }: { rows: number }) =>
  rows > 0 ? (
    <tbody aria-hidden>
      <tr style={{ height: rows * ROW_H }} />
    </tbody>
  ) : null;

/** 一段行。滚动时留下来的段不用重画。合并的单元格在段的边上断开，各段自己占满。 */
const Chunk = memo(function Chunk({
  off,
  ws,
  from,
  to,
  left,
  right,
  sel,
}: {
  off: Office;
  ws: Sheet;
  from: number;
  to: number;
  left: number;
  right: number;
  sel: string;
}) {
  const U = off.XLSX.utils;
  const merges = (ws["!merges"] ?? []).filter(
    (m: Range) => m.s.r <= to && m.e.r >= from && m.s.c <= right && m.e.c >= left,
  );
  /** 这一格归哪个合并区；不是它的左上角就不画 */
  const own = new Map<string, Range | null>();
  for (const m of merges)
    for (let R = Math.max(m.s.r, from); R <= Math.min(m.e.r, to); R++)
      for (let C = Math.max(m.s.c, left); C <= Math.min(m.e.c, right); C++) {
        own.set(`${R},${C}`, R === Math.max(m.s.r, from) && C === Math.max(m.s.c, left) ? m : null);
      }
  const out = [];
  for (let R = from; R <= to; R++) {
    const tds = [];
    for (let C = left; C <= right; C++) {
      const m = own.get(`${R},${C}`);
      if (m === null) continue;
      const a = U.encode_cell(m ? m.s : { r: R, c: C }),
        c = ws[a],
        t = !m || R === m.s.r ? textOf(c) : "";
      tds.push(
        <td
          key={C}
          data-a={a}
          data-on={a === sel || undefined}
          className={c?.t === "n" ? "n" : undefined}
          rowSpan={m ? Math.min(m.e.r, to) - R + 1 : undefined}
          colSpan={m ? Math.min(m.e.c, right) - C + 1 : undefined}
        >
          {t}
        </td>,
      );
    }
    out.push(
      <tr key={R}>
        <th scope="row">{R + 1}</th>
        {tds}
      </tr>,
    );
  }
  return <tbody>{out}</tbody>;
});
