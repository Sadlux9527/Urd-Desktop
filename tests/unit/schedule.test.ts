import { expect, test } from "vitest";
import { scheduleDue, scheduleMissedToday, pushScheduleRun, skipReason, type Schedule } from "../../src/core/schedule";

const task: Schedule = { id: "daily", n: "日报", v: "写日报", at: "09:00", days: "weekdays", on: true };

test("只补跑当天两小时以内的任务，周末、停用、已经跑过的不记错过", () => {
  const end = new Date(2026, 11, 17, 11);
  const before = new Date(+end - 1);
  expect(scheduleDue(task, before)).toBe(true);
  expect(scheduleMissedToday(task, before)).toBe(false);
  expect(scheduleDue(task, end)).toBe(false);
  expect(scheduleMissedToday(task, end)).toBe(true);
  expect(scheduleMissedToday({ ...task, last: "2026-12-17" }, end)).toBe(false);
  expect(scheduleMissedToday({ ...task, on: false }, end)).toBe(false);
  expect(scheduleMissedToday(task, new Date(2026, 11, 19, 12))).toBe(false);
});

test("旧版上次结果并入历史，最新在前只留十次", () => {
  let s: Schedule = { ...task, run: { at: 0, state: "done" } };
  for (let at = 1; at <= 11; at++) {
    s = pushScheduleRun(s, { at, state: "done" });
    if (at === 1) expect(s.runs?.[1]).toEqual({ at: 0, state: "done" });
    expect(s.run).toEqual(s.runs?.[0]);
  }
  expect(s.runs?.map((x) => x.at)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
});

test("跳过写明延后原因，没观察到延后时只说明错过窗口", () => {
  expect(skipReason("离线")).toContain("离线");
  expect(skipReason("有对话在跑")).toContain("有对话在跑");
  expect(skipReason()).toContain("错过");
});
