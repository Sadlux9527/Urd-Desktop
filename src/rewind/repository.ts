import * as native from "../native";
import { collectGitCandidates, needsFullCandidateScan, requireCompleteGitCandidates } from "./git-candidates";
import type { SkippedLargeFile, ProtectedConflict, RestoreJournal, SnapshotMetaFile } from "./types";

// 每个项目串行执行快照与恢复，避免并发修改同一个 c2-index
const projectLocks = new Map<string, Promise<unknown>>();
export function withSnapLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const prev = projectLocks.get(projectId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  projectLocks.set(
    projectId,
    next.catch(() => {}),
  );
  return next;
}

/** 根据规范化目录路径生成稳定且安全的快照仓库 ID。 */
export function projectSnapId(folderReal: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < folderReal.length; i++) {
    const c = folderReal.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  const base =
    (folderReal.split("/").filter(Boolean).pop() || "proj")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 20) || "proj";
  return `${base}-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(4, "0").slice(0, 4)}`;
}

const META_REL = (pid: string) => `snapshots/${pid}.meta.json`;
export const JOURNAL_REL = (pid: string) => `snapshots/${pid}.journal.json`;
export const REPO_REL = (pid: string) => `snapshots/${pid}.git`;

export function gitEnv(repoDir: string, workTree: string, indexFile?: string): Record<string, string> {
  return {
    GIT_DIR: repoDir,
    GIT_WORK_TREE: workTree,
    GIT_INDEX_FILE: indexFile || `${repoDir}/c2-index`,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_AUTHOR_NAME: "C2 Snapshot",
    GIT_AUTHOR_EMAIL: "snapshot@c2.local",
    GIT_COMMITTER_NAME: "C2 Snapshot",
    GIT_COMMITTER_EMAIL: "snapshot@c2.local",
    // 快照按字节存取。Windows 上的 Git 默认开 autocrlf，会在恢复时把 LF 换成 CRLF；长路径也要自己打开
    // gc 只由淘汰逻辑在项目锁里跑，不让 Git 自己在后台起 auto-gc。
    // 打包参数保持默认：core.bigFileThreshold 调小会让 git add 把大文件直接写进 pack，git prune 就删不掉了（见 docs 决策 0057）
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "core.autocrlf",
    GIT_CONFIG_VALUE_0: "false",
    GIT_CONFIG_KEY_1: "core.longpaths",
    GIT_CONFIG_VALUE_1: "true",
    GIT_CONFIG_KEY_2: "gc.auto",
    GIT_CONFIG_VALUE_2: "0",
  };
}

let cachedHomeReal: string | null = null;

/** 防止误把根目录、主目录或 C2Refresh 自身当作快照工作区。 */
export async function resolveWorkTree(
  folder: string,
): Promise<{ ok: true; real: string; dataDir: string; projectId: string } | { ok: false; error: string }> {
  const h = await native.hello();
  if (!h?.dataDir) return { ok: false, error: "原生通道不可用" };
  const [st, homeSt] = await Promise.all([
    native.stat(folder).catch(() => null),
    cachedHomeReal === null ? native.stat("~").catch(() => null) : Promise.resolve(null),
  ]);
  if (!st?.exists || st.type !== "dir") return { ok: false, error: "工作区目录不存在" };
  const real = (st.realpath || st.path).replace(/\/+$/, "") || "/";
  if (cachedHomeReal === null && homeSt) cachedHomeReal = (homeSt.realpath || homeSt.path || "").replace(/\/+$/, "");
  const homeReal = cachedHomeReal || "";
  const dataReal = h.dataDir.replace(/\/+$/, "");
  if (
    real === "/" ||
    real === "/Users" ||
    real === "/tmp" ||
    real === "/private/tmp" ||
    /^[A-Za-z]:(\/Users)?$/i.test(real) || // Windows 的 C:/ 和 C:/Users
    (homeReal && real === homeReal) ||
    real === dataReal ||
    real.startsWith(`${dataReal}/`)
  ) {
    return { ok: false, error: `目录 ${real} 不适合作为快照工作区` };
  }
  return { ok: true, real, dataDir: dataReal, projectId: projectSnapId(real) };
}

export async function readMeta(
  dataDir: string,
  pid: string,
  folder: string,
  strict = false,
): Promise<SnapshotMetaFile> {
  const path = `${dataDir}/${META_REL(pid)}`;
  const txt = await native.readText(path, 4 * 1024 * 1024).catch(async (error) => {
    // 记录失败时不能把没读到的旧快照清空。只有文件确实不存在才能新建。
    if (strict && (await native.stat(path)).exists) throw error;
    return null;
  });
  // 0 字节的文件也算损坏，不当成没有记录
  if (txt !== null) {
    try {
      const parsed = JSON.parse(txt) as Partial<SnapshotMetaFile>;
      if (Array.isArray(parsed.snapshots)) {
        return {
          projectId: pid,
          folder: parsed.folder || folder,
          snapshots: parsed.snapshots,
          lastAttempt: parsed.lastAttempt,
          lastTurnEndError: parsed.lastTurnEndError,
          lastLarge: Array.isArray(parsed.lastLarge) ? parsed.lastLarge : [],
          snapsSinceGc: typeof parsed.snapsSinceGc === "number" ? parsed.snapsSinceGc : 0,
          ...(typeof parsed.gcBackoffUntilMs === "number" ? { gcBackoffUntilMs: parsed.gcBackoffUntilMs } : {}),
        };
      }
    } catch {
      /* 损坏则重建元数据视图 */
    }
    if (strict) throw new Error("快照元数据损坏");
  }
  return { projectId: pid, folder, snapshots: [], lastLarge: [], snapsSinceGc: 0 };
}

export async function writeMeta(meta: SnapshotMetaFile): Promise<void> {
  await native.writeData(META_REL(meta.projectId), JSON.stringify(meta, null, 2));
}

export async function writeJournal(j: RestoreJournal): Promise<void> {
  await native.writeData(JOURNAL_REL(j.projectId), JSON.stringify(j, null, 2));
}

export async function clearJournal(pid: string): Promise<void> {
  await native.call("fs.remove", { path: JOURNAL_REL(pid) }).catch(() => {});
}

export async function readInterruptedRestore(folder: string): Promise<RestoreJournal | null> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return null;
  const txt = await native.readText(`${ctx.dataDir}/${JOURNAL_REL(ctx.projectId)}`, 256 * 1024).catch(() => "");
  if (!txt) return null;
  try {
    const j = JSON.parse(txt) as RestoreJournal;
    return j && j.stage !== "done" ? j : null;
  } catch {
    return null;
  }
}

export async function ensureBareRepo(dataDir: string, pid: string): Promise<string> {
  const repoDir = `${dataDir}/${REPO_REL(pid)}`;
  const headSt = await native.stat(`${repoDir}/HEAD`).catch(() => null);
  if (!headSt?.exists) {
    // 确保 snapshots 父目录存在
    await native.writeData("snapshots/.keep", "").catch(() => {});
    const init = await native.runGit(["init", "-q", "--bare", repoDir], { cwd: dataDir });
    if (init.code !== 0) {
      throw new Error(`初始化快照仓库失败：${init.stderr.trim() || `exit ${init.code}`}`);
    }
  }
  // 按字节存取，不管项目的 .gitattributes 怎么写：换行、LFS、$Id$ 这些转换会让恢复出来的和原来不一样。
  // 没有这个文件的是旧仓库，它的索引里是转换过的内容，删掉重建
  const attrsRel = `${REPO_REL(pid)}/info/attributes`;
  if (!(await native.stat(`${dataDir}/${attrsRel}`).catch(() => null))?.exists) {
    await native.call("fs.remove", { path: `${REPO_REL(pid)}/c2-index` }).catch(() => {});
    await native.writeData(attrsRel, "* -text -filter -ident -working-tree-encoding\n");
  }
  // 清理上次异常强杀残留的 index 锁与 pack 临时文件（在项目串行锁内安全）
  const lockRel = `${REPO_REL(pid)}/c2-index.lock`;
  const lockSt = await native.stat(`${dataDir}/${lockRel}`).catch(() => null);
  if (lockSt?.exists) {
    await native.call("fs.remove", { path: lockRel }).catch(() => {});
  }
  await cleanPackTemps(dataDir, pid).catch(() => {});
  return repoDir;
}

const PACK_TEMP_RE = /^tmp_(?:pack|idx|bitmap|rev|mtimes)_/;

/**
 * 清理上次异常强杀或超时残留的 pack 临时文件与 gc.pid（必须在项目串行锁内调用）。
 * Git 打包中断不会自动回收 tmp_pack_*，反复超时会把磁盘撑爆。
 */
export async function cleanPackTemps(dataDir: string, pid: string): Promise<number> {
  let removed = 0;
  const packRel = `${REPO_REL(pid)}/objects/pack`;
  const listed = await native
    .call<{ entries?: Array<{ name: string }> }>("fs.list", { path: packRel })
    .catch(() => null);
  if (listed?.entries?.length) {
    for (const entry of listed.entries) {
      if (PACK_TEMP_RE.test(entry.name)) {
        const ok = await native.call("fs.remove", { path: `${packRel}/${entry.name}` }).then(
          () => true,
          () => false,
        );
        if (ok) removed++;
      }
    }
  }
  const gcPidRel = `${REPO_REL(pid)}/gc.pid`;
  const gcPidSt = await native.stat(`${dataDir}/${gcPidRel}`).catch(() => null);
  if (gcPidSt?.exists) {
    await native.call("fs.remove", { path: gcPidRel }).catch(() => {});
  }
  return removed;
}

/** 检查仓库里是否存在正式 .pack 文件（仅有松散对象时用 git prune 即可释放，无需全量 repack）。 */
export async function hasPackFiles(pid: string): Promise<boolean> {
  const packRel = `${REPO_REL(pid)}/objects/pack`;
  const listed = await native
    .call<{ entries?: Array<{ name: string }> }>("fs.list", { path: packRel })
    .catch(() => null);
  return !!listed?.entries?.some((entry) => entry.name.endsWith(".pack") && !PACK_TEMP_RE.test(entry.name));
}

/** 数据目录所在磁盘的剩余空间；给了 repoDir 就顺便算快照仓库多大。 */
export async function checkDiskAndRepoSize(
  dataDir: string,
  repoDir?: string,
): Promise<{ freeBytes: number; repoBytes: number }> {
  const r = await native.call<{ freeBytes: number; sizeBytes: number }>("fs.usage", {
    path: dataDir,
    ...(repoDir ? { sizeOf: repoDir } : {}),
  });
  return { freeBytes: r.freeBytes, repoBytes: r.sizeBytes };
}

function escapeGitExclude(rel: string): string {
  const escaped = rel.replace(/[\\*?[\]]/g, (ch) => "\\" + ch);
  return "/" + escaped;
}

/**
 * 找出工作区里超过 maxFileBytes 且未被 .gitignore 忽略的普通文件。
 * 首次建索引时全目录快扫一次；已有索引时用 diff-files / ls-files 找候选 + 上次大文件清单逐个 stat。
 */
/** fs.large 的结果：超限大文件，里面有 .git 的子目录（带 /），和会存进去的小文件总大小 */
type TreeScan = { files: SkippedLargeFile[]; repos?: string[]; smallBytes?: number };

async function findLargeNonIgnored(
  workTree: string,
  repoDir: string,
  env: Record<string, string>,
  hasIndex: boolean,
  prevLarge: string[],
  isIgnored: (rel: string) => boolean,
  maxFileBytes: number,
  otherRes: native.ProcResult,
  scanTree: () => Promise<TreeScan>,
  checkDeadline?: () => void,
): Promise<{ large: SkippedLargeFile[]; addBytes: number }> {
  // addBytes：这次 git add 大约要新写进仓库多少字节。整棵树扫时是全部要存的小文件，增量时是改过和新增的。
  // 已有索引但 Git 输出被截断时也走整棵树，会把已经存过的算进去：要列几万个新文件才会这样，宁可多拦
  const fromScan = async () => {
    const { files, smallBytes } = await scanTree();
    return { large: files.filter((x) => !isIgnored(x.path)), addBytes: smallBytes ?? 0 };
  };
  if (!hasIndex) return fromScan();

  // 增量：比较索引与工作区，加上未跟踪文件（otherRes）；不让 unborn HEAD 把所有索引项变成候选
  const diffRes = await native.runGit(["diff-files", "--name-only", "-z"], {
    cwd: workTree,
    env,
    maxOutput: 4 * 1024 * 1024,
  });
  if (diffRes.code !== 0) requireCompleteGitCandidates(diffRes, "读取增量大文件候选失败");
  if (needsFullCandidateScan(diffRes, otherRes)) return fromScan();
  const diffOutput = diffRes.stdout;
  const otherOutput = otherRes.stdout;
  const toCheck = collectGitCandidates(diffOutput, otherOutput, prevLarge).filter(
    (rel) => rel && !isIgnored(rel) && !rel.startsWith(".git/"),
  );
  const large: SkippedLargeFile[] = [];
  let addBytes = 0;
  for (let i = 0; i < toCheck.length; i += 32) {
    checkDeadline?.();
    const chunk = toCheck.slice(i, i + 32);
    const stats = await Promise.all(chunk.map((rel) => native.stat(`${workTree}/${rel}`).catch(() => null)));
    for (let j = 0; j < chunk.length; j++) {
      const st = stats[j];
      if (st?.exists && st.type === "file" && !st.isLink && typeof st.size === "number") {
        if (st.size > maxFileBytes) large.push({ path: chunk[j], size: st.size });
        else addBytes += st.size;
      }
    }
  }
  return { large, addBytes };
}

const fmtBytes = (n: number) =>
  n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
const IGNORE_HINT =
  "可以在工作区根目录的 .gitignore 里排除放资料的文件夹（比如一行写「资料/」），工作区不是 Git 仓库也管用";

/** 写入快照仓库专用的 info/exclude（只影响快照仓库，不碰真实项目的 .gitignore / .git/info/exclude）。 */
async function writeSnapExclude(pid: string, large: SkippedLargeFile[], extraIgnored: string[] = []): Promise<void> {
  const seen = new Set<string>();
  const lines = ["# C2 snapshot auto-exclude (files above size limit + real repo local excludes)", ".git/"];
  for (const x of large) {
    if (!seen.has(x.path)) {
      seen.add(x.path);
      lines.push(escapeGitExclude(x.path));
    }
  }
  for (const p of extraIgnored) {
    if (!seen.has(p)) {
      seen.add(p);
      lines.push(escapeGitExclude(p));
    }
  }
  await native.writeData(`${REPO_REL(pid)}/info/exclude`, lines.join("\n") + "\n");
}

/** 检测两个相对路径是否完全重合或存在文件/目录父子替换冲突。 */
function pathsConflict(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** 忽略清单里整个被忽略的文件夹只有一项（带 /），里面的文件按前缀算被忽略。 */
function ignoredMatcher(ignoredSet: Set<string>): (rel: string) => boolean {
  const dirs = [...ignoredSet].filter((p) => p.endsWith("/"));
  return (rel) => ignoredSet.has(rel) || dirs.some((d) => rel.startsWith(d));
}

/** 文件夹里有没有东西；读不了按有算 */
async function hasEntries(dir: string): Promise<boolean> {
  const r = await native.call<{ entries: unknown[] }>("fs.list", { path: dir }).catch(() => null);
  return !r || r.entries.length > 0;
}

/** 检测目标快照树将要写回的路径与当前未入快照的超限大文件/被忽略路径之间是否存在覆盖冲突。 */
export async function findProtectedConflicts(
  workTree: string,
  env: Record<string, string>,
  targetTree: string,
  skippedLarge: SkippedLargeFile[],
  ignoredList: string[],
  repos: string[] = [],
): Promise<ProtectedConflict[]> {
  if (!skippedLarge.length && !ignoredList.length && !repos.length) return [];
  const lsRes = await native.runGit(["ls-tree", "-r", "-z", "--name-only", targetTree], {
    cwd: workTree,
    env,
    maxOutput: 8 * 1024 * 1024,
  });
  if (lsRes.code !== 0 || !lsRes.stdout) return [];
  const targetPaths = lsRes.stdout.split("\0").filter(Boolean);
  const conflicts: ProtectedConflict[] = [];
  const seen = new Set<string>();

  for (const tp of targetPaths) {
    for (const lg of skippedLarge) {
      if (pathsConflict(tp, lg.path)) {
        const key = `large:${tp}:${lg.path}`;
        if (!seen.has(key)) {
          seen.add(key);
          conflicts.push({ path: tp, protectedPath: lg.path, reason: "large" });
        }
      }
    }
    // 里面的 Git 仓库和被忽略的文件夹一样：不在快照里，按同一套规矩拦
    for (const [ig, reason] of [
      ...ignoredList.map((p) => [p, "ignored"] as const),
      ...repos.map((p) => [p, "repo"] as const),
    ]) {
      // 整个文件夹被忽略：快照要写进去的位置上现在有东西才算会盖掉被忽略的文件
      // （或者半路上有个文件、符号链接挡着要建的文件夹：Git 会把它删掉换成实体文件夹）
      if (ig.endsWith("/") && tp.startsWith(ig)) {
        const parts = tp.slice(ig.length).split("/");
        for (let i = 1; i <= parts.length; i++) {
          const p = ig + parts.slice(0, i).join("/");
          const st = await native.stat(`${workTree}/${p}`).catch(() => null);
          if (!st?.exists) break;
          const realDir = st.type === "dir" && !st.isLink;
          if (i < parts.length && realDir) continue;
          // 要写文件的地方是个空文件夹：换掉也不丢东西
          if (i === parts.length && realDir && !(await hasEntries(`${workTree}/${p}`))) break;
          const key = `${reason}:${tp}:${p}`;
          if (!seen.has(key)) {
            seen.add(key);
            conflicts.push({ path: tp, protectedPath: p, reason });
          }
          break;
        }
        continue;
      }
      if (pathsConflict(tp, ig.replace(/\/$/, ""))) {
        const key = `${reason}:${tp}:${ig}`;
        if (!seen.has(key)) {
          seen.add(key);
          conflicts.push({ path: tp, protectedPath: ig, reason });
        }
      }
    }
  }
  return conflicts;
}

/** 计算当前工作区的快照树（不创建 ref，供拍快照和预览 diff 共用）。 */
export async function captureWorktree(
  workTree: string,
  repoDir: string,
  pid: string,
  prevLarge: string[],
  maxFileBytes: number,
  indexPath?: string,
  checkDeadline?: () => void,
  /** 给了就在 git add 之前估一下这次要新存多少，超了直接报错，什么都不写 */
  maxCaptureBytes?: number,
): Promise<{
  tree: string;
  fileCount: number;
  skippedLarge: SkippedLargeFile[];
  skippedRepos: string[];
  ignoredList: string[];
  skippedIgnoredCount: number;
  skippedIgnoredSample: string[];
}> {
  const idx = indexPath || `${repoDir}/c2-index`;
  const env = gitEnv(repoDir, workTree, idx);
  // 先并行检查索引、真实 .git 目录，并清空快照自用 exclude
  const [idxSt, realGitDot] = await Promise.all([
    native.stat(idx).catch(() => null),
    native.stat(`${workTree}/.git`).catch(() => null),
    writeSnapExclude(pid, [], []),
  ]);
  const hasIndex = !!idxSt?.exists;
  checkDeadline?.();

  // 若工作区本身是 Git 仓库，并行读取快照与真实仓库的 --exclude-standard，把仅在真实仓库本地排除的文件同步到快照 exclude。
  // --directory：整个被忽略的文件夹只列一行，不然 node_modules、target 这类会列出几十万个文件、超过输出上限
  const [ignRes, realIgn, otherRes] = await Promise.all([
    native.runGit(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], {
      cwd: workTree,
      env,
      maxOutput: 4 * 1024 * 1024,
    }),
    realGitDot?.exists
      ? native.runGit(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], {
          cwd: workTree,
          env: { GIT_OPTIONAL_LOCKS: "0" },
          maxOutput: 4 * 1024 * 1024,
        })
      : Promise.resolve(null),
    native.runGit(["ls-files", "--others", "--exclude-standard", "-z"], {
      cwd: workTree,
      env,
      maxOutput: 4 * 1024 * 1024,
    }),
  ]);
  requireCompleteGitCandidates(ignRes, "读取快照忽略清单失败");
  if (otherRes.code !== 0) requireCompleteGitCandidates(otherRes, "读取未跟踪文件失败");
  if (realIgn && (realIgn.code !== 0 || realIgn.truncated)) {
    requireCompleteGitCandidates(realIgn, "读取项目忽略清单失败");
  }
  const snapIgnored = ignRes.code === 0 && ignRes.stdout ? ignRes.stdout.split("\0").filter(Boolean) : [];
  let realLocalOnlyIgnored: string[] = [];
  const ignoredSet = new Set<string>(snapIgnored);
  if (realIgn && realIgn.code === 0 && realIgn.stdout) {
    for (const p of realIgn.stdout.split("\0").filter(Boolean)) {
      if (!ignoredSet.has(p)) {
        ignoredSet.add(p);
        realLocalOnlyIgnored.push(p);
      }
    }
  }
  const ignoredList = [...ignoredSet];
  // 整棵树扫一遍（大文件 + 嵌套仓库）：用得着才扫，只扫一次
  let scanned: Promise<TreeScan> | null = null;
  const scanTree = () =>
    (scanned ??= native.call<TreeScan>("fs.large", { path: workTree, minBytes: maxFileBytes, skip: ignoredList }));
  const isIgnored = ignoredMatcher(ignoredSet);
  // 项目里面的另一个 Git 仓库，ls-files 只列出文件夹名（带 /）。Git 存不了里面的文件，还没有提交的会让 git add 整个失败，所以不收。
  // 未跟踪清单超过输出上限被截断时，后面的仓库会漏掉：改用整棵树扫出来的
  const skippedRepos = otherRes.truncated
    ? ((await scanTree()).repos ?? []).filter((p) => !isIgnored(p))
    : otherRes.stdout.split("\0").filter((p) => p.endsWith("/") && !ignoredSet.has(p));

  checkDeadline?.();
  const { large: skippedLarge, addBytes } = await findLargeNonIgnored(
    workTree,
    repoDir,
    env,
    hasIndex,
    prevLarge,
    isIgnored,
    maxFileBytes,
    otherRes,
    scanTree,
    checkDeadline,
  );
  checkDeadline?.();
  if (maxCaptureBytes !== undefined && addBytes > maxCaptureBytes) {
    throw new Error(
      `这次要存的文件有 ${fmtBytes(addBytes)}，超过快照一次 ${fmtBytes(maxCaptureBytes)} 的上限。${IGNORE_HINT}`,
    );
  }
  await writeSnapExclude(pid, skippedLarge, [...realLocalOnlyIgnored, ...skippedRepos]);

  // 如果之前已跟踪的小文件后来变大超过上限，或后来被加入 .git/info/exclude，仅从快照 index 移除（不动工作区文件）
  const toEvict = [...skippedLarge.map((x) => x.path), ...realLocalOnlyIgnored];
  if (toEvict.length && hasIndex) {
    for (let i = 0; i < toEvict.length; i += 200) {
      checkDeadline?.();
      await native.runGit(["rm", "-r", "--cached", "--ignore-unmatch", "-f", "--", ...toEvict.slice(i, i + 200)], {
        cwd: workTree,
        env,
      });
    }
  }

  checkDeadline?.();
  const addRes = await native.runGit(["add", "-A", "."], { cwd: workTree, env, timeoutMs: 120_000 });
  if (addRes.timedOut) {
    throw new Error(`存文件超时（120 秒没存完），工作区里要存的文件太多。${IGNORE_HINT}`);
  }
  checkDeadline?.();
  if (addRes.code !== 0) {
    throw new Error(`写入快照索引失败：${addRes.stderr.trim() || `exit ${addRes.code}`}`);
  }
  const treeRes = await native.runGit(["write-tree"], { cwd: workTree, env });
  if (treeRes.code !== 0 || !treeRes.stdout.trim()) {
    throw new Error(`生成快照树失败：${treeRes.stderr.trim() || `exit ${treeRes.code}`}`);
  }
  const tree = treeRes.stdout.trim();
  checkDeadline?.();
  const lsRes = await native.runGit(["ls-files", "-z"], { cwd: workTree, env, maxOutput: 8 * 1024 * 1024 });
  requireCompleteGitCandidates(lsRes, "读取快照文件清单失败");
  const fileCount = lsRes.code === 0 && lsRes.stdout ? lsRes.stdout.split("\0").filter(Boolean).length : 0;

  return {
    tree,
    fileCount,
    skippedLarge,
    skippedRepos,
    ignoredList,
    skippedIgnoredCount: ignoredList.length,
    skippedIgnoredSample: ignoredList.slice(0, 8),
  };
}
