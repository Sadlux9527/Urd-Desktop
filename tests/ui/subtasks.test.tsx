// 别的对话交来的任务（内核 ask_agent 开的对话）收进侧栏组末的「子任务」行。见 docs/计划/侧栏收起子任务.md
import { chat, conv, fake, list, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Sidebar } from "../../src/components/Sidebar";
import { SidebarRail } from "../../src/components/SidebarRail";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";

// 列表里的标题就是服务器截到 60 个字的样子
const TASK = "(A task handed to you by Claude, from another conversation o";
const REVIEW = "(A review asked of you by Claude, from another conversation ";
const BY_GPT = "(A task handed to you by ChatGPT, from another conversation ";

const rows = () => [...document.querySelectorAll(".conv .t")].map((x) => x.textContent);
const fold = () => page.getByRole("button", { name: /^子任务（/ });
// 昨天中午：按日期分组时全落在同一组，不随跑测试的时刻变
const noon = new Date();
noon.setDate(noon.getDate() - 1);
noon.setHours(12, 0, 0, 0);
const now = Math.floor(noon.getTime() / 1000);

beforeEach(async () => {
  await list(
    conv("m1", "主会话一", { folder: "/work", updated_at: now - 300 }),
    conv("m2", "主会话二", { folder: "/work", updated_at: now - 400 }),
    conv("mine", "我自己开的 Gemini", { folder: "/work", agent: "gemini", updated_at: now - 500 }),
    ...Array.from({ length: 8 }, (_, i) =>
      conv(`t${i}`, TASK, { folder: "/work", agent: "codex", updated_at: now - i }),
    ),
    conv("r1", REVIEW, { folder: "/work", agent: "gemini", updated_at: now - 20 }),
    conv("g1", BY_GPT, { folder: "/work", agent: "gemini", updated_at: now - 30 }),
  );
  await show(
    <>
      <Sidebar width={268} onResize={() => {}} />
      <SidebarRail onExpand={() => {}} />
    </>,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  delete fake.on.notify;
  useC2.getState().closeSplit();
  useC2.setState({ unreadSessions: {}, awaitingSessions: {} });
  useUiPrefs.getState().setSidebarDateView(false);
  useUiPrefs.getState().setSidebarGroup("workspace");
});

test("交来的任务收进「子任务」行，自己开的 ChatGPT、Gemini 对话不收", async () => {
  await expect.element(fold()).toHaveTextContent("子任务（10）");
  expect(rows()).toEqual(["主会话一", "主会话二", "我自己开的 Gemini"]);
  await userEvent.click(fold());
  await expect.poll(() => rows().length).toBe(13);
  expect(rows()).toContain("Claude 交来的任务");
  expect(rows()).toContain("Claude 请你复核");
  expect(rows()).toContain("ChatGPT 交来的任务");
  expect(rows().join()).not.toContain("from another");
  await userEvent.click(fold());
  await expect.poll(() => rows().length).toBe(3);
});

test.each([
  ["单列表", () => useUiPrefs.getState().setSidebarGroup("flat")],
  ["文件夹树", () => useUiPrefs.getState().setSidebarGroup("tree")],
  ["按日期", () => useUiPrefs.getState().setSidebarDateView(true)],
])("%s视图也收", async (_name, pick) => {
  pick();
  await expect.element(fold()).toHaveTextContent("子任务（10）");
  expect(rows()).toEqual(["主会话一", "主会话二", "我自己开的 Gemini"]);
});

test("等你回答的留在外面，回答完回到「子任务」里", async () => {
  await chat({ t: "event", session: "t3", kind: "question", text: JSON.stringify({ id: "q", questions: [] }) });
  await expect.poll(rows).toContain("Claude 交来的任务");
  await expect.element(fold()).toHaveTextContent("子任务（9）");
  await expect.element(page.getByLabelText("等待确认")).toBeVisible();
  await chat({ t: "event", session: "t3", kind: "text", text: "继续了" });
  await expect.element(fold()).toHaveTextContent("子任务（10）");
  expect(rows()).not.toContain("Claude 交来的任务");
});

test("正在跑的在顶部「运行中」，打开的留在原处", async () => {
  await chat({ t: "event", session: "t1", kind: "status", text: "running" });
  await expect.element(page.getByText("运行中 · 1")).toBeVisible();
  await expect.element(fold()).toHaveTextContent("子任务（9）");
  useC2.getState().open("t5");
  await expect.element(fold()).toHaveTextContent("子任务（8）");
  await expect.poll(() => document.querySelector(".conv.cur .t")?.textContent).toBe("Claude 交来的任务");
});

test("做完不弹通知，未读只在「子任务」行上数，窄轨不算", async () => {
  vi.spyOn(window.parent.document, "hasFocus").mockReturnValue(false);
  const titles: string[] = [];
  fake.on.notify = ({ title }) => {
    titles.push(title);
  };
  const finish = async (s: string) => {
    await chat({ t: "event", session: s, kind: "status", text: "running" });
    await chat({ t: "event", session: s, kind: "status", text: "idle" });
  };
  // 同一批里同档通知后到的覆盖先到的。让子任务和 m1 一起结算，误发就会变成「ChatGPT 已完成」。
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await finish("m2");
    vi.runOnlyPendingTimers();
    expect(titles).toEqual(["Claude 已完成"]);

    await finish("m1");
    await finish("t1");
    await finish("t2");
    vi.runOnlyPendingTimers();
    expect(titles).toEqual(["Claude 已完成", "Claude 已完成"]);
  } finally {
    vi.useRealTimers();
  }
  await expect.element(fold()).toHaveTextContent("子任务（10）2");
  await expect.element(page.getByLabelText("2 个未读")).toBeVisible();
  await expect.element(page.getByTitle("2 个对话有新回复")).toBeInTheDocument();
});
