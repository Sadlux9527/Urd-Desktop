import { expect, test } from "vitest";
import { bootWithDesktop } from "./core-boot-desktop";

test("macOS 启动时把存着的鼠标键盘开关推给核心", async () => {
  expect(await bootWithDesktop("MacIntel", true)).toEqual({ on: true });
});
