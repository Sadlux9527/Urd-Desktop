import { expect, test } from "vitest";
import { expiryReminder } from "../../src/cloud/resets";

const day = 86400;
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

test("账号三天内到期：同一账号一天只提醒一次，第二天再提醒", () => {
  const now = new Date(2026, 11, 6, 9, 0).getTime(),
    store = memory();
  const u = { expires_at: now / 1000 + 2.5 * day, label: "E1" };
  expect(expiryReminder(u, now, store)).toMatch(/还剩约 3 天/);
  expect(expiryReminder(u, now + 3600_000, store)).toBe("");
  expect(expiryReminder({ ...u, label: "E2" }, now, store)).not.toBe(""); // 另一个账号照样提醒
  expect(expiryReminder(u, now + day * 1000, store)).toMatch(/还剩约 2 天/);
});

test("还早、已经到期、没有到期日：都不提醒", () => {
  const now = Date.now(),
    store = memory();
  for (const expires_at of [now / 1000 + 4 * day, now / 1000 - 60, 0, undefined]) {
    expect(expiryReminder({ expires_at, label: "E" }, now, store)).toBe("");
  }
  expect(expiryReminder(null, now, store)).toBe("");
});
