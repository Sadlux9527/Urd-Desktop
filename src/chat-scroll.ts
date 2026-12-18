import type { Item } from "./timeline";

export type ReadingRow = { eventId?: number; kind: Item["k"]; index: number; top: number };
type ReadingPosition = ReadingRow[] | "bottom";
type RowAnchor = { row: Element; top: number };
let positions = new Map<string, ReadingPosition>();

export const readingPositions = () => positions;
export function clearReadingPositions() {
  positions = new Map();
}

// 每个条目占一行，条目之前只有「加载更早」和加载中、没加载出来的提示。二分查找，不量完整列。
function topRow(rows: HTMLCollection, top: number, start: number, end: number): number {
  let lo = start,
    hi = end;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function firstMessage(col: HTMLElement): number {
  let n = 0;
  while (col.children[n]?.matches(".more, .chat-loading")) n++;
  return n;
}

export function pinRow(box: HTMLElement, col: HTMLElement, count = col.children.length - firstMessage(col)) {
  const rows = col.children,
    start = firstMessage(col);
  const end = start + count;
  const top = box.getBoundingClientRect().top;
  const i = topRow(rows, top, start, end);
  if (i >= end) return;
  const row = rows[i];
  return { row, top: row.getBoundingClientRect().top - top, index: i - start };
}

/** 屏幕最上面的那一段：回答正文里的段落、列表、代码块；不是正文的行就是整行。 */
export function pinBlock(box: HTMLElement, col: HTMLElement, count?: number): RowAnchor | undefined {
  const pin = pinRow(box, col, count);
  if (!pin) return;
  const top = box.getBoundingClientRect().top;
  for (const block of pin.row.querySelectorAll(".prose > *")) {
    const r = block.getBoundingClientRect();
    if (r.bottom > top) return { row: block, top: r.top - top };
  }
  return pin;
}

export function keepRow(box: HTMLElement, anchor: RowAnchor): boolean {
  if (!anchor.row.isConnected) return false;
  const view = box.getBoundingClientRect();
  const shift = anchor.row.getBoundingClientRect().top - view.top - anchor.top;
  const scale = view.height / box.offsetHeight || 1;
  if (Math.abs(shift) >= 1) box.scrollTop += shift / scale;
  return true;
}

export function captureReading(box: HTMLElement, col: HTMLElement, items: Item[]) {
  const anchor = pinRow(box, col, items.length);
  if (!anchor) return;
  const { index } = anchor;
  const top = box.getBoundingClientRect().top,
    start = firstMessage(col);
  const saved: ReadingRow[] = [];
  for (const i of [index, index + 1, index - 1, index + 2, index - 2]) {
    const item = items[i],
      row = col.children[start + i];
    if (item && row)
      saved.push({
        eventId: item.eventId,
        kind: item.k,
        index: i,
        top: i === index ? anchor.top : row.getBoundingClientRect().top - top,
      });
  }
  return { anchor, saved };
}

export function restoreReading(box: HTMLElement, col: HTMLElement, items: Item[], saved: ReadingRow[]): boolean {
  const start = firstMessage(col);
  const locate = (a: ReadingRow) =>
    a.eventId === undefined
      ? items[a.index]?.k === a.kind
        ? a.index
        : -1
      : items.findIndex((it) => it.eventId === a.eventId && it.k === a.kind);
  const place = (index: number, top: number) => {
    if (index < 0) return false;
    const row = col.children[start + index];
    if (!row) return false;
    // 重放后有些行仍可能只占着 content-visibility 的占位高度。
    box.dataset.restoring = "";
    keepRow(box, { row, top });
    delete box.dataset.restoring;
    return true;
  };
  for (const a of saved) {
    if (place(locate(a), a.top)) return true;
  }
  const id = saved.find((a) => a.eventId !== undefined)?.eventId;
  if (id !== undefined) {
    // 附近几行都不在这一页时，退到当前已加载的最近一条历史记录。
    let nearest = -1,
      gap = Infinity;
    for (let i = 0; i < items.length; i++) {
      const key = items[i].eventId;
      if (key !== undefined && Math.abs(key - id) < gap) {
        nearest = i;
        gap = Math.abs(key - id);
      }
    }
    return place(nearest, 0);
  }
  return false;
}
