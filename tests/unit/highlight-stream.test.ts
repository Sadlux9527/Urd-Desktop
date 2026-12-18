// 流式长代码块按段定下来：每段单独上色，拼起来必须和整段一起上色一模一样；定下来的段以后不再变。
import { expect, test } from "vitest";
import { highlight, streamCode, type CodeChunks } from "../../src/highlight";

/** 固定种子的随机数 */
function lcg(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 16) % n;
  };
}

// 专挑能跨行、会改前面上色的写法：块注释、反引号字符串、没合上的引号、行尾的反斜杠
const bits = [
  "const a = 1;",
  "/*",
  "*/",
  "/* 一行 */",
  "`",
  "`${x}",
  "b`;",
  "// 注释 ` /*",
  "# 井号 /*",
  "-- 横线 /*",
  '"字符串 /* 里"',
  '"没合上 /*',
  "'c'",
  "\\",
  "x \\",
  "a / b * c",
  "0x1f + 2.5e3",
  "return",
  "",
  "",
  "  缩进 SELECT",
];

for (const [lang, seed] of [
  ["ts", 1],
  ["py", 2],
  ["sql", 3],
  ["diff", 4],
  ["text", 5],
] as const) {
  test(`${lang}：随机代码一个字一个字地长，分段上色拼起来和整段上色一样，定下来的段不变`, () => {
    const rand = lcg(seed);
    let froze = 0;
    for (let doc = 0; doc < 60; doc++) {
      const code = Array.from({ length: 40 }, () => bits[rand(bits.length)]).join("\n");
      let st: CodeChunks | null = null;
      for (let n = 1; n <= code.length; n++) {
        const part = code.slice(0, n);
        const prev: CodeChunks | null = st;
        st = streamCode(prev, part, lang, 16);
        if (prev) expect(st.frozen.slice(0, prev.frozen.length), `第 ${doc} 段前 ${n} 个字`).toEqual(prev.frozen);
        const joined = st.frozen.map((c) => highlight(c, lang)).join("") + highlight(part.slice(st.head), lang);
        expect(joined, `第 ${doc} 段前 ${n} 个字：${JSON.stringify(part)}`).toBe(highlight(part, lang));
      }
      froze += st!.frozen.length;
    }
    expect(froze, "真的定下了段").toBeGreaterThan(60);
  });
}

test("最后一个换行不定下来：围栏合上时代码末尾的换行会被去掉，前面定下的段还能接着用", () => {
  const code = Array.from({ length: 30 }, (_, i) => `let v${i} = ${i};`).join("\n");
  const st = streamCode(null, code + "\n", "ts", 16);
  expect(st.head).toBeLessThanOrEqual(code.length);
  expect(streamCode(st, code, "ts", 16).frozen).toEqual(st.frozen);
});

test("前面的字变了或换了语言：从头分段", () => {
  const code = Array.from({ length: 30 }, (_, i) => `let v${i} = ${i};`).join("\n");
  const st = streamCode(null, code, "ts", 16);
  expect(st.frozen.length).toBeGreaterThan(0);
  const other = "x" + code.slice(1);
  expect(streamCode(st, other, "ts", 16)).toEqual(streamCode(null, other, "ts", 16));
  expect(streamCode(st, code, "py", 16)).toEqual(streamCode(null, code, "py", 16));
});
