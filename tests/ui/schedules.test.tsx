import { chat, conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SchedulesTab } from "../../src/components/CoreAuto";
import { writeParentPrefs } from "../../src/bridge";
import { useC2 } from "../../src/store";
import type { Schedule } from "../../src/core/schedule";
import { useConn } from "../../src/core/conn";
import { scheduleTick } from "../../src/core/auto";
import { useInbox } from "../../src/inbox";
import { useDrafts } from "../../src/drafts";
import { useOutbox } from "../../src/cloud/send";
import App from "../../src/App";

test("run now persists and runs the current prompt draft", async () => {
  const task = {
    id: "schedule-test",
    n: "Test",
    v: "old prompt",
    folder: "/project",
    at: "09:00",
    days: "daily" as const,
    on: true,
    last: "",
  };
  const saved: Schedule[] = [task];
  await writeParentPrefs({ schedules: saved });
  useConn.setState({ running: true });
  useC2.getState().openSettings("schedules");
  await show(<SchedulesTab />);
  const prompt = page.getByRole("textbox", { name: "要发送的提示" });
  await userEvent.fill(prompt, "new prompt");
  await userEvent.click(page.getByRole("button", { name: "立即运行" }));
  await expect.poll(() => (fake.prefs.schedules as Schedule[])[0]?.v).toBe("new prompt");
  await expect
    .poll(() => fake.sent.some((message) => message.t === "chat_send" && message.text === "new prompt"))
    .toBe(true);
  // 新对话建好，发件箱里不留这一条（不然下一条测试建的对话会被认成这条开的）
  await chat({ t: "event", session: "run-0", kind: "created", text: "new prompt" });
  // created 还会异步写回设置，等写完再让下一条用例换任务。
  await expect.poll(() => savedTask().run?.session).toBe("run-0");
});

const event = (session: string, kind: string, text = "") => chat({ t: "event", session, kind, text });
const card = () => page.getByRole("group", { name: /定时任务 日报/ });
async function setup() {
  await writeParentPrefs({
    schedules: [
      { id: "s-run", n: "日报", v: "写一份日报", folder: "", at: "09:00", days: "daily", on: true, last: "" },
    ],
  });
  useConn.setState({ running: true });
  await show(<SchedulesTab />);
}
async function runNow() {
  const before = got("chat_send").length;
  await userEvent.click(card().getByRole("button", { name: "立即运行" }));
  await expect.poll(() => got("chat_send").length).toBe(before + 1);
}

test("定时任务跑完：卡片上写着结果，能点开那次的对话", async () => {
  await setup();
  await runNow();
  await expect.poll(() => card().element().textContent).toContain("发出了");
  await event("run-1", "created", "写一份日报");
  await list(conv("run-1", "日报"));
  await event("run-1", "status", "running");
  await event("run-1", "status", "idle");
  await expect
    .poll(() => ({ run: savedTask().run, card: card().element().textContent }))
    .toMatchObject({
      run: { session: "run-1", state: "done" },
      card: expect.stringContaining("跑完了"),
    });
  useC2.getState().open("other");
  await userEvent.click(card().getByRole("button", { name: "打开对话" }));
  await expect.poll(() => useC2.getState().current).toBe("run-1");
});

test("定时任务出错：写出出错的那句；自己停下的写被停下", async () => {
  await setup();
  await runNow();
  await event("run-2", "created", "写一份日报");
  await event("run-2", "status", "running");
  await event("run-2", "error", "额度用完了");
  await expect.poll(() => card().element().textContent).toContain("出错：额度用完了");
  await runNow();
  await event("run-3", "created", "写一份日报");
  await event("run-3", "status", "running");
  await event("run-3", "error", "stopped by the user");
  await expect.poll(() => card().element().textContent).toContain("被停下");
  await card()
    .getByRole("button", { name: /运行历史/ })
    .click();
  await expect.poll(() => card().element().textContent).toMatch(/被停下.*出错：额度用完了/);
});

const savedTask = () => (fake.prefs.schedules as Schedule[])[0];
const box = page.getByRole("combobox");
const inbox = page.getByRole("region", { name: "需要我" });
const toggle = page.getByRole("button", { name: "需要我", exact: true });
async function due(current = false, running = false) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 17, 9));
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("a", "前台对话", { running }));
  if (current) {
    useC2.getState().open("a");
    await history("a", []);
  }
  useC2.setState({ folder: "/mine" });
  await writeParentPrefs({
    schedules: [{ id: "daily", n: "日报", v: "写一份日报", folder: "/reports", at: "09:00", days: "daily", on: true }],
  });
  await show(<App />);
}
afterEach(async () => {
  vi.useRealTimers();
  useInbox.setState(useInbox.getInitialState());
  useDrafts.setState({ buckets: {} });
  useOutbox.setState({ list: [], returnNotes: {} });
  useC2.setState({ folder: "", error: "", settingsTab: null, unreadSessions: {}, sessions: [] });
  await push("c2ly-status", "online");
});

test.each([true, false])("自动运行不抢对话或首页草稿和目录，正在看对话：%s", async (current) => {
  await due(current);
  await box.fill("还没写完");
  await scheduleTick();
  await expect
    .poll(() => got("chat_send")[0])
    .toMatchObject({ text: "写一份日报", folder: "/reports", plan: false, place: "computer" });
  await event("daily", "created", "写一份日报");
  await list(conv("a", "前台对话"), conv("daily", "后台日报"));
  await expect.element(page.getByText("后台日报", { exact: true }).first()).toBeVisible();
  expect(useC2.getState()).toMatchObject({ current: current ? "a" : null, folder: "/mine" });
  await expect.element(box).toHaveValue("还没写完");
});

test("手动对话先建好也不串到后台任务", async () => {
  await due();
  await scheduleTick();
  await expect.poll(() => got("chat_send").length).toBe(1);
  await box.fill("我的问题");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_send").length).toBe(2);
  await event("mine", "created", "我的问题");
  await event("daily", "created", "写一份");
  await expect.poll(() => savedTask().run?.session).toBe("daily");
  expect(useC2.getState().current).toBe("mine");
});

test.each(["分叉", "空标题", "同文", "纯图"])("后台任务在途，前台%s先建好", async (kind) => {
  await due(kind === "分叉");
  await scheduleTick();
  const s = useC2.getState();
  if (kind === "分叉") s.startFork("a", "m2");
  const text = kind === "同文" ? "写一份日报" : kind === "纯图" ? "" : "换个思路";
  await s.send(text, text ? [] : [{ media_type: "image/png", data: "aQ==" }]);
  await event("", "accepted", got("chat_send")[kind === "同文" ? 1 : 0].id);
  const title = kind === "分叉" ? "前台对话" : kind === "纯图" ? "🖼" : kind === "空标题" ? "" : text;
  await event("mine", "created", title);
  expect(useC2.getState().current).toBe("mine");
  await event("daily", "created", "写一份日报");
  await expect.poll(() => savedTask().run?.session).toBe("daily");
  expect(useC2.getState().current).toBe("mine");
});

test.each(["有对话在跑", "离线"])("%s 时延后，到两小时只跳过一次，收件箱可忽略", async (reason) => {
  await due(false, reason === "有对话在跑");
  if (reason === "离线") await push("c2ly-status", "offline");
  await scheduleTick();
  await expect.poll(() => savedTask().run).toMatchObject({ state: "deferred", note: reason });
  vi.setSystemTime(new Date(2026, 11, 17, 11));
  await scheduleTick();
  await scheduleTick();
  expect(got("chat_send")).toHaveLength(0);
  expect(savedTask()).toMatchObject({
    last: "2026-12-17",
    runs: [{ state: "skipped", note: expect.stringContaining(reason) }],
  });
  await toggle.click();
  await expect.poll(() => inbox.element().textContent).toMatch(new RegExp(`需要你处理.*日报.*已跳过.*${reason}`));
  await inbox.getByRole("button", { name: "忽略" }).click();
  await expect.poll(() => inbox.element().textContent).toBe("没有待处理的事项或未读对话");
});

test("后台新对话被退回不改草稿，失败进收件箱", async () => {
  await due();
  await scheduleTick();
  await expect.poll(() => got("chat_send").length).toBe(1);
  await box.fill("我自己的草稿");
  await event("", "accepted", got("chat_send")[0].id);
  await event("", "error", "the server is busy");
  await expect.poll(() => savedTask().run?.state).toBe("failed");
  await expect.element(box).toHaveValue("我自己的草稿");
  await toggle.click();
  await expect.poll(() => inbox.element().textContent).toMatch(/需要你处理.*日报.*没发出去.*the server is busy/);
  await inbox.getByRole("button", { name: "查看定时任务" }).click();
  await expect.element(card()).toBeVisible();
});

test("用户在看云端设置时后台退回仍归到定时任务", async () => {
  await due();
  await scheduleTick();
  useC2.getState().openSettings("cloud");
  await event("", "accepted", got("chat_send")[0].id);
  await event("", "error", "the server is busy");
  await expect.poll(() => savedTask().run?.state).toBe("failed");
  expect(useC2.getState().settingsTab).toBe("cloud");
});

test("上一次修改还没写完又改一处，两处都存下来", async () => {
  await setup();
  let release!: () => void;
  const gate = new Promise<void>((ok) => {
    release = ok;
  });
  fake.on.core_prefs = async ({ patch }) => {
    if (patch) {
      await gate;
      fake.prefs = { ...fake.prefs, ...patch };
    }
    return fake.prefs;
  };
  onTestFinished(() => {
    delete fake.on.core_prefs;
  });
  await userEvent.click(card().getByRole("switch", { name: "启用 日报" }));
  await userEvent.click(card().getByRole("radio", { name: "工作日" }));
  release();
  await expect.poll(() => (fake.prefs.schedules as Schedule[])[0]).toMatchObject({ on: false, days: "weekdays" });
});

test("卡片上写下次运行的时间；停用的不写", async () => {
  await writeParentPrefs({
    schedules: [
      { id: "s-on", n: "开着的", v: "做事", folder: "", at: "09:00", days: "daily", on: true, last: "" },
      { id: "s-off", n: "关着的", v: "做事", folder: "", at: "09:00", days: "daily", on: false, last: "" },
    ],
  });
  await show(<SchedulesTab />);
  await expect
    .poll(() => page.getByRole("group", { name: /开着的/ }).element().textContent)
    .toMatch(/下次：(今天|明天) 09:00/);
  expect(page.getByRole("group", { name: /关着的/ }).element().textContent).not.toMatch(/下次/);
});

test("新建定时任务先填再保存：没保存前设置里没有，取消什么都不留，保存后开着", async () => {
  await writeParentPrefs({ schedules: [] });
  await show(<SchedulesTab />);
  await userEvent.click(page.getByRole("button", { name: "新建定时任务" }));
  await expect.element(page.getByRole("textbox", { name: "要发送的提示" })).toBeVisible();
  expect(fake.prefs.schedules).toEqual([]);
  await userEvent.click(page.getByRole("button", { name: "取消", exact: true }));
  await expect.element(page.getByRole("textbox", { name: "要发送的提示" })).not.toBeInTheDocument();
  expect(fake.prefs.schedules).toEqual([]);

  await userEvent.click(page.getByRole("button", { name: "新建定时任务" }));
  const save = page.getByRole("button", { name: "保存", exact: true });
  await expect.element(save).toBeDisabled();
  await userEvent.fill(page.getByRole("textbox", { name: "名称" }), "周报");
  await userEvent.fill(page.getByRole("textbox", { name: "要发送的提示" }), "写周报");
  await userEvent.click(save);
  await expect
    .poll(() => fake.prefs.schedules as Schedule[])
    .toEqual([expect.objectContaining({ n: "周报", v: "写周报", on: true })]);
  await expect.element(page.getByRole("switch", { name: "启用 周报" })).toBeVisible();
});
