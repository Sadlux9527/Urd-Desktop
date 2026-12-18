// verify、bench、faults、soak 共用：coretest 在哪、怎么构建、怎么跑一步
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export const win = process.platform === "win32",
  mac = process.platform === "darwin";
export const root = join(import.meta.dirname, "..");
export const exe = (dir = root) => join(dir, "src-tauri/target/debug", win ? "urd-desktop.exe" : "urd-desktop");
// 从图形界面或 sh 里跑时，rustup 装的 cargo 常常不在 PATH 里
export const env = { ...process.env, PATH: process.env.PATH + delimiter + join(homedir(), ".cargo/bin") };
export const build = [
  "pnpm",
  ["tauri", "build", "--config", "src-tauri/tauri.core-test.conf.json", "--debug", "--no-bundle", "--", "--locked"],
  { env: { ...env, C2DESK_SMOKE: "1" } },
];

/** 跑一条命令，返回是否成功。write 每段输出调用一次，quiet 时不打到屏幕上 */
export function step(cmd, args, { write, quiet = false, ...opt } = {}) {
  return new Promise((ok) => {
    // Windows 上 pnpm 是 .cmd，要经过 shell
    const p = spawn(cmd, args, {
      cwd: root,
      env,
      ...opt,
      stdio: ["ignore", "pipe", "pipe"],
      shell: win && cmd === "pnpm",
    });
    for (const [from, to] of [
      [p.stdout, process.stdout],
      [p.stderr, process.stderr],
    ])
      from.on("data", (d) => {
        if (!quiet) to.write(d);
        write?.(d);
      });
    p.on("error", (e) => {
      console.error(e.message);
      ok(false);
    });
    p.on("close", (code) => ok(code === 0));
  });
}
