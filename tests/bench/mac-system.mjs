import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { boot, box, chats, js, pid, q, run, server, shut, until } from "../smoke/harness.mjs";
import { breakdown, kind, watchWebkit } from "./procs.mjs";

const out = process.env.BENCH_OUT ?? join(import.meta.dirname, "../../tmp/p4s10");
mkdirSync(out, { recursive: true });
const mode = process.argv[3],
  now = new Date().toISOString().replace(/[:.]/g, "-");
const raw = join(out, `${mode}-${now}.jsonl`);
const record = (row) => {
  const l = q(row);
  appendFileSync(raw, l + "\n");
  console.log(l);
};
const defaultPath = "/usr/bin:/bin:/usr/sbin:/sbin";
const shellQuote = (s) => `'${s.replaceAll("'", "'\\''")}'`;

async function terminal(folder) {
  await js(`const mod = await app.terminal(), key = await mod.newTerminal(${q(folder)}, { focus: false });
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:10px;bottom:10px;width:760px;height:380px;z-index:1000;background:black";
    document.body.append(host);
    const dispose = mod.mountTerminal(key, host);
    window.__macTerm = { mod, key, dispose, host, bytes: 0, path: "" };
    mod.onTerminalOutput(key, (text) => {
      window.__macTerm.bytes += text.length;
      if (window.__macTerm.path !== null) window.__macTerm.path = (window.__macTerm.path + text).slice(-8192);
    });`);
  return until("终端启动", () =>
    js(`const { mod, key } = window.__macTerm, d = mod.terminalDebug(key);
    return d.status === "live" && { id: d.id, pid: d.pid };`),
  );
}

async function pathProbe() {
  const s = await server("launchd"),
    c = chats(s);
  const project = join(box, "project"),
    dot = join(box, "zsh");
  mkdirSync(project);
  mkdirSync(dot);
  const programs = ["urd-p4-login-probe", "urd-p4-interactive-probe"];
  for (const [i, name] of programs.entries()) {
    const bin = join(box, i === 0 ? "nvm-style-bin" : "pyenv-style-bin");
    mkdirSync(bin);
    writeFileSync(join(dot, i === 0 ? ".zprofile" : ".zshrc"), `export PATH=${shellQuote(bin)}:"$PATH"\n`);
    writeFileSync(
      join(bin, name),
      `#!/usr/bin/perl
use strict;
use JSON::PP;
if (!@ARGV) { print "P4_FOUND\\n"; exit; }
$| = 1;
while (<STDIN>) {
  my $r = decode_json($_);
  next unless defined $r->{id};
  my $result = $r->{method} eq 'initialize' ?
    {protocolVersion => $r->{params}{protocolVersion}, capabilities => {tools => {}}, serverInfo => {name => 'p4', version => '1'}} :
    {tools => [{name => 'p4_found', description => 'fixture', inputSchema => {type => 'object'}}]};
  print encode_json({jsonrpc => '2.0', id => $r->{id}, result => $result}) . "\\n";
}
`,
      { mode: 0o755 },
    );
  }
  c.add(
    "path-project",
    "Path probe",
    [
      ["user", "准备"],
      ["text", "准备好了"],
    ],
    { folder: project },
  );
  for (let i = 0; i < 3; i++) {
    await boot(
      `launchd-${i}`,
      s,
      { folders: [project] },
      { env: { PATH: defaultPath, SHELL: "/bin/zsh", ZDOTDIR: dot } },
    );
    await js(
      `await app.invoke("set_folders", { folders: [${q(project)}] }); return app.bench.open("Path probe", "准备好了")`,
    );
    const launchdPath = await js(
      `return (await app.native.call("proc.run", { exe: "/bin/sh", args: ["-c", "printf '%s' \\\"$PATH\\\""] })).stdout`,
    );
    const term = await terminal(project);
    for (const name of programs) {
      await js(`app.chat.type(${q("! " + name)})`);
      await js("app.chat.submit()");
      const bang = await until("! 命令返回", () =>
        js(`const r = app.useC2.getState().shell.at(-1);
        return r?.command === ${q(name)} && !r.running && { code: r.code, out: r.out };`),
      );
      const proc = await js(
        `return await app.native.call("proc.run", { exe: ${q(name)} }).catch((e) => ({ error: String(e) }))`,
      );
      const termResult = join(box, `term-${i}-${name}.txt`);
      await js(
        `const { mod, key } = window.__macTerm; mod.writeTerminal(key, ${q(`${name} > ${shellQuote(termResult)} 2>&1; printf '\\nP4_EXIT=%s\\n' "$?" >> ${shellQuote(termResult)}\r`)});`,
      );
      const terminalOutput = await until("终端命令返回", () => {
        if (!existsSync(termResult)) return;
        const text = readFileSync(termResult, "utf8");
        return /P4_EXIT=\d+/.test(text) && text;
      });
      const mcp = await js(`await app.invoke("set_mcp", { servers: [{name: "p4probe", command: ${q(name + " mcp")}}] });
        const listed = await app.invoke("test_mcp"); return { listed, state: await app.invoke("mcp_status") };`);
      const mcpFound = q(mcp.listed).includes("p4_found");
      if (!mcpFound && !q(mcp.state).includes("failed")) throw new Error(`MCP 没得出结论：${q(mcp)}`);
      record({
        run: i + 1,
        name,
        visible: await js("return app.bench.visible()"),
        procChildPath: launchdPath,
        bang,
        proc,
        terminalOutput,
        mcp,
        mcpFound,
      });
    }
    // Absolute-path controls distinguish missing PATH from broken fixtures or API setup.
    const program = join(box, "nvm-style-bin", programs[0]);
    const control = await js(`const path = ${q(program)};
      const proc = await app.native.call("proc.run", { exe: path });
      await app.invoke("set_mcp", { servers: [{name: "p4control", command: ${q(shellQuote(program) + " mcp")}}] });
      const mcp = await app.invoke("test_mcp");
      await app.invoke("set_mcp", { servers: [] });
      return { proc, mcp };`);
    if (!control.proc.stdout.includes("P4_FOUND") || !q(control.mcp).includes("p4_found"))
      throw new Error(`绝对路径对照没通过：${q(control)}`);
    record({ run: i + 1, control });
    await js(`const { mod, key } = window.__macTerm; mod.closeTerminal(key)`);
    await until("测试 shell 已退出", () => !running(term.pid));
    await shut();
  }
}

function running(p) {
  try {
    process.kill(p, 0);
    return true;
  } catch (e) {
    if (e.code !== "ESRCH") throw e;
    return false;
  }
}

async function flood() {
  const s = await server("terminal-flood");
  const seconds = Number(process.env.BENCH_FLOOD_SECONDS ?? 300),
    runs = Number(process.env.BENCH_FLOOD_RUNS ?? 3);
  const recovery = Number(process.env.BENCH_FLOOD_RECOVERY ?? 60);
  const perl = `use Time::HiRes qw(sleep time);
open(my $file, ">", $ARGV[0]) or die $!;
print $file time() * 1000; close $file;
my $line = ("0123456789abcdef" x 15) . "\\n";
my $batch = $line x 16;
while (1) { syswrite(STDOUT, $batch) or die $!; sleep(0.05); }
`;
  const script = join(box, "flood.pl");
  writeFileSync(script, perl);
  for (let i = 0; i < runs; i++) {
    const newWebkit = watchWebkit();
    await boot(`terminal-flood-${i}`, s, {}, { env: { SHELL: "/bin/zsh", ZDOTDIR: box } });
    const pty = await terminal(box);
    const mainPid = pid(),
      pages = newWebkit().filter((p) => kind(p) === "页面");
    if (pages.length !== 1) throw new Error(`预期只有一个新的 WebContent，实际：${pages.join(", ")}`);
    const pagePid = pages[0],
      started = join(box, `started-${i}.txt`);
    await js("window.__macTerm.path = null; await app.hideMain()");
    await until("窗口已藏起", () => js("return document.hidden"));
    const sample = async (tag, t0) => {
      const main = breakdown(mainPid),
        page = breakdown(pagePid);
      if (!main || !page) throw new Error("测试进程退出或 footprint 读取失败");
      const at = Date.now();
      const view = await js("return { visible: !document.hidden, bytes: window.__macTerm.bytes }");
      record({ run: i + 1, tag, elapsed: t0 ? (at - t0) / 1000 : null, mainPid, pagePid, main, page, ...view });
      if (view.visible) throw new Error("刷屏时测试窗口变成可见");
    };
    let stopped = false;
    try {
      await sample("baseline");
      await js(
        `const { mod, key } = window.__macTerm; mod.writeTerminal(key, ${q(`exec /usr/bin/perl ${shellQuote(script)} ${shellQuote(started)}\r`)});`,
      );
      const t0 = await until("刷屏程序已开始写", () => existsSync(started) && Number(readFileSync(started, "utf8")));
      for (const sec of [...new Set([Math.min(seconds, 60), seconds])]) {
        await delay(Math.max(0, t0 + sec * 1000 - Date.now()));
        await sample(`flood-${sec}s`, t0);
      }
      await js(`return await app.native.call("pty.kill", { id: ${pty.id}, sig: 15 });`);
      await until("刷屏进程已退出", () => !running(pty.pid));
      stopped = true;
      const ended = Date.now();
      await sample("stopped", ended);
      for (const sec of [...new Set([Math.min(15, recovery), recovery])]) {
        await delay(Math.max(0, ended + sec * 1000 - Date.now()));
        await sample(`recovery-${sec}s`, ended);
      }
    } finally {
      if (!stopped && running(pty.pid)) {
        // The fixture execs the producer, keeping the PID belonging to this PTY.
        process.kill(pty.pid, "SIGKILL");
        await until("清理测试刷屏进程", () => !running(pty.pid));
      }
      await shut();
      await until("测试 WebContent 已退出", () => !running(pagePid));
    }
  }
}

const scenario = mode === "path" ? pathProbe : mode === "flood" ? flood : null;
if (!scenario) throw new Error("node tests/bench/mac-system.mjs <coretest> path|flood");
console.log(`原始数据：${raw}`);
const caff = execFileSync("/usr/bin/pmset", ["-g", "batt"], { encoding: "utf8" }).split("\n")[0];
record({ mode, power: caff });
if (mode === "flood") spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
await run(`mac-${mode}`, [[mode, scenario]]);
