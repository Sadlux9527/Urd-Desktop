// 附件提取：按类型分派。PDF 走原生通道 doc.pdf / doc.ocr / doc.render；DOCX、XLSX、CSV 用 fs.read 读字节，
// 交给懒加载的 office.ts（mammoth、SheetJS）；PPTX 也在 office.ts 里解；TXT、MD 直接解码。图片不在这里，照旧走 read_attachment。
import * as native from "../native";
import { IMAGE_LIMIT, IMAGE_MIME, shrink, type Img } from "./image";
import type { BookResult, DocSection, PptxResult, SheetInfo, Slide } from "./office";

export type AttachKind = "pdf" | "docx" | "pptx" | "sheet" | "csv" | "text";
export type AttachStatus = "reading" | "ok" | "partial" | "scan" | "failed";

export interface PdfPage {
  page: number;
  text: string;
  chars: number;
  ocr?: number;
  ocrErr?: string;
  blank?: boolean;
}

export interface Att {
  id: string;
  name: string;
  path?: string; // 没有原生通道、从网页拖进来的只有 File，没有路径
  kind: AttachKind;
  size: number;
  status: AttachStatus;
  error?: string;
  notes: string[]; // 部分成功的原因、提示
  // PDF、PPTX
  pageCount?: number;
  pages?: PdfPage[];
  pageSpec?: string; // 空 = 全部
  withImages?: boolean; // PDF：附上选中页的图；PPTX：附上选中页里的图片（共用 6 张上限）
  autoImages?: boolean; // PDF：看不清的页自动附图，没设就是开
  ocrRun?: boolean; // 要不要识别没有文字的页；没设时扫描件自动识别，其余等用户点
  // PPTX
  slides?: Slide[];
  withNotes?: boolean;
  ocrBusy?: boolean;
  ocrDone?: number;
  // DOCX
  sections?: DocSection[];
  picked?: boolean[];
  // 表格
  sheets?: SheetInfo[];
  sheet?: string;
  range?: string;
  // 文本
  text?: string;
  lineSpec?: string;
}

/** 一次发送的正文上限（输入的字 + 所有附件块）。 */
export const SEND_LIMIT = 100_000;
/** 「附上这几页的图」最多几张，和输入框图片附件共用这个上限。 */
export { IMAGE_LIMIT };

export const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp"];
const KINDS: Record<string, AttachKind> = {
  pdf: "pdf",
  docx: "docx",
  pptx: "pptx",
  ppsx: "pptx",
  potx: "pptx",
  pptm: "pptx",
  xlsx: "sheet",
  xlsm: "sheet",
  xls: "sheet",
  ods: "sheet",
  csv: "csv",
  tsv: "csv",
  txt: "text",
  md: "text",
  markdown: "text",
  log: "text",
  json: "text",
  yaml: "text",
  yml: "text",
  xml: "text",
};
export const ACCEPT_EXTS = Object.keys(KINDS);

export const extOf = (name: string) => (/\.([^./\\]+)$/.exec(name)?.[1] || "").toLowerCase();

/** 这个文件交给谁：image 走原来的图片附件，null 不支持（unsupportedHint 给原因）。 */
export function kindOf(name: string): AttachKind | "image" | null {
  const e = extOf(name);
  if (IMAGE_EXTS.includes(e)) return "image";
  return KINDS[e] ?? null;
}

export function unsupportedHint(name: string): string {
  const e = extOf(name);
  if (e === "doc") return `${name}：旧版 Word（.doc）读不了，请在 Word 里另存为 .docx 再拖进来。`;
  if (e === "ppt" || e === "pps")
    return `${name}：旧版 PowerPoint（.${e}）读不了，请在 PowerPoint 里另存为 .pptx 再拖进来。`;
  if (e === "key") return `${name}：请先在 Keynote 里导出成 PowerPoint（.pptx）或 PDF。`;
  if (e === "pages" || e === "numbers")
    return `${name}：请先在 ${e === "pages" ? "Pages" : "Numbers"} 里导出成 ${e === "pages" ? "DOCX 或 PDF" : "XLSX 或 CSV"}。`;
  if (!e) return `${name}：认不出文件类型（没有扩展名）。文件夹也不能直接附上。`;
  return `${name}：不支持 .${e}。可以附 PDF、DOCX、PPTX、XLSX、CSV、TXT、MD 和图片。`;
}

const visible = (s: string) => s.replace(/\s+/g, "").length;
let seq = 0;
export const newId = () => `att-${Date.now().toString(36)}-${++seq}`;

// ---- office.ts 懒加载 ----
type Office = typeof import("./office");
let officeP: Promise<Office> | null = null;
let office: Office | null = null;
export function loadOffice(): Promise<Office> {
  if (!officeP)
    officeP = import("./office")
      .then((m) => (office = m))
      .catch((e) => {
        officeP = null;
        throw e;
      });
  return officeP;
}
/** 已经加载过的 office 模块（表格附件存在时一定已加载）。 */
export const officeNow = () => office;

/** 表格工作簿不进 React 状态，按附件 id 放在这里。 */
export const books = new Map<string, BookResult>();
/** PPTX 解开的文件（图片字节）同样不进状态。 */
export const decks = new Map<string, PptxResult["files"]>();

// ---- 文本解码：UTF-8 BOM / UTF-16 BOM / 严格 UTF-8，不行就按 GB18030（GBK 的超集） ----
export function decodeText(bytes: Uint8Array): { text: string; encoding: string } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "UTF-8 BOM" };
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "UTF-16LE" };
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "UTF-16BE" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "UTF-8" };
  } catch {
    /* 不是 UTF-8 */
  }
  try {
    return { text: new TextDecoder("gb18030").decode(bytes), encoding: "GBK" };
  } catch {
    /* WebView 不认 gb18030 */
  }
  return { text: new TextDecoder("utf-8").decode(bytes), encoding: "UTF-8（有乱码）" };
}

/** 读文件字节：有路径走原生通道，没有就用拖进来的 File。 */
async function bytesOf(src: { path?: string; file?: File }, max: number): Promise<Uint8Array> {
  if (src.path) return native.readFile(src.path, max);
  if (src.file) {
    if (src.file.size > max) throw new Error(`文件太大（${fmtSize(src.file.size)}，上限 ${fmtSize(max)}）`);
    return new Uint8Array(await src.file.arrayBuffer());
  }
  throw new Error("没有文件");
}

export function fmtSize(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
}

const READ_MAX = 64 * 1024 * 1024;

/** 页面不到 5 个字算「没有文字」（扫描件偶尔带几个页眉字符；封面只有一行标题不算）；
 *  整份 0 字或超过一半的页没有文字就是扫描件。 */
export const SCAN_PAGE_CHARS = 5;

/** 提取一个附件，返回填好内容的新状态（status 不再是 reading）。不抛异常，失败写进 status/error。 */
export async function extract(a: Att, src: { path?: string; file?: File }): Promise<Att> {
  try {
    switch (a.kind) {
      case "pdf": {
        if (!src.path) throw new Error("PDF 要用原生通道读，请从 C2 里拖入，或用「+」→ 添加文件");
        const info = await native.pdfInfo(src.path, { text: true });
        const pages: PdfPage[] = info.pages.map((p) => ({ page: p.page, text: p.text ?? "", chars: p.chars }));
        const empty = pages.filter((p) => p.chars < SCAN_PAGE_CHARS);
        const total = pages.reduce((n, p) => n + p.chars, 0);
        const scanned = total === 0 || empty.length > pages.length / 2;
        const notes: string[] = [];
        if (info.truncated) notes.push(`文字太多，只读到第 ${pages.length} 页`);
        if (!scanned && empty.length)
          notes.push(`第 ${pageList(empty.map((p) => p.page))} 页几乎没有文字，可能是图片，可以识别文字`);
        if (info.encrypted) notes.push("PDF 有加密（已用空密码打开）");
        return {
          ...a,
          pageCount: info.pageCount,
          pages,
          pageSpec: "",
          status: scanned ? "scan" : info.truncated || empty.length ? "partial" : "ok",
          notes: scanned
            ? [total === 0 ? "没有文字层，是扫描件或图片" : `${empty.length}/${pages.length} 页没有文字，像扫描件`]
            : notes,
        };
      }
      case "docx": {
        const [bytes, off] = await Promise.all([bytesOf(src, READ_MAX), loadOffice()]);
        const r = await off.docxToSections(bytes);
        const real = r.warnings.filter((w) => !/^Unrecognised (paragraph|run|table) style/i.test(w));
        const chars = r.sections.reduce((n, s) => n + s.chars, 0);
        if (!chars) return { ...a, status: "failed", error: "文档里没有读到文字", notes: [] };
        return {
          ...a,
          sections: r.sections,
          picked: r.sections.map(() => true),
          status: real.length ? "partial" : "ok",
          notes: real.length ? [`有 ${real.length} 处内容没转出来（${real[0].slice(0, 60)}…）`] : [],
        };
      }
      case "pptx": {
        const [bytes, off] = await Promise.all([bytesOf(src, READ_MAX), loadOffice()]);
        const r = off.pptxToSlides(bytes);
        if (!r.slides.length) return { ...a, status: "failed", error: "演示文稿里没有幻灯片", notes: [] };
        const chars = r.slides.reduce((n, s) => n + s.chars + s.noteChars, 0);
        const imgs = r.slides.reduce((n, s) => n + s.images.length, 0);
        if (!chars && !imgs) return { ...a, status: "failed", error: "演示文稿里没有读到文字，也没有图片", notes: [] };
        decks.set(a.id, r.files);
        const bare = r.slides.filter((s) => !s.chars && s.images.length).map((s) => s.n);
        const notes = [...r.warnings];
        if (bare.length) notes.push(`第 ${pageList(bare)} 页只有图片，要让 Claude 看图请勾「附上这几页里的图片」`);
        return {
          ...a,
          slides: r.slides,
          pageCount: r.slides.length,
          pageSpec: "",
          withNotes: r.slides.some((s) => s.noteChars > 0),
          withImages: false,
          status: r.warnings.length ? "partial" : "ok",
          notes,
        };
      }
      case "sheet":
      case "csv": {
        const [bytes, off] = await Promise.all([bytesOf(src, READ_MAX), loadOffice()]);
        let book: BookResult;
        const notes: string[] = [];
        if (a.kind === "csv") {
          const d = decodeText(bytes);
          if (d.encoding !== "UTF-8" && d.encoding !== "UTF-8 BOM") notes.push(`按 ${d.encoding} 编码读取`);
          book = off.readBook(d.text, extOf(a.name) === "tsv" ? "\t" : undefined);
        } else book = off.readBook(bytes);
        const shown = book.sheets.filter((s) => s.ref);
        if (!shown.length) return { ...a, status: "failed", error: "表里没有数据", notes: [] };
        books.set(a.id, book);
        const first = shown.find((s) => !s.hidden) ?? shown[0];
        return {
          ...a,
          sheets: book.sheets,
          sheet: first.name,
          range: off.defaultRange(first.ref) ?? undefined,
          status: "ok",
          notes,
        };
      }
      case "text": {
        const bytes = await bytesOf(src, 16 * 1024 * 1024);
        const d = decodeText(bytes);
        const notes =
          d.encoding.startsWith("UTF-8") && !d.encoding.includes("乱码") ? [] : [`按 ${d.encoding} 编码读取`];
        if (!visible(d.text)) return { ...a, status: "failed", error: "文件是空的", notes: [] };
        return { ...a, text: d.text, lineSpec: "", status: d.encoding.includes("乱码") ? "partial" : "ok", notes };
      }
    }
  } catch (e) {
    return { ...a, status: "failed", error: e instanceof Error ? e.message : String(e), notes: [] };
  }
}

// ---- 页码 / 行号范围 ----

/** "1-3, 5, 8-" → [1,2,3,5,8,…,max]；空串 = 全部；不合法返回 null。 */
export function parseSpec(spec: string, max: number): number[] | null {
  const t = spec
    .replace(/[，、；;]/g, ",")
    .replace(/[－—–~～至到]/g, "-")
    .replace(/\s+/g, "");
  if (!t) return Array.from({ length: max }, (_, i) => i + 1);
  const out = new Set<number>();
  for (const part of t.split(",")) {
    if (!part) continue;
    const m = /^(\d*)-(\d*)$/.exec(part);
    if (m) {
      const a = m[1] ? Number(m[1]) : 1,
        b = m[2] ? Number(m[2]) : max;
      if (!a || a > b) return null;
      for (let i = a; i <= Math.min(b, max); i++) out.add(i);
    } else if (/^\d+$/.test(part)) {
      const n = Number(part);
      if (!n || n > max) return null;
      out.add(n);
    } else return null;
  }
  return out.size ? [...out].sort((x, y) => x - y) : null;
}

/** [1,2,3,5] → "1–3、5" */
export function pageList(ns: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < ns.length; i++) {
    let j = i;
    while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
    out.push(j > i ? `${ns[i]}–${ns[j]}` : String(ns[i]));
    i = j;
  }
  return out.join("、");
}

// ---- 扫描件：识别文字、渲染页面 ----

/** 平均置信度低于这个的页标黄。系统文字识别（Vision 精确模式）给的置信度基本只有 0.3 / 0.5 / 1 三档，
 *  清楚的中文页平均也常是 0.5，所以线划在 0.45：一页里一半以上的行是 0.3 才标。 */
export const OCR_WARN = 0.45;

/** 识别过、没报错，但置信度低或者一个字都没认出来的页。空白页不算。 */
export const ocrLow = (p: PdfPage) =>
  p.ocr !== undefined && !p.ocrErr && !p.blank && (p.chars === 0 || p.ocr < OCR_WARN);
const unread = (p: PdfPage) => p.chars < SCAN_PAGE_CHARS && p.ocr === undefined;

/** 识别一页。不抛异常，失败写进 ocrErr。 */
export async function ocrPage(path: string, n: number): Promise<PdfPage> {
  try {
    const r = await native.ocr(path, n),
      chars = visible(r.text);
    return { page: n, text: r.text, chars, ocr: r.avgConfidence, ...(!chars && r.blank ? { blank: true } : {}) };
  } catch (e) {
    return { page: n, text: "", chars: 0, ocr: 0, ocrErr: e instanceof Error ? e.message : String(e) };
  }
}

const selected = (a: Att) => {
  const max = a.pageCount ?? 0;
  return (parseSpec(a.pageSpec ?? "", max) ?? parseSpec("", max)!).flatMap((n) => a.pages?.[n - 1] ?? []);
};
/** 选中的页里还没识别的 */
export const ocrTodo = (a: Att) =>
  a.kind === "pdf" && a.path
    ? selected(a)
        .filter(unread)
        .map((p) => p.page)
    : [];
/** 该识别、还没识别完 */
export const ocrPending = (a: Att) => (a.ocrRun ?? a.status === "scan") && ocrTodo(a).length > 0;

/** 一页一页识别，直到选中的页都识别过、点了停止或附件没了。中途改页码，从改过的里面接着挑。 */
export async function runOcr(get: () => Att | undefined, update: (fn: (a: Att) => Att) => void): Promise<void> {
  if (get()?.ocrBusy) return;
  update((x) => ({ ...x, ocrBusy: true }));
  for (let a = get(); a && ocrPending(a); a = get()) {
    const p = await ocrPage(a.path!, ocrTodo(a)[0]);
    update((x) => ({ ...x, pages: x.pages?.map((o) => (o.page === p.page ? p : o)), ocrDone: (x.ocrDone ?? 0) + 1 }));
  }
  update((x) => ({ ...x, ocrBusy: false }));
}

// ---- 附哪几页的图 ----

/** 选中页里不重复的图片数（不扣小图标，要解码才知道大小）。 */
export const pptxImageCount = (a: Att) =>
  new Set(
    (parseSpec(a.pageSpec ?? "", a.pageCount ?? 0) ?? []).flatMap((n) =>
      (a.slides?.[n - 1]?.images ?? []).map((i) => i.path),
    ),
  ).size;

/** 6 张的名额怎么分，used 是输入框里已经有的图。PDF 给页码，PPTX 给张数。
 *  先给识别失败、没认出字的页，再给识别把握低的页；然后是用户勾了附图的；最后是扫描件，放得下就全附，放不下只补还没识别的页。 */
export function pagesToAttach(
  atts: Att[],
  used: number,
): { pages: Record<string, number[]>; slides: Record<string, number> } {
  let room = Math.max(0, IMAGE_LIMIT - used);
  const pages: Record<string, number[]> = {},
    slides: Record<string, number> = {};
  const take = (a: Att, ns: number[]) => {
    for (const n of ns)
      if (room && !pages[a.id]?.includes(n)) {
        (pages[a.id] ??= []).push(n);
        room--;
      }
  };
  const pdfs = atts.filter(
    (a) => a.kind === "pdf" && a.path && a.pages && parseSpec(a.pageSpec ?? "", a.pageCount ?? 0),
  );
  const auto = pdfs.filter((a) => a.autoImages !== false);
  const rank = (p: PdfPage) => (p.chars ? p.ocr! : -1);
  pdfs
    .filter((a) => a.autoImages !== false || a.withImages)
    .flatMap((a) =>
      selected(a)
        .filter((p) => p.ocrErr || ocrLow(p))
        .map((p) => ({ a, p })),
    )
    .sort((x, y) => rank(x.p) - rank(y.p))
    .forEach(({ a, p }) => take(a, [p.page]));
  for (const a of atts) {
    if (!a.withImages) continue;
    if (a.kind === "pptx") {
      slides[a.id] = Math.min(room, pptxImageCount(a));
      room -= slides[a.id];
    } else if (pdfs.includes(a))
      take(
        a,
        selected(a).map((p) => p.page),
      );
  }
  for (const a of auto) {
    if (a.status !== "scan") continue;
    const left = selected(a).filter(
      (p) => (p.ocr !== undefined || unread(p)) && !p.blank && !pages[a.id]?.includes(p.page),
    );
    take(
      a,
      (left.length <= room ? left : left.filter(unread)).map((p) => p.page),
    );
  }
  for (const ns of Object.values(pages)) ns.sort((x, y) => x - y);
  return { pages, slides };
}

// ---- PPTX 里的图片 ----

const PAGE_IMAGE = { maxSide: 1568, maxBytes: 1_500_000, quality: 0.85 };
/** 小于 48 像素的多半是图标、logo，不算。 */
const SLIDE_IMAGE = { ...PAGE_IMAGE, minSide: 48 };

/** 选中页里的图片（去重、跳过小图标和 EMF/WMF 这类矢量图），按页顺序，最多 limit 张。 */
export async function slideImages(a: Att, limit: number): Promise<{ images: Img[]; skipped: number }> {
  const files = decks.get(a.id);
  const sel = parseSpec(a.pageSpec ?? "", a.pageCount ?? 0) ?? [];
  const images: Img[] = [];
  let skipped = 0;
  if (!files || !a.slides) return { images, skipped };
  const seen = new Set<string>();
  for (const n of sel) {
    for (const img of a.slides[n - 1]?.images ?? []) {
      if (seen.has(img.path)) continue;
      seen.add(img.path);
      const mime = IMAGE_MIME[img.ext];
      const bytes = files.get(img.path);
      if (!mime || !bytes) {
        skipped++;
        continue;
      }
      if (images.length >= limit) {
        skipped++;
        continue;
      }
      try {
        const out = await shrink(bytes, mime, SLIDE_IMAGE);
        if (out) images.push(out);
        else skipped++;
      } catch {
        skipped++;
      }
    }
  }
  return { images, skipped };
}

/** 页面图最长边 1568：再大 Claude 那边也会缩。上方写着文件名和页码，不靠图片的先后顺序对应。画不出来的页跳过，返回真的画出来的页码。 */
export async function renderPages(a: Att, pages: number[]): Promise<{ images: Img[]; pages: number[] }> {
  const out: { images: Img[]; pages: number[] } = { images: [], pages: [] };
  const name = a.name.length > 40 ? `${a.name.slice(0, 28)}…${a.name.slice(-10)}` : a.name;
  for (const n of pages) {
    try {
      const r = await native.renderPage(a.path!, n, 20, { maxSide: PAGE_IMAGE.maxSide, label: `${name}  第 ${n} 页` });
      out.images.push((await shrink(native.b64ToBytes(r.png), "image/png", PAGE_IMAGE))!); // 扫描件的 PNG 常有好几 MB
      out.pages.push(n);
    } catch {
      /* 调用方对比页码，说哪页没附上 */
    }
  }
  return out;
}
