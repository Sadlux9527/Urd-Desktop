import { chat, conv, fake, got, history, list, push } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runGoal, useGoal } from "../../src/goal";
import { useC2 } from "../../src/store";
import { user } from "../unit/events";

const state = useC2.getState;
const event = (session: string, kind: string, text = "") => chat({ t: "event", session, kind, text });
beforeEach(async () => {
  await push("c2ly-usage", { cloud: true, me: "m1" });
  await list(conv("a"), conv("b"));
});
afterEach(() => {
  delete fake.on.core_send_tracked;
  delete fake.on.core_forget_send;
  useGoal.getState().set(null);
});

for (const via of ["user event", "history", "created"] as const) {
  test(`the native outbox forgets a send acknowledged by ${via} without accepted`, async () => {
    const forgotten: string[] = [];
    fake.on.core_forget_send = ({ id }) => forgotten.push(id);
    // 一个对话里见过的同文消息会记数，两种到达方式各用一个对话
    const session = via === "history" ? "a" : "b";
    if (via !== "created") state().open(session);
    // 先拉到历史，发的时候才知道哪些记录是之后新出现的
    if (via === "history") await history(session, []);
    await state().send("没收到 accepted", []);
    const msg = got("chat_send")[0];
    if (via === "created") await event("new", "created");
    else if (via === "history")
      await history(session, [{ id: 1, at: Math.floor(Date.now() / 1000), kind: "user", text: msg.text }]);
    else await event(session, "user", msg.text);
    expect(forgotten).toEqual([msg.id]);
  });
}

test("a goal binds to a conversation created before the send call finishes", async () => {
  fake.on.core_send_tracked = async ({ entry }) => {
    fake.sent.push(entry.msg);
    await event("quick", "created");
    return true;
  };
  await runGoal("修好这一轮");
  expect(useGoal.getState().goal).toMatchObject({ session: "quick", cond: "修好这一轮" });
  state().open("b");
  expect(useGoal.getState().goal?.session).toBe("quick");
});

test("a goal sent by rewind binds only to the created branch", async () => {
  state().open("a");
  state().startRewind("a", null, "此前的问题", 0);
  const run = runGoal("验证分支目标");
  await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
  await run;
  expect(useGoal.getState().goal).toBeNull();
  state().open("b");
  await history("b", [user("不相关的对话")]);
  expect(useGoal.getState().goal).toBeNull();
  await event("branch", "created");
  expect(useGoal.getState().goal).toMatchObject({ session: "branch", cond: "验证分支目标" });
});
