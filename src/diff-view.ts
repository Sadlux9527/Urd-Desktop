import { diffWordsWithSpace } from "diff";
import { buildDiffRows, type DiffOp, type DiffRenderRow } from "./activity";

export type ReviewLine = Extract<DiffRenderRow, { kind: "line" }> & {
  side: "old" | "new" | "same";
  line: number;
  splitRow: number;
  parts?: { text: string; changed: boolean }[];
};
type Row = ReviewLine | { kind: "fold"; count: number; splitRow: number };
export const PAGE_SIZE = 400;

// DOM 仍按单列顺序排，分栏时把相邻删、增放在同一 grid 行。
export function reviewRows(ops: DiffOp[]): Row[] {
  const rows: Row[] = [];
  let splitRow = 0;
  const block: ReviewLine[] = [];
  const flush = () => {
    if (!block.length) return;
    const old = block.filter((r) => r.op === "-"),
      next = block.filter((r) => r.op === "+");
    for (const column of [old, next])
      column.forEach((r, i) => {
        r.splitRow = splitRow + i + 1;
      });
    splitRow += Math.max(old.length, next.length);
    if (block.length <= 40) {
      for (let i = 0; i < Math.min(old.length, next.length); i++) {
        const a = old[i],
          b = next[i];
        if (a.text.length > 1000 || b.text.length > 1000) continue;
        const parts = diffWordsWithSpace(a.text, b.text, { maxEditLength: 128 });
        if (!parts) continue;
        a.parts = parts.filter((p) => !p.added).map((p) => ({ text: p.value, changed: !!p.removed }));
        b.parts = parts.filter((p) => !p.removed).map((p) => ({ text: p.value, changed: !!p.added }));
      }
    }
    block.length = 0;
  };
  for (const r of buildDiffRows(ops)) {
    if (r.kind === "fold" || r.op === " ") flush();
    if (r.kind === "fold") {
      rows.push({ ...r, splitRow: ++splitRow });
      continue;
    }
    const row: ReviewLine = {
      ...r,
      side: r.op === "-" ? "old" : r.op === "+" ? "new" : "same",
      line: r.newLine ?? r.oldLine!,
      splitRow: r.op === " " ? ++splitRow : 0,
    };
    if (r.op !== " ") block.push(row);
    rows.push(row);
  }
  flush();
  return rows;
}
