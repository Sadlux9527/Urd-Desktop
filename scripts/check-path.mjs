// 单独检查这台 Mac 的系统 zsh 配置，仍使用临时 HOME。
import { join } from "node:path";
import { env, mac, root, step } from "./coretest.mjs";

if (!mac) throw new Error("系统 zsh 检查只适用于 macOS");
const ok = await step("cargo", ["test", "--locked", "--lib", "native::proc::path_tests", "--", "--test-threads=1"], {
  cwd: join(root, "src-tauri"),
  env: { ...env, URD_TEST_SYSTEM_ZSH: "1" },
});
if (!ok) process.exitCode = 1;
