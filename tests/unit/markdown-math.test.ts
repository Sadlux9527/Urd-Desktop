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

test.each(["$$\nx^2\n$$", "$$x^2$$", String.raw`\[x^2\]`])("只有制表符的一行不算空行，下一行的公式仍是块级公式：%s", (formula) => {
  const root = render(`上文\n\t\n${formula}`);
  expect(root.querySelector(".md-math-blk annotation")?.textContent).toBe("x^2");
});

test("后面隔着空行的公式不改变前面段落的排法：和后文是普通字时一样", () => {
  const paras = (source: string) => [...render(source).querySelectorAll("p")].map((p) => p.textContent);
  expect(paras("a\n    b\n|-|\n\n$$x^2$$")).toEqual(paras("a\n    b\n|-|\n\n后文").slice(0, -1));
});
