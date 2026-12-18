import { conv, fake, hide, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import App from "../../src/App";
import { LEASE_TTL_MS as TTL, RENEW_INTERVAL_MS as RENEW } from "../../src/keepawake";
import { runSelfCheck } from "../../src/selfcheck";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";

const calls: (number | string)[] = [];
let state: ReturnType<typeof useC2.getState>, handlers: typeof fake.on, keepAwake: boolean, saved: string | null;
const local = conv("local", "本机", { running: true, on_computer: true });
const cloud = conv("cloud", "云端", { running: true });
const sessions = (...items: (typeof local)[]) => useC2.setState({ sessions: items as typeof state.sessions });

beforeEach(() => {
  state = useC2.getState();
  handlers = { ...fake.on };
  keepAwake = useUiPrefs.getState().keepAwake;
  saved = localStorage.getItem("c2-refresh");
  calls.length = 0;
  fake.on.keepawake_lease = ({ ttlMs }) => {
    calls.push(ttlMs);
  };
  fake.on.keepawake_release = () => {
    calls.push("release");
  };
});

afterEach(() => {
  hide();
  useC2.getState().closeSettings();
  useC2.setState({ sessions: state.sessions, shell: state.shell, status: state.status });
  fake.on = handlers;
  // 中途失败也把开关和存盘的偏好放回去，免得后面的用例跟着坏
  useUiPrefs.setState({ keepAwake });
  if (saved === null) localStorage.removeItem("c2-refresh");
  else localStorage.setItem("c2-refresh", saved);
});

test("本机自检从启动到 PTY 退出期间防睡眠", async () => {
  let opened = false;
  fake.on.native = ({ op }) => {
    if (op === "hello") return { ops: ["pty.open"], limits: {} };
    if (op === "pty.open") {
      opened = true;
      return { id: 71 };
    }
    return {};
  };
  await show(<App />, false);
  const check = runSelfCheck("/work", {
    postToChat: false,
    defs: [{ name: "检查", command: "check", source: "launch.json", engine: "unknown" }],
  });
  await expect.poll(() => opened).toBe(true);
  const during = [...calls];
  (window as any).__c2native.emit({ type: "pty.exit", id: 71, code: 0 });
  await check;
  expect(during).toEqual([TTL]);
  expect(calls).toEqual([TTL, "release"]);
});

test("云端对话不申请也不延长本机租约", async () => {
  sessions(cloud);
  await show(<App />, false);
  expect(calls).toEqual([]);
  sessions(cloud, local);
  expect(calls).toEqual([TTL]);
  sessions(cloud, { ...local, running: false });
  expect(calls).toEqual([TTL, "release"]);
});

test("只有本机 ! 命令需要防睡眠，最后一个任务结束才释放", async () => {
  await show(<App />, false);
  const cmd = { id: 1, command: "check", folder: "/work", running: true, code: null, out: "" };
  useC2.setState({ shell: [{ ...cmd, cloud: true }] });
  expect(calls).toEqual([]);
  useC2.setState({ shell: [cmd] });
  expect(calls).toEqual([TTL]);
  sessions(local);
  useC2.setState({ shell: [] });
  expect(calls).toEqual([TTL]);
  sessions();
  expect(calls).toEqual([TTL, "release"]);
});

test("断开、清空会话和卸载都释放", async () => {
  sessions(local);
  await show(<App />, false);
  useC2.setState({ status: "stopped" });
  expect(calls).toEqual([TTL, "release"]);
  useC2.setState({ status: "online" });
  sessions();
  sessions(local);
  hide();
  expect(calls).toEqual([TTL, "release", TTL, "release", TTL, "release"]);
});

test("运行中切换设置即时生效并保存", async () => {
  sessions(local);
  useC2.getState().openSettings("general");
  await show(<App />, false);
  const toggle = page.getByRole("switch", { name: "运行本机任务时阻止休眠" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  await userEvent.click(toggle);
  expect(calls).toEqual([TTL, "release"]);
  expect(JSON.parse(localStorage.getItem("c2-refresh")!).keepAwake).toBe(false);
  await userEvent.click(toggle);
  expect(calls).toEqual([TTL, "release", TTL]);
});

test("定期续租，切回可见立即补租，结束后停止", async () => {
  await show(<App />, false);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    sessions(local);
    vi.advanceTimersByTime(RENEW + 1);
    expect(calls).toEqual([TTL, TTL]);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(calls).toEqual([TTL, TTL, TTL]);
    sessions();
    vi.advanceTimersByTime(TTL + RENEW);
    expect(calls).toEqual([TTL, TTL, TTL, "release"]);
  } finally {
    vi.useRealTimers();
  }
});
