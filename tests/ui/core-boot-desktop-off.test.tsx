import { expect, test } from "vitest";
import { bootWithDesktop } from "./core-boot-desktop";

test("用户关过鼠标键盘开关，启动时照样推关", async () => {
  expect(await bootWithDesktop("Win32", false)).toEqual({ on: false });
});
