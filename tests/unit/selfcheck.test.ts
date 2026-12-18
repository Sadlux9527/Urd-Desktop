import { fake } from "./fake-tauri";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { put, useDisk } from "../ui/disk";
import { mark, open, seal, user } from "./events";
import { Timeline } from "../../src/timeline";
import { useC2 } from "../../src/store";
import * as turns from "../../src/turn-files";
import * as checks from "../../src/selfcheck";
import { deriveInboxItems, inboxSource } from "../../src/inbox";

const folder = "/work";
const sessions = ["a", "b"].map((id) => ({ id, folder, updated_at: 1 }));
const first = open(seal([user("开始")])).items;
const second = open(seal([user("开始"), mark("done"), user("继续")])).items;
const run = () => checks.runSelfCheck(folder, { postToChat: false });
const reports = () => Object.values(checks.selfCheckSnapshot().reports);
const pending = () =>
  deriveInboxItems(
    inboxSource(useC2.getState()),
    { list: [], returnNotes: {} },
    checks.selfCheckSnapshot().reports,
  ).blocking.map((x) => x.session);

beforeEach(() => {
  useDisk();
  put(`${folder}/.claude/launch.json`, '{"checks":["check"]}');
  fake.on.run_shell = () => ({ code: 0 });
  useC2.setState((s) => ({
    prefs: { ...s.prefs, active: "c1" },
    current: "a",
    sessions,
    items: first,
    activities: [],
  }));
});

afterEach(() => {
  checks.stopSelfCheckWatcher();
  checks.setSelfCheckEnabled(folder, false);
  checks.clearSelfCheckReportForTest();
  vi.useRealTimers();
});

test("同目录另一会话通过，不覆盖原会话失败；同会话下一轮通过才清待处理", async () => {
  fake.on.run_shell = () => ({ code: 1 });
  const failed = await run();
  fake.on.run_shell = () => ({ code: 0 });
  useC2.setState({ current: "b" });
  const passed = await run();
  expect(reports()).toEqual([failed, passed]);
  expect(pending()).toEqual(["a"]);
  expect(checks.latestReportForSession(checks.selfCheckSnapshot(), "c1", "a", folder)).toBe(failed);
  useC2.setState({ current: "a", items: second });
  const fixed = await run();
  expect(pending()).toEqual([]);
  const get = (turnKey: string) =>
    checks.reportForTurn(checks.selfCheckSnapshot(), { account: "c1", session: "a", turnKey });
  expect(get("m:__start__")).toBe(failed);
  expect(get("m:done")).toBe(fixed);
  expect(get("m:other")).toBeNull();
});

test("中途停止后重复 mark，实时消息与带编号、不同时间的历史按同一次序对齐", () => {
  const events = [user("开始"), mark("done"), user("停掉"), user("继续")];
  const live = new Timeline("a", null);
  for (const e of events) live.apply(e.kind, e.text, 10);
  const history = open(seal(events));
  for (const tl of [live, history]) {
    expect(tl.items.filter((it) => it.k === "user").map((it) => turns.turnKeyOf(it, tl.items))).toEqual([
      "m:__start__",
      "m:done",
      "m:done#2",
    ]);
    expect(turns.latestTurnOf(tl.items)?.turnKey).toBe("m:done#2");
  }
  expect(turns.turnKeyOf({ at: 10, eventId: 7 }, [])).toBe("e:7");
  expect(turns.turnKeyOf({ at: 10.5 }, [])).toBe("t:10");
});

const lookup = (turnKey: string, turnAt: number, neighbors: { prevAt?: number; nextAt?: number } = {}) =>
  checks.reportForTurn(checks.selfCheckSnapshot(), { account: "c1", session: "a", turnKey, turnAt, ...neighbors });

test.each([
  [false, "m:__start__"],
  [true, "e:1"],
] as const)("分叉首轮或无 mark 长对话实时自检，重放后仍能按 %s 页状态查到 %s", async (more, key) => {
  const events = seal([user("继续")]);
  const live = new Timeline("a");
  live.apply("user", "继续", events[0].at - 30);
  useC2.setState({ items: live.items });
  const report = await run();
  expect(report?.turnKey).toMatch(/^t:/);
  const history = new Timeline("a");
  history.loadPage(events, false, false, more);
  const turn = turns.latestTurnOf(history.items)!;
  expect(turn.turnKey).toBe(key);
  expect(lookup(turn.turnKey, turn.turnAt)).toBe(report);
});

test("翻页补回 mark 后仍能查到原来按事件编号保存的报告", async () => {
  const events = seal([user("开始"), mark("done"), user("继续")]);
  const tl = new Timeline("a");
  tl.loadPage(events.slice(2), false, false, true);
  useC2.setState({ items: tl.items });
  const report = await run();
  expect(report?.turnKey).toBe("e:3");
  tl.loadPage(events.slice(0, 2), true);
  const turn = turns.latestTurnOf(tl.items)!;
  expect(turn.turnKey).toBe("m:done");
  expect(lookup(turn.turnKey, turn.turnAt)).toBe(report);
});

test("未验证轮不拿前后轮更近或等距的报告，也不跨精确 mark", async () => {
  const report = await checks.runSelfCheck(folder, { turnKey: "m:done", turnAt: 100, postToChat: false });
  expect(lookup("e:2", 101, { prevAt: 97, nextAt: 105 })).toBe(report);
  expect(lookup("e:3", 105, { prevAt: 101 })).toBeNull();
  expect(lookup("e:1", 97, { nextAt: 103 })).toBeNull();
  expect(lookup("e:4", 131)).toBeNull();
  expect(lookup("m:other", 100)).toBeNull();
});

test("文件夹锁排队的两轮都归触发时的账号和会话", async () => {
  const busy = run();
  void run();
  useC2.setState({ items: second });
  void run();
  useC2.setState((s) => ({ prefs: { ...s.prefs, active: "c2" }, current: "b", items: [] }));
  await busy;
  await expect
    .poll(() => reports().map((r) => [r.account, r.session, r.turnKey]))
    .toEqual([
      ["c1", "a", "m:__start__"],
      ["c1", "a", "m:done"],
    ]);
});

function change(at: number) {
  useC2.setState({
    sessions: [{ ...sessions[0], running: true }],
    activities: [{ id: String(at), at, conv: "a", root: folder, tool: "fs_edit", ok: true }],
  });
  useC2.setState({ sessions });
}

test("切账号后同名会话只建基线；新改动静默期间切对话仍归原轮", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  checks.setSelfCheckEnabled(folder, true);
  checks.startSelfCheckWatcher();
  change(100);
  useC2.setState((s) => ({ prefs: { ...s.prefs, active: "c2" }, items: second }));
  await vi.advanceTimersByTimeAsync(checks.SILENCE_MS);
  expect(reports()).toEqual([]);
  change(200);
  useC2.setState({ current: "b", items: first });
  await vi.advanceTimersByTimeAsync(checks.SILENCE_MS);
  vi.useRealTimers();
  await expect.poll(reports).toMatchObject([{ account: "c2", session: "a", turnKey: "m:done" }]);
});

const deleteA = () => useC2.setState({ current: "b", sessions: [sessions[1]] });

test("静默期删除对话，不执行检查", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const shell = vi.fn(() => ({ code: 1 }));
  fake.on.run_shell = shell;
  checks.setSelfCheckEnabled(folder, true);
  checks.startSelfCheckWatcher();
  change(100);
  deleteA();
  await vi.advanceTimersByTimeAsync(checks.SILENCE_MS);
  expect(shell).not.toHaveBeenCalled();
  expect(reports()).toEqual([]);
});

test("排队期间删除对话，跳过它并继续执行后面的轮次", async () => {
  const shell = vi.fn(() => ({ code: 1 }));
  fake.on.run_shell = shell;
  useC2.setState({ current: "b" });
  const busy = run();
  useC2.setState({ current: "a" });
  void run();
  deleteA();
  useC2.setState({ items: second });
  void run();
  await busy;
  await expect.poll(() => reports().at(-1)?.turnKey).toBe("m:done");
  expect(shell).toHaveBeenCalledTimes(2);
  expect(pending()).toEqual(["b"]);
});

test("运行期间删除对话，不留失败报告和待处理项", async () => {
  fake.on.run_shell = () => ({ code: 1 });
  const busy = run();
  deleteA();
  await busy;
  expect(reports()).toEqual([]);
  expect(pending()).toEqual([]);
});

test("同一毫秒完成也只保留最近 60 轮", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (let i = 0; i <= 60; i++) {
    useC2.setState({ items: open(seal([mark(String(i)), user("继续")])).items });
    await run();
  }
  expect(reports()).toHaveLength(60);
  expect(reports().some((r) => r.turnKey === "m:0")).toBe(false);
  expect(checks.latestReportForSession(checks.selfCheckSnapshot(), "c1", "a", folder)?.turnKey).toBe("m:60");
});
