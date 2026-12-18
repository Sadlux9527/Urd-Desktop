import { conv, fake, list, noticeBatches, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import App from "../../src/App";
import { Consents } from "../../src/components/Consent";
import { useC2 } from "../../src/store";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const allow = button("允许"),
  deny = button("拒绝"),
  remember = button("这条命令以后不问");
const summary = (text: string) => page.getByText(text, { exact: true });
const autoNote = (command: string) => summary(`已按之前的选择允许：${command}`);
let nextId = 0;
const request = (command: string, tool = "exec", id = ++nextId) => push("c2ly-consent", { id, tool, summary: command });
const replies: { id: number; allow: boolean }[] = [];
let respond: () => unknown;
const showConsents = () =>
  show(
    <div>
      <Consents />
    </div>,
  );

function holdReply() {
  let resolve!: (value: boolean) => void;
  let reject!: (reason: Error) => void;
  const pending = new Promise<boolean>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  respond = () => pending;
  return { resolve, reject };
}

beforeEach(() => {
  replies.length = 0;
  respond = () => true;
  fake.on.consent_reply = ({ id, allow }) => {
    replies.push({ id, allow });
    return respond();
  };
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete fake.on.consent_reply;
  delete fake.on.notify;
  useC2.setState({
    consents: [],
    consentReplies: new Set(),
    rememberedConsentCommands: new Set(),
    autoAllowedConsent: null,
    error: "",
  });
  if (useC2.getState().prefs.active !== "c1") await useC2.getState().switchAccount("c1");
});

test("连点允许只发一次回复", async () => {
  await showConsents();
  await request("echo double-click");
  await expect.element(allow).toBeEnabled();
  const reply = holdReply();
  try {
    const target = allow.element() as HTMLButtonElement;
    target.click();
    target.click();
    expect(replies).toEqual([{ id: nextId, allow: true }]);
  } finally {
    reply.resolve(true);
  }
  await expect.poll(() => useC2.getState().consents).toEqual([]);
});

test("回复未返回时，切首页再回对话也不会重复发送", async () => {
  await list(conv("consent-chat", "权限测试对话"));
  await show(<App />);
  const chat = summary("权限测试对话");
  await chat.click();
  await request("echo remount");
  await expect.element(allow).toBeEnabled();
  const reply = holdReply();
  try {
    await allow.click();
    await expect.poll(() => replies).toEqual([{ id: nextId, allow: true }]);
    const oldButton = allow.element();
    await summary("新对话").click();
    await expect.element(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect.element(allow).toBeVisible();
    await chat.click();
    await expect.element(page.getByRole("heading", { level: 1 })).not.toBeInTheDocument();
    await expect.element(allow).toBeVisible();
    expect(oldButton.isConnected).toBe(false);
    (allow.element() as HTMLButtonElement).click();
    expect(replies).toEqual([{ id: nextId, allow: true }]);
  } finally {
    reply.resolve(true);
  }
  await expect.poll(() => useC2.getState().consents).toEqual([]);
});

test("倒计时到点不会为正在回复的请求再发一次", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await showConsents();
  await request("echo slow-reply");
  await expect.element(allow).toBeEnabled();
  const slowId = nextId;
  const reply = holdReply();
  try {
    await allow.click();
    respond = () => true;
    await request("echo untouched");
    await expect.element(summary("echo untouched")).toBeVisible();
    vi.setSystemTime(Date.now() + 120_000);
    await expect.element(summary("echo untouched")).not.toBeInTheDocument();
    expect(replies).toEqual([
      { id: slowId, allow: true },
      { id: nextId, allow: false },
    ]);
  } finally {
    reply.resolve(true);
  }
  await expect.poll(() => useC2.getState().consents).toEqual([]);
});

test("发送期间不能点击，抛错解锁；返回 false 后同一请求仍不能再答", async () => {
  await showConsents();
  await request("echo retry");
  const reply = holdReply();
  await allow.click();
  try {
    await expect.element(allow).toBeDisabled();
  } finally {
    reply.reject(new Error("IPC unavailable"));
  }
  await expect.element(allow).toBeEnabled();
  respond = () => true;
  await allow.click();
  await expect.element(allow).not.toBeInTheDocument();
  expect(replies).toEqual([
    { id: nextId, allow: true },
    { id: nextId, allow: true },
  ]);

  await request("echo expired");
  respond = () => false;
  await allow.click();
  await expect.element(allow).not.toBeInTheDocument();
  const expiredId = nextId;
  await request("echo expired", "exec", expiredId);
  await request("echo still-pending");
  await expect.element(summary("echo still-pending")).toBeVisible();
  await expect.element(summary("echo expired")).not.toBeInTheDocument();
  expect(replies.slice(2)).toEqual([{ id: expiredId, allow: true }]);
});

test.each([
  ["Enter", true],
  ["Escape", false],
] as const)("卡片上按 %s 回复，输入法组合中不回复", async (key, allowed) => {
  const outside = vi.fn();
  await show(
    <div onKeyDown={outside}>
      <button type="button">前一个控件</button>
      <Consents />
    </div>,
  );
  await request(`echo ${key}`);
  await expect.element(allow).toBeVisible();
  const keysHint = page.getByText("Enter 允许 · Esc 拒绝", { exact: true });
  const card = allow.element().closest(".ask")!;
  (button("前一个控件").element() as HTMLButtonElement).focus();
  await expect.element(keysHint).not.toBeVisible();
  await userEvent.tab();
  expect(document.activeElement).toBe(card);
  await expect.element(keysHint).toBeVisible();
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    card.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...ime }));
    expect(replies).toEqual([]);
  }
  outside.mockClear();
  await userEvent.keyboard(`{${key}}`);
  await expect.element(allow).not.toBeInTheDocument();
  expect(replies).toEqual([{ id: nextId, allow: allowed }]);
  if (key === "Escape") expect(outside).not.toHaveBeenCalled();
});

test("拒绝按钮保留 Enter 的原生行为", async () => {
  await showConsents();
  await request("echo button");
  await expect.element(deny).toBeVisible();
  (deny.element() as HTMLButtonElement).focus();
  await expect.element(deny).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(deny).not.toBeInTheDocument();
  expect(replies).toEqual([{ id: nextId, allow: false }]);
});

test("只自动允许完全相同的命令，不弹卡和提醒；写文件仍须确认", async () => {
  vi.spyOn(window.parent.document, "hasFocus").mockReturnValue(false);
  const notices: string[] = [];
  fake.on.notify = ({ body }) => {
    notices.push(body);
  };
  await showConsents();
  const command = "echo match";
  await noticeBatches(async (flush) => {
    await request(command);
    flush();
    expect(notices).toEqual([`exec：${command}`]);
  });
  await expect.element(remember).toBeVisible();
  await remember.click();
  await expect.element(allow).not.toBeInTheDocument();

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const autoReply = holdReply();
  try {
    await request(command);
    expect(replies.at(-1)).toEqual({ id: nextId, allow: true });
    await vi.advanceTimersByTimeAsync(1000);
    await expect.element(allow).not.toBeInTheDocument();
    expect(notices).toEqual([`exec：${command}`]);
  } finally {
    autoReply.resolve(true);
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
  await expect.element(autoNote(command)).toBeVisible();
  await expect.element(allow).not.toBeInTheDocument();

  respond = () => true;
  await noticeBatches(async (flush) => {
    await request(`${command}!`);
    flush();
    expect(notices).toEqual([`exec：${command}`, `exec：${command}!`]);
  });
  await expect.element(summary(`${command}!`)).toBeVisible();
  await deny.click();
  await expect.element(deny).not.toBeInTheDocument();

  await request(command, "fs_write");
  await expect.element(page.getByRole("heading", { name: "Claude 想要写入文件" })).toBeVisible();
  await expect.element(remember).not.toBeInTheDocument();
  expect(replies).toHaveLength(3);
});

test("只在送达后记住；自动回复抛错时仍可手动确认；切账号后清除", async () => {
  await showConsents();
  const command = "echo per-account";
  await request(command);
  respond = () => false;
  await expect.element(remember).toBeVisible();
  await remember.click();
  await expect.element(allow).not.toBeInTheDocument();
  await request(command);
  await expect.element(remember).toBeVisible();
  expect(replies).toHaveLength(1);
  respond = () => true;
  await remember.click();
  await expect.element(allow).not.toBeInTheDocument();

  respond = () => Promise.reject(new Error("IPC unavailable"));
  await request(command);
  await expect.element(allow).toBeEnabled();
  await expect.element(autoNote(command)).not.toBeInTheDocument();
  expect(replies.at(-1)).toEqual({ id: nextId, allow: true });
  respond = () => true;
  await deny.click();
  await expect.element(deny).not.toBeInTheDocument();

  await request(command);
  await expect.element(autoNote(command)).toBeVisible();
  await useC2.getState().switchAccount("c2");
  await expect.element(autoNote(command)).not.toBeInTheDocument();
  await request(command);
  await expect.element(remember).toBeVisible();
  expect(replies).toHaveLength(5);
});
