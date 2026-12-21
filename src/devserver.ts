// 开发服务器：读项目的启动配置，在终端标签里跑（日志就在那里看），从输出里认出地址后开预览标签。
//
// 启动配置从哪来：
// 1. 项目里的 .claude/launch.json（和 Claude Code 桌面版同一格式，可以带注释）：
//    { "configurations": [{ "name", "runtimeExecutable", "runtimeArgs", "port", "cwd", "env" }] }
// 2. 没有就看 package.json 的 dev / start / serve / preview 脚本，按锁文件选包管理器。
//
// 端口被占：先用 lsof 找出是哪个进程（程序、pid、所在目录、完整命令），说给用户听，让用户选「打开它」还是「仍然启动」。
// lsof 用 proc.run 直接跑 /bin/zsh -f -c（1.1.3 起不限 git）；老补丁拒了就退回一次性的 PTY。
//
// 服务器停没停：shell 下面还有没有子进程（pgrep -P），几秒查一次。终端里按 Ctrl+C、或者在终端标签关掉，都能看出来。
import { useSyncExternalStore } from "react";
import * as native from "./native";
import { ensureScripts } from "./scripts";
import { extractLocalUrls } from "./devflow";
import { IS_WIN, baseName, joinPath, parentDir, trimSlash } from "./paths";
import {
  initTerminals,
  newTerminal,
  onTerminalExit,
  onTerminalOutput,
  terminalDebug,
  terminalStatus,
  writeTerminal,
} from "./terminal";
import { openPreview } from "./preview";

export interface LaunchCfg {
  name: string;
  /** 给用户和去重用的命令摘要（不含敏感 env） */
  command: string;
  /** 实际在 cwd 里输入的命令（不含 cd 前缀，也不含敏感 env） */
  rawCommand?: string;
  /** 实际工作目录（传给 pty.open，避免 cd 正则拆带空格路径） */
  cwd?: string;
  /** 仅驻留内存的环境变量（直接传给 pty.open，绝不落盘到 localStorage） */
  env?: Record<string, string>;
  port?: number;
  source: "launch.json" | "package.json";
  /** 是否是 Vite 开发服务器：启动时用 C2Refresh/vite-wrapper 里的配置（--config）包一层，不改项目文件 */
  vite?: boolean;
  viteCwd?: string;
  vitePm?: "direct" | "pnpm" | "npm" | "yarn" | "bun";
  viteOrigConfig?: string;
}

export interface LaunchInfo {
  configs: LaunchCfg[];
  /** launch.json 存在但读不懂时的说明 */
  error: string;
}

export type ServerState = "starting" | "running" | "stopped" | "failed";

export interface DevServer {
  id: string;
  folder: string;
  name: string;
  command: string;
  /** 终端标签的 key */
  term: string;
  port?: number;
  url: string;
  state: ServerState;
  error: string;
  startedAt: number;
}

export interface PortOwner {
  port: number;
  pid: number;
  command: string;
  cwd: string;
}

// ---------------------------------------------------------------- 启动配置

/** 去掉 JSONC 的注释和结尾多余的逗号（字符串里的不动）。 */
export function stripJsonc(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

/** 给 shell 用的引号（Windows 上同时给 cmd 和 PowerShell 用，所以是双引号）。 */
export function shq(s: string): string {
  if (IS_WIN) return /^[\w+=:./\\-]+$/.test(s) ? s : `"${s}"`;
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** 取程序名：去掉目录，Windows 上再去掉 .exe / .cmd */
const exeName = (exe: string) =>
  IS_WIN
    ? baseName(exe)
        .toLowerCase()
        .replace(/\.(exe|cmd|bat|ps1)$/, "")
    : baseName(exe);

export async function readMaybe(path: string, max = 256 * 1024): Promise<string | null> {
  try {
    return await native.readText(path, max);
  } catch {
    return null;
  }
}
export async function exists(path: string): Promise<boolean> {
  try {
    return (await native.stat(path)).exists;
  } catch {
    return false;
  }
}

function portOf(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}

/** 从 package.json 的脚本猜端口：写明的 --port / -p，否则按常见工具的默认端口。 */
function guessPort(script: string): number | undefined {
  const m = script.match(/(?:--port[= ]|-p\s+)(\d{2,5})\b/) || script.match(/\bPORT=(\d{2,5})\b/);
  if (m) return portOf(m[1]);
  if (/\bvite\b/.test(script)) return /\bvite\s+preview\b/.test(script) ? 4173 : 5173;
  if (/\bnext\b/.test(script) || /\breact-scripts\b/.test(script) || /\bremix\b/.test(script)) return 3000;
  if (/\bastro\b/.test(script)) return 4321;
  if (/\bnuxt\b/.test(script)) return 3000;
  if (/\bng\s+serve\b/.test(script)) return 4200;
  return undefined;
}

function isViteScript(script: string): boolean {
  return /\bvite\b/.test(script) && !/\bvite\s+(?:build|preview)\b/.test(script);
}

/** 从结构化 argv 数组里准确提取 --config / -c 参数（支持含空格的文件名）。 */
function extractConfigFromArgs(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === "--config" || a === "-c") && i + 1 < args.length) return args[i + 1];
    if (a.startsWith("--config=")) return a.slice("--config=".length);
    if (a.startsWith("-c=")) return a.slice("-c=".length);
  }
  return undefined;
}

/** 从 package.json script 文本里提取 --config / -c（支持双引号、单引号与普通路径）。 */
function extractConfigFromScript(text: string): string | undefined {
  const m = text.match(/(?:--config|-c)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/);
  return m ? m[1] || m[2] || m[3] : undefined;
}

/** 上层是不是 monorepo 的根：有 pnpm-workspace.yaml，或 package.json 写了 workspaces */
async function isWorkspaceRoot(dir: string): Promise<boolean> {
  if (await exists(`${dir}/pnpm-workspace.yaml`)) return true;
  const raw = await readMaybe(`${dir}/package.json`);
  try {
    return !!raw && !!JSON.parse(raw)?.workspaces;
  } catch {
    return false;
  }
}

/**
 * 看锁文件定包管理器。项目自己的锁文件直接算；往上找是为了 monorepo 子包，上层的锁文件只有那一层是工作区根才算，
 * 免得用户目录里别处留下的 bun.lock 之类把没有锁文件的项目带偏。
 */
export async function detectPackageManager(folder: string): Promise<"pnpm" | "yarn" | "bun" | "npm"> {
  let dir = trimSlash(folder);
  for (let i = 0; i < 6 && dir; i++) {
    const [pnpm, yarn, bun1, bun2, npmLock] = await Promise.all(
      ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "package-lock.json"].map((f) => exists(`${dir}/${f}`)),
    );
    if ((pnpm || yarn || bun1 || bun2 || npmLock) && (i === 0 || (await isWorkspaceRoot(dir)))) {
      if (pnpm) return "pnpm";
      if (yarn) return "yarn";
      if (bun1 || bun2) return "bun";
      return "npm";
    }
    dir = parentDir(dir);
  }
  return "npm";
}

function detectLaunchVite(
  exe: string,
  args: string[],
  cwd: string,
): { vite: true; viteCwd: string; vitePm: LaunchCfg["vitePm"]; viteOrigConfig?: string } | null {
  const base = exeName(exe);
  if (
    base === "vite" ||
    (["npx", "pnpx", "bunx"].includes(base) && args[0] === "vite") ||
    (base === "node" && /(?:^|[\\/])vite(?:\.js|\.mjs)?$/.test(args[0] || ""))
  ) {
    if (args.includes("build") || args.includes("preview")) return null;
    return { vite: true, viteCwd: cwd, vitePm: "direct", viteOrigConfig: extractConfigFromArgs(args) };
  }
  return null;
}

export async function loadLaunch(folder: string): Promise<LaunchInfo> {
  if (!folder) return { configs: [], error: "" };
  const raw = await readMaybe(joinPath(folder, ".claude/launch.json"));
  if (raw != null) {
    try {
      const j = JSON.parse(stripJsonc(raw));
      const list: unknown[] = Array.isArray(j?.configurations) ? j.configurations : [];
      const configs: LaunchCfg[] = [];
      for (const c of list as Record<string, unknown>[]) {
        if (!c || typeof c.runtimeExecutable !== "string" || !c.runtimeExecutable.trim()) continue;
        if (c.kind === "check" || c.type === "check") continue;
        const exe = c.runtimeExecutable.trim();
        const args = Array.isArray(c.runtimeArgs) ? c.runtimeArgs.map(String) : [];
        const quoted = [exe, ...args].map(shq).join(" ");
        const rawCmd = IS_WIN && quoted.startsWith('"') ? `& ${quoted}` : quoted; // 终端是 PowerShell，带引号的程序路径前要加 &
        const envEntries =
          c.env && typeof c.env === "object"
            ? Object.entries(c.env as Record<string, unknown>).filter(
                ([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !k.startsWith("DYLD_"),
              )
            : [];
        const envObj = envEntries.length ? Object.fromEntries(envEntries.map(([k, v]) => [k, String(v)])) : undefined;
        const effCwd =
          typeof c.cwd === "string" && c.cwd.trim() && c.cwd.trim() !== "." ? joinPath(folder, c.cwd.trim()) : folder;
        const displayCmd = effCwd !== folder ? `cd ${shq(effCwd)} && ${rawCmd}` : rawCmd;
        let viteMeta = detectLaunchVite(exe, args, effCwd);
        const exeBase = exeName(exe);
        if (!viteMeta && ["pnpm", "npm", "yarn", "bun"].includes(exeBase)) {
          const scriptName = args[0] === "run" ? args[1] : args[0];
          if (scriptName && !scriptName.startsWith("-")) {
            const pRaw = await readMaybe(joinPath(effCwd, "package.json"));
            try {
              const sc = pRaw ? JSON.parse(pRaw)?.scripts?.[scriptName] : "";
              if (typeof sc === "string" && isViteScript(sc)) {
                viteMeta = {
                  vite: true,
                  viteCwd: effCwd,
                  vitePm: exeBase as LaunchCfg["vitePm"],
                  viteOrigConfig: extractConfigFromArgs(args) || extractConfigFromScript(sc),
                };
              }
            } catch {
              /* */
            }
          }
        }
        configs.push({
          name: String(c.name || exe).slice(0, 40),
          command: displayCmd,
          rawCommand: rawCmd,
          cwd: effCwd,
          ...(envObj ? { env: envObj } : {}),
          port: portOf(c.port),
          source: "launch.json",
          ...(viteMeta || {}),
        });
      }
      if (configs.length) return { configs, error: "" };
      return { configs: [], error: ".claude/launch.json 里没有能用的配置（每项至少要有 runtimeExecutable）" };
    } catch (e) {
      return { configs: [], error: `.claude/launch.json 读不懂：${e instanceof Error ? e.message : String(e)}` };
    }
  }
  const pkgRaw = await readMaybe(joinPath(folder, "package.json"));
  if (pkgRaw == null) return { configs: [], error: "" };
  let scripts: Record<string, string> = {};
  try {
    scripts = JSON.parse(pkgRaw)?.scripts || {};
  } catch {
    return { configs: [], error: "package.json 读不懂" };
  }
  const pm = await detectPackageManager(folder);
  const run = (s: string) =>
    pm === "pnpm" ? `pnpm ${s}` : pm === "yarn" ? `yarn ${s}` : pm === "bun" ? `bun run ${s}` : `npm run ${s}`;
  const configs: LaunchCfg[] = [];
  for (const s of ["dev", "start", "serve", "preview"]) {
    if (typeof scripts[s] !== "string") continue;
    const sc = scripts[s];
    const vite = isViteScript(sc);
    const cmd = run(s);
    configs.push({
      name: s,
      command: cmd,
      rawCommand: cmd,
      cwd: folder,
      port: guessPort(sc),
      source: "package.json",
      ...(vite ? { vite: true, viteCwd: folder, vitePm: pm, viteOrigConfig: extractConfigFromScript(sc) } : {}),
    });
  }
  return { configs, error: "" };
}

/** 启动 Vite 时自动接上 C2Refresh/vite-wrapper/vite.config.mjs（经结构化 env 和 cwd，不拼 cd 正则也不泄露敏感 env）。 */
export async function buildLaunchSpawn(
  folder: string,
  cfg: LaunchCfg,
): Promise<{ run: string; cwd: string; env?: Record<string, string> }> {
  const cwd = cfg.cwd || folder;
  const baseCmd = cfg.rawCommand || cfg.command;
  const env: Record<string, string> = { ...(cfg.env || {}) };
  if (!cfg.vite) return { run: baseCmd, cwd, ...(Object.keys(env).length ? { env } : {}) };
  const dataDir = await ensureScripts((rel) => rel.startsWith("vite-wrapper/")).catch(() => "");
  if (!dataDir) return { run: baseCmd, cwd, ...(Object.keys(env).length ? { env } : {}) };
  const wrapDir = `${dataDir}/vite-wrapper`;
  const wrapCfg = `${wrapDir}/vite.config.mjs`;
  env.C2_WRAPPER_DIR = wrapDir;
  env.C2_ORIG_ROOT = cfg.viteCwd || cwd;
  if (cfg.viteOrigConfig) env.C2_ORIG_CONFIG = cfg.viteOrigConfig;
  // PowerShell 会把没加引号的 -- 吃掉，npm 就把 --config 当成自己的参数
  const sep = cfg.vitePm === "npm" ? (IS_WIN ? ' "--" ' : " -- ") : " ";
  return { run: `${baseCmd}${sep}--config ${shq(wrapCfg)}`, cwd, env };
}

// ---------------------------------------------------------------- 一次性 shell 命令（lsof、pgrep）

let procRunAny: boolean | null = null;

/** 跑一条 zsh 命令，收齐输出。先用 proc.run，老补丁（只许 git）退回一次性 PTY。 */
async function shOnce(script: string, timeoutMs = 5000): Promise<{ code: number; out: string }> {
  if (procRunAny !== false) {
    try {
      const r = await native.runProc("/bin/zsh", ["-f", "-c", script], { timeoutMs });
      procRunAny = true;
      if (r.timedOut) throw new Error("查询超时");
      return { code: r.code, out: r.stdout };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (procRunAny || !/白名单/.test(msg)) throw e;
      procRunAny = false;
    }
  }
  return shOncePty(script, timeoutMs);
}

async function shOncePty(script: string, timeoutMs: number): Promise<{ code: number; out: string }> {
  const chunks = new Map<number, Uint8Array[]>();
  const exits = new Map<number, number>();
  let want = -1;
  let done: ((v: { code: number; out: string }) => void) | null = null;
  const finish = () => {
    if (!done || want < 0 || !exits.has(want)) return;
    const parts = chunks.get(want) ?? [];
    const dec = new TextDecoder();
    const out = parts.map((b) => dec.decode(b, { stream: true })).join("") + dec.decode();
    done({ code: exits.get(want)!, out: out.replace(/\r\n/g, "\n") });
    done = null;
  };
  const offData = native.on("pty.data", (ev) => {
    let a = chunks.get(ev.id);
    if (!a) chunks.set(ev.id, (a = []));
    a.push(native.b64ToBytes(ev.b64));
  });
  const offExit = native.on("pty.exit", (ev) => {
    exits.set(ev.id, ev.code);
    finish();
  });
  try {
    const r = await native.call<{ id: number }>("pty.open", {
      argv: ["/bin/zsh", "-f", "-c", script],
      rows: 50,
      cols: 400,
    });
    want = r.id;
    return await new Promise((resolve, reject) => {
      done = resolve;
      finish();
      setTimeout(() => {
        if (!done) return;
        done = null;
        void native.call("pty.kill", { id: r.id, sig: 9 }).catch(() => {});
        reject(new Error("查询超时"));
      }, timeoutMs);
    });
  } finally {
    offData();
    offExit();
  }
}

// ---------------------------------------------------------------- Windows：没有 zsh / lsof / ps，用 PowerShell

/** 跑一段 PowerShell，收齐输出（Urd 壳的 proc.run 不限程序）。 */
async function psOnce(script: string, timeoutMs = 8000): Promise<{ code: number; out: string }> {
  const r = await native.runProc("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    timeoutMs,
  });
  if (r.timedOut) throw new Error("查询超时");
  return { code: r.code, out: r.stdout.replace(/\r\n/g, "\n") };
}

async function portOwnerWin(p: number): Promise<PortOwner | null> {
  const script = [
    `$c = Get-NetTCPConnection -LocalPort ${p} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1`,
    `if (-not $c) { exit 3 }`,
    `$id = $c.OwningProcess`,
    `"PID=$id"`,
    `$w = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue`,
    `"CMD=$($w.CommandLine)"`,
  ].join("; ");
  const r = await psOnce(script);
  if (r.code === 3) return null;
  const get = (k: string) => (r.out.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1] ?? "").trim();
  const pid = Number(get("PID"));
  if (!pid) return null;
  // Windows 拿不到别的进程的当前目录（要读进程内存），留空
  return { port: p, pid, command: get("CMD"), cwd: "" };
}

/** 谁在听这个端口；没人听就是 null。 */
export async function portOwner(port: number): Promise<PortOwner | null> {
  const p = Math.floor(port);
  if (!(p > 0 && p < 65536)) return null;
  if (IS_WIN) return portOwnerWin(p);
  const script = [
    `p=$(/usr/sbin/lsof -nP -t -iTCP:${p} -sTCP:LISTEN 2>/dev/null | head -1)`,
    `[ -z "$p" ] && exit 3`,
    `print -r -- "PID=$p"`,
    `print -r -- "CMD=$(/bin/ps -o command= -p $p 2>/dev/null)"`,
    `print -r -- "CWD=$(/usr/sbin/lsof -a -p $p -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)"`,
  ].join("; ");
  const r = await shOnce(script);
  if (r.code === 3) return null;
  const get = (k: string) => (r.out.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1] ?? "").trim();
  const pid = Number(get("PID"));
  if (!pid) return null;
  return { port: p, pid, command: get("CMD"), cwd: get("CWD") };
}

/** 端口占用的说明，给用户看（ps 不可用时降级显示 PID 和目录）。 */
export function describeOwner(o: PortOwner, folder: string): string {
  const prog =
    (o.command.match(/^"([^"]+)"/)?.[1] || o.command.split(/\s+/)[0] || "").split(/[\\/]/).pop() || "一个进程";
  const where = !o.cwd ? "" : o.cwd === folder ? "，就在这个项目里" : `，目录 ${o.cwd.replace(/^\/Users\/[^/]+/, "~")}`;
  const cmd = o.command.length > 120 ? o.command.slice(0, 120) + "…" : o.command;
  return `端口 ${o.port} 已经被 ${prog}（pid ${o.pid}${where}）占着${cmd ? `：${cmd}` : ""}`;
}

/** 核对 childPid 是否在 ancestorPid 的进程树下（防「仍然启动」时把旧占用进程误认成新服务）。 */
async function isDescendantPid(childPid: number, ancestorPid: number): Promise<boolean> {
  const c = Math.floor(childPid),
    a = Math.floor(ancestorPid);
  if (c <= 1 || a <= 1) return false;
  if (c === a) return true;
  if (IS_WIN) {
    const ps = `$cur=${c}; for ($i=0; $i -lt 16 -and $cur -gt 4; $i++) { $pp = (Get-CimInstance Win32_Process -Filter "ProcessId=$cur" -ErrorAction SilentlyContinue).ParentProcessId; if (-not $pp) { exit 1 }; if ($pp -eq ${a}) { exit 0 }; $cur = $pp }; exit 1`;
    try {
      return (await psOnce(ps, 6000)).code === 0;
    } catch {
      return false;
    }
  }
  const script = `cur=${c}; i=0; while [ "$cur" -gt 1 ] && [ "$i" -lt 16 ]; do pp=$(/bin/ps -o ppid= -p "$cur" 2>/dev/null | tr -d ' '); [ -z "$pp" ] && exit 1; [ "$pp" = "${a}" ] && exit 0; cur="$pp"; i=$((i+1)); done; exit 1`;
  try {
    const r = await shOnce(script, 3000);
    return r.code === 0;
  } catch {
    return false;
  }
}

async function hasChildren(pid: number): Promise<boolean> {
  if (!pid) return false;
  if (IS_WIN) {
    const r = await psOnce(
      `if (Get-CimInstance Win32_Process -Filter "ParentProcessId=${Math.floor(pid)}" -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }`,
      6000,
    );
    return r.code === 0;
  }
  const r = await shOnce(`/usr/bin/pgrep -P ${Math.floor(pid)} >/dev/null`, 4000);
  return r.code === 0;
}

// ---------------------------------------------------------------- 正在跑的服务器

const LS = "c2-refresh-devservers";
const servers = new Map<string, DevServer>();
const tails = new Map<string, string>();
const unsubs = new Map<string, () => void>();
let snap: DevServer[] = [];
const subs = new Set<() => void>();
let seq = 0;

function changed() {
  snap = [...servers.values()].map((s) => ({ ...s }));
  try {
    localStorage.setItem(LS, JSON.stringify(snap.filter((s) => s.state === "starting" || s.state === "running")));
  } catch {
    /* */
  }
  subs.forEach((f) => f());
  schedulePoll();
}
export const devServerSnapshot = () => snap;
export function useDevServers() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => snap,
  );
}

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>]/g;
export const stripAnsi = (s: string) => s.replace(ANSI, "");

/** 从一段日志里挑地址：有预期端口时优先它，否则第一个。 */
export function pickUrl(text: string, port?: number): string {
  const plain = stripAnsi(text);
  const urls = extractLocalUrls(plain);
  if (!urls.length) {
    // 只说了端口没给地址的：「listening on port 3000」「server running at :8080」
    const m = plain.match(
      /\b(?:listening|running|started|serving|ready)\b[^\n]{0,40}?\b(?:port\s*:?\s*|:)(\d{2,5})\b/i,
    );
    return m && portOf(m[1]) ? `http://localhost:${m[1]}/` : "";
  }
  const hit = port
    ? urls.find((u) => {
        try {
          return Number(new URL(u).port) === port;
        } catch {
          return false;
        }
      })
    : undefined;
  return hit || urls[0];
}

function markRunning(s: DevServer, url: string) {
  s.url = url;
  s.state = "running";
  s.error = "";
  try {
    s.port = Number(new URL(url).port) || s.port;
  } catch {
    /* */
  }
  openPreview(s.folder, url, { server: s.id });
  changed();
}

function watch(s: DevServer) {
  unsubs.get(s.id)?.();
  const offOut = onTerminalOutput(s.term, (chunk) => {
    const tail = ((tails.get(s.id) || "") + chunk).slice(-8192);
    tails.set(s.id, tail);
    const cur = servers.get(s.id);
    if (!cur) return;
    if (!cur.url) {
      const url = pickUrl(tail, cur.port);
      if (url) {
        markRunning(cur, url);
        return;
      }
    }
    const plain = stripAnsi(chunk);
    const inUse =
      plain.match(/EADDRINUSE[^\n]*?:(\d{2,5})\b/) || plain.match(/[Pp]ort (\d{2,5}) is (?:already )?in use/);
    if (inUse && cur.state === "starting" && !/trying another/i.test(plain)) {
      const port = Number(inUse[1]);
      cur.error = `端口 ${port} 被占用`;
      void portOwner(port)
        .then((o) => {
          if (o && servers.get(cur.id) === cur) {
            cur.error = describeOwner(o, cur.folder);
            changed();
          }
        })
        .catch(() => {});
      changed();
    }
  });
  const offExit = onTerminalExit(s.term, () => {
    const cur = servers.get(s.id);
    if (cur && (cur.state === "starting" || cur.state === "running")) {
      cur.state = "stopped";
      changed();
    }
  });
  unsubs.set(s.id, () => {
    offOut();
    offExit();
  });
}

let restoreP: Promise<void> | null = null;
async function restore() {
  if (!restoreP)
    restoreP = (async () => {
      await initTerminals();
      let saved: DevServer[] = [];
      try {
        saved = JSON.parse(localStorage.getItem(LS) || "[]");
      } catch {
        /* */
      }
      for (const s of Array.isArray(saved) ? saved : []) {
        if (!s || typeof s.id !== "string" || typeof s.term !== "string") continue;
        if (terminalStatus(s.term) !== "live") continue;
        const srv: DevServer = { ...s, error: "" };
        servers.set(srv.id, srv);
        watch(srv);
      }
      changed();
    })();
  return restoreP;
}
export const initDevServers = restore;

export type StartResult = { ok: string } | { busy: PortOwner; message: string } | { error: string };

/**
 * 启动一个配置。force=false 时先查端口：被占就不启动，返回占用说明（界面让用户选打开它还是仍然启动）。
 * 同一配置已经在跑就直接返回它。
 */
export async function startServer(folder: string, cfg: LaunchCfg, force = false): Promise<StartResult> {
  await restore();
  const running = [...servers.values()].find(
    (s) => s.folder === folder && s.command === cfg.command && (s.state === "starting" || s.state === "running"),
  );
  if (running) return { ok: running.id };
  if (cfg.port && !force) {
    try {
      const o = await portOwner(cfg.port);
      if (o) return { busy: o, message: describeOwner(o, folder) };
    } catch {
      /* 查不了就照常启动，服务器自己会报 */
    }
  }
  try {
    const sp = await buildLaunchSpawn(folder, cfg);
    const term = await newTerminal(folder, { run: sp.run, cwd: sp.cwd, env: sp.env, label: cfg.name, focus: false });
    const s: DevServer = {
      id: `s${Date.now().toString(36)}${++seq}`,
      folder,
      name: cfg.name,
      command: cfg.command,
      term,
      port: cfg.port,
      url: "",
      state: "starting",
      error: "",
      startedAt: Date.now(),
    };
    servers.set(s.id, s);
    watch(s);
    changed();
    return { ok: s.id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** 停止：往终端里发 Ctrl+C。shell 留着，终端标签里还能看日志、再跑一次。 */
export function stopServer(id: string) {
  const s = servers.get(id);
  if (!s) return;
  writeTerminal(s.term, "\x03");
  s.state = "stopped";
  changed();
}

/** 停了的服务器从列表里去掉（终端标签不动）。 */
export function forgetServer(id: string) {
  unsubs.get(id)?.();
  unsubs.delete(id);
  servers.delete(id);
  tails.delete(id);
  changed();
}

export function serverLog(id: string): string {
  return stripAnsi(tails.get(id) || "");
}

// 几秒查一次：shell 下面还有没有进程，没有就算停了。只在有服务器在跑、窗口在前台时查。
let pollTimer = 0;
let polling = false;
function schedulePoll() {
  if (pollTimer || ![...servers.values()].some((s) => s.state === "starting" || s.state === "running")) return;
  pollTimer = window.setTimeout(() => {
    pollTimer = 0;
    void poll();
  }, 5000);
}
async function poll() {
  if (polling) return;
  polling = true;
  let dirty = false;
  try {
    if (document.visibilityState === "visible") {
      for (const s of servers.values()) {
        if (s.state !== "starting" && s.state !== "running") continue;
        const st = terminalStatus(s.term);
        if (st !== "live") {
          s.state = "stopped";
          dirty = true;
          continue;
        }
        // 刚启动的头 15 秒 shell 可能还在读配置、还没把命令跑起来，不算停
        const pid = terminalDebug(s.term)?.pid ?? 0;
        // 日志里没认出地址、但配置写了端口：只有确认监听进程属于这个终端的进程树才算起来了
        if (s.state === "starting" && s.port && !s.error && pid > 0) {
          try {
            const o = await portOwner(s.port);
            if (o && (await isDescendantPid(o.pid, pid))) {
              markRunning(s, `http://localhost:${s.port}/`);
              continue;
            }
          } catch {
            /* */
          }
        }
        if (s.state === "starting" && Date.now() - s.startedAt < 15000) continue;
        try {
          if (!(await hasChildren(pid))) {
            s.state = s.state === "starting" && !s.url ? "failed" : "stopped";
            if (s.state === "failed" && !s.error) s.error = "命令已经结束，没有认出地址，看看终端里的日志";
            dirty = true;
          }
        } catch {
          /* 这次查不了，下次再查 */
        }
      }
    }
  } finally {
    polling = false;
  }
  if (dirty) changed();
  else schedulePoll();
}
