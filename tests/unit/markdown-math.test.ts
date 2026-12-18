import { expect, test } from "vitest";
import { md } from "../../src/markdown";

const render = (source: string) => {
  const root = document.createElement("div");
  root.innerHTML = md(source);
  return root;
};

test.each(["计算 $$x^2$$", "X$$x^2$$", String.raw`计算 \[x^2\]`])("段落内的公式留在段落中：%s", (source) => {
  const root = render(source);
  expect(root.querySelector(".md-math-blk")).toBeNull();
  expect(root.querySelector("p .md-math-in annotation")?.textContent).toBe("x^2");
});

test.each(["echo $$", String.raw`print \[`])("行内代码中的公式标记保持原样：%s", (code) => {
  const root = render(`命令是 \`${code}\`。`);
  expect(root.querySelector("p code")?.textContent).toBe(code);
  expect(root.querySelector(".md-math-in, .md-math-blk")).toBeNull();
});

test.each(["$$x^2$$", "$$\nx^2\n$$", String.raw`\[x^2\]`])("独占一行的公式仍为块级公式：%s", (formula) => {
  const root = render(`上文\n${formula}\n下文`);
  expect(root.querySelector(".md-math-blk annotation")?.textContent).toBe("x^2");
  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["上文", "下文"]);
});

test.each(["$$\nx^2\n$$", "$$x^2$$", String.raw`\[x^2\]`])(
  "只有制表符的一行不算空行，下一行的公式仍是块级公式：%s",
  (formula) => {
    const root = render(`上文\n\t\n${formula}`);
    expect(root.querySelector(".md-math-blk annotation")?.textContent).toBe("x^2");
  },
);

// 公式只截真走得到它的那一段。前面的段落自己停在空行、标题这些地方时，后文有没有公式都一样排
test.each([
  ["a\n    b\n|-|\n\n", "$$x^2$$"],
  ["a\n    b\n|-|\n# h\nb\n\t\n", "$$x^2$$"],
  ["a\n    b\n|-|\n# h\nb\n\t\n", "$$oops"],
])("后文的公式不改变前面段落的排法：%j 后面接 %s", (head, tail) => {
  const before = (source: string) => [...render(source).querySelectorAll("p")].map((p) => p.textContent).slice(0, 2);
  expect(before(head + tail)).toEqual(before(head + "后文"));
});

// 没合上的 $$ 不截段落：截开以后公式又认不出来，Marked 会从 $$ 那行重新开始，把它和下面的 === 认成标题
test.each(["#a\n$$oops\n===", "a\n    b\n$$oops\n==="])("没合上的公式标记留在段落里：%j", (source) => {
  const root = render(source);
  expect(root.querySelector("h1, h2")).toBeNull();
  expect(root.querySelector("p")?.textContent).toContain("$$oops");
});

test("段落里先有没合上的 $$，后面独占一行的公式照样是块级公式", () => {
  const root = render("#a\n$$oops\nb\n$$x^2$$");
  expect(root.querySelector(".md-math-blk annotation")?.textContent).toBe("x^2");
  expect(root.querySelector("p")?.textContent).toContain("$$oops");
});

test("没合上的 $$ 后面紧跟一行公式、再跟 ===：没合上的留在段落里，公式是块级，=== 是普通字", () => {
  const root = render("#a\n$$oops\n$$x$$\n===");
  expect(root.querySelector("h1, h2")).toBeNull();
  expect(root.querySelector(".md-math-blk annotation")?.textContent).toBe("x");
  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["#a\n$$oops", "==="]);
});
