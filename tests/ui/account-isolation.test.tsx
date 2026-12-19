import { chat, conv, got, list, push, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";
import { cloudList } from "../../src/cloud/files";
import { cloudTermLive, endCloudTerm, openCloudTerm } from "../../src/cloud/term";
import { CloudChangesTab } from "../../src/components/CloudPanel";
import { addUpload, dropUpload, useUploads } from "../../src/cloud/upload";

const state = useC2.getState;
const reply = (kind: string, body: object) => chat({ t: "event", kind, text: JSON.stringify(body) });

afterEach(async () => {
  state().closeSplit();
  for (const u of useUploads.getState().list) dropUpload(u.id);
  if (state().prefs.active !== "c1") await state().switchAccount("c1");
  await push("c2ly-status", "online");
});

test("首页计划模式不跟到另一个账号", async () => {
  state().newChat();
  await show(<Composer />);
  const input = page.getByRole("combobox");
  await input.click();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(page.getByRole("button", { name: "计划模式" })).toBeVisible();
  await state().switchAccount("c2");
  await expect.poll(() => state().prefs.active).toBe("c2");
  await push("c2ly-status", "online");
  await input.fill("这是乙账号的第一条");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect
    .poll(() => got("chat_send").map((m) => ({ text: m.text, plan: !!m.plan })))
    .toEqual([{ text: "这是乙账号的第一条", plan: false }]);
});

test("在同一账号切回对话时保留计划模式", async () => {
  await list(conv("plan-a"), conv("plan-b"));
  state().open("plan-a");
  await show(<Composer />);
  const input = page.getByRole("combobox");
  const plan = page.getByRole("button", { name: "计划模式" });
  await input.click();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(plan).toBeVisible();
  state().open("plan-b");
  await expect.element(plan).not.toBeInTheDocument();
  state().open("plan-a");
  await expect.element(plan).toBeVisible();
});

test("switching accounts closes cloud panes and cancels requests from the previous account", async () => {
  await list(conv("shared"));
  state().openSplit("shared");
  useC2.setState({ awaitingSessions: { shared: true }, unreadSessions: { shared: true } });
  const term = openCloudTerm("shared", false);
  const files = cloudList("old-project").then(
    () => "listed",
    () => "cancelled",
  );
  await vi.waitFor(() => expect(got("file_list")).toHaveLength(1));
  const request = got("file_list")[0];
  try {
    await state().switchAccount("c2");
    await vi.waitFor(() => expect(state().prefs.active).toBe("c2"));
    await push("c2ly-status", "online");
    await reply("file_list", { id: request.id, entries: [{ name: "old-file" }] });
    expect(await files).toBe("cancelled");
    expect(state()).toMatchObject({ splitSession: null, awaitingSessions: {}, unreadSessions: {} });
    expect(cloudTermLive(term)).toBe(false);
    expect(got("term_close")).toHaveLength(0);
  } finally {
    endCloudTerm(term);
  }
});

test("cancelling a blocked upload immediately lets the next file start", async () => {
  const first = await addUpload("panel", { file: new File(["first"], "first.txt") }, true);
  const second = await addUpload("panel", { file: new File(["second"], "second.txt") }, true);
  try {
    await vi.waitFor(() => expect(got("file_put").map((m) => m.id)).toEqual([first]));
  } catch (e) {
    // 12-18 发版机上等了 1 秒没发出第一块：带出卡在排队（waiting）、读文件算校验（sending、还没发）还是别的
    const ups = useUploads
      .getState()
      .list.map((u) => `${u.name}:${u.state}${u.error ? `(${u.error})` : ""}`)
      .join(" ");
    throw Object.assign(e as Error, {
      message: `${(e as Error).message}\n上传：${ups || "无"}；连接：${state().conn} ${state().status}`,
    });
  }
  dropUpload(first!);
  try {
    await vi.waitFor(() => expect(got("file_put").map((m) => m.id)).toEqual([first, second]));
    expect(got("file_cancel").map((m) => m.id)).toEqual([first]);
  } finally {
    // Free the old request on the unfixed code too, so the red run can exit promptly.
    await reply("file_done", { id: first });
    await reply("file_done", { id: second });
  }
});

test("the same conversation id in the new account does not paint the old account's history", async () => {
  await list(conv("equal-id"));
  state().open("equal-id");
  await chat({
    t: "history",
    session: "equal-id",
    more: false,
    events: [{ id: 1, kind: "user", at: 1, text: "旧账号消息" }],
  });
  expect(state().items.some((item) => item.k === "user")).toBe(true);
  await state().switchAccount("c2");
  await list(conv("equal-id"));
  state().open("equal-id");
  expect(state().items.some((item) => item.k === "user")).toBe(false);
});

test("切账号以后，云端的 Git 那块不再是旧账号的仓库", async () => {
  await show(<CloudChangesTab all={[]} />);
  await userEvent.click(page.getByRole("button", { name: "查看仓库" }));
  await expect.poll(() => got("shell_run")).toHaveLength(1);
  await reply("shell_done", { id: got("shell_run")[0].id, code: 0, out: "### 旧账号的项目\tmain\n" });
  await expect.element(page.getByText("旧账号的项目")).toBeVisible();
  await state().switchAccount("c2");
  await expect.poll(() => state().prefs.active).toBe("c2");
  await expect.element(page.getByText("旧账号的项目")).not.toBeInTheDocument();
});

test("查仓库查到一半切账号，新账号的 Git 那块不出现旧请求的报错", async () => {
  await show(<CloudChangesTab all={[]} />);
  await userEvent.click(page.getByRole("button", { name: "查看仓库" }));
  await expect.poll(() => got("shell_run")).toHaveLength(1);
  await state().switchAccount("c2");
  await expect.poll(() => state().prefs.active).toBe("c2");
  await expect.element(page.getByRole("button", { name: "查看仓库" })).toBeEnabled();
  expect(page.getByText("已切换账号").query()).toBeNull();
});
