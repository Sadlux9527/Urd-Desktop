import { chat, conv, fake, hide, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import App from "../../src/App";
import { ask } from "../../src/components/ui";
import { useC2 } from "../../src/store";
import { rememberReturnNote, sendScope, useOutbox } from "../../src/cloud/send";
import { clearSelfCheckReportForTest, runSelfCheck } from "../../src/selfcheck";
import { useDrafts } from "../../src/drafts";
import { useInbox } from "../../src/inbox";
import { seal, user } from "../unit/events";

const st = useC2.getState;
const toggle = page.getByRole("button", { name: "需要我", exact: true });
const inbox = page.getByRole("region", { name: "需要我" });
const button = (name: string) => inbox.getByRole("button", { name, exact: true });
const box = page.getByRole("combobox");
const next = () => userEvent.keyboard("{Meta>}{Shift>}.{/Shift}{/Meta}");

beforeEach(() => {
  fake.on.native = ({ op }) => op === "hello" ? { ops: [], limits: {} } : {};
});

afterEach(async () => {
  hide();
  useInbox.setState(useInbox.getInitialState());
  clearSelfCheckReportForTest("/work");
  delete fake.on.consent_reply;
  delete fake.on.core_send_tracked;
  delete fake.on.native;
  delete fake.on.run_shell;
  useOutbox.setState({ list: [], returnNotes: {} });
  if (st().prefs.active !== "c1") await st().switchAccount("c1");
  useDrafts.setState({ buckets: {} });
  const { usage, member } = useC2.getInitialState();
  useC2.setState({ sessions: [], awaitingSessions: {}, unreadSessions: {}, consents: [], consentReplies: new Set(),
    draftInsert: null, settingsTab: null, settingsTarget: null, error: "", usage, member });
  await push("c2ly-status", "online");
});

test("跳到权限，允许后顶栏和对话同步清除，只回复一次", async () => {
  const replies: unknown[] = [];
  fake.on.consent_reply = ({ id, allow }) => { replies.push({ id, allow }); return true; };
  await list(conv("permissions"));
  st().open("permissions");
  await history("permissions", []);
  await show(<App />);
  await push("c2ly-consent", { id: 101, tool: "exec", summary: "echo inbox" });
  await expect.element(toggle).toHaveTextContent("1");
  await next();
  await expect.element(button("允许")).toBeVisible();
  await expect.element(button("允许")).toHaveFocus();
  (button("拒绝").element() as HTMLElement).focus();
  await next();
  await expect.element(button("允许")).toHaveFocus();
  expect(page.getByText("echo inbox", { exact: true }).elements()).toHaveLength(2);
  await button("允许").click();
  await expect.element(inbox).toHaveTextContent("没有待处理的事项或未读对话");
  await expect.element(page.getByText("echo inbox")).not.toBeInTheDocument();
  expect(replies).toEqual([{ id: 101, allow: true }]);
});

test("确认框打开时收件箱快捷键不响应", async () => {
  await show(<App />, false);
  rememberReturnNote(sendScope("c1", null), "未处理");
  const answer = ask({ title: "确认退出？" });
  const dialog = page.getByRole("dialog", { name: "确认退出？" });
  await expect.element(dialog).toBeVisible();
  try {
    await userEvent.keyboard("{Meta>}i{/Meta}");
    expect(inbox.query()).toBeNull();
    await next();
    expect(inbox.query()).toBeNull();
  } finally {
    await dialog.getByRole("button", { name: "取消" }).click();
    await answer;
  }
});

test("浮层权限卡按 Esc 只关闭收件箱，不拒绝", async () => {
  const replies: unknown[] = [];
  fake.on.consent_reply = args => { replies.push(args); return true; };
  await show(<App />);
  await push("c2ly-consent", { id: 102, tool: "exec", summary: "echo pending" });
  await toggle.click();
  const card = inbox.getByRole("group", { name: "权限确认" });
  await expect.element(card).toBeVisible();
  (card.element() as HTMLElement).focus();
  const hint = card.element().textContent;
  await userEvent.keyboard("{Escape}");
  await expect.element(inbox).not.toBeInTheDocument();
  await expect.element(page.getByText("echo pending")).toBeVisible();
  expect(replies).toEqual([]);
  expect(hint).not.toContain("Esc 拒绝");
});

test("快捷键开关，等待项点开后能看到对话，下一项从设置跳回对话", async () => {
  await list(conv("plan", "项目规划", { waiting: "plan", running: true, updated_at: 2 }), conv("ask", "需要选择", { running: true }));
  await show(<App />);
  await chat({ t: "event", kind: "question", session: "ask", text: "{}" });
  await userEvent.keyboard("{Meta>}i{/Meta}");
  await expect.element(button("提问 需要选择")).toBeVisible();
  await expect.element(inbox).toHaveFocus();
  await userEvent.keyboard("{Meta>}i{/Meta}");
  await expect.element(inbox).not.toBeInTheDocument();
  await toggle.click();
  await inbox.getByRole("button", { name: /计划.*项目规划/ }).click();
  await history("plan", seal([user("规划内容")]));
  await expect.element(page.getByText("规划内容")).toBeVisible();
  st().openSettings("general");
  await next();
  await history("ask", seal([user("选择内容")]));
  await expect.element(page.getByText("选择内容")).toBeVisible();
});

test.each([undefined, "question"])("实时审批先于旧列表（waiting=%s）到达时仍显示审批，继续输出后不再阻塞", async waiting => {
  const approval = conv("approval", "运行检查", { running: true });
  await list(approval);
  await show(<App />);
  await chat({ t: "event", kind: "approve", session: "approval", text: "{}" });
  await list({ ...approval, waiting });
  await toggle.click();
  await expect.element(button("审批 运行检查")).toBeVisible();
  await chat({ t: "event", kind: "text", session: "approval", text: "继续" });
  await expect.element(inbox).toHaveTextContent("没有待处理的事项或未读对话");
});

test("全部标为已读后重开收件箱仍为空", async () => {
  await list(conv("read1"), conv("read2"));
  useC2.setState({ unreadSessions: { read1: true, read2: true } });
  await show(<App />);
  await toggle.click();
  await button("全部标为已读").click();
  await toggle.click();
  await toggle.click();
  await expect.element(inbox).toHaveTextContent("没有待处理的事项或未读对话");
});

test("暂存可取回原对话，退回提示可确认", async () => {
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("send"), conv("else"));
  st().open("send");
  await history("send", []);
  await show(<App />);
  fake.on.core_send_tracked = () => false;
  await push("c2ly-status", "connecting");
  await userEvent.fill(box, "收件箱取回");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("没连上服务器，连上后自动发出")).toBeVisible();
  st().open("else");
  rememberReturnNote(sendScope("c1", "else"), "之前的消息超时");
  await toggle.click();
  await button("知道了").click();
  await expect.element(inbox.getByText("之前的消息超时")).not.toBeInTheDocument();
  await button("取回").click();
  await expect.element(box).toHaveValue("收件箱取回");
});

test("自检失败填进原对话，切账号不显示原报告和退回提示", async () => {
  fake.on.run_shell = () => ({ code: 1, out: "验收未通过" });
  await list(conv("fix", "修复项目"));
  await show(<App />);
  await runSelfCheck("/work", { session: "fix", postToChat: false, defs: [
    { name: "验收", command: "check", source: "launch.json", engine: "unknown" },
  ] });
  await expect.element(toggle).toHaveTextContent("1");
  await toggle.click();
  await button("填入修复提示").click();
  await expect.poll(() => (box.element() as HTMLTextAreaElement).value).toMatch(/改后自检失败.*验收未通过/s);
  rememberReturnNote(sendScope("c1", null), "旧账号消息");
  await toggle.click();
  await expect.element(inbox.getByText("旧账号消息")).toBeVisible();
  await st().switchAccount("c2");
  await list(conv("fix", "同名对话"));
  await expect.element(inbox).toHaveTextContent("没有待处理的事项或未读对话");
});

test("新用例没有上次的失败报告；打开文件夹关浮层，忽略后清除角标", async () => {
  await show(<App />);
  await toggle.click();
  await expect.element(inbox).toHaveTextContent("没有待处理的事项或未读对话");
  fake.on.run_shell = () => ({ code: 1, out: "失败" });
  await runSelfCheck("/work", { session: null, postToChat: false, defs: [
    { name: "验收", command: "check", source: "launch.json", engine: "unknown" },
  ] });
  await button("打开文件夹").click();
  await expect.element(inbox).not.toBeInTheDocument();
  await toggle.click();
  await button("忽略").click();
  await expect.element(inbox).toHaveTextContent("没有待处理的事项或未读对话");
  expect(toggle.element().textContent).toBe("");
});
