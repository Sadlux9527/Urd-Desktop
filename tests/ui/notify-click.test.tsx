import { chat, conv, fake, hide, history, list, noticeBatches, push, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { emit } from "@tauri-apps/api/event";
import App from "../../src/App";
import { reportQuota } from "../../src/attention";
import { useInbox } from "../../src/inbox";
import { useC2 } from "../../src/store";
import { seal, user } from "../unit/events";

const st = useC2.getState;
const target = { kind: "focusSession", account: "c1", session: "ask" };
const settings = page.getByRole("switch", { name: "允许联网" });

afterEach(() => {
  hide();
  vi.restoreAllMocks();
  delete fake.on.notify;
  delete fake.on.take_open_intents;
  useInbox.setState(useInbox.getInitialState());
  st().closeSettings();
  useC2.setState({ sessions: [], unreadSessions: {}, consents: [], awaitingSessions: {} });
});

async function ready() {
  let taken = false;
  fake.on.take_open_intents = () => {
    taken = true;
    return [];
  };
  await list(conv("first"), conv("ask", "待回答"));
  st().open("first");
  st().openSettings("general");
  await show(<App />, false);
  await expect.poll(() => taken).toBe(true);
  await expect.element(settings).toBeVisible();
}

test("合并时后来的完成通知不覆盖提问的标题和目标", async () => {
  vi.spyOn(window.parent.document, "hasFocus").mockReturnValue(false);
  const notices: unknown[] = [];
  fake.on.notify = (args) => {
    notices.push(args);
  };
  await list(conv("ask", "待回答"), conv("done", "已完成", { running: true }));
  await noticeBatches(async (flush) => {
    await chat({ t: "event", session: "ask", kind: "question", text: "{}" });
    await chat({ t: "event", session: "done", kind: "status", text: "idle" });
    flush();
    expect(notices).toEqual([expect.objectContaining({ title: "待回答", body: "Claude 向你提出了一个问题", target })]);
  });
});

test("点击通知从设置切到对应对话", async () => {
  await ready();
  await emit("urd-open-intent", { target });
  await expect.element(settings).not.toBeInTheDocument();
  await history("ask", seal([user("目标对话内容")]));
  await expect.element(page.getByText("目标对话内容")).toBeVisible();
});

test("其他账号的旧通知不关闭设置，也不切账号或对话", async () => {
  await ready();
  await emit("urd-open-intent", { target: { ...target, account: "c2" } });
  expect(st().prefs.active).toBe("c1");
  expect(st().current).toBe("first");
  await expect.element(settings).toBeVisible();
});

test("点击权限通知展开收件箱并聚焦对应批准按钮", async () => {
  await ready();
  await push("c2ly-consent", { id: 100, tool: "exec", summary: "echo first" });
  await push("c2ly-consent", { id: 101, tool: "exec", summary: "echo pending" });
  await emit("urd-open-intent", { target: { kind: "openInbox", account: "c1", consent: "101" } });
  const inbox = page.getByRole("region", { name: "需要我" });
  const allow = inbox.getByRole("button", { name: "允许", exact: true });
  await expect.element(allow.nth(0)).toBeVisible();
  await expect.element(allow.nth(1)).toHaveFocus();
});

test("点击到期通知打开订阅设置", async () => {
  await ready();
  await emit("urd-open-intent", { target: { kind: "openSettings", account: "c1", tab: "subscription" } });
  await expect.element(page.getByRole("heading", { name: "订阅", exact: true })).toBeVisible();
});

test("点击额度通知打开账号与用量", async () => {
  await ready();
  vi.spyOn(window.parent.document, "hasFocus").mockReturnValue(false);
  let notice: unknown;
  fake.on.notify = (args) => {
    notice = args;
  };
  reportQuota("5 小时额度已用 80%", "c1");
  expect(notice).toBeDefined();
  await emit("urd-open-intent", notice);
  await expect.element(page.getByRole("heading", { name: "账号与用量" })).toBeVisible();
});
