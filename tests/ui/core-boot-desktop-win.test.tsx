import { expect, test } from "vitest";
import { bootWithDesktop } from "./core-boot-desktop";

// 官方 0.1.59 起 Windows 也能用鼠标键盘（SendInput），Urd 跟上：Windows 上存着开就推开
test("Windows 上存着的开关是开的，启动时推开", async () => {
  expect(await bootWithDesktop("Win32", true)).toEqual({ on: true });
});
