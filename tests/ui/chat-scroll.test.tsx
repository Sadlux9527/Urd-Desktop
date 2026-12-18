import { chat, conv, got, list, push, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";
import type { ChatEvent } from "../../src/timeline";
import { useUiPrefs } from "../../src/ui-prefs";
import { dropPage } from "../../src/history-cache";
import { seal, stats, text, user } from "../unit/events";

const all = seal(
  Array.from({ length: 24 }, (_, i) => [
    user(`Turn ${i + 1}`),
    text(`Reply ${i + 1}\n\n${"A paragraph that wraps on a narrow window. ".repeat(8 + (i % 5))}`),
    stats(),
  ]).flat(),
);
const cut = 36;
const box = () => document.querySelector<HTMLElement>(".chat")!;
const topOf = (el: Element) => el.getBoundingClientRect().top - box().getBoundingClientRect().top;
const bottomGap = () => box().scrollHeight - box().scrollTop - box().clientHeight;
const row = (turn: number) => page.getByText(`Turn ${turn}`, { exact: true });
const userRow = (turn: number) => row(turn).element().closest(".m.user")!;
const more = () => page.getByRole("button", { name: "加载更早的内容" });
const older = () => got("chat_history").filter((m) => m.before != null);
const reply = (session: string, events: ChatEvent[], more = false, before?: number) =>
  chat({ t: "history", session, events, more, before });

const originalPrefs = useUiPrefs.getState();
afterEach(() => {
  originalPrefs.setShowTurnNav(originalPrefs.showTurnNav);
  originalPrefs.setChatAnchor(originalPrefs.chatAnchor);
});

function View() {
  const current = useC2((s) => s.current);
  return (
    <div style={{ display: "flex", flexDirection: "column", height: 460, width: 380 }}>
      {current ? <Chat /> : <div>Home</div>}
    </div>
  );
}

async function start(id: string) {
  useUiPrefs.getState().setShowTurnNav(false);
  useUiPrefs.getState().setChatAnchor(false);
  await list(conv(id), conv(`${id}-other`));
  useC2.getState().open(id);
  await show(<View />);
}

test("打开对话的首屏回包丢了，重新加载只发一次", async () => {
  const id = "missing-head";
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await list(conv(id));
    useC2.getState().open(id);
    await vi.advanceTimersByTimeAsync(60_000);
  } finally {
    vi.useRealTimers();
  }
  await show(<View />);
  const reload = page.getByRole("button", { name: "重新加载" });
  await expect.element(reload).toBeVisible();
  expect(got("chat_history")).toHaveLength(1);
  await reload.click();
  await expect.element(page.getByText("正在加载对话…")).toBeVisible();
  expect(got("chat_history").map((m) => m.session)).toEqual([id, id]);
  await reply(id, seal([user("重新加载成功")]));
  await expect.element(page.getByText("重新加载成功")).toBeVisible();
});

async function readAt(turn: number) {
  const el = userRow(turn);
  const inset = box().clientHeight / 10;
  box().scrollTop += topOf(el) - inset;
  await expect.poll(() => Math.abs(topOf(el) - inset)).toBeLessThan(2);
}

async function leave(id: string) {
  useC2.getState().open(`${id}-other`);
  await reply(`${id}-other`, seal([user("Other conversation")]));
  await expect.element(page.getByText("Other conversation")).toBeVisible();
  useC2.getState().newChat();
  await expect.element(page.getByText("Home", { exact: true })).toBeVisible();
  useC2.getState().open(id);
}

test("切回主对话保留已翻过的旧页，最新页往前走也不丢阅读位置", async () => {
  const id = "scroll-cached";
  await start(id);
  await reply(id, all.slice(cut, -3), true);
  await more().click();
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  await reply(id, all.slice(0, cut), false, cut + 1);
  await expect.element(row(5)).toBeInTheDocument();
  await readAt(5);
  const before = topOf(userRow(5));
  await leave(id);
  await expect.element(row(5)).toBeInTheDocument();
  await expect.poll(() => Math.abs(topOf(userRow(5)) - before)).toBeLessThan(2);
  await reply(id, all.slice(cut + 3), true);
  await expect.element(row(24)).toBeInTheDocument();
  await expect.poll(() => Math.abs(topOf(userRow(5)) - before)).toBeLessThan(2);
  expect(older()).toHaveLength(1);
});

test.each(["id", "ordinal", "missing"])("没有缓存时等异步历史再恢复：%s", async (mode) => {
  const id = `scroll-async-${mode}`;
  const events = mode === "ordinal" ? all.map((event) => ({ ...event, id: 0 })) : all;
  await start(id);
  await reply(id, events.slice(0, -3));
  await expect.element(row(23)).toBeInTheDocument();
  await readAt(7);
  const before = topOf(userRow(7));
  dropPage(id, "c1");
  await leave(id);
  await expect.element(page.getByText("正在加载对话…")).toBeVisible();
  // At this inset the previous reply is the top visible row.
  if (mode === "missing") await reply(id, all.filter((e) => e.id !== 17).slice(3));
  else await reply(id, mode === "ordinal" ? events : events.slice(3));
  await expect.element(row(7)).toBeInTheDocument();
  await expect.poll(() => Math.abs(topOf(userRow(7)) - before)).toBeLessThan(2);
});

test("没有缓存、先画出本机提示时，也等历史到了再恢复", async () => {
  const id = "scroll-async-note";
  await start(id);
  await reply(id, all.slice(0, -3));
  await expect.element(row(23)).toBeInTheDocument();
  await readAt(7);
  const before = topOf(userRow(7));
  dropPage(id, "c1");
  useC2.getState().open(`${id}-other`);
  await reply(`${id}-other`, seal([user("Other conversation")]));
  await expect.element(page.getByText("Other conversation")).toBeVisible();
  useC2.getState().localNoteFor(id, "Background note", "warn");
  useC2.getState().open(id);
  await expect.element(page.getByText("Background note")).toBeVisible();
  await reply(id, all.slice(3));
  await expect.element(row(7)).toBeInTheDocument();
  await expect.poll(() => Math.abs(topOf(userRow(7)) - before)).toBeLessThan(2);
});

test("切账号后再切回来，不恢复之前的位置，也不带回翻过的旧页", async () => {
  const id = "scroll-account";
  await start(id);
  await reply(id, all.slice(cut), true);
  await more().click();
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  await reply(id, all.slice(0, cut), false, cut + 1);
  await expect.element(row(5)).toBeInTheDocument();
  await readAt(5);
  try {
    await useC2.getState().switchAccount("c2");
    await expect.poll(() => useC2.getState().prefs.active).toBe("c2");
    await push("c2ly-status", "online");
  } finally {
    await useC2.getState().switchAccount("c1");
    await expect.poll(() => useC2.getState().prefs.active).toBe("c1");
    await push("c2ly-status", "online");
  }
  await list(conv(id), conv(`${id}-other`));
  useC2.getState().open(id);
  await reply(id, all.slice(cut), true);
  await expect.element(row(24)).toBeInTheDocument();
  await expect.element(row(5)).not.toBeInTheDocument();
  await expect.poll(bottomGap).toBeLessThan(2);
});

test("离开前跟着底部，重新打开时跟上新消息", async () => {
  const id = "scroll-bottom";
  await start(id);
  await reply(id, all.slice(0, -3));
  await expect.element(row(23)).toBeInTheDocument();
  await expect.poll(bottomGap).toBeLessThan(2);
  await leave(id);
  await reply(id, all);
  await expect.element(row(24)).toBeInTheDocument();
  await expect.poll(bottomGap).toBeLessThan(2);
});
