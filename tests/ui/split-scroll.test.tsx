// 分屏那一栏往上翻：视口顶上那一行不动；翻出来以后上面的内容再变高变矮，它也不动。
// 应用里的 WKWebView 没有滚动锚定（CSS.supports("overflow-anchor", "none") 是 false），Playwright 带的 WebKit 和 Chromium 有，
// 会替代码兜住。所以这里先把浏览器自己的锚定关掉，和真应用一样全靠代码自己摆。
import { chat, conv, got, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { SplitPane } from "../../src/components/SplitPane";
import { useC2 } from "../../src/store";
import { seal, stats, text, user } from "../unit/events";

const all = seal(
  Array.from({ length: 16 }, (_, i) => [
    user(`第 ${i + 1} 问`),
    text(`第 ${i + 1} 答。\n\n${"这是一段要占几行的回答。".repeat(2 + ((i * 5) % 9))}`),
    stats(),
  ]).flat(),
);
const cut = 24; // 第 9 问开始是第一页
const box = () => document.querySelector<HTMLElement>(".split-chat")!;
const topOf = (el: Element) => el.getBoundingClientRect().top - box().getBoundingClientRect().top;
const frames = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));

test("分屏往上翻一页：顶上那一行不动；之后上面变高也不动", async () => {
  await list(conv("a", "甲"), conv("b", "乙"));
  useC2.getState().openSplit("b");
  await show(
    <div style={{ display: "flex", flexDirection: "column", height: 480, width: 420 }}>
      <SplitPane />
    </div>,
  );
  await chat({ t: "history", session: "b", events: all.slice(cut), more: true });
  await vi.waitFor(() => expect(box().textContent).toContain("第 16 答"));
  box().style.overflowAnchor = "none";

  box().scrollTop = 0;
  box().dispatchEvent(new Event("scroll"));
  await frames();
  const mark = [...box().querySelectorAll(".m.user")].find((m) => topOf(m) > 0)!;
  const before = topOf(mark);
  await userEvent.click(document.querySelector<HTMLElement>(".split-chat .more")!);
  await vi.waitFor(() => expect(got("chat_history").at(-1)).toMatchObject({ session: "b", before: cut + 1 }));
  await chat({ t: "history", session: "b", before: cut + 1, events: all.slice(0, cut), more: false });
  await vi.waitFor(() => expect(box().textContent).toContain("第 1 答"));
  await frames();
  expect(mark.isConnected).toBe(true);
  expect(Math.abs(topOf(mark) - before)).toBeLessThan(2);

  // 翻出来的那页里有一行慢了一拍才变高（图片载入、步骤展开）
  const above = [...box().querySelectorAll<HTMLElement>(".m.ai")].find((m) => topOf(m) < topOf(mark))!;
  above.style.paddingBottom = "300px";
  await vi.waitFor(() => expect(Math.abs(topOf(mark) - before)).toBeLessThan(2));
});
