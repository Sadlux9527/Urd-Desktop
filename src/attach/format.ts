// 附件拼进消息的格式。每份文件一个 <c2-attachment> 块，属性写明文件名、类型、路径、范围、字数、是否截断；
// 历史里按同样的格式认回来，显示成卡片而不是一大段文字。
import { splitFiles } from "../cloud/steps";
import { OCR_WARN, books, officeNow, pageList, parseSpec, type Att } from "./extract";

export interface Block {
  text: string;
  chars: number;
  range: string;
  truncated: string;
  error?: string;
}

const TAG = "c2-attachment";
const escAttr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/\n/g, " ");
const unescAttr = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
// 正文里碰巧有结束标签时拆开，免得提前收口
const escBody = (s: string) => s.replace(new RegExp(`</(${TAG})`, "gi"), "<\\/$1");

const KIND_LABEL: Record<string, string> = {
  pdf: "PDF",
  docx: "Word",
  pptx: "PPT",
  sheet: "表格",
  csv: "CSV",
  text: "文本",
  project: "项目",
  "project-source": "资料",
  pick: "元素",
  quote: "引用",
};
export const kindLabel = (k: string) => KIND_LABEL[k] ?? k;

const short = (titles: string[], n = 4) =>
  titles.slice(0, n).join("；") + (titles.length > n ? ` 等 ${titles.length} 段` : "");

const cache = new Map<string, Block>();

/** 按当前选择生成要发出去的块，pics 是附了图的页。结果按选择缓存，卡片每次渲染都可以调。 */
export function buildBlock(a: Att, pics: number[] = []): Block {
  const key = JSON.stringify([
    pics,
    a.id,
    a.status,
    a.pageSpec,
    a.ocrDone,
    a.ocrBusy,
    a.picked,
    a.sheet,
    a.range,
    a.lineSpec,
    a.pages?.length,
    a.withNotes,
    a.withImages,
  ]);
  const hit = cache.get(key);
  if (hit) return hit;
  const b = build(a, pics);
  if (cache.size > 200) cache.clear();
  cache.set(key, b);
  return b;
}

function build(a: Att, pics: number[]): Block {
  const none = (error: string): Block => ({ text: "", chars: 0, range: "", truncated: "", error });
  if (a.status === "reading") return none("还在读取");
  if (a.status === "failed") return none(a.error || "读取失败");
  let body = "",
    range = "",
    truncated = "";
  switch (a.kind) {
    case "pdf": {
      const all = a.pages ?? [];
      const max = a.pageCount ?? all.length;
      const want = parseSpec(a.pageSpec ?? "", max);
      if (!want) return none("页码写得不对，例如 1-3, 5");
      const got = want.filter((n) => all[n - 1]);
      if (got.length < want.length) truncated = `第 ${pageList(want.filter((n) => !all[n - 1]))} 页没读到`;
      const empty = got.filter((n) => all[n - 1].chars === 0 && all[n - 1].ocr === undefined);
      if (empty.length === got.length && !pics.length)
        return none(
          a.status !== "scan" ? "选中的页没有文字" : a.ocrBusy ? "还在识别文字" : "扫描件还没识别文字，也没有附图",
        );
      body = got
        .map((n) => {
          const p = all[n - 1];
          const tag = [
            p.ocrErr
              ? "OCR 识别失败"
              : p.blank
                ? "空白页"
                : p.ocr !== undefined && p.chars === 0
                  ? "OCR 没认出文字"
                  : p.ocr !== undefined
                    ? `OCR 识别，平均置信度 ${p.ocr.toFixed(2)}${p.ocr < OCR_WARN ? "，可能有错" : ""}`
                    : p.chars === 0
                      ? a.status === "scan"
                        ? "还没识别文字"
                        : "这页没有文字"
                      : "",
            pics.includes(n) ? "附了这页的图" : "",
          ]
            .filter(Boolean)
            .join("，");
          return `--- 第 ${n} 页${tag && `（${tag}）`} ---\n${p.text.trim()}`;
        })
        .join("\n\n");
      if (pics.length)
        body = `随消息附了第 ${pageList(pics)} 页的图，每张图上方写着文件名和页码。文字和图不一致时以图为准，看不清就直说，不要猜。\n\n${body}`;
      range = `第 ${pageList(got)} 页（共 ${max} 页）`;
      break;
    }
    case "pptx": {
      const slides = a.slides ?? [];
      const want = parseSpec(a.pageSpec ?? "", slides.length);
      if (!want) return none("页码写得不对，例如 1-3, 5");
      const on = want.map((n) => slides[n - 1]);
      const notes = !!a.withNotes && on.some((s) => s.noteChars > 0);
      const hasText = on.some((s) => s.chars || (notes && s.noteChars));
      const hasImg = on.some((s) => s.images.length);
      if (!hasText && !(a.withImages && hasImg))
        return none(hasImg ? "选中的页只有图片，请勾「附上这几页里的图片」" : "选中的页没有文字");
      body = on
        .map((s) => {
          const parts: string[] = [];
          if (s.md) parts.push(s.md);
          if (s.images.length)
            parts.push(
              a.withImages ? `［图片 ${s.images.length} 张，随消息附上］` : `［图片 ${s.images.length} 张，没发］`,
            );
          if (notes && s.notes) parts.push(`备注：\n${s.notes}`);
          if (!parts.length) parts.push("（这页没有文字）");
          return `--- 第 ${s.n} 页${s.hidden ? "（隐藏页）" : ""} ---\n${parts.join("\n\n")}`;
        })
        .join("\n\n");
      range =
        (want.length === slides.length ? "全部" : `第 ${pageList(want)} 页`) +
        `（共 ${slides.length} 页${notes ? "，含备注" : ""}）`;
      break;
    }
    case "docx": {
      const secs = a.sections ?? [];
      const on = secs.filter((_, i) => a.picked?.[i] !== false);
      if (!on.length) return none("至少选一段");
      body = on.map((s) => s.md).join("\n\n");
      range = on.length === secs.length ? "全文" : `标题：${short(on.map((s) => s.title))}`;
      break;
    }
    case "sheet":
    case "csv": {
      const off = officeNow();
      const book = books.get(a.id);
      if (!off || !book) return none("表格还没加载");
      const info = a.sheets?.find((s) => s.name === a.sheet);
      if (!info?.ref) return none("这张工作表是空的");
      const r = off.normRange(a.range ?? "", info.ref);
      if (!r) return none("区域写得不对，例如 A1:F200、B:D、1:50");
      const cells = off.rangeCellCount(r);
      if (cells > off.SHEET_MAX_CELLS) {
        return none(
          `选区太大（共 ${cells.toLocaleString()} 个单元格，上限 ${off.SHEET_MAX_CELLS.toLocaleString()}），请缩小区域（例如 A1:F200）`,
        );
      }
      const sl = off.sliceSheet(book.book, info.name, r);
      body = sl.md;
      if (sl.merges.length)
        body += `\n\n合并单元格：${sl.merges.slice(0, 30).join("、")}${sl.merges.length > 30 ? ` 等 ${sl.merges.length} 处` : ""}`;
      range =
        (a.kind === "sheet" || (a.sheets?.length ?? 0) > 1 ? `工作表「${info.name}」` : "") +
        `${r}（整表 ${info.ref}）`;
      if (r !== info.ref) truncated = `只发了区域 ${r}，整表 ${info.rows} 行 × ${info.cols} 列`;
      break;
    }
    case "text": {
      const lines = (a.text ?? "").split(/\r?\n/);
      const want = parseSpec(a.lineSpec ?? "", lines.length);
      if (!want) return none("行号写得不对，例如 1-500");
      body = want.map((n) => lines[n - 1]).join("\n");
      range = want.length === lines.length ? "全文" : `第 ${pageList(want)} 行（共 ${lines.length} 行）`;
      if (want.length !== lines.length) truncated = `只发了 ${want.length}/${lines.length} 行`;
      break;
    }
  }
  const text = blockText({ name: a.name, type: a.kind, path: a.path, range, truncated }, body);
  return { text, chars: text.length, range, truncated };
}

function blockText(
  o: { name: string; type: string; path?: string; range: string; truncated?: string },
  body: string,
): string {
  const attrs: [string, string][] = [
    ["name", o.name],
    ["type", o.type],
  ];
  if (o.path) attrs.push(["path", o.path]);
  attrs.push(["range", o.range], ["chars", String(body.length)]);
  if (o.truncated) attrs.push(["truncated", o.truncated]);
  const head = `<${TAG} ${attrs.map(([k, v]) => `${k}="${escAttr(v)}"`).join(" ")}>`;
  return `${head}\n${escBody(body)}\n</${TAG}>`;
}

/** 不从文件来的块（项目约定、检索到的资料）：直接给属性和正文，得到和历史里认回来一样的结构。 */
export function rawBlock(
  o: { name: string; type: string; path?: string; range: string; truncated?: string; key?: string },
  body: string,
): SentAttachment {
  return {
    name: o.name,
    type: o.type,
    path: o.path,
    range: o.range,
    chars: body.length,
    truncated: o.truncated,
    body,
    raw: blockText(o, body),
    key: o.key,
  };
}

/** 拼成一条消息：附件块在前，输入的字在后。 */
export function joinMessage(typed: string, blocks: { text: string }[]): string {
  const parts = blocks.filter((b) => b.text).map((b) => b.text);
  if (typed.trim()) parts.push(typed);
  return parts.join("\n\n");
}

// ---- 历史里认回来 ----

/** raw 是原样的整个块，重来时带回输入框、原样再发。 */
export interface SentAttachment {
  name: string;
  type: string;
  path?: string;
  range: string;
  chars: number;
  truncated?: string;
  body: string;
  raw: string;
  key?: string;
}
export const isQuote = (a: SentAttachment) => a.type === "quote";

const BLOCK_RE = new RegExp(`<${TAG}((?:\\s+[a-z]+="[^"]*")*)\\s*>\\n?([\\s\\S]*?)\\n?</${TAG}>`, "g");

/** 把消息拆成附件、传到云端的文件和剩下的正文。都没有时 rest 就是原文。
 *  uploads 是容器里的路径（C2 Cloud 的 `[uploaded files]` 那一行），tail 是那一行原样，重发时接回末尾。 */
export function splitMessage(full: string): {
  attachments: SentAttachment[];
  rest: string;
  uploads: string[];
  tail: string;
} {
  const { rest: text, files: uploads, tail } = splitFiles(full);
  if (!text.includes(`<${TAG}`)) return { attachments: [], rest: text, uploads, tail };
  const attachments: SentAttachment[] = [];
  const rest = text.replace(BLOCK_RE, (raw: string, attrStr: string, body: string) => {
    const at: Record<string, string> = {};
    for (const m of attrStr.matchAll(/([a-z]+)="([^"]*)"/g)) at[m[1]] = unescAttr(m[2]);
    attachments.push({
      name: at.name || "附件",
      type: at.type || "",
      path: at.path,
      range: at.range || "",
      chars: Number(at.chars) || body.length,
      truncated: at.truncated,
      body: body.replace(new RegExp(`<\\\\/(${TAG})`, "gi"), "</$1"),
      raw,
    });
    return "";
  });
  return { attachments, rest: rest.replace(/^\s+/, ""), uploads, tail };
}
