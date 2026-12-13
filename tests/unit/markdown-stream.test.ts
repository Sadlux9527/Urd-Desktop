// 长回答流式拆块：接着上一次的切点往后解析，结果必须和每次从头解析一模一样。
import { beforeEach, expect, test } from "vitest";
import { forgetStreamCuts, mdStreamParts } from "../../src/markdown";

const fence = "```";
/** 开头一段够长，后面的写法出现之前就已经开始拆块 */
const LONG = "开头这一段专门写得长一些，" + "超过一百二十个字以后流式输出才开始拆块，".repeat(6);
const samples: Record<string, string> = {
  混合: [
    "# 标题一", "", "第一段中文说明，带 **粗体** 和 `代码`，还有行内公式 $a+b$。", "",
    "- 第一项", "- 第二项", "  续行", "", "1. 有序一", "2. 有序二", "",
    `${fence}ts`, "const a = 1;", "", "function f() { return a; }", fence, "",
    "| 列一 | 列二 |", "|---|---|", "| 1 | 2 |", "| 3 | 4 |", "",
    "> 引用一行", "懒惰续行", "", "$$", "x = \\frac{1}{2}", "$$", "", "---", "", "最后一段，写到一半",
  ].join("\n"),
  嵌套列表: [
    LONG, "", "开头的段落写得长一点，免得整段不到一百二十个字就不拆块了。这里再多写几个字凑够长度，看看后面怎么拆。", "",
    "- 外层一", "", "  外层一的第二段", "", "  - 内层甲", "  - 内层乙", "", "- 外层二", "", "    缩进代码还是列表续行", "",
    "后面的段落", "", "    真正的缩进代码", "    第二行", "", "结尾",
  ].join("\n"),
  标题和HTML: [
    LONG, "", "Setext 标题", "===", "", "段落一，下面接着一行横线会变成二级标题", "---", "", "<div>", "html 块", "</div>", "",
    "段落里有 $$x$$ 和 \\(y\\)，还有 \\[z\\]。", "", "文字", "$$", "a^2", "$$", "接着文字", "", "~~~", `${fence}`, "里面的反引号", "~~~", "", "完",
  ].join("\n"),
  引用定义: [
    LONG, "", "这一段有一个引用式链接 [甲][1]，定义写在后面，流到定义之前和之后拆法不同。", "",
    "第二段。", "", "[1]: https://example.com", "", "第三段，定义之后。", "", "第四段。",
  ].join("\n"),
  表格接段落: [
    LONG, "",
    "| a | b |", "|---|---|", "| 1 | 2 |", "紧跟的一行", "", "## 小节", "内容", "", "* 星号列表", "* 第二项", "", "结束语。",
  ].join("\n"),
  长代码: [
    LONG, "", "下面是一段很长的代码，里面有空行，也有看起来像 Markdown 的东西，围栏没关之前都算同一块，关上以后才拆开。", "",
    `${fence}md`, "# 不是标题", "", "- 不是列表", "", "| 不 | 是 |", "|---|---|", "", fence, "", "围栏关上了。", "",
    "~~~~", "长围栏", "~~~", "还没关", "~~~~", "", "收尾。",
  ].join("\n"),
  // 后面的字让最后一块的开头改了意思，并进前一块：单独的 * 成了粗体、# 成了普通字、编号接上前面的列表
  星号变粗体: [LONG, "", "- a", "**bold** 接在列表项里", "", "后文"].join("\n"),
  井号变普通字: [LONG, "#tag 不是标题", "", "后文"].join("\n"),
  编号接上列表: [LONG, "", "1. 一", "", "2. 二", "", "3. 三", "", "后文"].join("\n"),
  无序列表空行后续项: [LONG, "", "- 一", "", "- 二", "", "  二的续段", "", "后文"].join("\n"),
  // $$ 没合上时是普通段落，合上以后跨空行并成一个公式
  公式跨空行: [LONG, "", "$$", "x", "", "y", "$$", "", "后文", "", "\\[", "a", "", "b", "\\]", "", "完"].join("\n"),
  // 链接定义的标签能跨空行，后面补上 ]: 地址 才成定义
  链接定义跨空行: [LONG, "", "[甲][x y]", "", "[x", "", "y]: https://e.com", "", "后文"].join("\n"),
  定义标题跨空行: [LONG, "", "[乙][z]", "", "[z]: https://e.com \"标题", "", "第二行\"", "", "后文"].join("\n"),
  // 只有制表符的一行不算空行，段落接着往下；下一行的 $$ 截在段落里
  制表符行接公式: [LONG, "", "a", "\t", "$$", "x", "$$", "", "后文"].join("\n"),
  // 同样的段落反复出现：最后一块的字在前文里也有，切点不能认到前面那一处
  重复段落: Array.from({ length: 4 }, () => ["同一句话写了好几遍。", "", "- 一", "- 二", "", "文字", "$$", "a^2", "$$", "", "同一句话写了好几遍。", ""].join("\n")).join("\n"),
};

/** 每一个前缀都从头解析一次，当作标准答案 */
function fresh(text: string) {
  forgetStreamCuts();
  return mdStreamParts(text);
}

beforeEach(() => forgetStreamCuts());

for (const [name, text] of Object.entries(samples)) {
  for (const step of [1, 3, 17]) {
    test(`${name}：每次多 ${step} 个字，接着切点解析和从头解析一样`, () => {
      const want: ReturnType<typeof mdStreamParts>[] = [];
      for (let n = step; n < text.length + step; n += step) want.push(fresh(text.slice(0, n)));
      forgetStreamCuts();
      let i = 0;
      for (let n = step; n < text.length + step; n += step, i++) {
        expect(mdStreamParts(text.slice(0, n)), `前 ${n} 个字`).toEqual(want[i]);
      }
    });
  }
}

test("随机拼出来的 4×1000 段：每个前缀接着切点解析都和从头解析一样", () => {
  // 固定种子。片段专挑会改前面分块的写法：列表、编号、半截标记、公式、引用、围栏、表格、缩进
  const bits = ["- 项", "* 项", "+ 项", "1. 一", "2. 二", "10) 十", "2", "*", "-", "#", "# 标题", "#tag", "**粗**", "> 引用", ">",
    "$$", "$$x$$", "\\[", "\\]", "x = 1", fence, "~~~", "    缩进", "  续行", "| a | b |", "|---|---|", "===", "---", "<div>", "</div>",
    "<!--", "-->", "[1]: https://e.com", "[甲][1]", "普通的一句话", "", "", "", "", "",
    // 几行连在一起才会出事的组合
    "\t", " ", "[x", "y]: https://e.com", "[x]: https://e.com \"标", "题\"", "    代码",
    "1. 一\n\n2. 二", "- 项\n\n  续段", "$$\nx\n\ny\n$$", "\\[\na\n\nb\n\\]", "> 引用\n续行", "段落\n===", "| a |\n|---|\n| 1 |", "- a\n**粗**"];
  // 几个种子：公式记号出现在后面时，前面几段怎么分块要看前文怎么拼
  for (const start of [7, 1, 2, 99]) {
    let seed = start;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    for (let doc = 0; doc < 1000; doc++) {
      const lines = [LONG, ""];
      for (let i = 0; i < 12; i++) lines.push(bits[rand(bits.length)]);
      const text = lines.join("\n");
      const ends: number[] = [];
      // 每多一个字都看：半截标记（「2」还没写成「2.」）只在某一个前缀上出现
      for (let n = LONG.length; n < text.length; n++) ends.push(n);
      ends.push(text.length);
      const want = ends.map((n) => fresh(text.slice(0, n)));
      forgetStreamCuts();
      ends.forEach((n, i) => expect(mdStreamParts(text.slice(0, n)), `种子 ${start} 第 ${doc} 段前 ${n} 个字：${JSON.stringify(text.slice(LONG.length))}`).toEqual(want[i]));
    }
  }
});

test("随机拼出来的 1000 对回答：后一段和前一段共用开头几行，接着前一段的切点解析也和从头解析一样", () => {
  const bits = ["- 项", "1. 一", "2", "*", "#", "#tag", "**粗**", "> 引用", "$$", "$$x$$", "\\[", "\\]", "x = 1", fence,
    "    代码", "  续行", "\t", " ", "| a | b |", "|---|---|", "===", "---", "<!--", "-->", "[x", "y]: https://e.com", "[甲][x y]",
    "普通的一句话", "", "", "", ""];
  let seed = 5;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const doc = (head: string[]) => { const l = [...head]; while (l.length < 14) l.push(bits[rand(bits.length)]); return l; };
  for (let pair = 0; pair < 1000; pair++) {
    const a = doc([LONG, ""]);
    const b = doc(a.slice(0, 2 + rand(12))).join("\n");
    const ends = (t: string) => Array.from({ length: t.length - LONG.length + 1 }, (_, i) => LONG.length + i);
    const want = ends(b).map((n) => fresh(b.slice(0, n)));
    forgetStreamCuts();
    for (const n of ends(a.join("\n"))) mdStreamParts(a.join("\n").slice(0, n));
    ends(b).forEach((n, i) => expect(mdStreamParts(b.slice(0, n)), `第 ${pair} 对前 ${n} 个字：${JSON.stringify(b.slice(LONG.length))}`).toEqual(want[i]));
  }
});

test("主区和分屏两段回答交替增长：各自的切点互不干扰", () => {
  const [a, b] = [samples.混合, samples.嵌套列表];
  const want = (t: string, n: number) => fresh(t.slice(0, n));
  const len = Math.max(a.length, b.length);
  const expected: [unknown, unknown][] = [];
  for (let n = 5; n < len + 5; n += 5) expected.push([want(a, n), want(b, n)]);
  forgetStreamCuts();
  let i = 0;
  for (let n = 5; n < len + 5; n += 5, i++) {
    expect(mdStreamParts(a.slice(0, n))).toEqual(expected[i][0]);
    expect(mdStreamParts(b.slice(0, n))).toEqual(expected[i][1]);
  }
});

test("另一段回答只和上一段共用开头几行：不沿用那段的切点", () => {
  mdStreamParts(LONG + "\n#");
  const other = LONG + "\n续写的字";
  expect(mdStreamParts(other)).toEqual(fresh(other));
  mdStreamParts(LONG + "\n\n1. 一\n\n2");
  const list = LONG + "\n\n1. 一\n\n2. 二";
  expect(mdStreamParts(list)).toEqual(fresh(list));
  // 缩进代码隔着空行还能接着写
  const code = LONG + "\n\n    code\n\n";
  mdStreamParts(code + "z");
  expect(mdStreamParts(code + "    more")).toEqual(fresh(code + "    more"));
});

test("样例都够长：引用定义出现前能拆块，出现后整段渲染", () => {
  const t = samples.引用定义, def = t.indexOf("[1]:");
  expect(fresh(t.slice(0, def))).toMatchObject({ stable: expect.any(Array) });
  expect(fresh(t)).toBeNull();
  const table = samples.表格接段落;
  const parts = fresh(table.slice(0, table.indexOf("紧跟的一行") + 5));
  expect(parts && "tail" in parts && parts.tail).toContain("| 1 | 2 |");
});

test("前面的字被改掉（不是接着写）：不沿用旧切点", () => {
  const text = samples.混合;
  mdStreamParts(text.slice(0, 400));
  const changed = "# 换了标题" + text.slice(5, 420);
  expect(mdStreamParts(changed)).toEqual(fresh(changed));
});
