import { fake, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { QuickEntry } from "../../src/components/QuickEntry";
import { GeneralTab } from "../../src/components/settings/GeneralTab";
import { isMac } from "../../src/paths";

afterEach(() => {
  for (const name of Object.keys(fake.on)) if (name.startsWith("quick_entry_")) delete fake.on[name];
});

test("组字回车不提交，Shift+Enter 换行，Enter 原样填草稿", async () => {
  const submit = fake.on.quick_entry_submit = vi.fn();
  await show(<QuickEntry />);
  const field = page.getByRole("textbox", { name: "快速输入" });
  await field.fill("第一行");
  field.element().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}第二行");
  await expect.element(field).toHaveValue("第一行\n第二行");
  expect(submit).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => submit.mock.calls).toEqual([[{ text: "第一行\n第二行" }]]);
  await expect.element(field).toHaveValue("");
});

test("空白不提交，Esc 隐藏", async () => {
  const submit = fake.on.quick_entry_submit = vi.fn();
  const hide = fake.on.quick_entry_hide = vi.fn();
  await show(<QuickEntry />);
  await page.getByRole("textbox", { name: "快速输入" }).fill("   ");
  await userEvent.keyboard("{Enter}{Escape}");
  await expect.poll(() => hide.mock.calls.length).toBe(1);
  expect(submit).not.toHaveBeenCalled();
});

const toggle = () => page.getByRole("switch", { name: "全局快捷输入条" });
const recorder = () => page.getByRole("textbox", { name: "录制快捷键" });

test("仅按修饰键等待主键，Shift 加字母不能注册", async () => {
  const set = fake.on.quick_entry_set_shortcut = vi.fn();
  await show(<GeneralTab />);
  await recorder().click();
  await userEvent.keyboard("{Control>}{/Control}{Shift>}");
  expect(page.getByRole("alert").query()).toBeNull();
  await userEvent.keyboard("k{/Shift}");
  await expect.element(page.getByRole("alert")).toHaveTextContent("快捷键需要 Ctrl、Alt 或 Cmd/Win");
  expect(set).not.toHaveBeenCalled();
});

test("启动冲突显示已存键和原因，开关关闭，重试用原键", async () => {
  const error = "快捷键无法注册，可能已被占用";
  fake.on.quick_entry_get_shortcut = () => ({ shortcut: "Ctrl+Shift+K", active: false, error });
  const set = fake.on.quick_entry_set_shortcut = vi.fn();
  await show(<GeneralTab />);
  await expect.element(recorder()).toHaveValue(isMac() ? "⌃⇧K" : "Ctrl+Shift+K");
  await expect.element(page.getByRole("alert")).toHaveTextContent(error);
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  await toggle().click();
  await expect.poll(() => set.mock.calls).toEqual([[{ shortcut: "Ctrl+Shift+K" }]]);
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
});

test("新键保存成功，旧键注销失败只记原生日志，界面显示新键", async () => {
  fake.on.quick_entry_get_shortcut = () => ({ shortcut: "Alt+J", active: true, error: null });
  const set = fake.on.quick_entry_set_shortcut = vi.fn();
  await show(<GeneralTab />);
  await expect.element(recorder()).toHaveValue(isMac() ? "⌥J" : "Alt+J");
  await recorder().click();
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect.element(recorder()).toHaveValue(isMac() ? "⌃K" : "Ctrl+K");
  expect(set.mock.calls).toEqual([[{ shortcut: "Ctrl+K" }]]);
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
});

test("默认关闭，开启注册推荐键，无修饰键提示，关闭注销", async () => {
  const set = fake.on.quick_entry_set_shortcut = vi.fn();
  await show(<GeneralTab />);
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  await toggle().click();
  await expect.poll(() => set.mock.calls).toEqual([[{ shortcut: "Alt+Shift+Space" }]]);
  await page.getByRole("textbox", { name: "录制快捷键" }).click();
  await userEvent.keyboard("k");
  await expect.element(page.getByRole("alert")).toHaveTextContent("快捷键需要 Ctrl、Alt 或 Cmd/Win");
  await toggle().click();
  expect(set.mock.calls.at(-1)).toEqual([{ shortcut: null }]);
});

test("注册冲突提示被占用，保持关闭，允许直接录制其他键", async () => {
  fake.on.quick_entry_set_shortcut = ({ shortcut }) => {
    if (shortcut === "Alt+Shift+Space") throw "快捷键被占用，请换一个";
  };
  await show(<GeneralTab />);
  await toggle().click();
  await expect.element(page.getByText("快捷键被占用，请换一个")).toBeVisible();
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  await page.getByRole("textbox", { name: "录制快捷键" }).click();
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
});
