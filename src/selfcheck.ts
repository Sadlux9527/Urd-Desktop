// 阶段 4.4：改后自检。
// - 每个项目一个开关（存在 localStorage），默认关闭。
// - 按「账号 + 项目 + 会话」维护基线和静默计时器，同一项目串行跑：
//   * 打开历史会话或切会话时只建立基线，绝不误触发；
//   * 无关的 UI 状态更新不会重置 2 秒静默计时器，只有真正的新文件改动才会重置并合并；
//   * 并发运行锁在 loadChecks() 之前即刻占用；PTY 输出按目标 id 滚动截断，超时杀进程组；
//   * 报告按启动时锁定的目标会话投递（localNoteFor），中途切会话绝不串时间线。
import { useSyncExternalStore } from "react";
import * as native from "./native";
import { transport } from "./bridge";
import { isChangeRecord } from "./activity";
import { detectPackageManager, readMaybe, shq, stripAnsi, stripJsonc } from "./devserver";
import { IS_WIN, joinPath } from "./paths";
import { folderOf, useC2 } from "./store";
import { latestTurnOf } from "./turn-files";

export interface CheckDef {
  name: string;
  command: string;
  cwd?: string;
  source: "launch.json" | "package.json";
  engine: "unknown" | "chromium" | "webkit";
}

export interface CheckStepResult {
  name: string;
  command: string;
  ok: boolean;
  code: number;
  ms: number;
  output: string;
  engine: CheckDef["engine"];
}

interface CheckTarget {
  account: string;
  session: string | null;
  turnKey: string | null;
  turnAt?: number;
}

export interface SelfCheckReport extends CheckTarget {
  id: string;
  folder: string;
  at: number;
  ok: boolean;
  ms: number;
  engineNote: string;
  steps: CheckStepResult[];
}

export interface SelfCheckState {
  enabled: Record<string, boolean>;
  running: Record<string, boolean>;
  active: Record<string, CheckTarget>;
  reports: Record<string, SelfCheckReport>;
}

// 无会话时按目录区分；元组编码避免目录名里的分隔符与会话号冲突。
const sessionKey = (r: { account: string; session: string | null; folder?: string }) =>
  JSON.stringify([r.account, r.session, r.session === null ? r.folder : null]);
const reportKey = (r: CheckTarget & { folder?: string }) => `${sessionKey(r)}::${r.turnKey ?? "manual"}`;

const isFallbackKey = (key: string | null) => key?.startsWith("t:") || key?.startsWith("e:");

export function reportForTurn(
  state: SelfCheckState,
  q: CheckTarget & { folder?: string; prevAt?: number; nextAt?: number },
) {
  const exact = state.reports[reportKey(q)];
  if (exact) return exact;
  if (q.session === null || q.turnAt == null) return null;

  // 重放、翻页可能补齐事件编号或 mark。只认严格更靠近本轮的报告。
  let latest: SelfCheckReport | null = null;
  for (const r of Object.values(state.reports)) {
    if (r.account !== q.account || r.session !== q.session || r.turnAt == null) continue;
    if (!isFallbackKey(q.turnKey) && !isFallbackKey(r.turnKey)) continue;
    const distance = Math.abs(r.turnAt - q.turnAt);
    if (distance > 30) continue;
    if (q.prevAt != null && Math.abs(r.turnAt - q.prevAt) <= distance) continue;
    if (q.nextAt != null && Math.abs(r.turnAt - q.nextAt) <= distance) continue;
    if (!latest || r.at >= latest.at) latest = r;
  }
  return latest;
}

export function latestReportsForInbox(reports: SelfCheckState["reports"]) {
  const latest = new Map<string, SelfCheckReport>();
  for (const report of Object.values(reports)) {
    const key = sessionKey(report);
    if ((latest.get(key)?.at ?? -Infinity) <= report.at) latest.set(key, report);
  }
  return [...latest.values()].sort((a, b) => b.at - a.at);
}

export function latestReportForSession(state: SelfCheckState, account: string, session: string | null, folder: string) {
  let latest: SelfCheckReport | null = null;
  for (const r of Object.values(state.reports)) {
    if (r.account === account && r.session === session && r.folder === folder && (!latest || r.at >= latest.at))
      latest = r;
  }
  return latest;
}

function saveReport(report: SelfCheckReport) {
  const key = reportKey(report);
  // 重跑的报告也排到末尾，同一毫秒内按完成顺序决胜。
  delete st.reports[key];
  st.reports[key] = report;
  const keys = Object.keys(st.reports);
  if (keys.length > 60) {
    const oldest = keys.reduce((a, b) => (st.reports[a].at <= st.reports[b].at ? a : b));
    delete st.reports[oldest];
  }
}

const LS_ENABLED = "c2-refresh-selfcheck-enabled";
export const SILENCE_MS = 2000;
const STEP_TIMEOUT_MS = 120_000;
const MAX_STEP_OUT = 12 * 1024;
const MAX_RAW_BUF = 32 * 1024;

function loadEnabled(): Record<string, boolean> {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_ENABLED) || "{}");
    return raw && typeof raw === "object" ? (raw as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

let st: SelfCheckState = { enabled: loadEnabled(), running: {}, active: {}, reports: {} };
const subs = new Set<() => void>();
function emit(save = false) {
  st = { enabled: { ...st.enabled }, running: { ...st.running }, active: { ...st.active }, reports: { ...st.reports } };
  if (save) {
    try {
      localStorage.setItem(LS_ENABLED, JSON.stringify(st.enabled));
    } catch {
      /* */
    }
  }
  subs.forEach((f) => f());
}

export const selfCheckSnapshot = () => st;
export function clearSelfCheckReportForTest(folder?: string) {
  for (const [key, r] of Object.entries(st.reports)) {
    if (folder === undefined || r.folder === folder) delete st.reports[key];
  }
  emit();
}
export function subscribeSelfCheck(fn: () => void) {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}
export function useSelfCheck() {
  return useSyncExternalStore(subscribeSelfCheck, selfCheckSnapshot);
}
export function isSelfCheckEnabled(folder: string): boolean {
  return !!folder && !!st.enabled[folder];
}
export function setSelfCheckEnabled(folder: string, on: boolean) {
  if (!folder) return;
  st.enabled[folder] = on;
  emit(true);
}

// ---- 检查命令发现（.claude/launch.json → package.json，向上找 monorepo 锁文件） ----

function detectEngine(cmd: string, explicit?: unknown): CheckDef["engine"] {
  if (explicit === "chromium" || explicit === "webkit") return explicit;
  if (explicit === "command" || explicit === "unknown") return "unknown";
  const s = cmd.toLowerCase();
  if (/--browser[= ]webkit|--project[= ]webkit/.test(s)) return "webkit";
  if (/--browser[= ]chromium|--project[= ]chromium|--browser[= ]chrome/.test(s)) return "chromium";
  return "unknown";
}

export function describeEngine(steps: { engine: CheckDef["engine"] }[]): string {
  const set = new Set(steps.map((s) => s.engine));
  if (set.has("chromium") && set.has("webkit"))
    return "引擎：Chromium + WebKit（Chromium 与 C2 预览的 WebKit 渲染可能有差异）";
  if (set.has("chromium")) return "引擎：Chromium（和 C2 预览里看到的 WebKit 渲染可能不一样）";
  if (set.has("webkit")) return "引擎：WebKit（与 C2 预览一致）";
  return "引擎：未报告（项目命令检查）";
}

export async function loadChecks(folder: string): Promise<CheckDef[]> {
  if (!folder) return [];
  const raw = await readMaybe(joinPath(folder, ".claude/launch.json"));
  if (raw != null) {
    try {
      const j = JSON.parse(stripJsonc(raw));
      const out: CheckDef[] = [];
      const arr: unknown[] = Array.isArray(j?.checks) ? j.checks : [];
      for (let i = 0; i < arr.length; i++) {
        const it = arr[i];
        if (typeof it === "string" && it.trim()) {
          out.push({
            name: `检查 ${i + 1}`,
            command: it.trim(),
            cwd: folder,
            source: "launch.json",
            engine: detectEngine(it),
          });
        } else if (it && typeof it === "object") {
          const c = it as Record<string, unknown>;
          let cmd = typeof c.command === "string" ? c.command.trim() : "";
          if (!cmd && typeof c.runtimeExecutable === "string" && c.runtimeExecutable.trim()) {
            const args = Array.isArray(c.runtimeArgs) ? c.runtimeArgs.map(String) : [];
            cmd = [c.runtimeExecutable.trim(), ...args].map(shq).join(" ");
          }
          if (!cmd) continue;
          const cwd =
            typeof c.cwd === "string" && c.cwd.trim() && c.cwd.trim() !== "." ? joinPath(folder, c.cwd.trim()) : folder;
          out.push({
            name: typeof c.name === "string" && c.name.trim() ? c.name.trim().slice(0, 40) : `检查 ${out.length + 1}`,
            command: cmd,
            cwd,
            source: "launch.json",
            engine: detectEngine(cmd, c.engine),
          });
        }
      }
      if (!out.length && Array.isArray(j?.configurations)) {
        for (const c of j.configurations as Record<string, unknown>[]) {
          if (!c || (c.kind !== "check" && c.type !== "check")) continue;
          if (typeof c.runtimeExecutable !== "string" || !c.runtimeExecutable.trim()) continue;
          const args = Array.isArray(c.runtimeArgs) ? c.runtimeArgs.map(String) : [];
          const cmd = [c.runtimeExecutable.trim(), ...args].map(shq).join(" ");
          const cwd =
            typeof c.cwd === "string" && c.cwd.trim() && c.cwd.trim() !== "." ? joinPath(folder, c.cwd.trim()) : folder;
          out.push({
            name: String(c.name || c.runtimeExecutable).slice(0, 40),
            command: cmd,
            cwd,
            source: "launch.json",
            engine: detectEngine(cmd, c.engine),
          });
        }
      }
      if (out.length) return out;
    } catch {
      /* launch.json 语法错时退回 package.json */
    }
  }

  const pkgRaw = await readMaybe(joinPath(folder, "package.json"));
  if (pkgRaw == null) return [];
  let scripts: Record<string, string> = {};
  try {
    scripts = JSON.parse(pkgRaw)?.scripts || {};
  } catch {
    return [];
  }
  const pm = await detectPackageManager(folder);
  const run = (s: string) =>
    pm === "pnpm" ? `pnpm ${s}` : pm === "yarn" ? `yarn ${s}` : pm === "bun" ? `bun run ${s}` : `npm run ${s}`;
  const out: CheckDef[] = [];
  for (const s of ["typecheck", "lint", "test"]) {
    const sc = scripts[s];
    if (typeof sc !== "string" || !sc.trim()) continue;
    if (s === "test" && /no test specified/i.test(sc)) continue;
    out.push({ name: s, command: run(s), cwd: folder, source: "package.json", engine: detectEngine(sc) });
  }
  return out;
}

// ---- 单步执行（优先原生 PTY，只缓存目标 PTY 且实时滚动截断；超时杀进程组） ----

interface RollingBuf {
  dec: TextDecoder;
  text: string;
}

function appendRolling(map: Map<number, RollingBuf>, id: number, b64: string) {
  let b = map.get(id);
  if (!b) map.set(id, (b = { dec: new TextDecoder(), text: "" }));
  b.text += b.dec.decode(native.b64ToBytes(b64), { stream: true });
  if (b.text.length > MAX_RAW_BUF) b.text = b.text.slice(-MAX_RAW_BUF);
}

async function runCmdPty(
  command: string,
  cwd: string,
  timeoutMs = STEP_TIMEOUT_MS,
): Promise<{ code: number; output: string }> {
  const bufs = new Map<number, RollingBuf>();
  const exits = new Map<number, number>();
  let want = -1;
  let done: ((v: { code: number; output: string }) => void) | null = null;
  let timer = 0;

  const readOut = (id: number) => {
    const b = bufs.get(id);
    const raw = b ? b.text + b.dec.decode() : "";
    const cleaned = stripAnsi(raw.replace(/\r\n/g, "\n")).trim();
    return cleaned.length > MAX_STEP_OUT ? cleaned.slice(-MAX_STEP_OUT) : cleaned;
  };
  const finish = () => {
    if (!done || want < 0 || !exits.has(want)) return;
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    done({ code: exits.get(want)!, output: readOut(want) });
    done = null;
  };
  const offData = native.on("pty.data", (ev) => {
    if (want >= 0 && ev.id !== want) return;
    appendRolling(bufs, ev.id, ev.b64);
  });
  const offExit = native.on("pty.exit", (ev) => {
    if (want >= 0 && ev.id !== want) return;
    exits.set(ev.id, ev.code);
    finish();
  });
  try {
    const r = await native.call<{ id: number }>("pty.open", {
      // Windows：整条命令放进环境变量让 cmd 自己展开，引号就不会被多转义一层；用 cmd 是因为 npm / pnpm 都是 .cmd
      ...(IS_WIN
        ? { argv: ["cmd.exe", "/d", "/c", "%C2_CHECK_CMD%"], env: { C2_CHECK_CMD: command } }
        : { argv: ["/bin/zsh", "-f", "-l", "-c", command] }),
      cwd,
      rows: 40,
      cols: 160,
    });
    want = r.id;
    // 清掉 pty.open 期间可能收到的其它 PTY 缓存
    for (const k of [...bufs.keys()]) if (k !== want) bufs.delete(k);
    return await new Promise((resolve) => {
      done = resolve;
      finish();
      if (!done) return;
      timer = window.setTimeout(() => {
        if (!done) return;
        done = null;
        // c2native.m 的 pty.kill 会向整个进程组 -pid 发 SIGKILL
        void native.call("pty.kill", { id: r.id, sig: 9 }).catch(() => {});
        const out = readOut(r.id);
        resolve({ code: 124, output: (out ? `${out}\n[检查超时]` : "[检查超时]").slice(-MAX_STEP_OUT) });
      }, timeoutMs);
    });
  } finally {
    if (timer) clearTimeout(timer);
    offData();
    offExit();
  }
}

async function execStep(def: CheckDef, folder: string): Promise<CheckStepResult> {
  const cwd = def.cwd || folder;
  const t0 = performance.now();
  let code = -1;
  let output = "";
  try {
    if (await native.has("pty.open")) {
      const r = await runCmdPty(def.command, cwd);
      code = r.code;
      output = r.output;
    } else {
      const r = await transport.invoke<{ code: number | null; out: string }>(
        "run_shell",
        { root: cwd, command: def.command },
        STEP_TIMEOUT_MS,
      );
      code = r?.code ?? -1;
      output = stripAnsi(String(r?.out || ""))
        .trim()
        .slice(-MAX_STEP_OUT);
    }
  } catch (e) {
    code = -1;
    output = `启动检查失败：${e instanceof Error ? e.message : String(e)}`;
  }
  return {
    name: def.name,
    command: def.command,
    ok: code === 0,
    code,
    ms: Math.round(performance.now() - t0),
    output,
    engine: def.engine,
  };
}

export function formatReportForChat(r: SelfCheckReport): string {
  const head = r.ok
    ? `改后自检通过（${r.steps.length} 项，${r.ms} ms）· ${r.engineNote}`
    : `改后自检失败（${r.steps.filter((s) => !s.ok).length}/${r.steps.length} 项未通过，${r.ms} ms）· ${r.engineNote}`;
  const lines = [head];
  for (const s of r.steps) {
    lines.push(`${s.ok ? "✓" : "✗"} ${s.name}（\`${s.command}\`，退出码 ${s.code}，${s.ms} ms）`);
    if (!s.ok && s.output) {
      const tail = s.output.length > 1500 ? "…\n" + s.output.slice(-1500) : s.output;
      lines.push("```text\n" + tail + "\n```");
    }
  }
  return lines.join("\n");
}

export function formatFailurePrompt(r: SelfCheckReport): string {
  const failed = r.steps.filter((s) => !s.ok);
  const body = failed
    .map((s) => `步骤「${s.name}」（${s.command}，退出码 ${s.code}）：\n\`\`\`\n${s.output.slice(-2000)}\n\`\`\``)
    .join("\n\n");
  return `改后自检失败（${r.engineNote}），请根据下面输出定位并修复：\n\n${body}`;
}

let seq = 0;
type RunOptions = { postToChat?: boolean; defs?: CheckDef[]; onMissing?: () => void };
const rerunQueued = new Map<string, Array<CheckTarget & RunOptions>>();

function isSessionDeleted(account: string, session: string | null): boolean {
  if (!session) return false;
  const s = useC2.getState();
  if (s.prefs.active !== account || s.current === session || s.splitSession === session) return false;
  return !s.sessions.some((c) => c.id === session);
}

function targetOf(opts: Partial<CheckTarget>): CheckTarget {
  const s = useC2.getState();
  const account = opts.account ?? s.prefs.active;
  const session = opts.session === undefined ? s.current : opts.session;
  const turn =
    opts.turnKey !== undefined
      ? { turnKey: opts.turnKey, turnAt: opts.turnAt }
      : session && session === s.current && account === s.prefs.active
        ? latestTurnOf(s.items)
        : null;
  return { account, session, ...(turn ?? { turnKey: null }) };
}

/** 立即跑一次项目的自检，锁在 loadChecks 之前同步占用；报告按 targetSession 投递绝不串会话。 */
export async function runSelfCheck(
  folder: string,
  opts: Partial<CheckTarget> & RunOptions = {},
): Promise<SelfCheckReport | null> {
  if (!folder) return null;
  const target = targetOf(opts);
  const { account, session: targetSession } = target;
  const postToChat = opts.postToChat !== false;

  if (st.running[folder]) {
    let q = rerunQueued.get(folder);
    if (!q) rerunQueued.set(folder, (q = []));
    const queued = q.find((x) => x.account === account && x.session === targetSession && x.turnKey === target.turnKey);
    if (queued) queued.postToChat ||= postToChat;
    else q.push({ ...target, postToChat, defs: opts.defs });
    return null;
  }
  // 同步占锁（在任何 await 之前），防止并发调用同时穿过检查
  st.running[folder] = true;
  st.active[folder] = target;
  emit();

  let report: SelfCheckReport | null = null;
  try {
    const defs = opts.defs ?? (await loadChecks(folder));
    if (!defs.length) opts.onMissing?.();
    else {
      const t0 = performance.now();
      const steps: CheckStepResult[] = [];
      for (const def of defs) {
        steps.push(await execStep(def, folder));
      }
      if (isSessionDeleted(account, targetSession)) return null;
      report = {
        ...target,
        id: `sc${Date.now().toString(36)}${++seq}`,
        folder,
        at: Date.now(),
        ok: steps.every((s) => s.ok),
        ms: Math.round(performance.now() - t0),
        engineNote: describeEngine(steps),
        steps,
      };
      saveReport(report);
    }
  } finally {
    st.running[folder] = false;
    delete st.active[folder];
    emit();
    if (rerunQueued.has(folder))
      queueMicrotask(() => {
        const q = rerunQueued.get(folder);
        let next = q?.shift();
        while (next && isSessionDeleted(next.account, next.session)) next = q?.shift();
        if (q && !q.length) rerunQueued.delete(folder);
        if (next) void runSelfCheck(folder, next);
      });
  }

  if (report && postToChat && account === useC2.getState().prefs.active && !isSessionDeleted(account, targetSession)) {
    useC2.getState().localNoteFor(targetSession, formatReportForChat(report), report.ok ? undefined : "err");
  }
  return report;
}

// ---- 自动触发器：按「项目 + 会话」独立维护基线与计时器 ----

interface WatchEntry {
  baselineMs: number;
  running: boolean;
  armed: boolean;
  scheduledForMs: number;
  timer: number;
}

let watcherUnsub: (() => void) | null = null;
const entries = new Map<string, WatchEntry>();

const watchKey = (account: string, folder: string, session: string | null) =>
  JSON.stringify([account, folder, session]);

function latestChangeMs(folder: string, session: string | null): number {
  const acts = useC2.getState().activities;
  let max = 0;
  for (const a of acts) {
    if (!isChangeRecord(a) || a.ok === false || a.undone) continue;
    if (a.root && a.root !== folder) continue;
    if (session && a.conv && a.conv !== session) continue;
    if (a.at > max) max = a.at;
  }
  return max;
}

function clearEntryTimer(e: WatchEntry) {
  if (e.timer) {
    clearTimeout(e.timer);
    e.timer = 0;
  }
  e.scheduledForMs = 0;
}

function scheduleEntry(folder: string, target: CheckTarget, e: WatchEntry, latest: number, silenceMs: number) {
  const { account, session } = target;
  // 关键：若已经在计时，只有出现比已排期更新的改动才重置计时器；无关刷新或撤销导致时间戳回退都不重置
  if (e.timer && latest <= e.scheduledForMs) return;
  clearEntryTimer(e);
  e.scheduledForMs = latest;
  e.timer = window.setTimeout(() => {
    e.timer = 0;
    const targetMs = e.scheduledForMs;
    e.scheduledForMs = 0;
    if (!isSelfCheckEnabled(folder)) return;
    const s = useC2.getState();
    if (s.prefs.active !== account) return;
    if (isSessionDeleted(account, session)) {
      entries.delete(watchKey(account, folder, session));
      return;
    }
    const curRun = !!(session && s.sessions.find((c) => c.id === session)?.running);
    if (curRun) return;
    const nowLatest = latestChangeMs(folder, session);
    if (nowLatest <= e.baselineMs) return;
    if (nowLatest > targetMs) {
      scheduleEntry(folder, target, e, nowLatest, silenceMs);
      return;
    }
    e.baselineMs = nowLatest;
    e.armed = false;
    void runSelfCheck(folder, target);
  }, silenceMs);
}

/** 挂到全局 store 上，按规则自动触发改后自检（幂等）。 */
export function startSelfCheckWatcher(silenceMs = SILENCE_MS): () => void {
  if (watcherUnsub) return watcherUnsub;

  const ensureEntry = (k: string, folder: string, session: string | null, isRunning: boolean): WatchEntry => {
    let e = entries.get(k);
    if (!e) {
      // 首次看到某个「项目 + 会话」（如打开历史会话或刚切过来）：只建基线，绝不因历史活动误触发
      e = {
        baselineMs: latestChangeMs(folder, session),
        running: isRunning,
        armed: false,
        scheduledForMs: 0,
        timer: 0,
      };
      entries.set(k, e);
    }
    return e;
  };

  // 初始化当前会话基线
  const init = useC2.getState();
  const initFolder = folderOf(init);
  if (initFolder) {
    const curRun = !!(init.current && init.sessions.find((c) => c.id === init.current)?.running);
    ensureEntry(watchKey(init.prefs.active, initFolder, init.current), initFolder, init.current, curRun);
  }

  watcherUnsub = useC2.subscribe((s, prev) => {
    if (s.prefs.active !== prev.prefs.active) {
      for (const entry of entries.values()) clearEntryTimer(entry);
      entries.clear();
    } else if (s.activities === prev.activities && s.current === prev.current && s.sessions === prev.sessions) return;
    const folder = folderOf(s);
    if (!folder) return;
    const session = s.current;
    const isRunning = !!(session && s.sessions.find((c) => c.id === session)?.running);
    const k = watchKey(s.prefs.active, folder, session);
    const isFirstSeen = !entries.has(k);
    const e = ensureEntry(k, folder, session, isRunning);
    if (isFirstSeen) return;

    const prevRunning = e.running;
    e.running = isRunning;
    const latest = latestChangeMs(folder, session);

    if (!isSelfCheckEnabled(folder)) {
      clearEntryTimer(e);
      // 开关关闭期间发生的改动推进基线，避免之后一开开关就误跑旧改动
      if (latest > e.baselineMs) e.baselineMs = latest;
      e.armed = false;
      return;
    }

    if (isRunning) {
      clearEntryTimer(e);
      if (latest > e.baselineMs) e.armed = true;
      return;
    }

    if (latest <= e.baselineMs) {
      clearEntryTimer(e);
      e.armed = false;
      return;
    }

    // 回答刚结束，或已处于 armed / 计时状态又出现比上次更新的文件改动
    if (prevRunning || e.armed || (e.timer && latest > e.scheduledForMs)) {
      e.armed = true;
      scheduleEntry(folder, targetOf({ session }), e, latest, silenceMs);
    }
  });
  return watcherUnsub;
}

export function stopSelfCheckWatcher() {
  watcherUnsub?.();
  watcherUnsub = null;
  for (const e of entries.values()) clearEntryTimer(e);
  entries.clear();
  rerunQueued.clear();
}
