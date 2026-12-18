// 长跑：pnpm soak [分钟数，默认 60]（仅 macOS）。跑的时候可以照常用电脑、改代码、重新构建，它用的是复制出来的程序。
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, env, exe, mac, root, step } from "./coretest.mjs";

if (!mac) {
  console.log("长跑目前只有 macOS 版");
  process.exit(1);
}
const args = process.argv.slice(2);
const binary = args.find((a) => a.startsWith("--binary="))?.slice("--binary=".length);
if (!binary && !args.includes("--no-build") && !(await step(...build))) process.exit(1);
const dir = mkdtempSync(join(tmpdir(), "urd-soak-")),
  copy = join(dir, "urd-desktop");
copyFileSync(binary ?? exe(), copy);
const good = await step("node", ["tests/soak/soak.mjs", copy, ...args.filter((a) => !a.startsWith("--"))], {
  env: { ...env, C2DESK_E2E_OUT: process.env.C2DESK_E2E_OUT ?? join(root, "tmp/soak") },
});
rmSync(dir, { recursive: true, force: true });
process.exit(good ? 0 : 1);
