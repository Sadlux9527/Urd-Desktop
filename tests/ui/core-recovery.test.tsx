import { fake, push, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { CoreBar } from "../../src/components/CoreConn";
import { initCore } from "../../src/core/conn";
import { PRIVACY_VERSION } from "../../src/core/privacy-text";

afterEach(() => {
  for (const cmd of ["is_running", "stop", "core_prepare", "start"]) delete fake.on[cmd];
});

test("连接任务异常退出后说明原因，点顶部的「连接」能重新连上", async () => {
  fake.prefs.privacy = PRIVACY_VERSION;
  const calls: string[] = [];
  fake.on.is_running = () => true;
  fake.on.stop = () => {
    calls.push("stop");
  };
  fake.on.core_prepare = () => {
    calls.push("prepare");
  };
  fake.on.start = () => {
    calls.push("start");
  };
  await initCore(() => {});
  await show(
    <div>
      <CoreBar />
    </div>,
  );
  await push("c2ly-status", "stopped|连接任务异常退出");
  await expect.element(page.getByText("连接任务异常退出")).toBeVisible();
  await page.getByRole("button", { name: "连接", exact: true }).click();
  await expect.poll(() => calls).toEqual(["prepare", "start"]);
  await push("c2ly-status", "online");
  await expect.element(page.getByRole("region", { name: "连接状态" })).not.toBeInTheDocument();
});
