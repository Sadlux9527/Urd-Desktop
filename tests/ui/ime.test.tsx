// 中文输入法选字时的回车。Chromium 带 isComposing；WebKit 常在选字结束之后才来，只剩 keyCode 229。
import { conv, fake, got, hide, history, list, push, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent, type Locator } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { BtwModal, CrossSessionModal } from "../../src/components/DevFlowModals";
import { RightPanel } from "../../src/components/Panel";
import { SettingsModal } from "../../src/components/Settings";
import { useC2 } from "../../src/store";
import { question, seal, user } from "../unit/events";

const st = () => useC2.getState();
const frames = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
/** 选字时按一个键，两种报法都试 */
const choosing = async (at: Locator, key: string, more: KeyboardEventInit = {}) => {
  for (const how of [{ isComposing: true }, { keyCode: 229 }]) {
    at.element().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...how, ...more }));
    await frames();
  }
};

beforeEach(async () => {
  useC2.setState({ panelTabs: ["changes", "files", "output"], panelTab: "changes" });
  await list(conv("a", "甲", { folder: "/work", on_computer: true, running: true }));
  st().open("a");
});

test("提问卡片的「其他回答」：选字的回车不会把半句话发出去", async () => {
  await show(<Chat />);
  await history("a", seal([user("问我"), question("q1")]));
  const other = page.getByPlaceholder("其他回答（可选）");
  await userEvent.fill(other, "都不要");
  await choosing(other, "Enter");
  expect(got("chat_answer")).toEqual([]);
  await userEvent.click(other);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_answer").map((m) => m.answer)).toEqual([{ answers: { "选哪个 q1": "都不要" } }]);
});

test("改动页的审查意见：选字的回车不保存也不发送，Esc 不丢字", async () => {
  st().setPanel(true);
  await show(<RightPanel />);
  await push("c2ly-activity", {
    tool: "fs_edit",
    path: "a.ts",
    old: "旧的一行",
    new: "新的一行",
    ok: true,
    at: Date.now(),
    root: "/work",
  });
  await userEvent.click(page.getByText("新的一行"));
  const box = page.getByPlaceholder(/的修改意见/);
  await userEvent.fill(box, "换个名");
  await choosing(box, "Enter");
  await choosing(box, "Enter", { metaKey: true });
  await choosing(box, "Escape");
  await expect.element(box).toHaveValue("换个名");
  expect(got("chat_send")).toEqual([]);
  await userEvent.click(box);
  await userEvent.keyboard("{Enter}");
  await expect.element(box).not.toBeInTheDocument();
  await expect.element(page.getByText("已写 1 条评论")).toBeVisible();
});

test("弹窗里选字时按 Esc 不关窗口", async () => {
  st().openSettings("general");
  st().setBtwOpen(true);
  await show(
    <>
      <SettingsModal />
      <BtwModal />
    </>,
  );
  const box = page.getByPlaceholder(/顺便问一句/);
  await userEvent.fill(box, "写到一半");
  await choosing(box, "Escape");
  await expect.element(box).toHaveValue("写到一半");
  await expect.element(page.getByRole("dialog", { name: "设置中心" })).toBeVisible();
  st().setBtwOpen(false);
  st().closeSettings();

  st().setCrossOpen("send");
  await list(conv("a", "甲"), conv("b", "乙"));
  hide();
  await show(<CrossSessionModal />);
  const cross = page.getByRole("dialog").getByRole("textbox");
  await userEvent.fill(cross, "带一句话");
  await choosing(cross, "Escape");
  await expect.element(cross).toHaveValue("带一句话");
  await userEvent.click(cross);
  await userEvent.keyboard("{Escape}");
  await expect.element(cross).not.toBeInTheDocument();
});

test("输出页的命令框：选字的回车不会提前运行", async () => {
  const ran: string[] = [];
  fake.on.run_shell = ({ command }) => {
    ran.push(command);
    return { code: 0, out: "" };
  };
  st().setPanel(true);
  st().setPanelTab("output");
  await show(<RightPanel />);
  const box = page.getByPlaceholder(/中运行命令/);
  await userEvent.fill(box, "echo 你好");
  await choosing(box, "Enter");
  expect(ran).toEqual([]);
  await userEvent.click(box);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => ran).toEqual(["echo 你好"]);
});

test("回答中：中文输入法选字时按 Esc 不算停止也不弹提示", async () => {
  await show(<Composer />);
  const box = page.getByRole("combobox");
  await userEvent.click(box);
  await choosing(box, "Escape");
  await choosing(box, "Escape");
  expect(got("chat_stop")).toEqual([]);
  await expect.element(page.getByText("再按一次 Esc 停止")).not.toBeInTheDocument();
});
