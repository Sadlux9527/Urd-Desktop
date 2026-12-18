import { expect, test } from "vitest";
import { paceAtText, paceText, quotaAlerts, weekPace } from "../../src/cloud/resets";

const H = 3600,
  D = 86400;
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const now = new Date(2026, 11, 15, 10, 0).getTime(),
  t = now / 1000;

test("5 小时窗口：重置前会用完说几点用完，不会用完说重置时用到多少", () => {
  expect(paceText(t + 2 * H, now)).toBe("照现在的速度，约 12:00 用完");
  expect(paceAtText(62.4)).toBe("照现在的速度，重置时约用到 62%");
  expect(paceAtText(0)).toBe("照现在的速度，重置时约用到 0%");
  expect(paceAtText(undefined)).toBe("");
  expect(paceAtText(null)).toBe("");
});

test("每周窗口用得比时间快：过了一成、用了 5% 以上、重置前会用完才说", () => {
  // 本周过了 50%，用了 80%：照这个速度在第 4.375 天用完，重置前
  const w = { name: "seven_day", resets_at: t + 3.5 * D };
  expect(weekPace(w, 80, now)).toMatch(/^本周过了 50%，已用 80%：照这个速度约 周. \d\d:\d\d 用完$/);
  expect(weekPace(w, 40, now)).toBe(""); // 比时间慢
  expect(weekPace({ ...w, resets_at: t + 6.5 * D }, 30, now)).toBe(""); // 才过了 7%
  expect(weekPace({ name: "seven_day", resets_at: t + 6.9 * D * 0.5 }, 4, now)).toBe(""); // 不到 5%
  expect(weekPace({ ...w, name: "seven_day_opus" }, 80, now)).not.toBe(""); // 按模型分的每周窗口也算
  expect(weekPace({ ...w, name: "seven_day_oauth_apps" }, 80, now)).toBe("");
  expect(weekPace({ ...w, name: "five_hour" }, 80, now)).toBe("");
  expect(weekPace({ ...w, reset: true }, 80, now)).toBe("");
});

test("额度提醒：80% 和 95% 各一次，重启后不重复，窗口重置后重新算", () => {
  const store = memory();
  const row = (u: number, resets_at = t + 2 * H) => [{ name: "five_hour", utilization: u, resets_at }];
  expect(quotaAlerts("E1", "Claude", row(70), now, store)).toEqual([]);
  expect(quotaAlerts("E1", "Claude", row(82), now, store)).toEqual(["Claude 5 小时 已用 82%，12:00 重置"]);
  expect(quotaAlerts("E1", "Claude", row(90), now, store)).toEqual([]);
  expect(quotaAlerts("E1", "Claude", row(96), now, store)).toHaveLength(1);
  expect(quotaAlerts("E1", "Claude", row(99), now, store)).toEqual([]);
  // 另一个 C2 账号、另一个助手各算各的
  expect(quotaAlerts("E2", "Claude", row(85), now, store)).toHaveLength(1);
  expect(quotaAlerts("E1", "ChatGPT", row(85), now, store)).toHaveLength(1);
  // 过了重置时间：旧记录作废，下一个窗口过 80% 再提醒
  const later = now + 3 * H * 1000;
  expect(quotaAlerts("E1", "Claude", row(85, t + 7 * H), later, store)).toHaveLength(1);
});

test("额度提醒只管 5 小时和每周窗口；已重置、没有重置时间的不提醒", () => {
  const store = memory();
  expect(
    quotaAlerts(
      "E",
      "Claude",
      [
        { name: "seven_day_oauth_apps", utilization: 99, resets_at: t + D },
        { name: "extra", utilization: 99, resets_at: t + D },
        { name: "five_hour", utilization: 99, resets_at: 0 },
        { name: "five_hour", utilization: 99, resets_at: t + H, reset: true },
      ],
      now,
      store,
    ),
  ).toEqual([]);
  // Gemini 按模型组分开：label 带组名，两组各提醒各的
  const pro = { name: "seven_day", label: "Pro · 本周", utilization: 81, resets_at: t + D };
  expect(quotaAlerts("E", "Gemini", [pro, { ...pro, label: "Flash · 本周" }], now, store)).toEqual([
    expect.stringMatching(/^Gemini Pro · 本周 已用 81%，周. 10:00 重置$/),
    expect.stringMatching(/^Gemini Flash · 本周/),
  ]);
});

test("额度提醒里的窗口名是中文：按模型分的周额度、Fable 周额度", () => {
  const rows = [
    { name: "seven_day_opus", utilization: 85, resets_at: t + D },
    { name: "seven_day_overage_included", utilization: 85, resets_at: t + D },
  ];
  expect(quotaAlerts("E", "Claude", rows, now, memory())).toEqual([
    expect.stringMatching(/^Claude 本周（opus） 已用 85%/),
    expect.stringMatching(/^Claude 本周 Fable（订阅内） 已用 85%/),
  ]);
});
