import { chat, conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { SplitPane } from "../../src/components/SplitPane";
import { useC2 } from "../../src/store";
import { seal, text, user } from "../unit/events";

const state = useC2.getState;
afterEach(() => { delete fake.on.core_send_tracked; delete fake.on.control; state().closeSplit(); });

test.each([
  { pane: "主区", split: false, disconnect: false },
  { pane: "分屏", split: true, disconnect: false },
  { pane: "主区", split: false, disconnect: true },
  { pane: "分屏", split: true, disconnect: true },
])("$pane 手动翻页丢回包后可用原游标重试（断线：$disconnect）", async ({ split, disconnect }) => {
  const id = `missing-older-${split}-${disconnect}`;
  const events = seal([user("再上一页"), user("上一页"), user("这一页")]);
  const before = events[2].id;
  await list(conv(id));
  if (split) state().openSplit(id); else state().open(id);
  await chat({ t: "history", session: id, events: events.slice(2), more: true });
  await show(split ? <SplitPane /> : <Chat />);
  const more = page.getByRole("button", { name: "加载更早的内容" });
  await expect.element(more).toBeEnabled();
  try {
    if (disconnect) {
      await more.click();
      await expect.element(page.getByRole("button", { name: "加载中…" })).toBeDisabled();
      await push("c2ly-status", "offline");
    } else {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        (more.element() as HTMLButtonElement).click();
        await vi.advanceTimersByTimeAsync(60_000);
      } finally { vi.useRealTimers(); }
    }
    await expect.element(more).toBeEnabled();
    await expect.element(page.getByText("这一页")).toBeVisible();
    expect(got("chat_history").filter((m) => m.before != null)).toMatchObject([{ session: id, before }]);
    if (disconnect) {
      await push("c2ly-status", "online");
      await chat({ t: "history", session: id, events: events.slice(2), more: true });
      await expect.element(more).toBeEnabled();
    }
    await more.click();
    expect(got("chat_history").filter((m) => m.before != null)).toMatchObject([{ session: id, before }, { session: id, before }]);
    await chat({ t: "history", session: id, before, events: events.slice(1, 2), more: true });
    const previous = () => [...document.querySelectorAll(".m.user .bubble")].filter((el) => el.textContent === "上一页");
    await expect.poll(() => previous().length).toBe(1);
    await chat({ t: "history", session: id, before, events: events.slice(1, 2), more: false });
    await chat({ t: "history", session: id, events: events.slice(2), more: true });
    await expect.element(more).toBeEnabled();
    await more.click();
    const next = events[1].id;
    expect(got("chat_history").filter((m) => m.before != null).map((m) => m.before)).toEqual([before, before, next]);
    expect(previous()).toHaveLength(1);
    await chat({ t: "history", session: id, before: next, events: events.slice(0, 1), more: false });
  } finally {
    if (disconnect) await push("c2ly-status", "online");
  }
});

test("上一轮最后的分屏回答排在下一条提问之前", async () => {
  await list(conv("split", "分屏", { running: true }));
  state().openSplit("split");
  await history("split", seal([user("第一问"), text("第一答")]));
  await chat({ t: "event", session: "split", kind: "delta", text: "上一轮最后一段" });
  await state().sendSplit("第二问");
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(state().splitItems.slice(-2)).toMatchObject([{ k: "ai", text: "上一轮最后一段" }, { k: "user", text: "第二问" }]);
  await chat({ t: "event", session: "split", kind: "user", text: "第二问" });
  expect(state().splitItems.filter((item) => item.k === "user" && item.text === "第二问")).toHaveLength(1);
});

test("撤掉发送失败的分屏气泡，重连时补拉两个窗格", async () => {
  await list(conv("main"), conv("split"));
  state().open("main"); state().openSplit("split");
  fake.on.control = ({ msg }) => { if (msg.t === "chat_send") throw new Error("发送未送达"); fake.sent.push(msg); };
  fake.on.core_send_tracked = () => { throw new Error("发送未送达"); };
  expect(await state().sendSplit("没有发出")).toBe(false);
  expect(state().splitItems).toMatchObject([{ k: "note", text: expect.stringContaining("发送未送达") }]);
  fake.sent.length = 0;
  await push("c2ly-status", "offline"); await push("c2ly-status", "online");
  expect(got("chat_history").map((m) => m.session)).toEqual(["main", "split"]);
});

test("切走的分屏请求失败时，新窗格仍独立加载", async () => {
  await list(conv("main"), conv("old"), conv("new"));
  let reject!: (error: Error) => void;
  const old = new Promise<never>((_, fail) => { reject = fail; });
  fake.on.control = ({ msg }) => msg.session === "old" ? old : null;
  state().open("main"); state().openSplit("old"); state().openSplit("new");
  expect(state()).toMatchObject({ loading: true, splitLoading: true });
  reject(new Error("旧窗格失败"));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(state()).toMatchObject({ loading: true, splitLoading: true, splitItems: [] });
  await history("new", seal([user("新窗格的内容")]));
  expect(state()).toMatchObject({ loading: true, splitLoading: false, splitItems: [{ k: "user", text: "新窗格的内容" }] });
});

test("分屏右侧回答中按 Esc 同样连按两次才停，点停止按钮一次就停", async () => {
  await list(conv("a"), conv("s", "分屏对话", { running: true }));
  state().openSplit("s");
  await show(<div style={{ display: "flex", flexDirection: "column", width: 280, height: 480 }}><SplitPane /></div>);
  const splitBox = page.getByPlaceholder(/发消息给/);
  const stopBtn = page.getByRole("button", { name: "停止", exact: true });
  const hint = page.getByRole("status").filter({ hasText: "再按一次 Esc 停止" });
  await expect.element(stopBtn).toBeVisible();
  await userEvent.click(splitBox);

  await userEvent.keyboard("{Escape}");
  await expect.element(hint).toBeVisible();
  expect(got("chat_stop")).toEqual([]);

  await userEvent.keyboard("{Escape}");
  await expect.poll(() => got("chat_stop")).toEqual([{ t: "chat_stop", session: "s" }]);
  await expect.element(hint).not.toBeInTheDocument();

  await userEvent.click(stopBtn);
  await expect.poll(() => got("chat_stop")).toEqual([
    { t: "chat_stop", session: "s" },
    { t: "chat_stop", session: "s" },
  ]);
});

test.each([
  { engine: "新引擎", old: false },
  // 旧引擎（WebKit 26.2、WebView2 123 以前）不认 field-sizing，走脚本量高度那一路
  { engine: "旧引擎", old: true },
])("分屏输入框（$engine）：打多行变高，行太多就在框里滚，清空后变回一行高", async ({ old }) => {
  const id = `grow-${old}`;
  const off = document.createElement("style");
  if (old) {
    off.textContent = ".composer textarea { field-sizing: fixed !important; }";
    document.head.append(off);
    const supports = CSS.supports.bind(CSS);
    vi.spyOn(CSS, "supports").mockImplementation(((a: string, b?: string) => (a === "field-sizing" ? false : b === undefined ? supports(a) : supports(a, b))) as typeof CSS.supports);
  }
  onTestFinished(() => { off.remove(); vi.restoreAllMocks(); });
  await list(conv(id));
  state().openSplit(id);
  await show(<SplitPane />);
  await history(id, seal([user("右边的对话")]));
  const box = page.getByPlaceholder(/发消息给/);
  await expect.element(box).toBeVisible();
  const el = box.element() as HTMLTextAreaElement;
  const one = el.getBoundingClientRect().height;
  await userEvent.fill(box, "一\n二\n三\n四");
  await expect.poll(() => el.getBoundingClientRect().height).toBeGreaterThan(one);
  const four = el.getBoundingClientRect().height;
  await userEvent.fill(box, Array.from({ length: 40 }, (_, i) => `第 ${i} 行`).join("\n"));
  await expect.poll(() => el.scrollHeight).toBeGreaterThan(el.clientHeight);
  expect(el.getBoundingClientRect().height).toBeGreaterThan(four);
  await userEvent.fill(box, "");
  await expect.poll(() => el.getBoundingClientRect().height).toBe(one);
});

test("分屏长回答继续输出时，已写完的段落保留选区", async () => {
  const id = "split-stream-selection";
  await list(conv(id));
  state().openSplit(id);
  await history(id, seal([user("问题")]));
  await show(<SplitPane />);
  const delta = (text: string) => chat({ t: "event", session: id, kind: "delta", text });
  await chat({ t: "event", session: id, kind: "status", text: "running" });
  const first = "先选中这里，" + "这是第一段。".repeat(25);
  await delta(first + "\n\n下一段");
  const prose = () => document.querySelector(".split-chat .m.ai.streaming .prose");
  await expect.poll(() => prose()?.textContent).toContain("下一段");
  const selection = window.getSelection()!;
  selection.selectAllChildren(prose()!.querySelector("p")!);
  try {
    expect(selection.toString()).toBe(first);
    await delta("继续写");
    await expect.poll(() => prose()?.textContent).toContain("继续写");
    expect(selection.toString()).toBe(first);
  } finally { selection.removeAllRanges(); }
});
