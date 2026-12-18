import { expect, test } from "vitest";
import { diffLines } from "../../src/activity";
import { reviewRows } from "../../src/diff-view";
import { anchorKey } from "../../src/review-comments";

const lines = (a: string[], b: string[]) => reviewRows(diffLines(a, b)).filter((r) => r.kind === "line");

test("保留单列顺序，左右按行配对，只标出不同的词", () => {
  const rows = lines(["let old = 1", "two", "three"], ["let next = 1", "four"]);
  expect(rows.map((r) => [r.op, r.splitRow])).toEqual([
    ["-", 1],
    ["-", 2],
    ["-", 3],
    ["+", 1],
    ["+", 2],
  ]);
  expect(rows.map((r) => r.parts?.filter((p) => p.changed).map((p) => p.text))).toEqual([
    ["old"],
    ["two"],
    undefined,
    ["next"],
    ["four"],
  ]);
});

test("超长行、大块替换和隔着上下文的删增不做词级比对", () => {
  const big = Array(21).fill("old");
  for (const rows of [
    lines(["a".repeat(1001)], ["b"]),
    lines(big, Array(21).fill("new")),
    lines(["old", "same"], ["same", "new"]),
  ]) {
    expect(rows.every((r) => !r.parts)).toBe(true);
  }
});

test("折叠上下文、改变配对位置不改变行锚点，旧行和新行分开", () => {
  const prefix = Array(15).fill("same");
  const a = lines([...prefix, "old"], [...prefix, "new"]);
  const b = lines([...prefix, "old", "extra"], [...prefix, "new"]);
  expect(a.at(-1)?.line).toBe(16);
  const key = (r: (typeof a)[number]) => anchorKey("a", "v1", r);
  expect(key(a.at(-1)!)).toBe(key(b.at(-1)!));
  expect(key(a.at(-2)!)).not.toBe(key(a.at(-1)!));
});
