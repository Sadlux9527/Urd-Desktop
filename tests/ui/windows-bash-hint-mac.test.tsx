import "../as-mac";
import { chat, got } from "./mount";
import { expect, test } from "vitest";
import { useC2 } from "../../src/store";

// Mac 上用不着 Git Bash 那段：不读、不补长期指令（Windows 的情况见 windows-bash-hint.test.tsx）
test("Mac 上连上后不去补长期指令", async () => {
  await expect.poll(() => got("chat_list").length).toBeGreaterThan(0);
  expect(got("instructions_get")).toHaveLength(0);
  await chat({ t: "instructions", text: "回答用中文" });
  await expect.poll(() => useC2.getState().instructions).toBe("回答用中文");
  expect(got("instructions_set")).toHaveLength(0);
});
