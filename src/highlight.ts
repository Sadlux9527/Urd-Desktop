// 代码块的轻量高亮，不带依赖（markdown.ts 用）。
export const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

// 轻量高亮：注释、字符串、数字、关键字（规则同原版 app.js）；diff 按行上色。
const KEYWORDS = new Set(
  (
    "as async await break case catch class const continue def default del do elif else enum export extends false " +
    "final finally fn for foreach from func function go if impl import in interface is let match mod mut new nil none not null or " +
    "package pass private protected pub public raise return self static struct super switch this throw throws trait true try type " +
    "typeof use using var void where while with yield and echo fi then esac done select insert update delete create table into values " +
    "join on group by order limit namespace override virtual readonly int float double bool string char long short unsigned"
  ).split(" "),
);
const PLAIN = /^(|text|txt|plain|plaintext|md|markdown|log|output|console)$/;
const HASH_LANG =
  /^(py|python|sh|bash|zsh|shell|yaml|yml|toml|rb|ruby|r|perl|ps1|powershell|dockerfile|makefile|conf|ini)$/;
const SQL_LANG = /^(sql|lua)$/;
const UPPER_KW = /^(True|False|None|SELECT|FROM|WHERE)$/;

function makeTokenRe(hash: boolean, sql: boolean) {
  return new RegExp(
    [
      "(\\/\\*[\\s\\S]*?\\*\\/" + (hash ? "|#[^\\n]*" : "|\\/\\/[^\\n]*") + (sql ? "|--[^\\n]*" : "") + ")",
      "(\"(?:\\\\.|[^\"\\\\\\n])*\"|'(?:\\\\.|[^'\\\\\\n])*'|`(?:\\\\.|[^`\\\\])*`)",
      "(\\b\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b|\\b0x[\\da-f]+\\b)",
      "([A-Za-z_][\\w]*)",
    ].join("|"),
    "gi",
  );
}
// 预编译 4 种词法正则，避免每次渲染代码块都 new RegExp
const RE_TABLE = [
  makeTokenRe(false, false),
  makeTokenRe(false, true),
  makeTokenRe(true, false),
  makeTokenRe(true, true),
];

/** 代码超过这么多字不上色 */
export const HIGHLIGHT_MAX = 20000;

export function highlight(code: string, lang: string): string {
  lang = lang.toLowerCase();
  if (code.length > HIGHLIGHT_MAX || PLAIN.test(lang)) return esc(code);
  if (lang === "diff" || lang === "patch") {
    return code
      .split("\n")
      .map((l) => {
        const c = /^(\+\+\+|---|@@)/.test(l)
          ? "tk-c"
          : l.startsWith("+")
            ? "tk-add"
            : l.startsWith("-")
              ? "tk-del"
              : "";
        return c ? `<span class="${c}">${esc(l)}</span>` : esc(l);
      })
      .join("\n");
  }
  const hash = HASH_LANG.test(lang);
  const sql = SQL_LANG.test(lang);
  const re = RE_TABLE[(hash ? 2 : 0) | (sql ? 1 : 0)];
  re.lastIndex = 0;
  let out = "",
    last = 0,
    m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    out += esc(code.slice(last, m.index));
    const [w, c, s, n, id] = m;
    if (c) out += `<span class="tk-c">${esc(w)}</span>`;
    else if (s) out += `<span class="tk-s">${esc(w)}</span>`;
    else if (n) out += `<span class="tk-n">${esc(w)}</span>`;
    else if (id && KEYWORDS.has(id.toLowerCase()) && (sql || id === id.toLowerCase() || UPPER_KW.test(id)))
      out += `<span class="tk-k">${w}</span>`;
    else out += esc(w);
    last = m.index + w.length;
  }
  return out + esc(code.slice(last));
}

/**
 * 从 from（一个干净的断点）往后，最远能在哪一行末尾断开：断点前后分开上色，拼起来和整段一起上色一样，
 * 后面再来多少字也不变。能跨行的只有块注释和反引号字符串：哪里留着没配上的 /* 或 `，它后面就都不断。
 * 最后一个换行也不断：围栏合上时代码末尾的换行会被去掉。返回断点（换行后一个字），断不了返回 from。
 */
export function safeCut(code: string, from: number, lang: string): number {
  const limit = code.lastIndexOf("\n");
  if (limit <= from) return from;
  lang = lang.toLowerCase();
  if (code.length > HIGHLIGHT_MAX || PLAIN.test(lang) || lang === "diff" || lang === "patch") {
    const nl = code.lastIndexOf("\n", limit - 1);
    return nl >= from ? nl + 1 : from;
  }
  const re = RE_TABLE[(HASH_LANG.test(lang) ? 2 : 0) | (SQL_LANG.test(lang) ? 1 : 0)];
  re.lastIndex = from;
  let cut = from,
    last = from;
  for (;;) {
    const m = re.exec(code);
    const end = Math.min(m ? m.index : code.length, limit);
    // 两段匹配之间的空隙里：没配上的 /* 或 ` 之前的最后一个换行
    const gap = code.slice(last, end);
    const open = gap.search(/\/\*|`/);
    const nl = open === 0 ? -1 : gap.lastIndexOf("\n", open < 0 ? gap.length - 1 : open - 1);
    if (nl >= 0) cut = last + nl + 1;
    if (open >= 0 || !m || m.index >= limit) return cut;
    last = m.index + m[0].length;
  }
}

/** 流式代码块还在长的部分到了这么多字，就把能断的地方之前定成一段 */
export const STREAM_CODE_MIN = 1024;
/** 流式代码块的分段：frozen 是定下来的段（原文），head 是它们的总长，后面的还在长 */
export type CodeChunks = { lang: string; text: string; head: number; frozen: string[] };
/**
 * 代码每长一次调一次：接着上一次的分段，还在长的部分到了 min 个字就把能断的地方之前定成新的一段。
 * 定下来的段单独上色、只画一次；每次只重画后面还在长的那一点。前面的字变了或换了语言就从头分。
 */
export function streamCode(prev: CodeChunks | null, code: string, lang: string, min = STREAM_CODE_MIN): CodeChunks {
  const base =
    prev && prev.lang === lang && code.startsWith(prev.text) ? prev : { lang, text: "", head: 0, frozen: [] };
  if (code.length - base.head < min) return base;
  const cut = safeCut(code, base.head, lang);
  if (cut === base.head) return base;
  return { lang, text: code.slice(0, cut), head: cut, frozen: [...base.frozen, code.slice(base.head, cut)] };
}
