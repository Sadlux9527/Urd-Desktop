// 阶段 5：MCPB（.mcpb）本机扩展安装与管理。
// 首版支持自带依赖的 Node stdio 扩展：安全解包（防路径穿越/符号链接/zip bomb）→ 预览 manifest 与配置 →
// 独立目录安装（C2Refresh/extensions/<id>/versions/<ver>/）→ 敏感凭据隔离存放 0600 secrets.json →
// 升级保留旧版且新版启动并列出工具后才切换 → 注册到 C2 / 列出工具 / 试调 / 禁用 / 卸载。
import * as native from "./native";
import { ensureScript } from "./scripts";

export interface McpbUserConfigField {
  type: string;
  title: string;
  description: string;
  required: boolean;
  sensitive: boolean;
  default?: unknown;
}

export interface McpbToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown> | null;
}

export interface McpbManifest {
  manifestVersion: string;
  name: string;
  displayName: string;
  version: string;
  description: string;
  author: string;
  serverType: string;
  entryPoint: string;
  entryExists: boolean;
  mcpConfig: { command?: string; args?: string[]; env?: Record<string, string> } | null;
  nodeRequirement: string | null;
  currentNode: string;
  nodeOk: boolean;
  platformOk: boolean;
  userConfig: Record<string, McpbUserConfigField>;
  compatibilityTable: Record<string, { supported: boolean; note: string }>;
}

export interface McpbInspectResult {
  ok: boolean;
  error?: string;
  issues: string[];
  /** 不挡安装的提示（比如敏感项会走命令行参数） */
  notes: string[];
  filePath: string;
  stagingRel: string;
  stagingAbs: string;
  extId: string;
  manifest: McpbManifest | null;
  unpacked?: { files: number; bytes: number };
  /** 是否已安装完全相同的版本（允许重装，界面上提示「重装」） */
  duplicateVersion: boolean;
  /** 若已有其他版本安装，标明当前激活的旧版本号（升级流程将保留该旧版直到新版探测通过） */
  upgradeFrom: string | null;
  /** 已有已安装的旧扩展信息（用于升级时回填非敏感配置与保留已存密钥） */
  existingConfig: Record<string, string>;
  existingSecretKeys: string[];
}

export interface McpbInstalledExt {
  extId: string;
  mcpName: string;
  displayName: string;
  description: string;
  author: string;
  activeVersion: string;
  versions: string[];
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
  userConfig: Record<string, McpbUserConfigField>;
  /** 仅存非敏感配置值 */
  config: Record<string, string>;
  /** 仅记录已保存的敏感键名，绝不向前端暴露明文值 */
  secretKeys: string[];
  tools: McpbToolDef[];
  command: string;
}

export interface McpbProbeResult {
  ok: boolean;
  serverInfo?: { name?: string; version?: string } | null;
  tools?: McpbToolDef[];
  error?: string;
}

export interface McpbCallResult {
  ok: boolean;
  result?: { content?: unknown[]; isError?: boolean; [k: string]: unknown };
  error?: string;
}

export function safeExtId(name: string): string {
  const s = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 48);
  return s || "mcpb-ext";
}

async function resolveRunner(): Promise<{ nodeBin: string; runnerPath: string; dataDir: string }> {
  const h = await native.hello();
  if (!h?.dataDir) throw new Error("原生通道不可用，无法管理本机 .mcpb 扩展");
  const dataDir = h.dataDir.replace(/\/+$/, "");
  const runnerPath = await ensureScript("mcpb-runner/runner.mjs");
  const nodeBin = await native.findNode();
  if (!nodeBin) throw new Error("未在本机找到 Node.js 运行时");
  return { nodeBin, runnerPath, dataDir };
}

/** 用 node 直接跑 runner（不经过 shell），取输出最后一行的 JSON。 */
async function runRunner(subArgs: string[], timeoutMs = 30_000): Promise<any> {
  const { nodeBin, runnerPath, dataDir } = await resolveRunner();
  const r = await native.runProc(nodeBin, [runnerPath, ...subArgs], {
    cwd: dataDir,
    timeoutMs,
    maxOutput: 8 * 1024 * 1024,
  });
  if (r.timedOut) return { ok: false, error: `操作超时（${timeoutMs}ms）` };
  const text = r.stdout.trim() || r.stderr.trim();
  const lastLine =
    text
      .split("\n")
      .filter((l) => l.trim())
      .pop() || "";
  try {
    return JSON.parse(lastLine);
  } catch {
    try {
      return JSON.parse(text);
    } catch {
      return { ok: false, error: text || `runner 退出码 ${r.code}` };
    }
  }
}

export async function mcpbServerCommand(extId: string): Promise<string> {
  const { nodeBin, runnerPath } = await resolveRunner();
  return `${native.cmdPath(nodeBin)} "${runnerPath}" run "${extId}"`;
}

/** 判断某条 C2 MCP 注册项是否归属本 MCPB 扩展（防止安装覆盖或卸载误删用户手工注册的同名 MCP）。 */
export function isMcpbOwnedServer(
  cfg: { command?: string; args?: string[] } | null | undefined,
  extId: string,
): boolean {
  if (!cfg) return false;
  const full = [cfg.command || "", ...(cfg.args || [])].join(" ");
  return (
    full.includes("mcpb-runner/runner.mjs") && (full.includes(` run "${extId}"`) || full.endsWith(` run ${extId}`))
  );
}

async function readInstalledMeta(dataDir: string, extId: string): Promise<McpbInstalledExt | null> {
  const txt = await native.readText(`${dataDir}/extensions/${extId}/meta.json`, 1024 * 1024).catch(() => "");
  if (!txt) return null;
  try {
    const m = JSON.parse(txt) as McpbInstalledExt;
    return m && m.extId ? m : null;
  } catch {
    return null;
  }
}

/** 列出全部已安装的 MCPB 扩展（不包含明文密钥）。 */
export async function listInstalledMcpb(): Promise<McpbInstalledExt[]> {
  const h = await native.hello();
  if (!h?.dataDir) return [];
  const dataDir = h.dataDir.replace(/\/+$/, "");
  const list = await native
    .call<{ entries: { name: string; type: string }[] }>("fs.list", { path: "extensions" })
    .catch(() => null);
  if (!list?.entries) return [];
  const out: McpbInstalledExt[] = [];
  for (const e of list.entries) {
    if (e.type !== "dir" || e.name.startsWith(".")) continue;
    const meta = await readInstalledMeta(dataDir, e.name);
    if (meta) out.push(meta);
  }
  return out.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/**
 * 第一步：解包 .mcpb 到安全暂存目录，校验路径安全、manifest、运行时版本、入口文件与是否重复安装。
 */
export async function inspectMcpb(filePath: string): Promise<McpbInspectResult> {
  const { dataDir } = await resolveRunner();
  const st = await native.stat(filePath).catch(() => null);
  if (!st?.exists || st.type !== "file") {
    return {
      ok: false,
      error: "找不到选定的 .mcpb 文件",
      issues: ["找不到选定的 .mcpb 文件"],
      notes: [],
      filePath,
      stagingRel: "",
      stagingAbs: "",
      extId: "",
      manifest: null,
      duplicateVersion: false,
      upgradeFrom: null,
      existingConfig: {},
      existingSecretKeys: [],
    };
  }
  const srcAbs = st.realpath || st.path;
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stagingRel = `extensions/.staging/${nonce}`;
  const stagingAbs = `${dataDir}/${stagingRel}`;
  // 确保 extensions/.staging 目录存在
  await native.writeData("extensions/.staging/.keep", "").catch(() => {});

  const unpacked = await runRunner(["unpack", srcAbs, stagingAbs], 60_000);
  const manifest: McpbManifest | null = unpacked?.manifest || null;
  const extId = manifest?.name ? safeExtId(manifest.name) : "";
  const issues: string[] = Array.isArray(unpacked?.issues) ? [...unpacked.issues] : [];
  if (!unpacked?.ok && unpacked?.error && !issues.includes(unpacked.error)) {
    issues.unshift(unpacked.error);
  }

  let duplicateVersion = false;
  let upgradeFrom: string | null = null;
  let existingConfig: Record<string, string> = {};
  let existingSecretKeys: string[] = [];

  if (extId && manifest) {
    const existing = await readInstalledMeta(dataDir, extId);
    if (existing) {
      existingConfig = { ...(existing.config || {}) };
      existingSecretKeys = [...(existing.secretKeys || [])];
      // 同版本也允许重装（自用：改了扩展代码不想改版本号），流程同升级：先探测、再替换、保留凭据
      duplicateVersion = existing.versions.includes(manifest.version);
      upgradeFrom = existing.activeVersion;
    }
  }

  const ok = !!unpacked?.ok && issues.length === 0;
  return {
    ok,
    error: ok ? undefined : issues[0] || unpacked?.error || "扩展校验未通过",
    issues,
    notes: Array.isArray(unpacked?.notes) ? unpacked.notes.map(String) : [],
    filePath: srcAbs,
    stagingRel,
    stagingAbs,
    extId,
    manifest,
    unpacked: unpacked?.unpacked,
    duplicateVersion,
    upgradeFrom,
    existingConfig,
    existingSecretKeys,
  };
}

/** 启动时删掉上次没走完的暂存（崩溃、直接退出留下的）。主窗口启动时调，这时还没人能打开设置选包 */
export async function cleanStaging(): Promise<void> {
  const dir = "extensions/.staging";
  const listed = await native.call<{ entries?: { name: string }[] }>("fs.list", { path: dir }).catch(() => null);
  for (const { name } of listed?.entries ?? [])
    if (name !== ".keep") await native.call("fs.remove", { path: `${dir}/${name}`, recursive: true }).catch(() => {});
}

/** 取消安装预览时清理临时解包目录。 */
export async function cancelInspectMcpb(stagingRel: string): Promise<void> {
  if (!stagingRel || !stagingRel.startsWith("extensions/.staging/")) return;
  await native.call("fs.remove", { path: stagingRel, recursive: true }).catch(() => {});
}

/**
 * 第二步：校验配置 → 对暂存新版执行真实启动探测（initialize + tools/list）→
 * 探测通过后才原子落盘版本、写入隔离凭据与元数据；升级失败时完全保留上一版不动！
 */
export async function installMcpb(
  inspect: McpbInspectResult,
  userValues: Record<string, string>,
): Promise<{
  ok: boolean;
  ext?: McpbInstalledExt;
  upgradedFrom?: string | null;
  error?: string;
  /** 暂存目录已经删了：这份预览不能再装 */
  stagingCleared?: boolean;
}> {
  if (!inspect.ok || !inspect.manifest || !inspect.extId) {
    return { ok: false, error: inspect.error || "扩展未通过前置校验，无法安装" };
  }

  const { dataDir } = await resolveRunner();
  const m = inspect.manifest;
  const extId = inspect.extId;
  const existing = await readInstalledMeta(dataDir, extId);

  // 读取旧激活版本的 0600 密钥（升级时如果用户没有重新输入已保存的敏感项，沿用旧值；绝不改动旧版本的 secrets.json！）
  let oldSecrets: Record<string, string> = {};
  if (existing) {
    const verSecTxt = await native
      .readText(`${dataDir}/extensions/${extId}/versions/${existing.activeVersion}/secrets.json`, 256 * 1024)
      .catch(() => "");
    const legacySecTxt = verSecTxt
      ? ""
      : await native.readText(`${dataDir}/extensions/${extId}/secrets.json`, 256 * 1024).catch(() => "");
    const raw = verSecTxt || legacySecTxt;
    if (raw) {
      try {
        oldSecrets = JSON.parse(raw);
      } catch {
        /* */
      }
    }
  }

  const nonSensitive: Record<string, string> = {};
  const nextSecrets: Record<string, string> = {};
  const mergedForProbe: Record<string, string> = {};

  for (const [k, field] of Object.entries(m.userConfig || {})) {
    const typed = String(userValues[k] ?? "");
    // 敏感项在表单里总是空着开始，留空就是沿用存过的
    const supplied = field.sensitive ? typed !== "" : Object.prototype.hasOwnProperty.call(userValues, k);
    const effective = supplied
      ? typed
      : field.sensitive
        ? (oldSecrets[k] ?? (field.default !== undefined ? String(field.default) : ""))
        : (existing?.config?.[k] ?? (field.default !== undefined ? String(field.default) : ""));

    if (field.required && effective.trim() === "") {
      return { ok: false, error: `请填写必填配置项：${field.title}` };
    }
    if (effective !== "") {
      mergedForProbe[k] = effective;
      if (field.sensitive) nextSecrets[k] = effective;
      else nonSensitive[k] = effective;
    }
  }

  // 在暂存目录上先跑真实 MCP 启动探测（initialize + tools/list），失败时绝不动已安装的旧版本！
  const tmpCfgRel = `extensions/.staging/probe-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`;
  let probe: McpbProbeResult;
  try {
    const written = await native.writeData(tmpCfgRel, JSON.stringify(mergedForProbe));
    probe = await runRunner(["probe", inspect.stagingAbs, written.path], 20_000);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    await native.call("fs.remove", { path: tmpCfgRel }).catch(() => {});
  }

  if (!probe?.ok) {
    // Keep the unpacked directory so the configuration form can be retried.
    const keepNote = existing ? `（已保留上一版 v${existing.activeVersion} 继续运行）` : "";
    return {
      ok: false,
      error: `新版 v${m.version} 启动或列出工具失败：${probe?.error || "未知错误"}${keepNote}`,
    };
  }

  // 探测成功：先把新版专属 0600 secrets.json 写入暂存目录（此时旧版代码与旧版凭据零触碰），
  // 再原子移入 versions/<version>/，最后原子写 meta.json 切换 activeVersion！
  const secretKeys = Object.keys(nextSecrets);
  if (secretKeys.length > 0) {
    await native.writeData(`${inspect.stagingRel}/secrets.json`, JSON.stringify(nextSecrets, null, 2));
  }
  const destVersionAbs = `${dataDir}/extensions/${extId}/versions/${m.version}`;
  const commit = await runRunner(["commit", inspect.stagingAbs, destVersionAbs], 20_000);
  if (!commit?.ok) {
    await cancelInspectMcpb(inspect.stagingRel);
    return { ok: false, error: `写入扩展目录失败：${commit?.error || "未知错误"}`, stagingCleared: true };
  }

  const command = await mcpbServerCommand(extId);
  const now = Date.now();
  const versions = [...new Set([...(existing?.versions || []), m.version])];
  const ext: McpbInstalledExt = {
    extId,
    mcpName: existing?.mcpName || m.name,
    displayName: m.displayName || m.name,
    description: m.description,
    author: m.author,
    activeVersion: m.version,
    versions,
    enabled: existing?.enabled ?? true,
    installedAt: existing?.installedAt || now,
    updatedAt: now,
    userConfig: m.userConfig || {},
    config: nonSensitive,
    secretKeys,
    tools: probe.tools || [],
    command,
  };
  await native.writeData(`extensions/${extId}/meta.json`, JSON.stringify(ext, null, 2));
  return { ok: true, ext, upgradedFrom: existing?.activeVersion || null };
}

/** 刷新已安装扩展的实时工具列表（由 runner 直接读 0600 secrets.json，不经前端）。 */
export async function probeInstalledMcpb(extId: string): Promise<McpbProbeResult> {
  const { dataDir } = await resolveRunner();
  const res = (await runRunner(["probe-installed", extId], 20_000)) as McpbProbeResult;
  if (res?.ok && Array.isArray(res.tools)) {
    const meta = await readInstalledMeta(dataDir, extId);
    if (meta) {
      meta.tools = res.tools;
      meta.updatedAt = Date.now();
      await native.writeData(`extensions/${extId}/meta.json`, JSON.stringify(meta, null, 2));
    }
  }
  return res;
}

/** 试调已安装扩展的单个工具。 */
export async function callInstalledMcpbTool(
  extId: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<McpbCallResult> {
  const tmpArgsRel = `extensions/.staging/call-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`;
  await native.writeData("extensions/.staging/.keep", "").catch(() => {});
  try {
    const written = await native.writeData(tmpArgsRel, JSON.stringify(args));
    return (await runRunner(["call-installed", extId, toolName, written.path], 25_000)) as McpbCallResult;
  } finally {
    await native.call("fs.remove", { path: tmpArgsRel }).catch(() => {});
  }
}

/** 启用或禁用已安装扩展（持久化到 meta.json，C2 侧同步 toggleMcp）。 */
export async function setMcpbEnabled(extId: string, enabled: boolean): Promise<McpbInstalledExt | null> {
  const { dataDir } = await resolveRunner();
  const meta = await readInstalledMeta(dataDir, extId);
  if (!meta) return null;
  meta.enabled = enabled;
  meta.updatedAt = Date.now();
  await native.writeData(`extensions/${extId}/meta.json`, JSON.stringify(meta, null, 2));
  return meta;
}

/** 卸载扩展（删除全部版本、meta.json 与 0600 secrets.json）。 */
export async function uninstallMcpb(extId: string): Promise<{ ok: boolean; mcpName?: string; error?: string }> {
  if (!extId || !/^[a-zA-Z0-9._-]+$/.test(extId)) return { ok: false, error: "非法扩展 ID" };
  const h = await native.hello();
  if (!h?.dataDir) return { ok: false, error: "原生通道不可用" };
  const meta = await readInstalledMeta(h.dataDir.replace(/\/+$/, ""), extId);
  await native.call("fs.remove", { path: `extensions/${extId}`, recursive: true });
  return { ok: true, mcpName: meta?.mcpName };
}
