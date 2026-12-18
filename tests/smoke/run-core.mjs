// Run the no-bundle coretest executable with the offline smoke page, then exit.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const binary = process.argv[2];
if (!binary) throw new Error("Pass the path to the coretest executable");
const env = { ...process.env, C2DESK_START: "tests/smoke/core.html" };
let dataDir = env.APPDATA;
let sandbox;
let child;
try {
  if (process.platform === "darwin") {
    // The same coretest app is used for manual trials. Use fresh settings and WebKit storage.
    sandbox = await mkdtemp(join(tmpdir(), "c2-core-smoke-"));
    dataDir = join(sandbox, "Library/Application Support");
    await mkdir(dataDir, { recursive: true });
    Object.assign(env, { HOME: sandbox, CFFIXED_USER_HOME: sandbox });
  }
  const report = join(dataDir, "C2Refresh/test/core-smoke.json");
  const started = Date.now();
  child = spawn(binary, [], { stdio: "ignore", env });
  await once(child, "spawn");
  for (;;) {
    if (child.exitCode !== null || child.signalCode) throw new Error("Smoke app exited early");
    if ((await stat(report).catch(() => null))?.mtimeMs >= started) {
      const result = JSON.parse(await readFile(report, "utf8"));
      if (!result.ok) throw new Error("Core smoke failed");
      console.log(result.text);
      break;
    }
    if (Date.now() - started > 60_000) throw new Error("Core smoke timed out");
    await delay(250);
  }
} finally {
  if (child?.pid && child.exitCode === null && !child.signalCode) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
}
