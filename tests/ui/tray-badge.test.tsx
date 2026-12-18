import { conv, fake, hide, list, show } from "./mount";
import { emit } from "@tauri-apps/api/event";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import App from "../../src/App";
import { useC2 } from "../../src/store";
import { useInbox } from "../../src/inbox";
import { rememberReturnNote, sendScope, useOutbox } from "../../src/cloud/send";

const open = () => emit("urd-tray-open-inbox");
const inbox = page.getByRole("region", { name: "需要我" });

afterEach(() => {
  hide();
  delete fake.on.set_attention_badge;
  useInbox.setState(useInbox.getInitialState());
  useOutbox.setState({ returnNotes: {} });
  useC2.setState({ sessions: [], unreadSessions: {}, awaitingSessions: {} });
});

test("只同步阻塞数，合并连续变化，相同数量不重发，处理完只清一次", async () => {
  const calls: number[] = [];
  fake.on.set_attention_badge = ({ blocking }) => {
    calls.push(blocking);
  };
  await list(conv("ordinary"));
  await show(<App />, false);
  await expect.poll(() => calls).toEqual([0]);
  useC2.setState({ unreadSessions: { ordinary: true } });
  rememberReturnNote(sendScope("c1", "a"), "失败");
  rememberReturnNote(sendScope("c1", "b"), "失败");
  await expect.poll(() => calls).toEqual([0, 2]);
  await open();
  await expect.element(inbox.getByRole("button", { name: "ordinary" })).toBeVisible();
  useOutbox.setState({ returnNotes: {} });
  await expect.poll(() => calls).toEqual([0, 2, 0]);
});

test("合批时间过了以后，数量没变、只动了普通未读都不再发", async () => {
  const calls: number[] = [];
  fake.on.set_attention_badge = ({ blocking }) => {
    calls.push(blocking);
  };
  const { watchTrayBadge } = await import("../../src/tray-badge");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stop = watchTrayBadge(false)!;
  // 等合批窗口过去，再让桥上的 Promise 跑完
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(100);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  try {
    await settle();
    rememberReturnNote(sendScope("c1", "a"), "失败");
    await settle();
    expect(calls).toEqual([0, 1]);
    rememberReturnNote(sendScope("c1", "a"), "又失败"); // 同一处退回，阻塞数还是 1
    await settle();
    useC2.setState({ unreadSessions: { ordinary: true } });
    await settle();
    expect(calls).toEqual([0, 1]);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

test("托盘查看待处理打开浮层，再点不关闭", async () => {
  await show(<App />, false);
  await open();
  await expect.element(inbox).toBeVisible();
  await open();
  expect(useInbox.getState().open).toBe(true);
});

test("弹出窗口不注册托盘监听", async () => {
  const { watchTrayBadge } = await import("../../src/tray-badge");
  const stop = watchTrayBadge(true);
  try {
    await open();
    expect(useInbox.getState().open).toBe(false);
    expect(stop).toBeUndefined();
  } finally {
    stop?.();
  }
});
