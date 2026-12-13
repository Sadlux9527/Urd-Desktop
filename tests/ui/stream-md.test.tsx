// 回答还在输出时，没写完的 **粗体、`代码、链接不露出符号；写完以后和整段画出来的一样。
import { chat, conv, history, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";
import { seal, user } from "../unit/events";

const live = (kind: string, text = "") => chat({ t: "event", session: "a", kind, text });
const ai = () => document.querySelector<HTMLElement>(".chat .m.ai.streaming .prose")!;
const done = () => [...document.querySelectorAll<HTMLElement>(".chat .m.ai .prose")].at(-1)!;

/** 开一个正在跑的对话，回答已经输出到 sofar */
async function streaming(sofar: string) {
  await list(conv("a", "甲"));
  useC2.getState().open("a");
  await show(<div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}><Chat /></div>);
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

test("写完以后和整段画出来的一样", async () => {
  const full = "这里有个重点：**缓存要先失效**，详见[文档](https://example.com/doc)。";
  await streaming("这里有个重点：**缓存要先");
  await live("delta", full.slice("这里有个重点：**缓存要先".length));
  await live("text", full); await live("mark", "m1"); await live("status", "idle");
  await vi.waitFor(() => expect(document.querySelector(".chat .m.ai.streaming")).toBeNull());
  expect(done().querySelector("strong")?.textContent).toBe("缓存要先失效");
  expect(done().querySelector("a")?.getAttribute("href")).toBe("https://example.com/doc");
});
