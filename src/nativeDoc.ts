// 壳里的 doc.pdf / doc.render / doc.ocr。老补丁用 PDFKit + Vision 在原生层做（tools/c2ui/c2native-doc.m），
// 壳要跨 macOS / Windows，所以 PDF 解析和渲染放到前端用 pdfjs，OCR 交给 Rust 的 ocr.image（系统自带识别）。
// 返回结构和老补丁一致，native.ts 的 pdfInfo / renderPage / ocr 不用改。
// 用 legacy 版：标准版要 Chromium 140+（用到 Uint8Array.toHex 等），Windows 上 WebView2 没更新的电脑打不开 PDF。
// legacy 版只在缺这些功能时补上，新引擎照样用原生的。PdfView 也要从这里拿，别混用两套。
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { bytesToB64, call, readFile, type FsStat, type OcrResult, type PdfInfo } from "./native";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const TEXT_MAX = 4 * 1024 * 1024;
const RENDER_MAX = 2000;
const OCR_MAX = 3000;
const PDF_MAX_BYTES = 512 * 1024 * 1024;

// cMap、标准字体、wasm 由 vite.config.ts 原样拷到 dist/pdfjs/
// 按本模块的地址算（打包后在 assets/ 下，dev 时在 /src/ 下，上一级都是根），不受页面所在目录影响
// import.meta.url 先放进变量：直接写在 new URL 第二个参数里会被 Vite 当成资源导入改写
const here = import.meta.url;
const asset = (dir: string) => new URL(`../pdfjs/${dir}/`, here).href;

// 同一个文件（路径 + 修改时间 + 大小不变）复用已打开的文档：附件解析会连着 doc.pdf → 多页 doc.render / doc.ocr
interface CachedPdf {
  key: string;
  doc: Promise<PDFDocumentProxy>;
  users: number;
}
let cache: CachedPdf | null = null;

function releasePdf(entry: CachedPdf) {
  if (cache !== entry && entry.users === 0) {
    void entry.doc.then((doc) => doc.loadingTask.destroy()).catch(() => {});
  }
}

async function withPdf<T>(path: string, use: (doc: PDFDocumentProxy) => Promise<T>): Promise<T> {
  const st = await call<FsStat>("fs.stat", { path });
  if (!st.exists || st.type !== "file") throw new Error("文件不存在或不是普通文件");
  const key = `${st.realpath || st.path}|${st.mtimeMs}|${st.size}`;
  if (cache?.key !== key) {
    const old = cache;
    const entry: CachedPdf = { key, doc: loadPdf(path), users: 0 };
    cache = entry;
    void entry.doc.catch(() => {
      if (cache === entry) cache = null;
    });
    if (old) releasePdf(old);
  }
  const entry = cache;
  entry.users++;
  try {
    return await use(await entry.doc);
  } finally {
    entry.users--;
    releasePdf(entry);
  }
}

/** 另开一份，用完自己 loadingTask.destroy()。文件页的预览用它：上面那份缓存会被下一个附件换掉。 */
export async function loadPdf(path: string): Promise<PDFDocumentProxy> {
  const data = await readFile(path, PDF_MAX_BYTES);
  const task = pdfjs.getDocument({
    data,
    cMapUrl: asset("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: asset("standard_fonts"),
    wasmUrl: asset("wasm"),
    iccUrl: asset("iccs"),
  });
  try {
    return await task.promise;
  } catch (e) {
    void task.destroy().catch(() => {});
    const name = (e as { name?: string })?.name;
    if (name === "PasswordException") throw new Error("PDF 有密码");
    if (name === "InvalidPDFException") throw new Error("不是 PDF 或打不开");
    throw e;
  }
}

// 不少 PDF（尤其 macOS 生成的）把“一 文 行 页”映射成康熙部首 / 部首补充字符，只还原这一段，全角标点不动
// 部首补充区里简化字形的那些 NFKC 不管，单独列
const SUPP: Record<string, string> = {
  "⻄": "西",
  "⻅": "见",
  "⻆": "角",
  "⻉": "贝",
  "⻋": "车",
  "⻓": "长",
  "⻔": "门",
  "⻘": "青",
  "⻚": "页",
  "⻛": "风",
  "⻜": "飞",
  "⻝": "食",
  "⻢": "马",
  "⻥": "鱼",
  "⻦": "鸟",
  "⻨": "麦",
  "⻩": "黄",
  "⻬": "齐",
  "⻮": "齿",
  "⻰": "龙",
  "⻳": "龟",
};
const fixRadicals = (s: string) => s.replace(/[⺀-⻿⼀-⿟]/gu, (c) => SUPP[c] ?? c.normalize("NFKC"));
const nonSpace = (s: string) => s.replace(/\s+/gu, "").length;
const int = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : d);

function docPdf(a: Record<string, unknown>): Promise<PdfInfo> {
  return withPdf(String(a.path ?? ""), (doc) => readPdfInfo(doc, a));
}

async function readPdfInfo(doc: PDFDocumentProxy, a: Record<string, unknown>): Promise<PdfInfo> {
  const count = doc.numPages;
  const from = Math.max(1, int(a.from, 1));
  const to = Math.min(count, int(a.to, count));
  const withText = a.text === undefined ? true : !!a.text;
  const pages: PdfInfo["pages"] = [];
  let total = 0;
  let truncated = false;
  for (let i = from; i <= to; i++) {
    const pg = await doc.getPage(i);
    const tc = await pg.getTextContent();
    let s = "";
    for (const it of tc.items) if ("str" in it) s += it.str + (it.hasEOL ? "\n" : "");
    s = fixRadicals(s);
    const [x0, y0, x1, y1] = pg.view;
    const d: PdfInfo["pages"][number] = {
      page: i,
      chars: nonSpace(s),
      w: Math.abs(x1 - x0),
      h: Math.abs(y1 - y0),
      rotation: pg.rotate,
    };
    if (withText) {
      if (total + s.length > TEXT_MAX) {
        s = s.slice(0, Math.max(0, TEXT_MAX - total));
        truncated = true;
      }
      total += s.length;
      d.text = s;
    }
    pages.push(d);
    pg.cleanup();
    if (truncated) break;
  }
  const meta = await doc.getMetadata().catch(() => null);
  const title = (meta?.info as { Title?: unknown } | undefined)?.Title;
  const perms = await doc.getPermissions().catch(() => null);
  return {
    pageCount: count,
    pages,
    truncated,
    title: typeof title === "string" ? title : "",
    encrypted: perms !== null,
  };
}

async function canvasPng(c: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
  if (!blob) throw new Error("PNG 编码失败");
  return bytesToB64(new Uint8Array(await blob.arrayBuffer()));
}

/** 整页没有明暗变化：双面扫描的空白背面。边上一圈不看，常有扫描的黑边。 */
function isBlank(canvas: HTMLCanvasElement): boolean {
  const n = 160,
    c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high";
  const mx = canvas.width * 0.06,
    my = canvas.height * 0.06;
  g.drawImage(canvas, mx, my, canvas.width - 2 * mx, canvas.height - 2 * my, 0, 0, n, n);
  const px = g.getImageData(0, 0, n, n).data;
  let lo = 255,
    hi = 0;
  for (let i = 0; i < px.length; i += 4) {
    const v = (px[i] * 2 + px[i + 1] * 5 + px[i + 2]) / 8;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return hi - lo < 24;
}

const LABEL_H = 40;

/** 画一页到白底画布，最长边不超过 maxSide。label 写在页面上方多出来的一条里，也算在 maxSide 以内。 */
function renderPdfPage(path: string, pageNo: number, scale: number, maxSide: number, label = "") {
  return withPdf(path, (doc) => renderPage(doc, pageNo, scale, maxSide, label));
}

async function renderPage(doc: PDFDocumentProxy, pageNo: number, scale: number, maxSide: number, label: string) {
  const top = label ? LABEL_H : 0;
  maxSide -= top;
  if (pageNo < 1 || pageNo > doc.numPages) throw new Error(`页码超出范围（共 ${doc.numPages} 页）`);
  const pg = await doc.getPage(pageNo);
  const base = pg.getViewport({ scale: 1 });
  let s = scale > 0 ? scale : 1;
  const side = Math.max(base.width, base.height);
  if (side * s > maxSide) s = maxSide / side;
  const vp = pg.getViewport({ scale: s, offsetY: top });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(vp.width));
  canvas.height = Math.max(1, Math.round(vp.height)) + top;
  // 默认的 display 方式一段段等 requestAnimationFrame，窗口最小化或被挡住时会一直等下去
  await pg.render({ canvas, viewport: vp, background: "#ffffff", intent: "print" }).promise;
  const blank = !label && isBlank(canvas);
  if (label) {
    const g = canvas.getContext("2d")!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#fff";
    g.fillRect(0, 0, canvas.width, top);
    g.fillStyle = "#000";
    g.font = "bold 24px system-ui, sans-serif";
    g.textBaseline = "middle";
    g.fillText(label, 10, top / 2, canvas.width - 20);
  }
  const png = await canvasPng(canvas);
  pg.cleanup();
  const out = { page: pageNo, pageCount: doc.numPages, width: canvas.width, height: canvas.height, png, blank };
  canvas.width = canvas.height = 0; // 早点放掉位图内存
  return out;
}

async function docRender(a: Record<string, unknown>) {
  const scale = typeof a.scale === "number" ? a.scale : 1.5;
  const maxSide =
    typeof a.maxSide === "number" ? Math.min(Math.max(Math.trunc(a.maxSide), 16), RENDER_MAX) : RENDER_MAX;
  return renderPdfPage(
    String(a.path ?? ""),
    int(a.page, 1),
    scale,
    maxSide,
    typeof a.label === "string" ? a.label : "",
  );
}

const isPdfBytes = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; // %PDF

/** 图片按 EXIF 方向摆正、缩到 OCR_MAX 以内，转 PNG。解不了（如 Windows 上的 HEIC）返回 null。 */
async function imagePng(bytes: Uint8Array): Promise<string | null> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: "from-image" });
  } catch {
    return null;
  }
  const k = Math.min(1, OCR_MAX / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * k));
  canvas.height = Math.max(1, Math.round(bmp.height * k));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const png = await canvasPng(canvas);
  canvas.width = canvas.height = 0;
  return png;
}

async function docOcr(a: Record<string, unknown>, timeoutMs: number): Promise<OcrResult> {
  const path = String(a.path ?? "");
  const extra = { languages: a.languages, fast: a.fast };
  const head = await call<{ b64: string }>("fs.read", { path, offset: 0, length: 8 });
  if (isPdfBytes(Uint8Array.from(atob(head.b64), (c) => c.charCodeAt(0)))) {
    const page = int(a.page, 1);
    const r = await renderPdfPage(path, page, 2, OCR_MAX);
    return { ...(await call<OcrResult>("ocr.image", { b64: r.png, page, ...extra }, timeoutMs)), blank: r.blank };
  }
  const png = await imagePng(await readFile(path));
  return call<OcrResult>("ocr.image", png ? { b64: png, page: 0, ...extra } : { path, page: 0, ...extra }, timeoutMs);
}

export const DOC_OPS = ["doc.pdf", "doc.render", "doc.ocr"] as const;

export function run(op: string, a: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  switch (op) {
    case "doc.pdf":
      return docPdf(a);
    case "doc.render":
      return docRender(a);
    case "doc.ocr":
      return docOcr(a, timeoutMs);
    default:
      return Promise.reject(new Error(`unknown op ${op}`));
  }
}
