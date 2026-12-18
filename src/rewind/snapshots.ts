import * as native from "../native";
import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_SNAPSHOTS,
  DEFAULT_MAX_REPO_BYTES,
  DEFAULT_MIN_FREE_BYTES,
  DEFAULT_GC_BACKOFF_MS,
  DEFAULT_MAX_CAPTURE_BYTES,
  GC_MIN_SNAPS_BETWEEN,
  type SnapshotRecord,
  type SnapshotOptions,
  type SnapshotFailure,
} from "./types";
import {
  withSnapLock,
  REPO_REL,
  gitEnv,
  resolveWorkTree,
  readMeta,
  writeMeta,
  readInterruptedRestore,
  ensureBareRepo,
  cleanPackTemps,
  hasPackFiles,
  checkDiskAndRepoSize,
  captureWorktree,
} from "./repository";

export async function createSnapshotRef(
  workTree: string,
  repoDir: string,
  snapId: string,
  tree: string,
  msg: string,
): Promise<string> {
  const env = gitEnv(repoDir, workTree);
  const ct = await native.runGit(["commit-tree", tree, "-m", msg], { cwd: workTree, env });
  if (ct.code !== 0 || !ct.stdout.trim()) {
    throw new Error(`创建快照提交失败：${ct.stderr.trim() || `exit ${ct.code}`}`);
  }
  const commit = ct.stdout.trim();
  const ur = await native.runGit(["update-ref", `refs/c2/snaps/${snapId}`, commit], { cwd: workTree, env });
  if (ur.code !== 0) {
    throw new Error(`记录快照引用失败：${ur.stderr.trim() || `exit ${ur.code}`}`);
  }
  return commit;
}

/** 按数量与仓库体积上限淘汰最旧快照并执行 git gc。 */
export async function pruneSnapshots(
  folder: string,
  opts: { maxSnapshots?: number; maxRepoBytes?: number; forceGc?: boolean } = {},
): Promise<{ removedIds: string[]; ranGc: boolean; repoBytesAfter: number }> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return { removedIds: [], ranGc: false, repoBytesAfter: 0 };
  return withSnapLock(ctx.projectId, () => pruneUnlocked(ctx.real, ctx.dataDir, ctx.projectId, opts));
}

async function runSafeGc(
  workTree: string,
  dataDir: string,
  pid: string,
  env: Record<string, string>,
  timeoutMs = 120_000,
): Promise<{ ok: boolean; timedOut: boolean }> {
  try {
    const res = await native.runGit(["gc", "--prune=now", "--quiet"], { cwd: workTree, env, timeoutMs });
    return { ok: res.code === 0 && !res.timedOut, timedOut: !!res.timedOut };
  } catch {
    return { ok: false, timedOut: false };
  } finally {
    await cleanPackTemps(dataDir, pid).catch(() => {});
  }
}

async function pruneUnlocked(
  workTree: string,
  dataDir: string,
  pid: string,
  opts: { maxSnapshots?: number; maxRepoBytes?: number; forceGc?: boolean } = {},
): Promise<{ removedIds: string[]; ranGc: boolean; repoBytesAfter: number }> {
  const maxSnapshots = opts.maxSnapshots ?? DEFAULT_MAX_SNAPSHOTS;
  const maxRepoBytes = opts.maxRepoBytes ?? DEFAULT_MAX_REPO_BYTES;
  const repoDir = `${dataDir}/${REPO_REL(pid)}`;
  const meta = await readMeta(dataDir, pid, workTree);
  const env = gitEnv(repoDir, workTree);

  // 先清理可能残留的 tmp_pack_* / gc.pid，避免它们虚高仓库体积并误删正常快照
  await cleanPackTemps(dataDir, pid).catch(() => {});

  const journal = await readInterruptedRestore(workTree);
  const protectedIds = new Set<string>();
  if (journal?.targetId) protectedIds.add(journal.targetId);
  if (journal?.preRestoreId) protectedIds.add(journal.preRestoreId);
  // 永远保留最新 3 张快照
  for (const rec of meta.snapshots.slice(-3)) protectedIds.add(rec.id);

  const removedIds: string[] = [];
  const dropOldest = async (): Promise<boolean> => {
    const idx = meta.snapshots.findIndex((s) => !protectedIds.has(s.id));
    if (idx < 0) return false;
    const [victim] = meta.snapshots.splice(idx, 1);
    await native.runGit(["update-ref", "-d", `refs/c2/snaps/${victim.id}`], { cwd: workTree, env }).catch(() => {});
    await native
      .runGit(["update-ref", "-d", `refs/c2/snaps/${victim.id}-after`], { cwd: workTree, env })
      .catch(() => {});
    removedIds.push(victim.id);
    return true;
  };

  while (meta.snapshots.length > maxSnapshots) {
    if (!(await dropOldest())) break;
  }

  let { repoBytes } = await checkDiskAndRepoSize(dataDir, repoDir).catch(() => ({ freeBytes: 0, repoBytes: 0 }));
  let ranGc = false;
  // 删到第几张时清过松散对象；之后又删了的，收尾时再 prune 一次
  let prunedDrops = 0;
  let gcFailed = false;
  let metaChanged = false;
  const gcCoolingDown =
    !opts.forceGc && typeof meta.gcBackoffUntilMs === "number" && Date.now() < meta.gcBackoffUntilMs;

  const runLoosePrune = async (): Promise<void> => {
    await native.runGit(["prune", "--expire=now"], { cwd: workTree, env, timeoutMs: 60_000 }).catch(() => {});
    prunedDrops = removedIds.length;
    repoBytes = (await checkDiskAndRepoSize(dataDir, repoDir).catch(() => ({ repoBytes: 0 }))).repoBytes;
  };

  const tryFullGc = async (): Promise<boolean> => {
    if (gcCoolingDown || gcFailed) return false;
    const res = await runSafeGc(workTree, dataDir, pid, env);
    repoBytes = (await checkDiskAndRepoSize(dataDir, repoDir).catch(() => ({ repoBytes: 0 }))).repoBytes;
    if (res.ok) {
      ranGc = true;
      prunedDrops = removedIds.length;
      meta.snapsSinceGc = 0;
      if (meta.gcBackoffUntilMs !== undefined) {
        delete meta.gcBackoffUntilMs;
        metaChanged = true;
      }
      return true;
    }
    gcFailed = true;
    meta.gcBackoffUntilMs = Date.now() + DEFAULT_GC_BACKOFF_MS;
    metaChanged = true;
    return false;
  };

  // 按张数删过的先 prune 一次再量，不然会按没腾出来的体积接着删
  if (removedIds.length > 0 && repoBytes > maxRepoBytes) await runLoosePrune();

  if (repoBytes > maxRepoBytes) {
    // 先删最旧快照直到低于上限或只剩受保护的。每删一批（第 1、6、11……张）用轻量的 git prune 清松散对象再量（不生成 tmp_pack_*）
    let sizeDrops = 0;
    while (repoBytes > maxRepoBytes && meta.snapshots.length > 3) {
      if (!(await dropOldest())) break;
      sizeDrops++;
      if (sizeDrops % 5 !== 1 && meta.snapshots.length > 4) continue;
      await runLoosePrune();
      if (repoBytes <= maxRepoBytes || !(await hasPackFiles(pid))) continue;
      // 还超限又有 pack：删掉的快照可能还在 pack 里占着地方，只有全量 gc 能量准。
      // 离上次 gc 够远就跑一次；不管跑没跑、成没成都停手，等下一轮再量，不按量不准的体积一路删下去
      if (!gcCoolingDown && !gcFailed && meta.snapsSinceGc >= GC_MIN_SNAPS_BETWEEN) await tryFullGc();
      break;
    }
  }

  if (removedIds.length > prunedDrops) await runLoosePrune();

  if ((opts.forceGc || meta.snapsSinceGc >= 20) && !ranGc && !gcFailed && !gcCoolingDown) {
    await tryFullGc();
  }

  if (removedIds.length > 0 || ranGc || metaChanged) await writeMeta(meta);
  return { removedIds, ranGc, repoBytesAfter: repoBytes };
}

/**
 * 给工作区拍一张快照（每次发消息前调用，或恢复前备份当前现场）。
 * 磁盘空间不足时直接报错返回，不破坏仓库。
 */
export async function takeSnapshot(folder: string, opts: SnapshotOptions = {}): Promise<SnapshotRecord> {
  if (opts.maxWaitMs === undefined) return captureSnapshot(folder, opts);
  const waitMs = opts.maxWaitMs;
  const deadline = performance.now() + waitMs;
  const timeoutError = new Error("工作区快照超时。文件很多的话，可以在工作区根目录的 .gitignore 里排除放资料的文件夹");
  const checkDeadline = () => {
    if (performance.now() >= deadline) throw timeoutError;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError), waitMs);
  });
  try {
    return await Promise.race([captureSnapshot(folder, opts, checkDeadline), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function classifySnapshotError(error: unknown, atMs: number): SnapshotFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith("这次要存的文件有 ")) return { atMs, code: "over-limit", reason: message };
  if (message.startsWith("磁盘空间不足")) return { atMs, code: "low-disk", reason: message };
  if (/^(存文件|工作区快照|原生操作)超时/.test(message)) return { atMs, code: "timeout", reason: message };
  // 不把 Git 的原始 stderr 写进元数据。
  return { atMs, code: "other", reason: message.split("：")[0].slice(0, 120) || "快照失败" };
}

async function captureSnapshot(
  folder: string,
  opts: SnapshotOptions,
  checkDeadline?: () => void,
): Promise<SnapshotRecord> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) throw new Error(ctx.error);
  const kind = opts.kind ?? "turn";
  const minFreeBytes = opts.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  const capture = async () => {
    // 超时后仍持有项目锁，等正在执行的 Git 操作结束再让下一次快照使用索引。
    checkDeadline?.();
    const t0 = performance.now();
    const { freeBytes } = await checkDiskAndRepoSize(ctx.dataDir);
    if (freeBytes < minFreeBytes) {
      const mb = Math.floor(freeBytes / (1024 * 1024));
      const needMb = Math.ceil(minFreeBytes / (1024 * 1024));
      throw new Error(`磁盘空间不足：剩余 ${mb} MB，低于安全阈值 ${needMb} MB，已取消快照`);
    }

    checkDeadline?.();
    const repoDir = await ensureBareRepo(ctx.dataDir, ctx.projectId);
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    checkDeadline?.();
    // 只拦每轮自动快照；恢复前的备份不拦，不然工作区变大以后就回不去了
    const maxCaptureBytes = kind === "turn" ? (opts.maxCaptureBytes ?? DEFAULT_MAX_CAPTURE_BYTES) : undefined;
    const cap = await captureWorktree(
      ctx.real,
      repoDir,
      ctx.projectId,
      meta.lastLarge,
      maxFileBytes,
      undefined,
      checkDeadline,
      maxCaptureBytes,
    );
    checkDeadline?.();
    const atMs = opts.atMs ?? Date.now();
    const id = `snap-${atMs}-${Math.random().toString(36).slice(2, 7)}`;
    const commit = await createSnapshotRef(ctx.real, repoDir, id, cap.tree, `c2 ${kind} ${opts.session || "new"}`);
    const ms = Math.round(performance.now() - t0);

    const rec: SnapshotRecord = {
      id,
      projectId: ctx.projectId,
      folder: ctx.real,
      session: opts.session ?? null,
      atMs,
      turnMark: opts.turnMark ?? null,
      kind,
      tree: cap.tree,
      commit,
      fileCount: cap.fileCount,
      skippedLarge: cap.skippedLarge,
      skippedRepos: cap.skippedRepos,
      skippedIgnoredCount: cap.skippedIgnoredCount,
      skippedIgnoredSample: cap.skippedIgnoredSample,
      ms,
      maxFileBytes,
      label: opts.label ? opts.label.slice(0, 60) : undefined,
    };

    let published = false;
    try {
      checkDeadline?.();
      await writeMeta({
        ...meta,
        lastAttempt: kind === "turn" ? { ok: true, atMs, streak: 0 } : meta.lastAttempt,
        snapshots: [
          ...meta.snapshots.map((s) =>
            s.id === opts.closes && !s.afterTurnTree ? { ...s, afterTurnTree: cap.tree, afterTurnAtMs: atMs } : s,
          ),
          rec,
        ],
        lastLarge: cap.skippedLarge.map((x) => x.path),
        snapsSinceGc: meta.snapsSinceGc + 1,
      });
      published = true;
      checkDeadline?.();
    } catch (error) {
      // 元数据写入若赶上期限，仍在项目锁内撤下本轮记录再清理 ref。
      if (published) {
        try {
          await writeMeta(meta);
        } catch {
          throw error;
        } // 回滚失败，不能再删元数据仍引用的 ref
      }
      await native
        .runGit(["update-ref", "-d", `refs/c2/snaps/${id}`], { cwd: ctx.real, env: gitEnv(repoDir, ctx.real) })
        .catch(() => {});
      throw error;
    }

    if (!opts.skipPrune && !opts.backgroundPrune) {
      await pruneUnlocked(ctx.real, ctx.dataDir, ctx.projectId, {
        maxSnapshots: opts.maxSnapshots,
        maxRepoBytes: opts.maxRepoBytes,
      }).catch(() => {});
    }
    return rec;
  };
  return withSnapLock(ctx.projectId, async () => {
    try {
      return await capture();
    } catch (error) {
      if (kind === "turn") {
        await readMeta(ctx.dataDir, ctx.projectId, ctx.real, true)
          .then((meta) =>
            writeMeta({
              ...meta,
              lastAttempt: {
                ...classifySnapshotError(error, Date.now()),
                ok: false,
                streak: (meta.lastAttempt?.streak ?? 0) + 1,
              },
            }),
          )
          .catch(() => {});
      }
      throw error;
    }
  }).then((rec) => {
    if (!opts.skipPrune && opts.backgroundPrune) {
      void withSnapLock(ctx.projectId, () =>
        pruneUnlocked(ctx.real, ctx.dataDir, ctx.projectId, {
          maxSnapshots: opts.maxSnapshots,
          maxRepoBytes: opts.maxRepoBytes,
        }),
      ).catch(() => {});
    }
    return rec;
  });
}

/** 按精确 snapshotId 将新对话 / 重来分支首轮拍下的快照绑定到正式 sessionId。 */
export async function bindSnapshotById(folder: string, snapId: string, sessionId: string): Promise<boolean> {
  if (!folder || !snapId || !sessionId) return false;
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return false;
  return withSnapLock(ctx.projectId, async () => {
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    const rec = meta.snapshots.find((s) => s.id === snapId);
    if (!rec) return false;
    rec.session = sessionId;
    await writeMeta(meta);
    return true;
  });
}

/** 新对话发出后拿到了正式 sessionId，将最近一张未绑定会话的快照关联到该会话（兼容兜底）。 */
export async function bindPendingSnapshot(folder: string, sessionId: string): Promise<void> {
  if (!folder || !sessionId) return;
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return;
  await withSnapLock(ctx.projectId, async () => {
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    const now = Date.now();
    for (let i = meta.snapshots.length - 1; i >= 0; i--) {
      const s = meta.snapshots[i];
      if (s.kind === "turn" && s.session === null && now - s.atMs < 120_000) {
        s.session = sessionId;
        await writeMeta(meta);
        return;
      }
    }
  });
}

/**
 * 一轮对话结束（running -> false）时记录该轮末工作区树，
 * 以便恢复预览时精准识别你在对话停下之后「手动改过的文件」。
 */
export async function markTurnEnd(folder: string, sessionId: string | null, snapId?: string): Promise<string | null> {
  if (!folder || !sessionId) return null;
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return null;
  return withSnapLock(ctx.projectId, async () => {
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    let target: SnapshotRecord | null = null;
    for (let i = meta.snapshots.length - 1; i >= 0; i--) {
      if (
        meta.snapshots[i].session === sessionId &&
        meta.snapshots[i].kind === "turn" &&
        (!snapId || meta.snapshots[i].id === snapId)
      ) {
        target = meta.snapshots[i];
        break;
      }
    }
    if (!target || target.afterTurnTree) return null;
    try {
      const repoDir = await ensureBareRepo(ctx.dataDir, ctx.projectId);
      // 这一轮里放进来几 GB 资料时一样拦：不记轮末树，恢复预览只是少一项「对话停下后手动改过的」提示
      const cap = await captureWorktree(
        ctx.real,
        repoDir,
        ctx.projectId,
        meta.lastLarge,
        target.maxFileBytes || DEFAULT_MAX_FILE_BYTES,
        undefined,
        undefined,
        DEFAULT_MAX_CAPTURE_BYTES,
      );
      await createSnapshotRef(ctx.real, repoDir, `${target.id}-after`, cap.tree, `c2 after-turn ${sessionId}`);
      const after = { ...target, afterTurnTree: cap.tree, afterTurnAtMs: Date.now() };
      await writeMeta({
        ...meta,
        snapshots: meta.snapshots.map((s) => (s === target ? after : s)),
        lastTurnEndError: undefined,
      });
      return cap.tree;
    } catch (error) {
      await writeMeta({ ...meta, lastTurnEndError: classifySnapshotError(error, Date.now()) }).catch(() => {});
      throw error;
    }
  });
}

/** 列出指定项目的全部快照（按时间升序）。 */
export async function listSnapshots(folder: string): Promise<SnapshotRecord[]> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return [];
  const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
  return meta.snapshots;
}

/**
 * 为「从这里重来」查找最匹配的轮次快照：
 * 仅在同会话、合理时间窗口（atMs 前 30 秒至后 15 秒）内匹配，绝不把缺失快照的轮次静默指到遥远的旧快照。
 */
export async function findSnapshotForRewind(
  folder: string,
  session: string,
  atMs: number,
  turnMark?: string | null,
): Promise<SnapshotRecord | null> {
  return pickSnapshot(await listSnapshots(folder), session, atMs, turnMark);
}

/** 先按接在哪一条后面（mark）找，准的。以前的快照没记这个，和接着连发的几条一样，再看时间 */
export function pickSnapshot(
  list: SnapshotRecord[],
  session: string,
  atMs: number,
  turnMark?: string | null,
): SnapshotRecord | null {
  const turns = list.filter((s) => s.kind === "turn" && s.session === session);
  const exact = turnMark === undefined ? [] : turns.filter((s) => (s.turnMark ?? null) === turnMark);
  if (turnMark && exact.length === 1) return exact[0];
  const inWindow = (exact.length ? exact : turns).filter((s) => s.atMs >= atMs - 30_000 && s.atMs <= atMs + 15_000);
  if (!inWindow.length) return null;
  // 窗口内优先选不晚于 atMs + 5s 的最近一张，否则选时间绝对差最小的一张
  const before = inWindow.filter((s) => s.atMs <= atMs + 5000);
  if (before.length) return before[before.length - 1];
  return inWindow.reduce((best, s) => (Math.abs(s.atMs - atMs) < Math.abs(best.atMs - atMs) ? s : best));
}
