// 表格成品在宿主这边用的小工具：把 data.json 里存的编辑变回 CSV（「存成新版本」「附到输入框」用）。
// 格式和 sheet-runtime.js 一致：{ v:1, base:版本号, cols:[列名], rows:[[文字]], at }
import * as A from "./store";

export interface SheetEdits {
  v: 1;
  base: number;
  cols: string[];
  rows: string[][];
  at: number;
}

const field = (s: unknown) => {
  const t = s == null ? "" : String(s);
  return /[",\r\n]|^\s|\s$/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
};

export function toCsv(m: { cols: string[]; rows: string[][] }): string {
  return [m.cols, ...m.rows].map((r) => r.map(field).join(",")).join("\r\n") + "\r\n";
}

function valid(x: unknown): x is SheetEdits {
  const m = x as SheetEdits;
  return !!m && typeof m === "object" && Array.isArray(m.cols) && Array.isArray(m.rows) && m.rows.every(Array.isArray);
}

/** 让表格页把手上的改动存下来。没存上、或页面 1.5 秒没回话，就报错：这时盘上是旧编辑，不能拿去建版本、发出去。 */
export function saveFrame(win: Window | null | undefined): Promise<void> {
  if (!win) return Promise.resolve();
  return new Promise((ok, fail) => {
    const done = (err: string) => {
      removeEventListener("message", on);
      clearTimeout(timer);
      if (err) fail(new Error(err));
      else ok();
    };
    const on = (e: MessageEvent) => {
      if (e.source === win && e.data?.c2sheet === "saved") done(String(e.data.error || ""));
    };
    // 表格页没什么要存时马上回话；1.5 秒没回就是还在写盘或卡住了，这时读盘拿到的是旧编辑
    const timer = setTimeout(() => done("表格还没存完，稍后再试"), 1500);
    addEventListener("message", on);
    win.postMessage({ c2sheet: "save" }, "*");
  });
}

/** 存的编辑（不管是在哪一版上做的）；没有就 null。 */
export async function readEdits(id: string): Promise<SheetEdits | null> {
  const d = await A.readData(id);
  return valid(d.sheet) ? d.sheet : null;
}

/**
 * 把在当前版上的编辑存成新的一版。存完编辑就是新版原样：编辑挪到 "sheet.prev" 留备份，"sheet" 清掉。
 * 当前版上没有编辑时 edited=false，什么都不做。
 */
export async function saveEditsAsVersion(
  meta: A.ArtMeta,
): Promise<{ edited: boolean; added: boolean; meta: A.ArtMeta; rows: number }> {
  const e = await readEdits(meta.id);
  if (!e || e.base !== meta.current) return { edited: false, added: false, meta, rows: 0 };
  const design = meta.versions.find((x) => x.n === meta.current)?.design;
  const r = await A.addVersion(meta.id, "sheet", toCsv(e), design);
  await A.setData(meta.id, "sheet.prev", e);
  await A.setData(meta.id, "sheet", null);
  return { edited: true, added: r.added, meta: r.meta, rows: e.rows.length };
}

/**
 * 现在表格里显示的内容（CSV）：有在当前版上的编辑就用编辑，否则用这一版原样。
 * edited 表示是不是带了编辑。
 */
export async function currentCsv(meta: A.ArtMeta): Promise<{ csv: string; edited: boolean; rows: number }> {
  const e = await readEdits(meta.id);
  if (e && e.base === meta.current) return { csv: toCsv(e), edited: true, rows: e.rows.length };
  const src = await A.readSource(meta, meta.current);
  return { csv: src, edited: false, rows: Math.max(0, src.split(/\r\n|\r|\n/).filter((l) => l.trim()).length - 1) };
}
