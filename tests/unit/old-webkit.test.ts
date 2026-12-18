// macOS 12 到 13.2 的 WebKit 不认识正则的后行断言，文件里只要有一处，整个程序就打不开。
// 手边的引擎都认识，跑不出这个错，只能看源码；第三方库里的由构建目标管。
import { expect, test } from "vitest";

const files = import.meta.glob<string>("../../src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });

test("源码里没有旧 WebKit 不认识的正则写法", () => {
  expect(Object.keys(files).length).toBeGreaterThan(50);
  const bad = Object.entries(files).flatMap(([path, src]) =>
    src.split("\n").flatMap((line, i) => (/\(\?<[=!]/.test(line) ? [`${path}:${i + 1}`] : [])),
  );
  expect(bad).toEqual([]);
});
