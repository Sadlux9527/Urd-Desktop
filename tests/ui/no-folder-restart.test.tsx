// 重启：上次选的「不选文件夹」从存盘读回来，连上后也不被填成第一个工作区
import "./no-folder-seed";
import { fake, push, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { writeCorePrefs } from "../../src/core/transport";
import { useC2 } from "../../src/store";

const state = () => useC2.getState();
const before = { folders: [...fake.prefs.folders] };

afterEach(async () => {
  delete fake.on.set_folders;
  fake.prefs.folders = before.folders;
  await writeCorePrefs({ folders: before.folders });
});

test("上次选了「不选文件夹」，重启连上后还是它", async () => {
  await state().addAllowedFolder("/proj/甲", true);
  const prefs = state().prefs;
  await push("c2ly-status", "offline");
  await push("c2ly-status", "online");
  await expect.poll(() => state().prefs).not.toBe(prefs);
  expect(state().prefs.folders).toContain("/proj/甲");
  await show(<Composer home />);
  await expect.element(page.getByRole("button", { name: "不选文件夹", exact: true })).toBeVisible();
});
