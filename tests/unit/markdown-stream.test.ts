// 长回答流式拆块：接着上一次的切点往后解析，结果必须和每次从头解析一模一样。
import { beforeEach, expect, test } from "vitest";
import { forgetStreamCuts, mdStreamParts } from "../../src/markdown";

const fence = "```";
const samples: Record<string, string> = {
  混合: [
    "# 标题一", "", "第一段中文说明，带 **粗体** 和 `代码`，还有行内公式 $a+b$。", "",
    "- 第一项", "- 第二项", "  续行", "", "1. 有序一", "2. 有序二", "",
    `${fence}ts`, "const a = 1;", "", "function f() { return a; }", fence, "",
    "| 列一 | 列二 |", "|---|---|", "| 1 | 2 |", "| 3 | 4 |", "",
    "> 引用一行", "懒惰续行", "", "$$", "x = \\frac{1}{2}", "$$", "", "---", "", "最后一段，写到一半",
  ].join("\n"),
  嵌套列表: [
    "开头的段落写得长一点，免得整段不到一百二十个字就不拆块了。这里再多写几个字凑够长度，看看后面怎么拆。", "",
    "- 外层一", "", "  外层一的第二段", "", "  - 内层甲", "  - 内层乙", "", "- 外层二", "", "    缩进代码还是列表续行", "",
    "后面的段落", "", "    真正的缩进代码", "    第二行", "", "结尾",
  ].join("\n"),
  标题和HTML: [
    "Setext 标题", "===", "", "段落一，下面接着一行横线会变成二级标题", "---", "", "<div>", "html 块", "</div>", "",
    "段落里有 $$x$$ 和 \\(y\\)，还有 \\[z\\]。", "", "文字", "$$", "a^2", "$$", "接着文字", "", "~~~", `${fence}`, "里面的反引号", "~~~", "", "完",
  ].join("\n"),
  引用定义: [
    "这一段比较长，用来凑够一百二十个字，之后会出现一个引用式链接 [甲][1]，定义写在后面，流到定义之前和之后拆法不同。", "",
    "第二段。", "", "[1]: https://example.com", "", "第三段，定义之后。", "", "第四段。",
  ].join("\n"),
  表格接段落: [
    "表格前面的说明文字写得长一些，长到超过一百二十个字以后才会开始拆块，这样前面几块能当成写完的部分。", "",
    "| a | b |", "|---|---|", "| 1 | 2 |", "紧跟的一行", "", "## 小节", "内容", "", "* 星号列表", "* 第二项", "", "结束语。",
  ].join("\n"),
  长代码: [
    "下面是一段很长的代码，里面有空行，也有看起来像 Markdown 的东西，围栏没关之前都算同一块，关上以后才拆开。", "",
    `${fence}md`, "# 不是标题", "", "- 不是列表", "", "| 不 | 是 |", "|---|---|", "", fence, "", "围栏关上了。", "",
    "~~~~", "长围栏", "~~~", "还没关", "~~~~", "", "收尾。",
  ].join("\n"),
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

test("前面的字被改掉（不是接着写）：不沿用旧切点", () => {
  const text = samples.混合;
  mdStreamParts(text.slice(0, 400));
  const changed = "# 换了标题" + text.slice(5, 420);
  expect(mdStreamParts(changed)).toEqual(fresh(changed));
});
