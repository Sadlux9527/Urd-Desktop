import { fake, push, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CoreBar } from "../../src/components/CoreConn";
import { HomeView } from "../../src/components/Home";
import { useConn } from "../../src/core/conn";
import { writeCorePrefs } from "../../src/core/transport";
import { useC2 } from "../../src/store";

const defaultConns = [...fake.prefs.connections];

afterEach(async () => {
  await writeCorePrefs({ active: "c1", connections: defaultConns, connected: true });
  useConn.setState({ busy: "", why: "", running: true, official: false, privacy: false, key: null });
  useC2.setState((s) => ({
    usage: null,
    status: "online",
    prefs: { ...s.prefs, active: "c1", accounts: defaultConns.map((c: any) => ({ id: c.id, name: c.name })) },
  }));
  await push("c2ly-status", "online");
});

const bar = page.getByRole("region", { name: "连接状态" });
const usagePanel = page.getByRole("region", { name: "用量与活跃概览" });

test("首页没有账号时：用量卡不闪骨架，顶上的连接条给出入口，输入框写明先连上", async () => {
  await writeCorePrefs({ active: "", connections: [], connected: false });
  useConn.setState({ running: false, why: "", busy: "", official: false, key: null });
  useC2.setState((s) => ({
    usage: null,
    status: "",
    prefs: { ...s.prefs, active: "", accounts: [] },
  }));

  await show(
    <>
      <CoreBar />
      <HomeView />
    </>,
  );
  await expect.element(bar.getByText("还没有账号。")).toBeVisible();
  await expect.element(bar.getByRole("button", { name: "从官方 C2 Cloud 导入" })).toBeVisible();
  await expect.element(usagePanel).not.toBeInTheDocument();
  // 同一句话和同一组按钮不在首页再出现一遍
  await expect.element(page.getByRole("button", { name: "输入激活码" })).toBeVisible();
  await expect.element(page.getByRole("combobox")).toHaveAttribute("placeholder", "还没有账号，先按顶部提示添加");

  await userEvent.click(page.getByRole("button", { name: "输入激活码" }));
  expect(useConn.getState().key?.kind).toBe("first");
});

test("首页连接已停时：连接条说明原因，输入框写明已断开；正在重连时用量卡和占位字照旧", async () => {
  useConn.setState({ running: false, why: "连接任务异常退出", busy: "", official: false });
  useC2.setState({ usage: null, status: "stopped|连接任务异常退出" });

  await show(
    <>
      <CoreBar />
      <HomeView />
    </>,
  );
  await expect.element(bar.getByText("连接任务异常退出")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "连接", exact: true })).toBeVisible();
  await expect.element(usagePanel).not.toBeInTheDocument();
  await expect.element(page.getByRole("combobox")).toHaveAttribute("placeholder", "连接已断开，先按顶部提示重新连接");

  useConn.setState({ running: true, why: "网络波动，正在重连" });
  useC2.setState({ status: "offline|reconnecting" });
  await expect.element(usagePanel).toBeVisible();
  await expect.element(page.getByRole("combobox")).toHaveAttribute("placeholder", "描述任务或提出问题");
});
