// 回答还在输出时，没写完的 **粗体、`代码、链接不露出符号；写完以后和整段画出来的一样。
import { chat, conv, history, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { Chat } from "../../src/components/Chat";
import { md } from "../../src/markdown";
import { useC2 } from "../../src/store";
import { seal, user } from "../unit/events";

const live = (kind: string, text = "") => chat({ t: "event", session: "a", kind, text });
const ai = () => document.querySelector<HTMLElement>(".chat .m.ai.streaming .prose")!;
const done = () => [...document.querySelectorAll<HTMLElement>(".chat .m.ai .prose")].at(-1)!;

/** 开一个正在跑的对话，回答已经输出到 sofar */
async function streaming(sofar: string) {
  await list(conv("a", "甲"));
  useC2.getState().open("a");
  await show(
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <Chat />
    </div>,
  );
  await history("a", seal([user("问")]));
  await live("status", "running");
  await live("delta", sofar);
  await vi.waitFor(() => expect(ai()?.textContent?.length).toBeGreaterThan(0));
}

test("粗体写了开头还没写完：已经是粗体，看不到 **", async () => {
  await streaming("这里有个重点：**缓存要先失效");
  await vi.waitFor(() => expect(ai().querySelector("strong")?.textContent).toBe("缓存要先失效"));
  expect(ai().textContent).not.toContain("*");
});

test("行内代码没写完：已经是代码样式，看不到反引号", async () => {
  await streaming("先跑 `pnpm i --fro");
  await vi.waitFor(() => expect(ai().querySelector("code")?.textContent).toBe("pnpm i --fro"));
  expect(ai().textContent).not.toContain("`");
});

test.each([
  ["链接", "详见[官方文档](https://example.com/do", "详见官方文档"],
  ["链接的文字", "详见[官方文", "详见官方文"],
  ["图片", "架构如下：![架构图](https://exa", "架构如下："],
])("%s写到一半：只显示文字，没有半截括号，也没有点不动的链接和破图", async (_, sofar, shown) => {
  await streaming(sofar);
  await vi.waitFor(() => expect(ai().textContent!.trim()).toBe(shown));
  expect(ai().querySelector("a")).toBeNull();
  expect(ai().querySelector("img")).toBeNull();
});

test("长回答：前面写完的段落不动，只补最后一段；代码块里的 ** 原样保留", async () => {
  const head = "第一段说明，" + "写得长一点，".repeat(20) + "\n\n```js\nconst x = 2 ** 3;\n```\n\n";
  await streaming(head + "最后一段的**重点还没写完");
  await vi.waitFor(() => expect(ai().querySelector(".prose-blk strong")?.textContent).toBe("重点还没写完"));
  expect(ai().querySelector("pre code")?.textContent).toContain("2 ** 3");
  expect(ai().textContent).not.toContain("**重点");
});

test("公式写到一半不硬画，写完再画", async () => {
  await streaming("面积是 $$\\frac{a}{");
  // 半截公式按原文显示，不补成公式去画（补上会是红色报错）
  await vi.waitFor(() => expect(ai().textContent).toContain("$$\\frac{a}{"));
  expect(ai().querySelector(".katex, .katex-error")).toBeNull();
  await live("delta", "b}$$");
  await vi.waitFor(() => expect(ai().querySelector(".md-math-in annotation")?.textContent).toBe("\\frac{a}{b}"));
  expect(ai().querySelector(".katex-error")).toBeNull();
  expect(ai().textContent).not.toContain("$$");
});

/** 一段长代码：块注释和反引号字符串都跨行 */
const longCode = Array.from({ length: 160 }, (_, i) =>
  i % 10 === 3
    ? `/* 第 ${i} 行的注释\n   跨了一行 */`
    : i % 10 === 7
      ? `const s${i} = \`模板\n字符串 ${i}\`;`
      : `const value${i} = load("${i}.json"); // 第 ${i} 行`,
).join("\n");
/** 代码前 n 个字在回答里显示出来的样子：末尾的空白不算 */
const codeSoFar = (n: number) => longCode.slice(0, n).trimEnd();
const shownCode = () => ai().querySelector("pre code")!.textContent!.trimEnd();
const colored = (el: Element) =>
  [...el.querySelectorAll("pre code [class^=tk-]")].map((s) => `${s.className}:${s.textContent}`);

test("长代码块还没写完：前面写完的行不重画，上色和整段画出来的一样", async () => {
  await streaming("```ts\n" + longCode.slice(0, 3000));
  const first = ai().querySelector("pre code .tk-k")!;
  expect(first.textContent).toBe("const");
  await live("delta", longCode.slice(3000, 3600));
  await vi.waitFor(() => expect(shownCode()).toBe(codeSoFar(3600)));
  expect(first.isConnected, "第一行还是原来的节点").toBe(true);
  const whole = document.createElement("div");
  whole.innerHTML = md("```ts\n" + codeSoFar(3600) + "\n```");
  expect(colored(ai())).toEqual(colored(whole));
  expect(ai().querySelector(".code-bar span")?.textContent).toBe("ts");
  expect(ai().querySelector(".code-copy")).not.toBeNull();

  const full = "```ts\n" + longCode + "\n```\n\n完。";
  await live("delta", full.slice("```ts\n".length + 3600));
  await live("text", full);
  await live("mark", "m1");
  await live("status", "idle");
  await vi.waitFor(() => expect(document.querySelector(".chat .m.ai.streaming")).toBeNull());
  expect(done().querySelector("pre code")!.textContent).toBe(longCode);
});

test("长代码块定下一段时：在淡入的字接着淡入，新来的字也淡入", async () => {
  // 淡入拉长到 10 分钟：测试跑多慢都不会有字提前淡完
  const root = document.documentElement.style;
  root.setProperty("--dsh-claude-duration-stream-fade", "600s");
  try {
    // 打开时已经写了一段：这一段直接显示，之后来的字逐字淡入
    const start = 1100;
    await streaming("```ts\n" + longCode.slice(0, start));
    // 每批大小轮着来：一批里有好几行时，断点会落在这一批新来的字中间
    const sizes = [50, 200, 400, 30];
    for (let n = start, i = 0; n < 4000; n += sizes[i++ % sizes.length]) {
      const to = n + sizes[i % sizes.length];
      await live("delta", longCode.slice(n, to));
      await vi.waitFor(() => expect(shownCode()).toBe(codeSoFar(to)));
      // 淡入中的字：旧的档在前，每档按到达先后
      let fading = "";
      for (let s = 7; s >= 0; s--)
        for (const r of CSS.highlights.get(`c2-tok-${s}`) ?? []) {
          const node = r.startContainer as Text;
          if (node.isConnected) fading += node.data.slice(r.startOffset, r.endOffset);
        }
      expect(fading, `前 ${to} 个字`).toBe(longCode.slice(start, to).replace(/\s/g, ""));
    }
  } finally {
    root.removeProperty("--dsh-claude-duration-stream-fade");
  }
});

test("写完以后和整段画出来的一样", async () => {
  const full = "这里有个重点：**缓存要先失效**，详见[文档](https://example.com/doc)。";
  await streaming("这里有个重点：**缓存要先");
  await live("delta", full.slice("这里有个重点：**缓存要先".length));
  await live("text", full);
  await live("mark", "m1");
  await live("status", "idle");
  await vi.waitFor(() => expect(document.querySelector(".chat .m.ai.streaming")).toBeNull());
  expect(done().querySelector("strong")?.textContent).toBe("缓存要先失效");
  expect(done().querySelector("a")?.getAttribute("href")).toBe("https://example.com/doc");
});
