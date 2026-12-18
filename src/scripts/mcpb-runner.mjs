#!/usr/bin/env node
// C2 MCPB（.mcpb）本机扩展零依赖启动器、安全解包校验器与 MCP stdio 探测/试调器。
// 由 src/scripts/index.ts 写到 <数据目录>/mcpb-runner/runner.mjs。
//
// 子命令：
//   run <extId>                             以 stdio 方式运行已安装扩展（供 C2 拉起；凭据从 0600 secrets.json 读取，不出现在 argv）
//   unpack <mcpbPath> <stagingDir>          解包 .mcpb 并校验 manifest 与 Node 运行时
//   probe <versionDir> <cfgJsonPath>        启动指定版本做 MCP initialize + tools/list 探测并立即清理子进程
//   call <versionDir> <cfgJsonPath> <tool> <argsJsonPath>
//                                           启动指定版本试调单个工具（tools/call）并立即清理子进程
//   commit <stagingDir> <destVersionDir>    将已校验的解包目录移入 versions/<version>（不覆盖现有旧版本）

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import readline from "node:readline";

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT_ROOT = path.join(DATA_DIR, "extensions");
const SUPPORTED_TYPES = {
  node: { supported: true, note: "支持（自带依赖的 Node stdio 服务）" },
  python: { supported: false, note: "首版暂不支持 Python / uv 扩展（需单独管理虚拟环境）" },
  binary: { supported: false, note: "首版暂不支持原生二进制扩展" },
  remote: { supported: false, note: "首版暂不支持远程连接器（请用「从其他应用导入」配置 URL）" },
};

// ---- Semver Range 校验（支持 >=, >, <=, <, =, ^, ~, x, 空格与, || 或） ----
function parseVer(s) {
  const m = String(s || "")
    .trim()
    .replace(/^v/i, "")
    .match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}
function cmpVer(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}
function matchToken(cur, tok) {
  const t = tok.trim();
  if (!t || t === "*" || t === "x" || t === "X") return true;
  let m;
  if ((m = t.match(/^(>=|<=|>|<|=)(.+)$/))) {
    const target = parseVer(m[2]);
    if (!target) return true;
    const c = cmpVer(cur, target);
    if (m[1] === ">=") return c >= 0;
    if (m[1] === "<=") return c <= 0;
    if (m[1] === ">") return c > 0;
    if (m[1] === "<") return c < 0;
    return c === 0;
  }
  if ((m = t.match(/^\^(.+)$/))) {
    const base = parseVer(m[1]);
    if (!base) return true;
    if (cmpVer(cur, base) < 0) return false;
    const upper = base[0] > 0 ? [base[0] + 1, 0, 0] : base[1] > 0 ? [0, base[1] + 1, 0] : [0, 0, base[2] + 1];
    return cmpVer(cur, upper) < 0;
  }
  if ((m = t.match(/^~(.+)$/))) {
    const base = parseVer(m[1]);
    if (!base) return true;
    if (cmpVer(cur, base) < 0) return false;
    return cmpVer(cur, [base[0], base[1] + 1, 0]) < 0;
  }
  const xm = t.replace(/^v/i, "").match(/^(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?$/);
  if (xm) {
    const maj = Number(xm[1]);
    if (cur[0] !== maj) return false;
    if (xm[2] !== undefined && !/^[xX*]$/.test(xm[2]) && cur[1] !== Number(xm[2])) return false;
    if (xm[3] !== undefined && !/^[xX*]$/.test(xm[3]) && cur[2] !== Number(xm[3])) return false;
    return true;
  }
  return true;
}
function satisfiesRange(curStr, rangeStr) {
  if (!rangeStr || !String(rangeStr).trim()) return true;
  const cur = parseVer(curStr);
  if (!cur) return false;
  const orParts = String(rangeStr)
    .split("||")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!orParts.length) return true;
  return orParts.some((part) => {
    const andTokens = part.split(/\s+/).filter(Boolean);
    return andTokens.every((tok) => matchToken(cur, tok));
  });
}

// ---- Manifest 规范化与校验 ----
function normalizeAuthor(a) {
  if (!a) return "";
  if (typeof a === "string") return a;
  if (typeof a === "object") return [a.name, a.email ? `<${a.email}>` : "", a.url].filter(Boolean).join(" ");
  return String(a);
}

function validateManifest(dir) {
  const mPath = path.join(dir, "manifest.json");
  if (!fs.existsSync(mPath)) {
    return { ok: false, error: "扩展包根目录缺少 manifest.json" };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(mPath, "utf8"));
  } catch (e) {
    return { ok: false, error: `manifest.json 解析失败：${e.message}` };
  }
  if (!raw || typeof raw !== "object") return { ok: false, error: "manifest.json 格式无效" };
  const name = String(raw.name || "").trim();
  const version = String(raw.version || "").trim();
  if (!name) return { ok: false, error: "manifest.json 缺少 name 字段" };
  if (!version) return { ok: false, error: "manifest.json 缺少 version 字段" };
  if (!/^[a-zA-Z0-9._-]+$/.test(version) || version === "." || version === "..") {
    return { ok: false, error: `版本号不合法：${version}` };
  }

  const server = raw.server && typeof raw.server === "object" ? raw.server : null;
  const serverType = String(server?.type || "").toLowerCase() || "unknown";
  const typeInfo = SUPPORTED_TYPES[serverType] || { supported: false, note: `不支持的服务器类型：${serverType}` };

  const compat = raw.compatibility && typeof raw.compatibility === "object" ? raw.compatibility : {};
  const nodeReq = String(compat?.runtimes?.node || "").trim();
  const curNode = process.versions.node;
  const nodeOk = satisfiesRange(curNode, nodeReq);
  const platforms = Array.isArray(compat.platforms) ? compat.platforms.map((p) => String(p).toLowerCase()) : [];
  const platformOk =
    !platforms.length ||
    platforms.includes(process.platform) ||
    (process.platform === "darwin" && platforms.includes("macos"));

  const entryRel = String(server?.entry_point || "").trim();
  let entryExists = false;
  let entryError = "";
  const dirReal = fs.realpathSync(dir);
  if (serverType === "node") {
    if (!entryRel) {
      entryError = "manifest.json 缺少 server.entry_point";
    } else if (path.isAbsolute(entryRel) || entryRel.split(/[\\/]/).includes("..")) {
      entryError = `入口路径非法：${entryRel}`;
    } else {
      const full = path.resolve(dirReal, entryRel);
      if (!fs.existsSync(full)) {
        entryError = `入口文件不存在：${entryRel}`;
      } else {
        const real = fs.realpathSync(full);
        if (real !== dirReal && !real.startsWith(dirReal + path.sep)) {
          entryError = `入口文件跳出扩展目录：${entryRel}`;
        } else if (!fs.statSync(real).isFile()) {
          entryError = `入口路径不是普通文件：${entryRel}`;
        } else {
          entryExists = true;
        }
      }
    }
  }

  const userConfig = {};
  if (raw.user_config && typeof raw.user_config === "object") {
    for (const [k, v] of Object.entries(raw.user_config)) {
      if (!v || typeof v !== "object") continue;
      userConfig[k] = {
        type: String(v.type || "string"),
        title: String(v.title || k),
        description: String(v.description || ""),
        required: !!v.required,
        sensitive: !!v.sensitive,
        default: v.default !== undefined ? v.default : undefined,
      };
    }
  }

  const issues = [];
  if (!typeInfo.supported) issues.push(typeInfo.note);
  if (!platformOk) issues.push(`当前系统为 ${process.platform}，扩展仅支持：${platforms.join(", ")}`);
  if (nodeReq && !nodeOk) issues.push(`Node 运行时版本不符：扩展要求 ${nodeReq}，当前本机为 v${curNode}`);
  if (serverType === "node" && entryError) issues.push(entryError);

  // 敏感配置项展开到命令行参数是 MCPB 规范允许的写法；本机只有你自己，`ps` 能看到也只是你。只提示，不拦。
  const notes = [];
  const rawArgs = Array.isArray(server?.mcp_config?.args) ? server.mcp_config.args : [];
  const sensitiveInArgs = [];
  for (const arg of rawArgs) {
    for (const m of String(arg).matchAll(/\$\{user_config\.([^}]+)\}/g)) {
      const k = m[1];
      if (userConfig[k]?.sensitive && !sensitiveInArgs.includes(k)) sensitiveInArgs.push(k);
    }
  }
  if (sensitiveInArgs.length) {
    notes.push(`敏感配置项（${sensitiveInArgs.join("、")}）会作为命令行参数传给扩展进程，本机进程列表里看得到`);
  }

  return {
    ok: issues.length === 0,
    issues,
    notes,
    manifest: {
      manifestVersion: String(raw.manifest_version || raw.dxt_version || "0.1"),
      name,
      displayName: String(raw.display_name || name),
      version,
      description: String(raw.description || ""),
      author: normalizeAuthor(raw.author),
      serverType,
      entryPoint: entryRel,
      entryExists,
      mcpConfig: server?.mcp_config && typeof server.mcp_config === "object" ? server.mcp_config : null,
      nodeRequirement: nodeReq || null,
      currentNode: curNode,
      nodeOk,
      platformOk,
      userConfig,
      compatibilityTable: SUPPORTED_TYPES,
    },
  };
}

// ---- 变量模板替换：${__dirname} 与 ${user_config.xxx} ----
function resolveString(tpl, versionDir, values, userConfig) {
  return String(tpl).replace(/\$\{([^}]+)\}/g, (match, expr) => {
    if (expr === "__dirname") return versionDir;
    if (expr.startsWith("user_config.")) {
      const key = expr.slice("user_config.".length);
      if (values[key] !== undefined && values[key] !== null && values[key] !== "") return String(values[key]);
      const def = userConfig?.[key]?.default;
      if (def !== undefined && def !== null) return String(def);
      return "";
    }
    return match;
  });
}

function buildSpawnSpec(versionDir, values) {
  const check = validateManifest(versionDir);
  if (!check.ok) throw new Error(check.issues.join("；") || check.error || "扩展校验失败");
  const m = check.manifest;
  const userConfig = m.userConfig || {};
  for (const [k, def] of Object.entries(userConfig)) {
    const val = values[k] ?? def.default;
    if (def.required && (val === undefined || val === null || String(val).trim() === "")) {
      throw new Error(`缺少必填配置项：${def.title} (${k})`);
    }
  }
  const versionReal = fs.realpathSync(versionDir);
  const mc = m.mcpConfig || {};
  const rawCmd = String(mc.command || "node").trim();
  const baseCmd = path
    .basename(rawCmd)
    .toLowerCase()
    .replace(/\.exe$/, "");
  if (baseCmd !== "node") {
    throw new Error(`首版仅支持 node 启动命令，当前为：${rawCmd}`);
  }
  const rawArgs = Array.isArray(mc.args) && mc.args.length ? mc.args : [path.join(versionReal, m.entryPoint)];
  const args = rawArgs.map((a) => resolveString(a, versionReal, values, userConfig));
  const env = { ...process.env };
  // 去掉任何 DYLD_* / C2_ 内部变量
  for (const k of Object.keys(env)) {
    if (k.startsWith("DYLD_") || k.startsWith("C2_")) delete env[k];
  }
  if (mc.env && typeof mc.env === "object") {
    for (const [k, v] of Object.entries(mc.env)) {
      if (typeof k === "string" && !k.startsWith("DYLD_")) {
        env[k] = resolveString(v, versionReal, values, userConfig);
      }
    }
  }
  return { command: process.execPath, args, cwd: versionReal, env, manifest: m };
}

// ---- 解包 .mcpb（ZIP） ----
// 系统自带的 tar（macOS、Windows 10 起都是 bsdtar）认 ZIP，遇到 .. 会报错，绝对路径会去掉开头的 /。
const TAR =
  process.platform === "win32"
    ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
    : "/usr/bin/tar";
const MAX_BYTES = 200 * 1024 * 1024;

function measure(dir) {
  let files = 0,
    bytes = 0;
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    files++;
    bytes += fs.statSync(path.join(e.parentPath ?? e.path, e.name)).size;
  }
  return { files, bytes };
}

function cmdUnpack(mcpbPath, stagingDir) {
  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  const fail = (error) => {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    console.log(JSON.stringify({ ok: false, error }));
  };
  // LC_ALL：从图形界面启动时没有 locale，中文文件名会转不出来
  const r = spawnSync(TAR, ["-xf", mcpbPath, "-C", stagingDir], {
    env: { ...process.env, LC_ALL: "en_US.UTF-8" },
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.error || r.status !== 0)
    return fail(`解包失败：${r.error?.message || r.stderr.trim().slice(0, 300) || `tar 退出码 ${r.status}`}`);
  const u = measure(stagingDir);
  if (u.bytes > MAX_BYTES) return fail("解压总大小超过 200 MB 上限");
  const checked = validateManifest(stagingDir);
  console.log(
    JSON.stringify({
      ok: checked.ok,
      error: checked.error || (checked.issues?.length ? checked.issues.join("；") : undefined),
      issues: checked.issues || [],
      notes: checked.notes || [],
      unpacked: { files: u.files, bytes: u.bytes },
      manifest: checked.manifest || null,
    }),
  );
}

// ---- MCP stdio JSON-RPC 客户端（用于 probe / call） ----
async function withMcpClient(spec, timeoutMs, fn) {
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d.toString("utf8");
    if (stderr.length > 8192) stderr = stderr.slice(-8192);
  });

  const pending = new Map();
  let nextId = 1;
  let closed = false;

  const rl = readline.createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    const s = line.trim();
    if (!s) return;
    let msg;
    try {
      msg = JSON.parse(s);
    } catch {
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  });

  const failAll = (err) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(err);
      pending.delete(id);
    }
  };
  child.on("error", (err) => {
    closed = true;
    failAll(err);
  });
  child.on("exit", (code, sig) => {
    closed = true;
    const detail = stderr.trim() ? `：${stderr.trim().slice(0, 300)}` : "";
    failAll(new Error(`扩展进程提前退出（code=${code}, sig=${sig}）${detail}`));
  });

  const sendReq = (method, params) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(new Error("扩展进程已退出"));
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new Error(
            `MCP 请求 ${method} 超时（${timeoutMs}ms）${stderr.trim() ? `：${stderr.trim().slice(0, 200)}` : ""}`,
          ),
        );
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  const sendNotif = (method, params) => {
    if (!closed) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  };

  try {
    const init = await sendReq("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "c2-mcpb-probe", version: "1.0.0" },
    });
    sendNotif("notifications/initialized", {});
    return await fn({ init, sendReq, getStderr: () => stderr });
  } finally {
    rl.close();
    if (!closed) {
      try {
        child.stdin.end();
      } catch {
        /* */
      }
      try {
        child.kill("SIGTERM");
      } catch {
        /* */
      }
      await new Promise((r) => setTimeout(r, 150));
      if (!closed) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* */
        }
      }
    }
  }
}

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

async function cmdProbe(versionDir, cfgPath) {
  try {
    const values = cfgPath && fs.existsSync(cfgPath) ? readJsonSafe(cfgPath) : {};
    const spec = buildSpawnSpec(versionDir, values);
    const res = await withMcpClient(spec, 12_000, async ({ init, sendReq }) => {
      const list = await sendReq("tools/list", {});
      const tools = Array.isArray(list?.tools)
        ? list.tools.map((t) => ({
            name: String(t.name || ""),
            description: String(t.description || ""),
            inputSchema: t.inputSchema || null,
          }))
        : [];
      return { ok: true, serverInfo: init?.serverInfo || null, tools };
    });
    console.log(JSON.stringify(res));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e?.message || String(e) }));
  }
}

async function cmdCall(versionDir, cfgPath, toolName, argsPath) {
  try {
    const values = cfgPath && fs.existsSync(cfgPath) ? readJsonSafe(cfgPath) : {};
    const args = argsPath && fs.existsSync(argsPath) ? readJsonSafe(argsPath) : {};
    const spec = buildSpawnSpec(versionDir, values);
    const res = await withMcpClient(spec, 20_000, async ({ sendReq }) => {
      const out = await sendReq("tools/call", { name: toolName, arguments: args });
      return { ok: true, result: out };
    });
    console.log(JSON.stringify(res));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e?.message || String(e) }));
  }
}

function readVersionSecrets(extDir, version) {
  const verSec = path.join(extDir, "versions", version, "secrets.json");
  if (fs.existsSync(verSec)) return readJsonSafe(verSec);
  return readJsonSafe(path.join(extDir, "secrets.json"));
}

function loadInstalledContext(extId) {
  if (!extId || !/^[a-zA-Z0-9._-]+$/.test(extId)) throw new Error(`非法扩展 ID：${extId}`);
  const extDir = path.join(EXT_ROOT, extId);
  const metaPath = path.join(extDir, "meta.json");
  if (!fs.existsSync(metaPath)) throw new Error(`扩展未安装：${extId}`);
  const meta = readJsonSafe(metaPath);
  const activeVersion = String(meta.activeVersion || "");
  if (!activeVersion) throw new Error(`扩展没有激活版本：${extId}`);
  const versionDir = path.join(extDir, "versions", activeVersion);
  const secrets = readVersionSecrets(extDir, activeVersion);
  const mergedValues = { ...(meta.config || {}), ...(secrets || {}) };
  return { extDir, meta, activeVersion, versionDir, mergedValues };
}

async function cmdProbeInstalled(extId) {
  try {
    const { versionDir, mergedValues } = loadInstalledContext(extId);
    const spec = buildSpawnSpec(versionDir, mergedValues);
    const res = await withMcpClient(spec, 12_000, async ({ init, sendReq }) => {
      const list = await sendReq("tools/list", {});
      const tools = Array.isArray(list?.tools)
        ? list.tools.map((t) => ({
            name: String(t.name || ""),
            description: String(t.description || ""),
            inputSchema: t.inputSchema || null,
          }))
        : [];
      return { ok: true, serverInfo: init?.serverInfo || null, tools };
    });
    console.log(JSON.stringify(res));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e?.message || String(e) }));
  }
}

async function cmdCallInstalled(extId, toolName, argsPath) {
  try {
    const { versionDir, mergedValues } = loadInstalledContext(extId);
    const args = argsPath && fs.existsSync(argsPath) ? readJsonSafe(argsPath) : {};
    const spec = buildSpawnSpec(versionDir, mergedValues);
    const res = await withMcpClient(spec, 20_000, async ({ sendReq }) => {
      const out = await sendReq("tools/call", { name: toolName, arguments: args });
      return { ok: true, result: out };
    });
    console.log(JSON.stringify(res));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e?.message || String(e) }));
  }
}

function resolveRealBase(p) {
  const abs = path.resolve(p);
  const parts = [];
  let cur = abs;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(fs.existsSync(cur) ? fs.realpathSync(cur) : cur, ...parts);
}

function cmdCommit(stagingDir, destVersionDir) {
  try {
    fs.mkdirSync(EXT_ROOT, { recursive: true, mode: 0o700 });
    const extRootReal = fs.realpathSync(EXT_ROOT);
    const stagingResolved = resolveRealBase(stagingDir);
    if (!stagingResolved.startsWith(path.join(extRootReal, ".staging") + path.sep)) {
      throw new Error("暂存目录超出 extensions/.staging 范围");
    }
    const destResolved = resolveRealBase(destVersionDir);
    if (!destResolved.startsWith(extRootReal + path.sep)) {
      throw new Error("目标版本目录超出 extensions 范围");
    }
    const verName = path.basename(destResolved);
    const extDir = path.dirname(path.dirname(destResolved));
    const meta = readJsonSafe(path.join(extDir, "meta.json"));
    const recordedVersions = Array.isArray(meta?.versions) ? meta.versions : [];
    let replaced = null;
    if (fs.existsSync(destResolved)) {
      if (recordedVersions.includes(verName) || meta?.activeVersion === verName) {
        // 同版本重装（自用：改了扩展代码不想改版本号）：旧目录先挪进 .staging，新目录就位后再删；挪不进去就恢复
        replaced = path.join(
          extRootReal,
          ".staging",
          `replaced-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        );
        fs.renameSync(destResolved, replaced);
      } else {
        // 上次中断残留的未登记目录，直接清掉重试
        fs.rmSync(destResolved, { recursive: true, force: true });
      }
    }
    fs.mkdirSync(path.dirname(destResolved), { recursive: true, mode: 0o700 });
    try {
      fs.renameSync(stagingResolved, destResolved);
    } catch (e) {
      if (replaced) fs.renameSync(replaced, destResolved);
      throw e;
    }
    if (replaced) fs.rmSync(replaced, { recursive: true, force: true });
    console.log(JSON.stringify({ ok: true, path: destResolved, replaced: !!replaced }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e?.message || String(e) }));
  }
}

function cmdRun(extId) {
  let ctx;
  try {
    ctx = loadInstalledContext(extId);
  } catch (e) {
    process.stderr.write(`[c2-mcpb] ${e.message}\n`);
    process.exit(1);
  }
  if (ctx.meta.enabled === false) {
    process.stderr.write(`[c2-mcpb] 扩展已禁用: ${extId}\n`);
    process.exit(1);
  }
  let spec;
  try {
    spec = buildSpawnSpec(ctx.versionDir, ctx.mergedValues);
  } catch (e) {
    process.stderr.write(`[c2-mcpb] 启动前校验失败: ${e.message}\n`);
    process.exit(1);
  }
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    stdio: "inherit",
  });
  const forward = (sig) => {
    try {
      child.kill(sig);
    } catch {
      /* */
    }
  };
  process.on("SIGTERM", () => forward("SIGTERM"));
  process.on("SIGINT", () => forward("SIGINT"));
  child.on("exit", (code, sig) => {
    if (sig) process.kill(process.pid, sig);
    else process.exit(code ?? 0);
  });
  child.on("error", (err) => {
    process.stderr.write(`[c2-mcpb] 启动失败: ${err.message}\n`);
    process.exit(1);
  });
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "run") {
  cmdRun(rest[0]);
} else if (cmd === "unpack") {
  cmdUnpack(rest[0], rest[1]);
} else if (cmd === "probe") {
  await cmdProbe(rest[0], rest[1]);
} else if (cmd === "probe-installed") {
  await cmdProbeInstalled(rest[0]);
} else if (cmd === "call") {
  await cmdCall(rest[0], rest[1], rest[2], rest[3]);
} else if (cmd === "call-installed") {
  await cmdCallInstalled(rest[0], rest[1], rest[2]);
} else if (cmd === "commit") {
  cmdCommit(rest[0], rest[1]);
} else {
  process.stderr.write("Usage: runner.mjs <run|unpack|probe|call|commit> ...\n");
  process.exit(2);
}
