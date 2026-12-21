// 模型名带版本号：服务器在 account 里给 claude_models，界面照它说的显示。
import { vi } from "vitest";
// 上次打开时记下过一份旧版本号
vi.hoisted(() => {
  localStorage.setItem("c2desk-claude-models", JSON.stringify({ opus: "Opus 5.5", fable: "Fable 5.1" }));
});
import { chat, conv, list, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";

const chip = page.getByTitle("选择模型（对话中途切换也从下一条消息生效）");
const pick = (name: RegExp) => page.getByRole("menuitemradio", { name });
const account = (names?: Record<string, string>) =>
  chat({ t: "account", state: { cloud: true, logged_in: true, claude_models: names } });

beforeEach(async () => {
  await list(conv("a"));
  useC2.getState().open("a");
  useC2.getState().setPick({ model: "opus" });
  await show(<Composer />);
});

test("服务器没答之前用上次记下的，答了就照新的显示，没给的只留系列名", async () => {
  await expect.element(chip).toHaveTextContent("Opus 5.5");
  await account({ opus: "Opus 5.6", sonnet: "Sonnet 5.6" });
  await expect.element(chip).toHaveTextContent("Opus 5.6");
  await chip.click();
  await expect.element(pick(/^Sonnet 5\.6/)).toBeVisible();
  await expect.element(pick(/^Haiku(?! ?\d)/)).toBeVisible();
  await expect.element(pick(/^Fable(?! ?\d)/)).toBeVisible();
  await pick(/^Sonnet 5\.6/).click();
  await expect.element(chip).toHaveTextContent("Sonnet 5.6");
});

test("之后的账号消息里没带版本号，已显示的不丢", async () => {
  await account({ opus: "Opus 5.6" });
  await account();
  await account({});
  await chip.click();
  await expect.element(pick(/^Opus 5\.6/)).toBeVisible();
  await userEvent.keyboard("{Escape}");
});

test("/model 的回话也带版本号", async () => {
  await account({ opus: "Opus 5.6" });
  const box = page.getByRole("combobox");
  await userEvent.fill(box, "/model opus ");
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => useC2.getState().items.flatMap((i) => (i.k === "note" ? [i.text] : [])))
    .toContain("当前模型：Opus 5.6");
});
