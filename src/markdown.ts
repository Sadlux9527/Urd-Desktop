// Markdown → 安全的 HTML（含 KaTeX 数学公式、代码块轻量高亮/复制/换行、可横向滚动表格与本机路径链接）。
import { Lexer, Marked } from "marked";
import DOMPurify from "dompurify";
import remend from "remend";
import katex from "katex";
import { esc, highlight, STREAM_CODE_MIN } from "./highlight";
import { kindOfLang } from "./artifacts/kind";
import {
  barePathExtension,
  imageHtml,
  linkHtml,
  linkRoot,
  parseCodePath,
  parseImageSrc,
  parseLinkTarget,
} from "./localpath";

// 代码换行：全局开关，记在本机
const WRAP_KEY = "c2-refresh-codewrap";
export const codeWrap = {
  get: () => document.documentElement.dataset.codewrap === "1",
  set(on: boolean) {
    if (on) document.documentElement.dataset.codewrap = "1";
    else delete document.documentElement.dataset.codewrap;
    try {
      localStorage.setItem(WRAP_KEY, on ? "1" : "0");
    } catch {
      /* 存不下就只管这次 */
    }
  },
};
try {
  if (localStorage.getItem(WRAP_KEY) === "1") document.documentElement.dataset.codewrap = "1";
} catch {
  /* 无痕模式 */
}

/** 数学公式占位符：先过 DOMPurify，再由 KaTeX 渲染为安全 HTML，避免 DOMPurify 剥掉 MathML / 内联样式。 */
function mathPlaceholder(display: boolean, tex: string) {
  const tag = display ? "div" : "span";
  const encoded = encodeURIComponent(tex.trim());
  return `<${tag} data-c2-math="${display ? "block" : "inline"}" data-tex="${encoded}"></${tag}>`;
}

function hydrateMath(html: string): string {
  if (!html.includes("data-c2-math=")) return html;
  return html.replace(
    /<(div|span) data-c2-math="(block|inline)" data-tex="([^"]*)"><\/\1>/g,
    (_, _tag, mode, encoded) => {
      let tex = "";
      try {
        tex = decodeURIComponent(encoded);
      } catch {
        tex = encoded;
      }
      const display = mode === "block";
      try {
        const rendered = katex.renderToString(tex, {
          displayMode: display,
          throwOnError: false,
          strict: false,
          trust: false,
        });
        return display ? `<div class="md-math-blk">${rendered}</div>` : `<span class="md-math-in">${rendered}</span>`;
      } catch {
        return `<code>${esc(tex)}</code>`;
      }
    },
  );
}

const GFM_PARAGRAPH = Lexer.rules.block.gfm.paragraph;
/** 块公式：$$ 换行 … 换行 $$、$$…$$ 一行、\[ … \]，后面只能跟空白到行尾。sticky：只从 at 处量（at 在行首） */
const MATH_BLOCK = [
  / {0,3}\$\$[ \t]*\n([\s\S]+?)\n\$\$(?:[ \t]*(?:\n|$))/y,
  / {0,3}\$\$([^\n]+?)\$\$(?:[ \t]*(?:\n|$))/y,
  / {0,3}\\\[([\s\S]+?)\\\](?:[ \t]*(?:\n|$))/y,
];
function matchMathBlock(src: string, at: number) {
  for (const re of MATH_BLOCK) {
    re.lastIndex = at;
    const m = re.exec(src);
    if (m) return m;
  }
  return null;
}
const mathBlockExt = {
  name: "mathBlock",
  level: "block" as const,
  start(src: string) {
    // Marked 传的是 src.slice(1)。段落里的块只从真实换行后开始。
    // 只截走得到公式那一行的段落。这一段自己先停了（空行、标题、表格……）还去截的话，
    // Marked 会当它被截断，把下一段并进来，后文有没有公式就改了前面的排法。
    // 用 Marked 自己的 GFM 段落规则量；第一个字被切掉了，补一个占位
    // 段落总能量出至少一行（占位的 x）；候选的换行得在段落里面，后面的公式开头最多 5 个字
    const end = GFM_PARAGRAPH.exec("x" + src)![0].length - 1;
    const open = /\n(?= {0,3}(?:\$\$|\\\[))/g,
      head = src.slice(0, end + 5);
    for (let next; (next = open.exec(head)) && next.index < end;) {
      // 没合上的 $$ 不截：截开后公式认不出，Marked 会从那一行重新认，$$oops 加下一行 === 就成了标题
      if (matchMathBlock(src, next.index + 1)) return next.index + 1;
    }
    return undefined;
  },
  tokenizer(src: string) {
    const m = matchMathBlock(src, 0);
    return m ? { type: "mathBlock", raw: m[0], tex: m[1] } : undefined;
  },
  renderer(tok: { tex?: string }) {
    return mathPlaceholder(true, tok.tex || "") + "\n";
  },
};

const mathInlineExt = {
  name: "mathInline",
  level: "inline" as const,
  start(src: string) {
    const a = src.indexOf("$");
    const b = src.search(/\\[(\[]/);
    if (a === -1) return b;
    if (b === -1) return a;
    return Math.min(a, b);
  },
  tokenizer(src: string) {
    const m2 = /^\$\$([^\n]+?)\$\$/.exec(src);
    if (m2) return { type: "mathInline", raw: m2[0], tex: m2[1], display: false };
    // 行内 $...$：首尾不紧跟空格、后面不直接接数字（避免把 $5 ... $10 当公式）；不用后行断言，兼容 macOS 12 / Safari < 16.4
    const m1 = /^\$(?!\s)((?:[^$\\\n]|\\.)+?)\$(?!\d)/.exec(src);
    if (m1 && !/\s$/.test(m1[1])) return { type: "mathInline", raw: m1[0], tex: m1[1], display: false };
    const m3 = /^\\\(([^\n]+?)\\\)/.exec(src);
    if (m3) return { type: "mathInline", raw: m3[0], tex: m3[1], display: false };
    const m4 = /^\\\[([^\n]+?)\\\]/.exec(src);
    if (m4) return { type: "mathInline", raw: m4[0], tex: m4[1], display: false };
    return undefined;
  },
  renderer(tok: { tex?: string }) {
    return mathPlaceholder(false, tok.tex || "");
  },
};

const marked = new Marked({ gfm: true, breaks: false });
marked.use({
  extensions: [
    mathBlockExt,
    mathInlineExt,
    {
      ...barePathExtension,
      tokenizer(this: { lexer: { state: { inLink: boolean } } }, src: string, tokens: { raw?: string }[]) {
        return this.lexer.state.inLink ? undefined : barePathExtension.tokenizer(src, tokens);
      },
    },
  ],
  renderer: {
    // 本机路径的链接不走浏览器，渲染成 local-link 由 Chat 里的点击委托处理
    link({ href, tokens }) {
      const ref = parseLinkTarget(href);
      return ref ? linkHtml(ref, this.parser.parseInline(tokens)) : false;
    },
    codespan({ text }) {
      const ref = parseCodePath(text);
      return ref ? linkHtml(ref, `<code>${esc(text)}</code>`) : false;
    },
    image({ href, text }) {
      const p = parseImageSrc(href);
      return p ? imageHtml(p, text) : false;
    },
    code({ text, lang }) {
      const l = codeLang(lang);
      const art = kindOfLang(l, text);
      return `<div class="code"${art ? ` data-art="${art}"` : ""}><div class="code-bar">${codeBar(l, art)}</div><pre><code>${highlight(text, l)}</code></pre></div>`;
    },
  },
});

/** 围栏信息里的语言：第一个词 */
export const codeLang = (lang: string | undefined) => (lang || "").split(/\s/)[0];
/** 代码块顶上那一栏里面的内容。html / svg / markdown / jsx / tsx 的代码块可以存成成品，在右侧「成品」标签里打开（点击由 Chat 里的委托处理） */
export function codeBar(l: string, art: string | null) {
  return (
    `<span>${esc(l) || "text"}</span>` +
    (art ? `<button type="button" class="code-art" title="在右侧「成品」里打开，存在本机">预览成品</button>` : "") +
    `<button type="button" class="code-wrap" title="长行自动换行（所有代码块）">换行</button>` +
    `<button type="button" class="code-copy">复制</button>`
  );
}

/** 还在输出的那一段：补全没写完的 **粗体、`代码`、~~删除线~~，免得先露出符号。
 *  写到一半的链接只留文字、图片先不画（remend 会补成假地址，画出来是点不动的链接和破图）。
 *  $$ 公式不补：半截公式画出来是红色报错，等写完再画。 */
export function closeTail(text: string): string {
  return remend(text, { katex: false })
    .replace(/!\[[^\]\n]*\]\(streamdown:incomplete-image\)/g, "")
    .replace(/\[([^\]\n]*)\]\(streamdown:incomplete-link\)/g, "$1");
}

const cache = new Map<string, string>();
const MAX_CACHE = 400;
const plainMd = (text: string) => `<div class="md-plain">${esc(text)}</div>`;
/**
 * streaming=true 时跳过写入缓存，避免流式中间前缀冲掉整个对话的已完成消息缓存；并用 closeTail 补全没写完的符号。
 * 长回答流式时 Chat 只把最后一块（mdStreamParts 的 tail）以 streaming 画，所以补全只算最后还在变的那一段。
 * bare=true 用于输入框草稿预览：不输出依赖聊天区点击委托的「复制 / 换行 / 预览成品」代码块工具栏。
 */
export function md(text: string, streaming = false, opts?: { bare?: boolean }): string {
  const bare = !!opts?.bare;
  // 链接算不算本机路径要看项目文件夹，同一段字在别的项目里要重画
  const cacheKey = `${bare ? "\u0000" : ""}${linkRoot()}\u0001${text}`;
  const hit = cache.get(cacheKey);
  if (hit !== undefined) {
    cache.delete(cacheKey);
    cache.set(cacheKey, hit);
    return hit;
  }
  let html: string;
  try {
    html = marked.parse(streaming ? closeTail(text) : text, { async: false }) as string;
  } catch {
    return plainMd(text);
  }
  if (bare) html = html.replace(/<div class="code-bar">[\s\S]*?<\/div>/g, "");
  html = html.replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, "</table></div>");
  html = DOMPurify.sanitize(html, { ADD_ATTR: ["target", "data-c2-math", "data-tex"] });
  html = hydrateMath(html);
  if (!streaming) {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
    cache.set(cacheKey, html);
  }
  return html;
}

/** 检测草稿是否包含 Markdown 格式或数学公式（供输入框实时预览使用）；不用后行断言，兼容 macOS 12 / Safari < 16.4 */
const RICH_MD_RE =
  /(?:^|\n)(?:#{1,6}\s|```|>\s|[-*+]\s|\d+\.\s|\$\$|\\\[)|(?:\*\*[^*\n]+\*\*|`[^`\n]+`|\$[^\s$\n](?:[^$\n]*[^\s$\n])?\$|\\\([^\n]+\\\)|\[[^\]\n]+\]\([^\)\n]+\))/;
export function hasRichMarkdown(text: string): boolean {
  return text.length >= 3 && RICH_MD_RE.test(text);
}

/**
 * 流式增量拆块：把已完成的前置顶层 Markdown 块和末尾正在生长的最后一块分开，
 * 避免长回答流式输出时每帧重解析、重高亮、重消毒前面已经写完的代码块与段落。
 * 最后一块是围栏代码时带出 code（语言和到目前为止的代码），由 AnswerBody 按行分段画；只有这一块时，代码长到 STREAM_CODE_MIN 字才拆。
 * 含引用链接定义（tokens.links 非空）或不足 2 块（且不是够长的围栏代码）时返回 null，退回整段渲染。
 * lexer 失败则直接返回整段的纯文本 HTML，不再解析一次。
 */
export function mdStreamParts(text: string): StreamParts | { plainHtml: string } | null {
  if (!text || text.length < 120) return null;
  // 接着上次的切点：切点前的块已经写完，只从最后一块的开头往后解析。主区和分屏可能同时在流，各留各的
  // 切点后面先来空行时不用：前一块末尾的换行归它还是自成一块，要看后面有几个换行
  const base = text.includes("\r")
    ? undefined
    : cuts.find((c) => text.length > c.at && text.startsWith(c.head) && !/^[ \t]*(?:\n|$)/.test(text.slice(c.at)));
  const from = base?.at ?? 0;
  let tokens: ReturnType<typeof marked.lexer>;
  try {
    tokens = marked.lexer(from ? text.slice(from) : text);
  } catch {
    return { plainHtml: plainMd(text) };
  }
  if (tokens.links && Object.keys(tokens.links).length > 0) return null;
  const fresh = tokens.filter((tok) => tok.type !== "space" && tok.raw);
  const blocks = [...(base?.stable ?? []), ...fresh.map((tok) => tok.raw)];
  const last = fresh[fresh.length - 1] as (Block & { lang?: string; text?: string }) | undefined;
  const code =
    last?.type === "code" && last.codeBlockStyle !== "indented"
      ? { lang: codeLang(last.lang), text: last.text ?? "" }
      : null;
  // 只有一个代码块时，长到能定下一段再拆：拆开时换了一层 DOM，太早换会让已经淡入过的字再淡入一遍
  if (blocks.length <= 1 && !(code && code.text.length >= STREAM_CODE_MIN)) return null;
  const stable = blocks.slice(0, -1),
    tail = blocks[blocks.length - 1];
  if (stable.length) rememberCut(text, from, stable, tokens);
  return code ? { stable, tail, code } : { stable, tail };
}
export type StreamParts = { stable: string[]; tail: string; code?: { lang: string; text: string } };

/** 最近几段流式回答的切点：head 是最后一块之前的原文，stable 是那之前已写完的块 */
const cuts: { head: string; at: number; stable: string[] }[] = [];
/**
 * 还没合上的公式：$$ 或 \[ 没配上结尾时，那一块按普通段落、标题等解析；合上以后公式从那里起，
 * 跨空行把后面几块并进来。块的第一行这样开头，或段落中间有一行这样开头（段落会在那里断开）都算。
 */
const MATH_OPEN_LINE = /^ {0,3}(?:\$\$|\\\[)/m;
/**
 * 可能还没写完的链接定义：某一行以 [ 开头，标签没合上或已经写到 ]:。标签能跨空行；写完的定义后面还能补标题，
 * 标题从下一行起、隔着空行才合上引号。不只看块的第一行：Marked 会把定义并进紧挨着的段落
 */
const DEF_OPEN = /^ {0,3}\[(?:\\[\s\S]|[^[\]\\])*(?:\]:|$)/m;
/**
 * 写完的块里还有能跨空行长大的东西：没合上的公式（任何一行以 $$ 或 \[ 开头）、没写完的链接定义、
 * 以 < 开头却还不是 HTML 块的（标签的 > 和属性都能隔着空行才来）。合上的公式、围栏代码、HTML 块不算
 */
const mayGrow = (tok: Block) =>
  tok.type !== "mathBlock" &&
  tok.type !== "html" &&
  !(tok.type === "code" && tok.codeBlockStyle !== "indented") &&
  (MATH_OPEN_LINE.test(tok.raw) || DEF_OPEN.test(tok.raw) || /^ {0,3}</.test(tok.raw));
type Block = { type: string; raw: string; codeBlockStyle?: string };
/** 后面隔着一个单独的空行块（space）就接不上了的块。段落、围栏代码、分隔线停在行尾，空行自成一块；公式后面空两行以上也是 */
const SHUT_BY_SPACE = new Set(["paragraph", "table", "code", "hr", "mathBlock"]);
/** 自己把后面的空行吃进 raw 的块：标题、表格；公式吃一个换行，后面只空一行时那个换行也并进它 */
const SHUT_WITH_BLANK = new Set(["heading", "table", "mathBlock"]);
/**
 * 只在后面的字改不了前面分块的地方记切点，这样切点只取决于它前面的原文，别的回答也能用。
 * 规则是白名单，只看紧挨着最后一块的那一块（prev），不跳过任何块：
 * - prev 和最后一块之间有单独的空行块，prev 是段落、表格、围栏代码、分隔线或公式；
 *   或者 prev 是标题、表格、公式，原文里它后面有空行。
 *   单独的空行块挡住了 Marked 往上一块里并东西（链接定义、缩进代码、被截断的段落都只并进紧挨着的段落），
 *   段落把链接定义并进来时会连空行一起吃掉，那时就没有空行块，不切。
 * - 列表、缩进代码、引用、HTML 不在白名单：隔着空行还能接上后面的项、缩进行、懒续行。
 *   只有空白的块（比如一行不换行空格，列表把它当空行）也不切。
 * - 已写完的块里没有还能跨空行长大的东西（mayGrow）：没合上的公式、链接定义（并在段落中间的也算）、没写完的 HTML 标签。
 * 最后一块还得能在原文里对上：后面只剩空白，在这次解析的起点之后，前面是空行。
 * 不记新切点时，旧切点照样有效。
 */
function rememberCut(text: string, from: number, stable: string[], all: Block[]) {
  const blocks = all.filter((tok) => tok.raw);
  let i = blocks.length - 1;
  while (i >= 0 && blocks[i].type === "space") i--;
  const spaced = blocks[i - 1]?.type === "space";
  const prev = blocks[spaced ? i - 2 : i - 1];
  if (!prev || !prev.raw.trim() || (prev.type === "code" && prev.codeBlockStyle === "indented")) return;
  if (!(spaced ? SHUT_BY_SPACE : SHUT_WITH_BLANK).has(prev.type)) return;
  if (blocks.slice(0, i).some(mayGrow)) return;
  const tail = blocks[i].raw,
    at = text.lastIndexOf(tail);
  if (at <= from || text.slice(at + tail.length).trim() || !/\n *\n$/.test(text.slice(0, at))) return;
  // 同一段回答以前的切点都是这次的前缀，换成新的
  for (let j = cuts.length - 1; j >= 0; j--) if (text.startsWith(cuts[j].head)) cuts.splice(j, 1);
  cuts.unshift({ head: text.slice(0, at), at, stable });
  cuts.length = Math.min(cuts.length, 4);
}
/** 测试用：忘掉所有切点，下一次从头解析 */
export function forgetStreamCuts() {
  cuts.length = 0;
}
/** 测试用：现在记着的切点位置 */
export function streamCutsAt() {
  return cuts.map((c) => c.at);
}

// 网页链接都在系统浏览器里开；本机链接（local-link，没有 href）由点击委托处理
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && !node.classList.contains("local-link")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});
