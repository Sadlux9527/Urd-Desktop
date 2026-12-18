// 一条命令验证整个项目：node scripts/verify.mjs（pnpm verify）。依次执行，第一个失败就停，最后列出每步用时。
// 每步的输出和端到端失败时的截图在 tmp/verify/，CI 失败时上传这个文件夹。
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { build, env, exe, mac, root, step } from "./coretest.mjs";

const out = join(root, "tmp/verify"),
  bin = exe();
const macOnly = !mac && "假官方程序和凭据隔离目前只有 macOS 版";
const steps = [
  ["格式和 lint", "pnpm", ["lint"]],
  ["Rust 格式", "cargo", ["fmt", "--check"], { cwd: join(root, "src-tauri") }],
  [
    "Rust clippy",
    "cargo",
    ["clippy", "--locked", "--lib", "--all-targets", "--", "-D", "warnings"],
    { cwd: join(root, "src-tauri") },
  ],
  ["类型检查和前端测试", "pnpm", ["test"]],
  ["Rust 测试", "cargo", ["test", "--locked", "--lib"], { cwd: join(root, "src-tauri") }],
  ["构建 coretest", ...build],
  ["双窗口冒烟", "node", ["tests/smoke/run-core.mjs", bin]],
  ["端到端：对话", "node", ["tests/smoke/chat-e2e.mjs", bin], { skip: macOnly }],
  ["端到端：核心", "node", ["tests/smoke/core-e2e.mjs", bin], { skip: macOnly }],
];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const t0 = Date.now(),
  rows = [];
const sec = (ms) => `${(ms / 1000).toFixed(1)} 秒`;
let failed = "";
for (const [name, cmd, args, { skip, ...opt } = {}] of steps) {
  if (failed) {
    rows.push(`－ ${name}：没跑到`);
    continue;
  }
  if (skip) {
    rows.push(`－ ${name}：跳过（${skip}）`);
    continue;
  }
  console.log(`\n▶ ${name}`);
  const t = Date.now(),
    log = createWriteStream(join(out, `${name.replace(/[：\s]/g, "-")}.log`));
  const good = await step(cmd, args, { env: { ...env, C2DESK_E2E_OUT: out }, ...opt, write: (d) => log.write(d) });
  log.end();
  rows.push(`${good ? "✔" : "✖"} ${name}：${sec(Date.now() - t)}`);
  if (!good) failed = name;
}
console.log(`\n${rows.join("\n")}\n${failed ? `✖ 没通过：${failed}` : "✔ 全部通过"}，共 ${sec(Date.now() - t0)}`);
process.exit(failed ? 1 : 0);
