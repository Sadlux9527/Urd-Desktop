import { conv, fake, hide, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { emit } from "@tauri-apps/api/event";
import App from "../../src/App";
import { useAppUpdate } from "../../src/app-update";
import { useC2 } from "../../src/store";

const actions: string[] = [],
  alive: boolean[] = [];
const prompt = page.getByRole("dialog", { name: "退出 Urd？" });
const button = (name: string) => prompt.getByRole("button", { name, exact: true });
const request = (kind = "close") => emit("urd-exit-requested", kind);
let state: ReturnType<typeof useC2.getState>,
  busy: ReturnType<typeof useAppUpdate.getState>["busy"],
  handlers: typeof fake.on;

beforeEach(() => {
  state = useC2.getState();
  busy = useAppUpdate.getState().busy;
  handlers = { ...fake.on };
  actions.length = alive.length = 0;
  fake.on.finish_main_exit = ({ action }) => {
    actions.push(action);
  };
  fake.on.main_exit_guard_ready = ({ asking }) => {
    alive.push(asking);
  };
});
afterEach(async () => {
  if (button("取消").query() && !prompt.query()?.closest("[data-leaving]")) await userEvent.click(button("取消"));
  hide();
  useC2.setState({ sessions: state.sessions, shell: state.shell, prefs: state.prefs });
  useAppUpdate.setState({ busy });
  fake.on = handlers;
});

test("关窗口时提醒本机对话和命令；可以取消、藏起来或退出", async () => {
  useC2.setState({
    sessions: [
      conv("local", "本机", { running: true, on_computer: true }),
      conv("cloud", "云端", { running: true }),
    ] as typeof state.sessions,
    shell: [
      { id: 1, command: "local", folder: "/work", running: true, code: null, out: "" },
      { id: 2, command: "cloud", folder: "", cloud: true, running: true, code: null, out: "" },
      { id: 3, command: "done", folder: "/work", running: false, code: 0, out: "" },
    ],
  });
  await show(<App />, false);
  await request();
  await expect.element(prompt.getByText(/1 个本机对话、1 个本机命令还在运行/)).toBeVisible();
  // 装好监听回一次话；要问了再回一次并把窗口叫到前面；框开着又来一次询问也要回话并把窗口叫到前面，不然原生会当页面卡死放行
  expect(alive).toEqual([false, true]);
  await request();
  await expect.poll(() => alive).toEqual([false, true, true]);
  await userEvent.click(button("取消"));
  await expect.element(prompt).not.toBeInTheDocument();
  expect(actions).toEqual([]);

  await request();
  await userEvent.click(button("在后台继续"));
  await expect.poll(() => actions).toEqual(["hide"]);
  expect(useC2.getState().prefs.keepRunning).toBe(false);

  await request();
  await userEvent.click(button("退出"));
  await expect.poll(() => actions).toEqual(["hide", "quit"]);
});

test.each([false, true])("没有会被打断的任务时直接关窗口（云端运行：%s）", async (cloud) => {
  useC2.setState({
    sessions: cloud ? ([conv("cloud", "云端", { running: true })] as typeof state.sessions) : [],
    shell: [],
  });
  await show(<App />, false);
  await request();
  await expect.poll(() => actions).toEqual(["close"]);
  expect(prompt.query()).toBeNull();
});

test("退出菜单同样提醒本机任务，安装更新时不问", async () => {
  useC2.setState({ sessions: [conv("local", "本机", { running: true, on_computer: true })] as typeof state.sessions });
  await show(<App />, false);
  await request("quit");
  await expect.element(prompt.getByText(/1 个本机对话还在运行/)).toBeVisible();
  await userEvent.click(button("取消"));
  await expect.element(prompt).not.toBeInTheDocument();
  expect(actions).toEqual([]);

  useAppUpdate.setState({ busy: "install" });
  await request("quit");
  await expect.poll(() => actions).toEqual(["quit"]);
  expect(prompt.query()).toBeNull();
});
