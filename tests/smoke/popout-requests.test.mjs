import assert from "node:assert/strict";
import test from "node:test";
import { askPreview, failPreviewWaits, singleFlight } from "../../src/popout-requests.ts";

test("a rejected native post rejects the preview request immediately", async () => {
  const waits = new Map();
  await assert.rejects(
    askPreview(
      waits,
      1,
      7,
      () => Promise.reject(new Error("window closed")),
      10000,
      () => 10,
      () => {},
    ),
    /window closed/,
  );
  assert.equal(waits.size, 0);
});

test("closing a popout rejects only its pending preview requests immediately", async () => {
  const waits = new Map();
  const cleared = [];
  let rejected;
  waits.set(1, {
    winId: 12,
    timer: 41,
    ok() {},
    fail: (e) => {
      rejected = e;
    },
  });
  waits.set(2, { winId: 13, timer: 42, ok() {}, fail() {} });
  failPreviewWaits(waits, 12, (timer) => cleared.push(timer));
  assert.match(rejected.message, /已关闭/);
  assert.deepEqual(cleared, [41]);
  assert.deepEqual([...waits.keys()], [2]);
});

test("concurrent opens for one tab share a single operation", async () => {
  const pending = new Map();
  let opens = 0;
  let release;
  const run = () =>
    singleFlight(pending, "files", () => {
      opens++;
      return new Promise((resolve) => {
        release = resolve;
      });
    });
  const first = run();
  const second = run();
  assert.equal(opens, 1);
  assert.equal(first, second);
  release();
  await Promise.all([first, second]);
  assert.equal(pending.size, 0);
});
