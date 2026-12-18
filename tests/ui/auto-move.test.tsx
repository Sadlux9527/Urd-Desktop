import { chat, conv, fake, got, list, push, show } from "./mount";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { writeParentPrefs } from "../../src/bridge";
import { CloudTab } from "../../src/components/CloudSettings";
import { Composer } from "../../src/components/Composer";
import { Sidebar } from "../../src/components/Sidebar";
import { moveTick, startAuto } from "../../src/core/auto";
import { useC2 } from "../../src/store";

const moved = () => got("conv_move").map((m) => m.session);
/** 服务器说这个对话又有人在用、留在云端：搬运结束，下一个用例从空闲开始 */
const refuse = async (id: string) => {
  await chat({
    t: "event",
    session: id,
    kind: "conv_error",
    text: JSON.stringify({ session: id, error: "this conversation is in use again; it stays on the server" }),
  });
  await vi.waitFor(() => expect(useC2.getState().convMove).toBeNull());
};
/** 20 个都闲置了很久的对话，updated_at 从 100 到 119 */
const ready = async () => {
  fake.on.conv_list = () => [];
  useC2.setState((s) => ({ prefs: { ...s.prefs, me: "m1" } }));
  await push("c2ly-usage", { me: "m1", cloud: true, move_min: 1 });
};
const twenty = () => Array.from({ length: 20 }, (_, i) => conv(`r${i}`, `r${i}`, { updated_at: 100 + i }));

test("自动移到这台电脑失败一次，重新上线后再试", async () => {
  fake.on.conv_list = () => [];
  await writeParentPrefs({ keepRecent: 0 });
  startAuto();
  fake.prefs.me = { c1: "m1" };
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await push("c2ly-usage", { me: "m1", cloud: true, move_min: 1 });
  await list(conv("old"));
  const moves = () => got("conv_move").length;

  void moveTick();
  await expect.poll(moves).toBe(1);
  await refuse("old");
  await moveTick();
  expect(moves()).toBe(1);

  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  void moveTick();
  await expect.poll(moves).toBe(2);
  await refuse("old");
});

test("最近 20 个对话留在云端，再早的闲置了才移走", async () => {
  await ready();
  await writeParentPrefs({ keepRecent: null });
  await list(...twenty());
  await moveTick();
  expect(moved()).toEqual([]);

  await list(conv("oldest", "oldest", { updated_at: 50 }), ...twenty());
  void moveTick();
  await expect.poll(moved).toEqual(["oldest"]);
  await refuse("oldest");
});

test("设置里把留在云端的个数改成 5：第 6 个起闲置的会移走", async () => {
  await ready();
  await writeParentPrefs({ keepRecent: null });
  await show(<CloudTab />);
  const box = page.getByRole("spinbutton", { name: "留在云端的对话" });
  await expect.element(box).toHaveValue(20);
  await userEvent.fill(box, "5");
  await userEvent.tab();
  await expect.poll(() => fake.prefs.keepRecent).toBe(5);
  await expect.element(page.getByText(/最近 5 个对话和置顶的不会被移走/)).toBeVisible();

  await list(...twenty());
  void moveTick();
  await expect.poll(moved).toEqual(["r0"]);
  await refuse("r0");
});

test("开着的对话、分屏里的对话不自动移走，没打字也不移", async () => {
  await ready();
  await writeParentPrefs({ keepRecent: 0 });
  await list(
    conv("open", "open", { updated_at: 1 }),
    conv("side", "side", { updated_at: 2 }),
    conv("idle", "idle", { updated_at: 3 }),
  );
  useC2.getState().open("open");
  useC2.getState().openSplit("side");
  void moveTick();
  await expect.poll(moved).toEqual(["idle"]);
  await refuse("idle");
  useC2.getState().closeSplit();
});

test("自动移走在后台做：侧栏不转圈；手动移才转", async () => {
  await ready();
  await writeParentPrefs({ keepRecent: 0 });
  await list(conv("quiet", "闲置的对话", { updated_at: 3 }));
  await show(<Sidebar width={268} onResize={() => {}} />);
  await expect.element(page.getByText("闲置的对话")).toBeVisible();
  const ring = page.getByLabelText("正在搬运");

  void moveTick();
  await expect.poll(moved).toEqual(["quiet"]);
  expect(useC2.getState().convMove?.id).toBe("quiet");
  await expect.element(ring).not.toBeInTheDocument();
  await refuse("quiet");

  void useC2.getState().moveConvHere("quiet");
  await expect.poll(moved).toEqual(["quiet", "quiet"]);
  await expect.element(ring).toBeVisible();
  await refuse("quiet");
});

test("在本机的对话里开始打字：不等点发送，先在后台送回云端；只打开看不送", async () => {
  let held = [{ id: "old", head: { title: "旧对话", updated_at: 1 }, size: 1000 }];
  const before = { ...fake.on };
  Object.assign(fake.on, {
    conv_list: () => held,
    conv_events: () => [[1, "user", "你好"]],
    conv_digest: () => ({ digest: "d", size: 1000 }),
    conv_read: () => btoa("x".repeat(1000)),
    conv_remove: () => {
      held = [];
      return null;
    },
  });
  try {
    await push("c2ly-usage", { me: "m1", cloud: true, move_min: 1 });
    await useC2.getState().reloadLocal();
    await vi.waitFor(() => expect(useC2.getState().sessions.some((c) => c.id === "old" && c.local)).toBe(true));
    useC2.getState().open("old");
    await show(<Composer />);
    await expect.element(page.getByRole("combobox")).toBeVisible();
    expect(useC2.getState().convMove).toBeNull();

    await userEvent.fill(page.getByRole("combobox"), "接着说");
    await vi.waitFor(() => expect(got("conv_put").length).toBe(1));
    expect(got("chat_send")).toEqual([]);
    await chat({ t: "event", session: "old", kind: "conv_back", text: JSON.stringify({ session: "old" }) });
    await vi.waitFor(() => expect(useC2.getState().sessions.find((c) => c.id === "old")?.local).toBeFalsy());
  } finally {
    fake.on = before;
  }
});
