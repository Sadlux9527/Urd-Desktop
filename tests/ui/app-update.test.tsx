import { conv, fake, list, push, show } from "./mount";
import { afterEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { AppUpdateBar, AppVersionCtl } from "../../src/components/AppUpdate";
import { Composer } from "../../src/components/Composer";
import { flushDrafts, useDrafts } from "../../src/drafts";
import { useAppUpdate } from "../../src/app-update";
import { useC2 } from "../../src/store";

afterEach(() => {
  localStorage.removeItem("test-quota");
  useAppUpdate.setState({ version: "", busy: "", got: 0, total: 0, note: "", bad: false });
  useDrafts.setState({ buckets: {} });
  flushDrafts();
  for (const cmd of ["plugin:updater|check", "plugin:updater|download", "plugin:updater|install"]) delete fake.on[cmd];
});

it.each(["稍后安装", "仍然安装", "没有草稿"])("草稿存储空间不足：%s", async (choice) => {
  const installed: string[] = [];
  fake.on["plugin:updater|check"] = () => ({ rid: 1, version: "9.0.0", currentVersion: "1.0.0" });
  fake.on["plugin:updater|download"] = () => 2;
  fake.on["plugin:updater|install"] = () => {
    installed.push("install");
  };
  await list(conv("quota"));
  await show(
    <>
      <AppVersionCtl />
      <AppUpdateBar />
    </>,
  );
  const block = "x".repeat(64 * 1024);
  let used = "";
  for (;;) {
    try {
      localStorage.setItem("test-quota", used + block);
    } catch (e) {
      expect(e).toHaveProperty("name", "QuotaExceededError");
      break;
    }
    used += block;
  }
  if (choice !== "没有草稿") useDrafts.getState().setText("c1::quota", block + "未发的文字");
  await page.getByRole("button", { name: "检查更新" }).click();
  const update = page.getByRole("region", { name: "Urd 更新" }).getByRole("button", { name: "更新并重启" });
  await update.click();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  if (choice !== "没有草稿") {
    const answer = page.getByRole("button", { name: choice });
    await expect.element(answer).toBeVisible();
    expect(installed).toEqual([]);
    await answer.click();
  }
  if (choice === "稍后安装") {
    await expect.element(update).toBeEnabled();
    expect(installed).toEqual([]);
  } else {
    await expect.poll(() => installed).toEqual(["install"]);
  }
});

it("确认更新后，安装程序启动前已经保存刚输入的草稿", async ({ onTestFinished }) => {
  fake.on["plugin:updater|check"] = () => ({ rid: 1, version: "9.0.0", currentVersion: "1.0.0" });
  const beforeInstall: unknown[] = [];
  const atInstall: unknown[] = [];
  const readDraft = () => JSON.parse(localStorage.getItem("c2desk-drafts") ?? "{}")["c1::a"]?.text;
  const listener = new AbortController();
  onTestFinished(() => listener.abort());
  fake.on["plugin:updater|download"] = () =>
    new Promise<number>((finishDownload) => {
      // 同一个输入事件里结束下载，不让防抖或窗口切到后台先写盘。
      window.addEventListener(
        "input",
        () => {
          beforeInstall.push(readDraft());
          finishDownload(2);
        },
        { once: true, signal: listener.signal },
      );
    });
  fake.on["plugin:updater|install"] = () => {
    atInstall.push(readDraft());
  };
  await push("c2ly-usage", { me: "member", cloud: true });
  await list(conv("a"), conv("b", "另一个对话", { running: true }));
  useC2.getState().open("a");
  await show(
    <>
      <AppVersionCtl />
      <AppUpdateBar />
      <Composer />
    </>,
  );
  await userEvent.click(page.getByRole("button", { name: "检查更新" }));
  await userEvent.click(page.getByRole("region", { name: "Urd 更新" }).getByRole("button", { name: "更新并重启" }));
  await expect.element(page.getByText(/有 1 个对话还在运行/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "更新", exact: true }));
  await expect.element(page.getByRole("progressbar", { name: "下载进度" })).toBeVisible();
  await userEvent.fill(page.getByRole("combobox"), "更新前还没发的话");
  expect(beforeInstall).toEqual([undefined]);
  await expect.poll(() => atInstall).toEqual(["更新前还没发的话"]);
});

it("设置里查到新版可直接点更新并重启，并在该行显示下载与安装状态", async () => {
  fake.on["plugin:updater|check"] = () => ({ rid: 1, version: "9.0.0", currentVersion: "1.0.0" });
  let finishDownload!: (rid: number) => void;
  let finishInstall!: () => void;
  let installCalls = 0;
  fake.on["plugin:updater|download"] = () =>
    new Promise<number>((r) => {
      finishDownload = r;
    });
  fake.on["plugin:updater|install"] = () =>
    new Promise<void>((r) => {
      installCalls++;
      finishInstall = r;
    });

  await show(<AppVersionCtl />);
  await userEvent.click(page.getByRole("button", { name: "检查更新" }));
  await expect.element(page.getByText("有新版本 9.0.0")).toBeVisible();
  const updateBtn = page.getByRole("button", { name: "更新并重启" });
  await expect.element(updateBtn).toBeVisible();

  await userEvent.click(updateBtn);
  await expect.element(page.getByRole("dialog", { name: "现在更新到 Urd 9.0.0？" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "更新", exact: true }));

  await expect.element(page.getByText(/正在下载/)).toBeVisible();
  await expect.element(updateBtn).toBeDisabled();
  finishDownload(2);

  await expect.element(page.getByText(/正在安装/)).toBeVisible();
  await expect.poll(() => installCalls).toBe(1);
  finishInstall();
});
