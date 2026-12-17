import { fake, show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SettingsModal } from "../../src/components/Settings";
import { useC2 } from "../../src/store";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const status = { supported: true, installed: false, stale: false, path: "/usr/local/bin/urd", note: "" };

async function openGeneral(stale = false) {
  fake.on.cli_status = () => ({ ...status, installed: stale, stale });
  fake.on.cli_install = () => ({ ...status, installed: true });
  fake.on.cli_uninstall = () => status;
  useC2.getState().openSettings("general");
  await show(<SettingsModal />);
  await expect.element(page.getByText("终端命令 urd")).toBeVisible();
}

test("安装终端命令后能卸载，卸载后能再装", async () => {
  await openGeneral();
  await userEvent.click(button("安装"));
  await expect.element(page.getByText("已安装", { exact: true })).toBeVisible();
  await userEvent.click(button("卸载"));
  await expect.element(button("安装")).toBeVisible();
  await expect.element(button("卸载")).not.toBeInTheDocument();
});

test("挪过应用后能更新命令，取消授权在行内提示", async () => {
  await openGeneral(true);
  // 原生命令 Err(String) 到前端是一个字符串
  fake.on.cli_install = () => Promise.reject("取消了授权");
  await userEvent.click(button("更新"));
  await expect.element(page.getByText("没装上：取消了授权")).toBeVisible();
  fake.on.cli_install = () => ({ ...status, installed: true });
  await userEvent.click(button("更新"));
  await expect.element(page.getByText("已安装", { exact: true })).toBeVisible();
  await expect.element(button("更新")).not.toBeInTheDocument();
});
