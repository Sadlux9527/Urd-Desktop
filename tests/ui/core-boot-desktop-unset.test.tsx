import { expect, test } from "vitest";
import { bootWithDesktop } from "./core-boot-desktop";

test("没存过鼠标键盘开关时，启动推开（默认开）", async () => {
  expect(await bootWithDesktop("MacIntel", undefined)).toEqual({ on: true });
});
