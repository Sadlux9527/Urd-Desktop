// 选中文字引用到输入框（计划-优化第二期 阶段 3）。
// 主输入框：引用变成一张附件卡（<c2-attachment type="quote">），放进草稿的 carried，发送、历史显示、从这里重来都和附件一样走。
// 分屏右侧的输入框只有文字：插入 > 开头的几行。
import { rawBlock, type SentAttachment } from "./attach/format";
import { useDrafts } from "./drafts";
import { useC2 } from "./store";

/** 引用从哪来：文件页、改动页带路径和行号；回答里的没有 */
export interface QuoteSrc {
  path: string;
  from?: number;
  to?: number;
  /** 改动页选的全是删掉的行，行号是改之前的 */ old?: boolean;
}
export interface Picked {
  text: string;
  src?: QuoteSrc;
}

export { isQuote } from "./attach/format";

/** 统一换行，去掉首尾空行和每行行尾空白 */
export function tidy(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(/ /g, " ")
    .split("\n")
    .map((l) => l.trimEnd());
  let a = 0,
    b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b).join("\n");
}

/** src/store.ts:120-135 */
export function where(src: QuoteSrc): string {
  if (!src.from) return src.path;
  return `${src.path}:${src.from}${src.to && src.to !== src.from ? `-${src.to}` : ""}`;
}

function rangeOf(src: QuoteSrc | undefined, lines: number): string {
  if (!src) return `回答里的 ${lines} 行`;
  if (!src.from) return "选中的一段";
  const n = src.to && src.to !== src.from ? `第 ${src.from}-${src.to} 行` : `第 ${src.from} 行`;
  return src.old ? `改之前的${n}` : n;
}

export function quoteBlock(p: Picked): SentAttachment | null {
  const body = tidy(p.text);
  if (!body) return null;
  return rawBlock(
    {
      name: p.src ? where(p.src) : "引用",
      type: "quote",
      path: p.src?.path,
      range: rangeOf(p.src, body.split("\n").length),
    },
    body,
  );
}

/** > 开头的几行；有出处时第一行写出处 */
export function quoteLines(p: Picked): string {
  const body = tidy(p.text);
  if (!body) return "";
  const q = body
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
  return p.src ? `${where(p.src)}\n${q}` : q;
}

// ---- 选区能引用什么 ----

const elOf = (n: Node) => (n instanceof Element ? n : n.parentElement);

/** 回答正文里的一段：起止在同一条回答里，而且这条已经输出完（正在输出的会重画，选区会丢） */
export function answerPick(r: Range, text: string): Picked | null {
  const s = elOf(r.startContainer),
    e = elOf(r.endContainer);
  const a = s?.closest(".m.ai");
  if (!a || a !== e?.closest(".m.ai") || a.classList.contains("streaming")) return null;
  if (!s?.closest(".prose") || !e?.closest(".prose")) return null;
  return { text };
}

/** 选区碰到的行；结束在下一行最开头（三击选一整行常这样）时不算那一行 */
function rowsIn(r: Range, all: Iterable<HTMLElement>): HTMLElement[] {
  const rows = [...all].filter((x) => r.intersectsNode(x));
  const last = rows.at(-1);
  if (rows.length > 1 && last?.contains(r.endContainer)) {
    const t = document.createRange();
    t.setStart(last, 0);
    t.setEnd(r.endContainer, r.endOffset);
    if (!t.toString()) rows.pop();
  }
  return rows;
}

/** 右侧面板：代码和改动带路径、行号，其他文件（排版好的 Markdown、PDF、Word）只带路径 */
export function panelPick(r: Range, text: string): Picked | null {
  const s = elOf(r.startContainer),
    e = elOf(r.endContainer);
  if (!s || !e) return null;
  const code = s.closest(".p-code");
  if (code && code === e.closest(".p-code")) {
    const rel = code.closest(".p-fileview")?.getAttribute("data-rel");
    const rows = rowsIn(r, code.querySelectorAll<HTMLElement>(".p-code-ln"));
    if (!rel || !rows.length) return null;
    return {
      text: rows.map((x) => x.querySelector(".tx")?.textContent ?? "").join("\n"),
      src: { path: rel, from: Number(rows[0].dataset.ln), to: Number(rows.at(-1)!.dataset.ln) },
    };
  }
  const diff = s.closest(".p-diff");
  if (diff && diff === e.closest(".p-diff")) {
    const file = diff.getAttribute("data-file");
    const rows = rowsIn(r, diff.querySelectorAll<HTMLElement>(".p-diff-row"));
    if (!file || !rows.length) return null;
    const cell = (x: HTMLElement, sel: string) => x.querySelector(sel)?.textContent ?? "";
    const ops = rows.map((x) => cell(x, ".sg").trim());
    const num = (i: number) => rows.map((x) => Number(x.querySelectorAll(".ln")[i]?.textContent) || 0).filter(Boolean);
    const news = num(1),
      olds = num(0);
    // 选到了删掉的行：照差异的样子每行前面写 + / -，不然分不清哪行是删掉的
    const del = ops.includes("-");
    const body = rows.map((x, i) => (del ? `${ops[i] || " "} ` : "") + cell(x, ".tx")).join("\n");
    const ln = news.length ? news : olds;
    return {
      text: body,
      src: { path: file, from: Math.min(...ln), to: Math.max(...ln), old: !news.length || undefined },
    };
  }
  const fv = s.closest(".p-fileview");
  if (fv && fv === e.closest(".p-fileview") && !s.closest(".p-toolbar") && !e.closest(".p-toolbar")) {
    const rel = fv.getAttribute("data-rel");
    return rel ? { text, src: { path: rel } } : null;
  }
  return null;
}

/** 引用到主输入框（当前对话，没有对话就是新对话的草稿） */
export function quoteToComposer(p: Picked): boolean {
  const b = quoteBlock(p);
  if (!b) return false;
  const s = useC2.getState();
  useDrafts.getState().setCarried(`${s.prefs.active || ""}::${s.current || "__new__"}`, (l) => [...l, b]);
  s.insertDraft(""); // 不插字，只让输入框拿到焦点
  return true;
}

/** 引用到分屏右侧的输入框：接在已有的字后面，空一行 */
export function quoteToSplit(p: Picked): boolean {
  const q = quoteLines(p);
  const s = useC2.getState();
  if (!q || !s.splitSession) return false;
  useDrafts
    .getState()
    .setText(`${s.prefs.active || ""}::${s.splitSession}`, (t) =>
      t.trim() ? `${t.replace(/\s+$/, "")}\n\n${q}\n\n` : `${q}\n\n`,
    );
  requestAnimationFrame(() => {
    const ta = document.querySelector<HTMLTextAreaElement>(".split-dock textarea");
    if (!ta) return;
    ta.focus();
    ta.selectionStart = ta.selectionEnd = ta.value.length;
  });
  return true;
}
