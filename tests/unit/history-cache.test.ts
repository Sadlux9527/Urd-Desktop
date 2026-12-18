import { beforeEach, expect, test, vi } from "vitest";
import type { ChatEvent } from "../../src/timeline";

const page = (n: number): ChatEvent[] => [
  { kind: "user", text: `第 ${n} 个`, id: 1, at: n },
  { kind: "text", text: "好", id: 2, at: n },
];
const id = (n: number) => `conv-${n}`;
/** 相当于重启：内存里的那份没了，只剩磁盘上的 */
let boots = 0;
const restart = (): Promise<typeof import("../../src/history-cache")> =>
  import(/* @vite-ignore */ `/src/history-cache.ts?boot=${++boots}`);
/** 写盘在后台做：等到磁盘上正好是这几个 */
async function onDisk(): Promise<string[]> {
  const db = await new Promise<IDBDatabase>((ok, bad) => {
    const r = indexedDB.open("c2-refresh-history");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
  const keys = await new Promise<string[]>((ok, bad) => {
    const r = db.transaction("pages").objectStore("pages").getAllKeys();
    r.onsuccess = () => ok(r.result.map(String));
    r.onerror = () => bad(r.error);
  });
  db.close();
  return keys.sort();
}

/** 等后台写盘写完：Windows 上的 WebKit 每次写盘事务要 0.2 秒以上（CI 一秒多，真机测过 10 秒多），这里只是等它，不是测速度 */
const DISK = { timeout: 30_000 };

let cache: typeof import("../../src/history-cache"),
  now = 0;
beforeEach(async () => {
  now = 1_700_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  cache = await restart();
  for (const k of await cache.readPage("x").then(onDisk)) cache.dropPage(k);
  await vi.waitFor(async () => expect(await onDisk()).toEqual([]), DISK);
});
const save = (n: number) => {
  now += 1000;
  cache.savePage(id(n), page(n), false);
};

test("重启以后还能读回来", async () => {
  save(1);
  await vi.waitFor(async () => expect(await onDisk()).toEqual([id(1)]), DISK);
  cache = await restart();
  expect(cache.peekPage(id(1))).toBeNull();
  expect((await cache.readPage(id(1)))?.events).toEqual(page(1));
  expect(cache.peekPage(id(1))?.events).toEqual(page(1));
});

test("超过 40 个对话，先丢最久没打开的；刚重新打开过的留着", async () => {
  for (let n = 1; n <= 40; n++) save(n);
  save(1);
  save(41);
  const left = [1, ...Array.from({ length: 39 }, (_, i) => i + 3)].map(id).sort(); // 丢的是 2
  expect([1, 2, 3, 41].map((n) => !!cache.peekPage(id(n)))).toEqual([true, false, true, true]);
  await vi.waitFor(async () => expect(await onDisk()).toEqual(left), DISK);
  cache = await restart();
  expect(await cache.readPage(id(2))).toBeNull();
  expect((await cache.readPage(id(1)))?.events).toEqual(page(1));
}, 40_000);

test("最新页和翻过的旧页接不上时，旧页连同那次的首页一起丢掉", () => {
  const range = (a: number, b: number): ChatEvent[] =>
    Array.from({ length: b - a + 1 }, (_, i) => ({ kind: "user", text: `第 ${a + i} 条`, id: a + i, at: a + i }));
  cache.rememberOlder("gap", "", { events: range(11, 20), more: true }, { events: range(1, 10), more: false });
  expect(cache.rebaseOlder("gap", "", { events: range(31, 40), more: true })).toBeUndefined();
  expect(cache.peekHistoryHead("gap", "")).toBeNull();
});

test("内容相同才算同一页", () => {
  const a = page(1);
  expect(cache.samePage(a, page(1))).toBe(true);
  expect(cache.samePage(a, [...a, { kind: "stats", text: "{}", id: 3 }])).toBe(false);
  expect(cache.samePage(a, [a[0], { ...a[1], text: "好了" }])).toBe(false);
  expect(cache.samePage([], [])).toBe(false);
});
