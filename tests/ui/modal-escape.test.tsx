import { show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useC2 } from "../../src/store";
import { SettingsModal } from "../../src/components/Settings";
import { ProjectPage } from "../../src/components/ProjectPage";
import { CoreDialogs } from "../../src/components/CoreDialogs";
import { ask } from "../../src/components/ui";
import { askKey, closeKey } from "../../src/core/conn";
import { useProject } from "../../src/project/store";

afterEach(() => {
  closeKey();
  useProject.getState().closePage();
});

test("Escape in a stacked dialog closes only the top dialog", async () => {
  useC2.getState().openSettings("general");
  await show(<SettingsModal />);
  void ask({ title: "上层确认", ok: "继续" });
  await expect.element(page.getByRole("dialog", { name: "上层确认" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: "上层确认" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("dialog", { name: "设置中心" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: "设置中心" })).not.toBeInTheDocument();
});

test("设置页上开着输入激活码，按 Esc 只关激活码", async () => {
  useC2.getState().openSettings("account");
  await show(
    <>
      <SettingsModal />
      <CoreDialogs />
    </>,
  );
  askKey("add");
  await expect.element(page.getByRole("dialog", { name: "添加账号" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: "添加账号" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("dialog", { name: "设置中心" })).toBeVisible();
});

test("项目资料页上开着确认框，按 Esc 只关确认框", async () => {
  useProject.getState().openPage("/w/app");
  await show(<ProjectPage />);
  await expect.element(page.getByRole("dialog", { name: "项目资料：app" })).toBeVisible();
  void ask({ title: "上层确认", ok: "继续" });
  await expect.element(page.getByRole("dialog", { name: "上层确认" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: "上层确认" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("dialog", { name: "项目资料：app" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: "项目资料：app" })).not.toBeInTheDocument();
});

test("项目资料页上开着输入激活码，按 Esc 只关激活码", async () => {
  useProject.getState().openPage("/w/app");
  await show(
    <>
      <ProjectPage />
      <CoreDialogs />
    </>,
  );
  askKey("add");
  await expect.element(page.getByRole("dialog", { name: "添加账号" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: "添加账号" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("dialog", { name: "项目资料：app" })).toBeVisible();
});
