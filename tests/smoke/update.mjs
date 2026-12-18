// 自动更新的整条路（macOS）：打一个旧版 0.0.1 和一个新版 0.0.2，本机服务器当 Release，让旧版自己更新成新版。
// 跑法：node tests/smoke/update.mjs。要 ~/.tauri/c2-desktop.key（更新签名的私钥）。用单独的 identifier，不碰装好的 Urd Desktop。
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

const PORT = 5199;
const NAME = "Urd Desktop UpdTest";
const DIR = join(homedir(), "Library/Caches/c2upd");
const OUT = "src-tauri/target/debug/bundle/macos";
const RESULT = join(homedir(), "Library/Application Support/C2Refresh/test/update.json");
const START = "tests/smoke/update.html";

function build(version, updater) {
  const conf = {
    productName: NAME,
    version,
    identifier: "io.urd.desktop.updtest",
    bundle: { createUpdaterArtifacts: updater },
    plugins: {
      updater: { endpoints: [`http://127.0.0.1:${PORT}/latest.json`], dangerousInsecureTransportProtocol: true },
    },
  };
  execFileSync("pnpm", ["tauri", "build", "--debug", "--bundles", "app", "-c", JSON.stringify(conf)], {
    stdio: "inherit",
    env: {
      ...process.env,
      C2DESK_SMOKE: "1",
      TAURI_SIGNING_PRIVATE_KEY: readFileSync(join(homedir(), ".tauri/c2-desktop.key"), "utf8"),
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
    },
  });
}

rmSync(DIR, { recursive: true, force: true });
rmSync(RESULT, { force: true });
mkdirSync(DIR, { recursive: true });
build("0.0.2", true);
const pkg = readFileSync(`${OUT}/${NAME}.app.tar.gz`);
const signature = readFileSync(`${OUT}/${NAME}.app.tar.gz.sig`, "utf8");
build("0.0.1", false);
cpSync(`${OUT}/${NAME}.app`, join(DIR, `${NAME}.app`), { recursive: true, verbatimSymlinks: true });

let downloads = 0;
const server = createServer((q, r) => {
  console.log("请求", q.url);
  if (q.url === "/latest.json") {
    const p = { signature, url: `http://127.0.0.1:${PORT}/app.tar.gz` };
    r.setHeader("content-type", "application/json");
    r.end(
      JSON.stringify({
        version: "0.0.2",
        notes: "",
        pub_date: new Date().toISOString(),
        platforms: { "darwin-aarch64": p, "darwin-x86_64": p },
      }),
    );
    return;
  }
  const body = Buffer.from(pkg);
  if (!downloads++) body[body.length >> 1] ^= 0xff; // 第一次给改过一个字节的包
  r.setHeader("content-length", body.length);
  let at = 0; // 分块慢慢给，看得到进度
  const step = () => {
    r.write(body.subarray(at, (at += Math.ceil(body.length / 20))));
    if (at < body.length) setTimeout(step, 100);
    else r.end();
  };
  step();
}).listen(PORT, "127.0.0.1");

const exe = join(DIR, `${NAME}.app/Contents/MacOS/urd-desktop`);
const child = spawn(exe, {
  env: { ...process.env, C2DESK_START: START, C2_KERNEL_ID: "com.c2ly.cloud.bgtest" },
  stdio: "inherit",
});
const read = () => {
  try {
    return JSON.parse(readFileSync(RESULT, "utf8"));
  } catch {
    return {};
  }
};
for (const t0 = Date.now(); Date.now() - t0 < 150_000 && !read().done && !read().crash;)
  await new Promise((r) => setTimeout(r, 500));
const R = read();
const onDisk = existsSync(exe)
  ? execFileSync("/usr/libexec/PlistBuddy", [
      "-c",
      "Print CFBundleShortVersionString",
      join(DIR, `${NAME}.app/Contents/Info.plist`),
    ])
      .toString()
      .trim()
  : "没有了";
child.kill();
try {
  execFileSync("pkill", ["-f", DIR]);
} catch {
  /* 已经退了 */
}
server.close();
const ok = !!R.done && R.before === "0.0.1" && R.after === "0.0.2" && !!R.refused && !R.bar && onDisk === "0.0.2";
console.log(JSON.stringify({ ...R, onDisk, downloads, ok }, null, 2));
rmSync(DIR, { recursive: true, force: true });
rmSync(`${OUT}/${NAME}.app`, { recursive: true, force: true });
for (const x of [".app.tar.gz", ".app.tar.gz.sig"]) rmSync(`${OUT}/${NAME}${x}`, { force: true });
process.exit(ok ? 0 : 1);
