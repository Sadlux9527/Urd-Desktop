import { expect, test } from "vitest";
import { contextScale } from "../../src/ctx-stats";

// 圆环的 100% 是自动压缩的触发点：选的阈值减去 Claude Code 留的 33k
test.each([
  ["阈值 300k", { autoCompactWindow: 300_000 }, 267_000, 50],
  ["阈值 500k", { autoCompactWindow: 500_000 }, 467_000, 29],
  ["没设阈值，用服务器默认", {}, 150_000, 89],
  ["阈值清掉了", { autoCompactWindow: null }, 150_000, 89],
  ["阈值超过模型窗口", { autoCompactWindow: 2_000_000 }, 967_000, 14],
  ["关掉自动压缩", { autoCompactEnabled: false, autoCompactWindow: 300_000 }, 1_000_000, 13],
  ["还没读到设置", null, 1_000_000, 13],
])("%s", (_name, cc, limit, pct) => {
  const s = contextScale(133_500, cc);
  expect([s.limit, s.pct, s.left]).toEqual([limit, pct, limit - 133_500]);
});

test("没有用量是 0%；越过触发点停在 100%，不出现负数", () => {
  expect(contextScale(0, {})).toMatchObject({ pct: 0, left: 150_000 });
  expect(contextScale(400_000, { autoCompactWindow: 300_000 })).toMatchObject({
    pct: 100,
    left: 0,
    note: expect.stringContaining("随时会压缩"),
  });
  expect(contextScale(400_000, { autoCompactEnabled: false }).leftLabel).toBe("剩余");
});
