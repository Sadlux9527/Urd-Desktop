// DOCX、XLSX、CSV、PPTX 解析。只由 extract.ts 动态 import，打成单独的块，不进首屏。
// mammoth 走 npm 源码（Vite 按 browser 字段换成浏览器版的 unzip），不用它预打包的 mammoth.browser.js：
// 那份 browserify 包在 WKWebView 里单独加载时 convertToHtml 不返回（12-01 实测）。
import * as mammothNs from "mammoth";
import * as XLSX from "xlsx";

type Mammoth = {
  convertToHtml(input: {
    arrayBuffer: ArrayBuffer;
  }): Promise<{ value: string; messages: { type: string; message: string }[] }>;
};
const mammoth: Mammoth = ((mammothNs as unknown as { default?: Mammoth }).default ?? mammothNs) as Mammoth;

export { mammoth, XLSX };

// ---------------- DOCX ----------------

/** 按标题切开的一段。level 0 是第一个标题之前的内容。 */
export interface DocSection {
  level: number;
  title: string;
  md: string;
  chars: number;
}
export interface DocxResult {
  sections: DocSection[];
  warnings: string[];
  html: string;
}

const visible = (s: string) => s.replace(/\s+/g, "").length;
const squash = (s: string) => s.replace(/[ \t ]+/g, " ");

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return squash(node.textContent || "");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as Element;
  const inner = () => [...el.childNodes].map(inline).join("");
  switch (el.tagName.toLowerCase()) {
    case "strong":
    case "b": {
      const t = inner();
      return t.trim() ? `**${t.trim()}**` : t;
    }
    case "em":
    case "i": {
      const t = inner();
      return t.trim() ? `*${t.trim()}*` : t;
    }
    case "br":
      return "\n";
    case "img":
      return "[图片]";
    case "a": {
      const t = inner(),
        href = el.getAttribute("href") || "";
      return /^https?:\/\//i.test(href) && t.trim() && t.trim() !== href ? `[${t.trim()}](${href})` : t;
    }
    default:
      return inner();
  }
}

const cellText = (el: Element) => inline(el).replace(/\n+/g, " ").replace(/\|/g, "\\|").trim();

function tableMd(table: Element): string {
  const rows = [...table.querySelectorAll("tr")].filter((tr) => tr.closest("table") === table);
  const grid = rows.map((tr) =>
    [...tr.children]
      .filter((c) => /^t[dh]$/i.test(c.tagName))
      .flatMap((c) => {
        const span = Math.max(1, Math.min(50, Number(c.getAttribute("colspan")) || 1));
        return [cellText(c), ...Array(span - 1).fill("")];
      }),
  );
  if (!grid.length) return "";
  const w = Math.max(...grid.map((r) => r.length));
  const line = (r: string[]) => "| " + Array.from({ length: w }, (_, i) => r[i] ?? "").join(" | ") + " |";
  return [line(grid[0]), "| " + Array(w).fill("---").join(" | ") + " |", ...grid.slice(1).map(line)].join("\n");
}

function listMd(list: Element, depth: number): string {
  const ordered = list.tagName.toLowerCase() === "ol";
  let n = 0;
  const out: string[] = [];
  for (const li of list.children) {
    if (li.tagName.toLowerCase() !== "li") continue;
    n++;
    const own = [...li.childNodes].filter(
      (c) => !(c.nodeType === Node.ELEMENT_NODE && /^(ul|ol)$/i.test((c as Element).tagName)),
    );
    out.push("  ".repeat(depth) + (ordered ? `${n}. ` : "- ") + own.map(inline).join("").trim());
    for (const sub of li.children) if (/^(ul|ol)$/i.test(sub.tagName)) out.push(listMd(sub, depth + 1));
  }
  return out.join("\n");
}

function blockMd(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) return "#".repeat(Number(tag[1])) + " " + inline(el).replace(/\n+/g, " ").trim();
  if (tag === "table") return tableMd(el);
  if (tag === "ul" || tag === "ol") return listMd(el, 0);
  if (tag === "blockquote")
    return blockChildren(el)
      .split("\n")
      .map((l) => "> " + l)
      .join("\n");
  if (tag === "div" || tag === "section") return blockChildren(el);
  return inline(el).trim();
}

const blockChildren = (el: Element) => [...el.children].map(blockMd).filter(Boolean).join("\n\n");

/** DOCX → 网页（没有消毒过）。 */
export function docxHtml(bytes: Uint8Array) {
  return mammoth.convertToHtml({
    arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  });
}

/** DOCX → 按标题切段的 Markdown。标题层级来自 Word 的「标题 1–6」样式。 */
export async function docxToSections(bytes: Uint8Array): Promise<DocxResult> {
  const r = await docxHtml(bytes);
  const doc = new DOMParser().parseFromString(`<body>${r.value}</body>`, "text/html");
  const sections: DocSection[] = [];
  let cur: { level: number; title: string; parts: string[] } = { level: 0, title: "开头", parts: [] };
  const flush = () => {
    const md = cur.parts.filter(Boolean).join("\n\n");
    if (cur.level > 0 || visible(md)) sections.push({ level: cur.level, title: cur.title, md, chars: visible(md) });
  };
  for (const el of doc.body.children) {
    const m = /^h([1-6])$/i.exec(el.tagName);
    if (m) {
      flush();
      const title = inline(el).replace(/\s+/g, " ").trim() || "（无标题）";
      cur = { level: Number(m[1]), title, parts: [blockMd(el)] };
    } else cur.parts.push(blockMd(el));
  }
  flush();
  const warnings = r.messages.filter((x) => x.type === "warning" || x.type === "error").map((x) => x.message);
  return { sections, warnings, html: r.value };
}

// ---------------- 表格 ----------------

export interface SheetInfo {
  name: string;
  ref: string | null;
  rows: number;
  cols: number;
  merges: number;
  formulas: number;
  hidden: boolean;
}
export interface BookResult {
  book: XLSX.WorkBook;
  sheets: SheetInfo[];
}

/** data 是字符串时按 CSV 读（fs 为分隔符，TSV 传 "\t"），原样保留文字，不把「1/2」之类猜成日期。 */
export function readBook(data: Uint8Array | string, fs?: string): BookResult {
  const book =
    typeof data === "string"
      ? XLSX.read(data, { type: "string", raw: true, dense: false, ...(fs ? { FS: fs } : {}) })
      : XLSX.read(data, { type: "array", cellFormula: true, cellNF: false, cellStyles: false });
  const sheets = book.SheetNames.map((name, i): SheetInfo => {
    const ws = book.Sheets[name];
    const ref = ws?.["!ref"] ?? null;
    const r = ref ? XLSX.utils.decode_range(ref) : null;
    let formulas = 0;
    if (ws) for (const k in ws) if (k[0] !== "!" && (ws[k] as XLSX.CellObject).f) formulas++;
    return {
      name,
      ref,
      rows: r ? r.e.r - r.s.r + 1 : 0,
      cols: r ? r.e.c - r.s.c + 1 : 0,
      merges: ws?.["!merges"]?.length ?? 0,
      formulas,
      hidden: !!book.Workbook?.Sheets?.[i]?.Hidden,
    };
  });
  return { book, sheets };
}

/** 规范化用户输入的区域，比如 "a1:d20"、"B:D"、"3:10"；不合法返回 null。会裁到表的实际范围内。 */
export function normRange(input: string, sheetRef: string | null): string | null {
  if (!sheetRef) return null;
  const full = XLSX.utils.decode_range(sheetRef);
  const t = input.trim().toUpperCase().replace(/\s+/g, "").replace(/：/g, ":");
  if (!t) return null;
  let s: XLSX.Range;
  if (/^[A-Z]{1,3}:[A-Z]{1,3}$/.test(t)) {
    const [a, b] = t.split(":");
    s = { s: { r: full.s.r, c: XLSX.utils.decode_col(a) }, e: { r: full.e.r, c: XLSX.utils.decode_col(b) } };
  } else if (/^\d+:\d+$/.test(t)) {
    const [a, b] = t.split(":").map(Number);
    if (!a || !b) return null;
    s = { s: { r: a - 1, c: full.s.c }, e: { r: b - 1, c: full.e.c } };
  } else if (/^[A-Z]{1,3}\d+(:[A-Z]{1,3}\d+)?$/.test(t)) {
    s = XLSX.utils.decode_range(t.includes(":") ? t : `${t}:${t}`);
  } else return null;
  const lo = (x: number, y: number) => Math.min(x, y),
    hi = (x: number, y: number) => Math.max(x, y);
  const r: XLSX.Range = {
    s: { r: hi(lo(s.s.r, s.e.r), full.s.r), c: hi(lo(s.s.c, s.e.c), full.s.c) },
    e: { r: lo(hi(s.s.r, s.e.r), full.e.r), c: lo(hi(s.s.c, s.e.c), full.e.c) },
  };
  if (r.s.r > r.e.r || r.s.c > r.e.c) return null;
  return XLSX.utils.encode_range(r);
}

/**
 * 选区矩形面积上限，只为防一种情况：!ref 写到 XFD1048576 的稀疏表，逐格遍历会卡死界面。
 * 发多少内容由后面的 10 万字上限管，这里不管。
 */
export const SHEET_MAX_CELLS = 500_000;

/** 计算规范化选区的总单元格数。 */
export function rangeCellCount(range: string): number {
  const r = XLSX.utils.decode_range(range);
  return Math.max(0, r.e.r - r.s.r + 1) * Math.max(0, r.e.c - r.s.c + 1);
}

/** 默认区域：表的前 maxRows 行；列数只在超出面积上限时才截。 */
export function defaultRange(sheetRef: string | null, maxRows = 200): string | null {
  if (!sheetRef) return null;
  const r = XLSX.utils.decode_range(sheetRef);
  r.e.r = Math.min(r.e.r, r.s.r + maxRows - 1);
  const rows = Math.max(1, r.e.r - r.s.r + 1);
  const maxCols = Math.max(1, Math.floor(SHEET_MAX_CELLS / rows));
  r.e.c = Math.min(r.e.c, r.s.c + maxCols - 1);
  return XLSX.utils.encode_range(r);
}

export interface SheetSlice {
  md: string;
  rows: number;
  cols: number;
  chars: number;
  formulas: number;
  merges: string[];
}

const cellStr = (c: XLSX.CellObject | undefined): string => {
  if (!c) return "";
  let v =
    c.w ??
    (c.v === undefined || c.v === null ? "" : c.v instanceof Date ? c.v.toISOString().slice(0, 10) : String(c.v));
  if (c.t === "e" && !c.w) v = "#ERR";
  return c.f ? `${v}（=${c.f}）` : v;
};

/** 取一个区域，转成 Markdown 表（第一行当表头）；公式单元格写成「值（=公式）」。 */
export function sliceSheet(book: XLSX.WorkBook, sheet: string, range: string): SheetSlice {
  const ws = book.Sheets[sheet];
  const r = XLSX.utils.decode_range(range);
  const totalCells = Math.max(0, r.e.r - r.s.r + 1) * Math.max(0, r.e.c - r.s.c + 1);
  if (totalCells > SHEET_MAX_CELLS) {
    throw new Error(
      `选区太大（共 ${totalCells.toLocaleString()} 个单元格，上限 ${SHEET_MAX_CELLS.toLocaleString()}），请缩小区域`,
    );
  }
  const rows: string[][] = [];
  let formulas = 0;
  for (let R = r.s.r; R <= r.e.r; R++) {
    const row: string[] = [];
    for (let C = r.s.c; C <= r.e.c; C++) {
      const c = ws[XLSX.utils.encode_cell({ r: R, c: C })] as XLSX.CellObject | undefined;
      if (c?.f) formulas++;
      row.push(cellStr(c).replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim());
    }
    rows.push(row);
  }
  // 去掉末尾整行为空的行
  while (rows.length > 1 && rows[rows.length - 1].every((x) => !x)) rows.pop();
  const cols = r.e.c - r.s.c + 1;
  const head = Array.from({ length: cols }, (_, i) => XLSX.utils.encode_col(r.s.c + i));
  const line = (x: string[]) => "| " + x.join(" | ") + " |";
  // 表头用列字母，第一行数据照常放进表体，这样「哪一行哪一列」跟原表对得上
  const md = [
    line(["行", ...head]),
    line(Array(cols + 1).fill("---")),
    ...rows.map((x, i) => line([String(r.s.r + i + 1), ...x])),
  ].join("\n");
  const merges = (ws["!merges"] ?? [])
    .filter((m) => m.s.r <= r.e.r && m.e.r >= r.s.r && m.s.c <= r.e.c && m.e.c >= r.s.c)
    .map((m) => XLSX.utils.encode_range(m));
  return { md, rows: rows.length, cols, chars: visible(rows.flat().join("")), formulas, merges };
}

// ---------------- PPTX ----------------
// .pptx 是 zip 包：每页一个 ppt/slides/slideN.xml，顺序以 presentation.xml 的 sldIdLst 为准。
// 解压用 SheetJS 自带的 CFB（它读 xlsx 也靠这个），不另加依赖。

export interface SlideImage {
  path: string;
  ext: string;
  bytes: number;
}
export interface Slide {
  n: number;
  title: string;
  md: string;
  notes: string;
  chars: number;
  noteChars: number;
  hidden: boolean;
  images: SlideImage[];
}
export interface PptxResult {
  slides: Slide[];
  files: Map<string, Uint8Array>;
  warnings: string[];
}

type CfbEntry = { type: number; content?: ArrayLike<number> };
function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const z = XLSX.CFB.read(bytes, { type: "array" }) as { FullPaths: string[]; FileIndex: CfbEntry[] };
  const out = new Map<string, Uint8Array>();
  z.FullPaths.forEach((p, i) => {
    const e = z.FileIndex[i];
    if (e?.type !== 2 || !e.content) return;
    out.set(p.replace(/^Root Entry\//, ""), e.content instanceof Uint8Array ? e.content : Uint8Array.from(e.content));
  });
  return out;
}

const utf8 = new TextDecoder("utf-8");
const xmlOf = (files: Map<string, Uint8Array>, path: string): Document | null => {
  const b = files.get(path);
  if (!b) return null;
  const d = new DOMParser().parseFromString(utf8.decode(b), "application/xml");
  return d.getElementsByTagName("parsererror").length ? null : d;
};
const kids = (el: Element, local: string) => [...el.children].filter((c) => c.localName === local);
const kid = (el: Element, local: string) => kids(el, local)[0] as Element | undefined;
const desc = (el: Element | Document, local: string) => [...el.getElementsByTagNameNS("*", local)];
const rAttr = (el: Element, name: string) =>
  el.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", name) ??
  el.getAttribute("r:" + name);

/** 读 part 的关系表：rId → { 目标路径, 类型 }。 */
function relsOf(files: Map<string, Uint8Array>, part: string): Map<string, { target: string; type: string }> {
  const i = part.lastIndexOf("/");
  const dir = part.slice(0, i + 1);
  const doc = xmlOf(files, `${dir}_rels/${part.slice(i + 1)}.rels`);
  const out = new Map<string, { target: string; type: string }>();
  if (!doc) return out;
  for (const r of desc(doc, "Relationship")) {
    if (r.getAttribute("TargetMode") === "External") continue;
    const t = r.getAttribute("Target") || "";
    const segs = (t.startsWith("/") ? t.slice(1) : dir + t).split("/");
    const norm: string[] = [];
    for (const s of segs) {
      if (s === "..") norm.pop();
      else if (s && s !== ".") norm.push(s);
    }
    out.set(r.getAttribute("Id") || "", {
      target: norm.join("/"),
      type: (r.getAttribute("Type") || "").split("/").pop() || "",
    });
  }
  return out;
}

/** 一段文字：a:r / a:fld 里的 a:t，a:br 换行。 */
const paraText = (p: Element) =>
  [...p.children]
    .map((c) =>
      c.localName === "r" || c.localName === "fld"
        ? (kid(c, "t")?.textContent ?? "")
        : c.localName === "br"
          ? "\n"
          : "",
    )
    .join("")
    .replace(/[ \t ]+/g, " ")
    .trim();

function bodyLines(txBody: Element): string[] {
  const out: string[] = [];
  for (const p of kids(txBody, "p")) {
    const t = paraText(p);
    if (!t) continue;
    const lvl = Number(kid(p, "pPr")?.getAttribute("lvl") || 0);
    out.push(
      t
        .split("\n")
        .map((l) => "  ".repeat(lvl) + l)
        .join("\n"),
    );
  }
  return out;
}

function tableMdPptx(tbl: Element): string {
  const grid = kids(tbl, "tr").map((tr) =>
    kids(tr, "tc").map((tc) => {
      if (tc.getAttribute("hMerge") === "1" || tc.getAttribute("vMerge") === "1") return "";
      const tx = kid(tc, "txBody");
      return tx ? bodyLines(tx).join(" ").replace(/\s+/g, " ").replace(/\|/g, "\\|") : "";
    }),
  );
  if (!grid.length) return "";
  const w = Math.max(...grid.map((r) => r.length));
  const line = (r: string[]) => "| " + Array.from({ length: w }, (_, i) => r[i] ?? "").join(" | ") + " |";
  return [line(grid[0]), "| " + Array(w).fill("---").join(" | ") + " |", ...grid.slice(1).map(line)].join("\n");
}

/** 图表：取标题、类别和各系列的缓存值，转成一张小表。 */
function chartMd(doc: Document): string {
  const title = desc(doc, "title")[0];
  const name = title
    ? desc(title, "t")
        .map((t) => t.textContent)
        .join("")
        .trim()
    : "";
  const pts = (el: Element | undefined) => {
    const m = new Map<number, string>();
    if (el) for (const pt of desc(el, "pt")) m.set(Number(pt.getAttribute("idx")), kid(pt, "v")?.textContent ?? "");
    return m;
  };
  const series = desc(doc, "ser").map((s) => ({
    name: (kid(s, "tx") && desc(kid(s, "tx")!, "v")[0]?.textContent) || "",
    cat: pts(kid(s, "cat") ?? kid(s, "xVal")),
    val: pts(kid(s, "val") ?? kid(s, "yVal")),
  }));
  const head = `［图表${name ? "：" + name : ""}］`;
  if (!series.length) return head;
  const n = Math.min(200, Math.max(...series.map((s) => Math.max(s.cat.size, s.val.size))));
  const cats = series[0].cat;
  const rows = Array.from({ length: n }, (_, i) => [
    cats.get(i) ?? String(i + 1),
    ...series.map((s) => s.val.get(i) ?? ""),
  ]);
  const line = (r: string[]) => "| " + r.map((x) => x.replace(/\|/g, "\\|")).join(" | ") + " |";
  return [
    head,
    line(["类别", ...series.map((s, i) => s.name || `系列 ${i + 1}`)]),
    line(Array(series.length + 1).fill("---")),
    ...rows.map(line),
  ].join("\n");
}

const PH_TITLE = new Set(["title", "ctrTitle"]);

export function pptxToSlides(bytes: Uint8Array): PptxResult {
  const files = unzip(bytes);
  const warnings: string[] = [];
  const pres = xmlOf(files, "ppt/presentation.xml");
  if (!pres) throw new Error("不是有效的 .pptx（找不到 presentation.xml）");
  const presRels = relsOf(files, "ppt/presentation.xml");
  let parts = desc(pres, "sldId")
    .map((s) => presRels.get(rAttr(s, "id") || "")?.target)
    .filter((t): t is string => !!t && files.has(t));
  if (!parts.length) {
    parts = [...files.keys()]
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((x, y) => Number(/(\d+)\.xml$/.exec(x)![1]) - Number(/(\d+)\.xml$/.exec(y)![1]));
  }
  const slides = parts.map((part, i): Slide => {
    const doc = xmlOf(files, part);
    const rels = relsOf(files, part);
    const blocks: string[] = [];
    const images: SlideImage[] = [];
    let title = "";
    const seenImg = new Set<string>();
    const walk = (parent: Element) => {
      for (const el of parent.children) {
        switch (el.localName) {
          case "sp": {
            const tx = kid(el, "txBody");
            if (!tx) break;
            const lines = bodyLines(tx);
            if (!lines.length) break;
            const ph = desc(el, "ph")[0];
            if (!title && ph && PH_TITLE.has(ph.getAttribute("type") || "")) {
              title = lines.join(" ").replace(/\s+/g, " ");
              blocks.push("## " + title);
            } else blocks.push(lines.join("\n"));
            break;
          }
          case "grpSp":
            walk(el);
            break;
          case "AlternateContent": {
            const c = kid(el, "Choice") ?? kid(el, "Fallback");
            if (c) walk(c);
            break;
          }
          case "graphicFrame": {
            const tbl = desc(el, "tbl")[0];
            if (tbl) {
              const md = tableMdPptx(tbl);
              if (md) blocks.push(md);
              break;
            }
            const ch = desc(el, "chart")[0];
            if (ch) {
              const t = rels.get(rAttr(ch, "id") || "")?.target;
              const cd = t ? xmlOf(files, t) : null;
              blocks.push(cd ? chartMd(cd) : "［图表］");
              break;
            }
            const dgm = desc(el, "relIds")[0];
            if (dgm) {
              const t = rels.get(rAttr(dgm, "dm") || "")?.target;
              const dd = t ? xmlOf(files, t) : null;
              const txt = dd
                ? desc(dd, "t")
                    .map((x) => (x.textContent || "").trim())
                    .filter(Boolean)
                : [];
              blocks.push(txt.length ? "［SmartArt］\n" + txt.join("\n") : "［SmartArt］");
            }
            break;
          }
          case "pic": {
            const blip = desc(el, "blip")[0];
            const t = blip ? rels.get(rAttr(blip, "embed") || "")?.target : undefined;
            if (t && !seenImg.has(t) && files.has(t)) {
              seenImg.add(t);
              images.push({
                path: t,
                ext: (/\.([^./]+)$/.exec(t)?.[1] || "").toLowerCase(),
                bytes: files.get(t)!.length,
              });
            }
            break;
          }
        }
      }
    };
    const tree = doc ? desc(doc, "spTree")[0] : undefined;
    if (!doc) warnings.push(`第 ${i + 1} 页读不出来`);
    if (tree) walk(tree);
    if (!title)
      title =
        blocks
          .find((b) => !b.startsWith("［") && !b.startsWith("|"))
          ?.split("\n")[0]
          .trim()
          .slice(0, 60) || "";
    let notes = "";
    const nt = [...rels.values()].find((r) => r.type === "notesSlide")?.target;
    const nd = nt ? xmlOf(files, nt) : null;
    if (nd) {
      const body = desc(nd, "sp").find((sp) => (desc(sp, "ph")[0]?.getAttribute("type") || "") === "body");
      const tx = body && kid(body, "txBody");
      if (tx) notes = bodyLines(tx).join("\n");
    }
    const md = blocks.join("\n\n");
    return {
      n: i + 1,
      title,
      md,
      notes,
      chars: visible(md.replace(/^## /gm, "")),
      noteChars: visible(notes),
      hidden: doc?.documentElement.getAttribute("show") === "0",
      images,
    };
  });
  return { slides, files, warnings };
}
