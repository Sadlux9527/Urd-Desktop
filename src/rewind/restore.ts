import * as native from "../native";
import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MIN_FREE_BYTES,
  type SnapshotRecord,
  type RestoreDiffItem,
  type RestorePreview,
  type RestoreJournal,
  type RestoreResult,
  type RestoreOptions,
} from "./types";
import {
  withSnapLock,
  gitEnv,
  resolveWorkTree,
  readMeta,
  writeMeta,
  writeJournal,
  clearJournal,
  ensureBareRepo,
  checkDiskAndRepoSize,
  findProtectedConflicts,
  captureWorktree,
} from "./repository";
import { createSnapshotRef } from "./snapshots";

/** 解析 git diff --name-status -M -z 输出。 */
export function parseDiffNameStatusZ(out: string): { status: "M" | "A" | "D" | "R"; path: string; oldPath?: string }[] {
  if (!out) return [];
  const parts = out.split("\0");
  const items: { status: "M" | "A" | "D" | "R"; path: string; oldPath?: string }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    if (!code) continue;
    const ch = code[0];
    if (ch === "R" || ch === "C") {
      const oldPath = parts[++i];
      const newPath = parts[++i];
      if (oldPath && newPath) items.push({ status: "R", oldPath, path: newPath });
    } else if (ch === "M" || ch === "A" || ch === "D" || ch === "T") {
      const p = parts[++i];
      if (p) items.push({ status: ch === "T" ? "M" : ch, path: p });
    } else {
      i++;
    }
  }
  return items;
}

/**
 * 恢复前预览：计算目标快照到当前工作区的精确 diff（支持增/删/改/改名），
 * 并结合轮末树与活动记录单独标出「用户手动改过的文件」。
 */
export async function previewRestore(
  folder: string,
  targetId: string,
  opts: {
    claudeTouchedPaths?: string[];
    otherSessionPaths?: string[];
    maxFileBytes?: number;
  } = {},
): Promise<RestorePreview> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) throw new Error(ctx.error);
  return withSnapLock(ctx.projectId, async () => {
    const repoDir = await ensureBareRepo(ctx.dataDir, ctx.projectId);
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    const target = meta.snapshots.find((s) => s.id === targetId);
    if (!target) throw new Error(`找不到快照 ${targetId}`);

    const maxFileBytes = opts.maxFileBytes ?? target.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    const cap = await captureWorktree(ctx.real, repoDir, ctx.projectId, meta.lastLarge, maxFileBytes);
    const env = gitEnv(repoDir, ctx.real);

    const diffRes = await native.runGit(["diff", "--name-status", "-M", "-z", target.tree, cap.tree], {
      cwd: ctx.real,
      env,
      maxOutput: 4 * 1024 * 1024,
    });
    if (diffRes.code !== 0) {
      throw new Error(`计算恢复差异失败：${diffRes.stderr.trim() || `exit ${diffRes.code}`}`);
    }
    const rawDiffs = parseDiffNameStatusZ(diffRes.stdout);

    // 识别「手动改过的文件」：
    // 1. 优先用最近一轮结束时记录的 afterTurnTree 对比当前工作区，差异里的文件必为对话停下后手动/外部改过
    const manualSet = new Set<string>();
    const afterCandidates = meta.snapshots
      .filter((s) => s.afterTurnTree && s.atMs >= target.atMs)
      .sort((a, b) => (b.afterTurnAtMs || 0) - (a.afterTurnAtMs || 0));
    const latestAfter = afterCandidates[0]?.afterTurnTree;
    if (latestAfter) {
      const mRes = await native.runGit(["diff", "--name-status", "-M", "-z", latestAfter, cap.tree], {
        cwd: ctx.real,
        env,
        maxOutput: 4 * 1024 * 1024,
      });
      if (mRes.code === 0) {
        for (const item of parseDiffNameStatusZ(mRes.stdout)) {
          manualSet.add(item.path);
          if (item.oldPath) manualSet.add(item.oldPath);
        }
      }
    } else if (opts.claudeTouchedPaths) {
      // 如果还没有 afterTurnTree，则把未出现在 Claude 活动记录里的改动标记为可能手动/脚本改动
      const claudeSet = new Set(opts.claudeTouchedPaths);
      for (const item of rawDiffs) {
        if (!claudeSet.has(item.path) && (!item.oldPath || !claudeSet.has(item.oldPath))) {
          manualSet.add(item.path);
        }
      }
    }

    const otherSet = new Set(opts.otherSessionPaths || []);
    const diffs: RestoreDiffItem[] = rawDiffs.map((d) => ({
      ...d,
      manual: manualSet.has(d.path) || (!!d.oldPath && manualSet.has(d.oldPath)),
      otherSession: otherSet.has(d.path) || (!!d.oldPath && otherSet.has(d.oldPath)),
    }));
    const protectedConflicts = await findProtectedConflicts(
      ctx.real,
      env,
      target.tree,
      cap.skippedLarge,
      cap.ignoredList,
      cap.skippedRepos,
    );

    return {
      target,
      currentTree: cap.tree,
      diffs,
      manualCount: diffs.filter((d) => d.manual).length,
      otherSessionCount: diffs.filter((d) => d.otherSession).length,
      protectedConflicts,
      skippedLarge: cap.skippedLarge,
      skippedRepos: cap.skippedRepos,
      skippedIgnoredCount: cap.skippedIgnoredCount,
      skippedIgnoredSample: cap.skippedIgnoredSample,
    };
  });
}

/**
 * 执行恢复到指定快照：
 * 1. 磁盘空间预检（不足立即停止，不动工作区）
 * 2. 给当前现场拍一张 pre-restore 备份快照（可撤回）
 * 3. git read-tree + git checkout-index -a -f 写回目标树全部文件/权限/符号链接
 * 4. 精准删除目标树之后新增的非忽略文件并清理空父目录（不动 .gitignore 忽略文件与真实 .git）
 * 任意一步失败都停在对应 stage 并返回明确原因；若中途中断，重新调用本函数即可幂等完成恢复。
 */
export async function restoreToSnapshot(
  folder: string,
  targetId: string,
  opts: RestoreOptions = {},
): Promise<RestoreResult> {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) return { ok: false, stage: "disk-check", targetId, error: ctx.error };
  const minFreeBytes = opts.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;

  return withSnapLock(ctx.projectId, async () => {
    // Step 1: 磁盘空间预检
    let freeBytes = 0;
    try {
      freeBytes = (await checkDiskAndRepoSize(ctx.dataDir)).freeBytes;
    } catch (e: any) {
      return { ok: false, stage: "disk-check", targetId, error: e?.message || String(e) };
    }
    if (freeBytes < minFreeBytes) {
      const mb = Math.floor(freeBytes / (1024 * 1024));
      const needMb = Math.ceil(minFreeBytes / (1024 * 1024));
      return {
        ok: false,
        stage: "disk-check",
        targetId,
        error: `磁盘空间不足：剩余 ${mb} MB，低于安全阈值 ${needMb} MB，未修改任何工作区文件`,
      };
    }

    const repoDir = await ensureBareRepo(ctx.dataDir, ctx.projectId);
    const meta = await readMeta(ctx.dataDir, ctx.projectId, ctx.real);
    const target = meta.snapshots.find((s) => s.id === targetId);
    if (!target) {
      return { ok: false, stage: "disk-check", targetId, error: `找不到目标快照 ${targetId}` };
    }

    const maxFileBytes = opts.maxFileBytes ?? target.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    const env = gitEnv(repoDir, ctx.real);

    // Step 2: 捕捉当前实时工作区树，先校验确认框之后现场是否变化、以及是否与未入备份的超限/忽略路径冲突
    let cap: Awaited<ReturnType<typeof captureWorktree>>;
    const t0 = performance.now();
    try {
      cap = await captureWorktree(ctx.real, repoDir, ctx.projectId, meta.lastLarge, maxFileBytes);
    } catch (e: any) {
      return { ok: false, stage: "backup-current", targetId, error: `扫描当前现场失败：${e?.message || String(e)}` };
    }
    const currentTree = cap.tree;

    if (opts.expectedCurrentTree && currentTree !== opts.expectedCurrentTree) {
      return {
        ok: false,
        stage: "stale-preview",
        targetId,
        stalePreview: true,
        error: "确认期间工作区又发生了新的文件变化，已中止恢复；请重新预览最新差异后再确认",
      };
    }

    const conflicts = await findProtectedConflicts(
      ctx.real,
      env,
      target.tree,
      cap.skippedLarge,
      cap.ignoredList,
      cap.skippedRepos,
    );
    if (conflicts.length) {
      const sample = conflicts
        .slice(0, 5)
        .map(
          (c) =>
            `${c.protectedPath}（${c.reason === "large" ? "当前已超体积上限未入备份" : c.reason === "repo" ? "在里面的 Git 仓库里，未入备份" : "当前被忽略未入备份"}，与目标路径 ${c.path} 冲突）`,
        )
        .join("；");
      return {
        ok: false,
        stage: "conflict-check",
        targetId,
        conflicts,
        error: `已阻止恢复：目标快照将覆盖未进入备份的受保护文件：${sample}。请先手动备份或移走这些文件后再恢复`,
      };
    }

    const journal: RestoreJournal = {
      projectId: ctx.projectId,
      folder: ctx.real,
      targetId: target.id,
      targetTree: target.tree,
      stage: "backup-current",
      startedAt: Date.now(),
    };
    await writeJournal(journal);

    // Step 3: 持久化当前现场为 pre-restore 备份快照（可撤回）
    let preRestoreId: string | undefined;
    try {
      const now = Date.now();
      preRestoreId = `pre-${now}-${Math.random().toString(36).slice(2, 7)}`;
      const commit = await createSnapshotRef(
        ctx.real,
        repoDir,
        preRestoreId,
        cap.tree,
        `c2 pre-restore before ${target.id}`,
      );
      const rec: SnapshotRecord = {
        id: preRestoreId,
        projectId: ctx.projectId,
        folder: ctx.real,
        session: target.session,
        atMs: now,
        kind: "pre-restore",
        tree: cap.tree,
        commit,
        fileCount: cap.fileCount,
        skippedLarge: cap.skippedLarge,
        skippedRepos: cap.skippedRepos,
        skippedIgnoredCount: cap.skippedIgnoredCount,
        skippedIgnoredSample: cap.skippedIgnoredSample,
        ms: Math.round(performance.now() - t0),
        maxFileBytes,
        label: `恢复前现场备份（目标 ${target.id}）`,
      };
      meta.snapshots.push(rec);
      meta.lastLarge = cap.skippedLarge.map((x) => x.path);
      await writeMeta(meta);

      journal.preRestoreId = preRestoreId;
      journal.preRestoreTree = currentTree;
      journal.stage = "checkout";
      await writeJournal(journal);
    } catch (e: any) {
      return { ok: false, stage: "backup-current", targetId, error: `备份当前现场失败：${e?.message || String(e)}` };
    }

    if (opts.interruptAfterStage === "backup-current") {
      return { ok: false, stage: "backup-current", targetId, preRestoreId, error: "恢复在备份后中断（测试模拟）" };
    }

    // 先算目标树相比当前树多出来的非忽略文件（恢复时应删除）
    const addedRes = await native.runGit(
      ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", target.tree, currentTree],
      { cwd: ctx.real, env, maxOutput: 4 * 1024 * 1024 },
    );
    if (addedRes.code !== 0) {
      return {
        ok: false,
        stage: "checkout",
        targetId,
        preRestoreId,
        error: `计算新增文件清单失败：${addedRes.stderr.trim()}`,
      };
    }
    const addedFiles = addedRes.stdout ? addedRes.stdout.split("\0").filter(Boolean) : [];

    // 算将写回的文件数用于报告
    const changedRes = await native.runGit(
      ["diff", "--name-only", "--no-renames", "--diff-filter=MDT", "-z", target.tree, currentTree],
      { cwd: ctx.real, env, maxOutput: 4 * 1024 * 1024 },
    );
    const restoredCount =
      changedRes.code === 0 && changedRes.stdout ? changedRes.stdout.split("\0").filter(Boolean).length : 0;

    // Step 3: 先 read-tree 目标树，再按需清理快照后新增的非忽略文件（并清理空父目录，避免文件改名成同名目录阻塞 checkout），
    // 最后 checkout-index -a -f 写回目标树全部文件、权限和符号链接。
    try {
      const rt = await native.runGit(["read-tree", target.tree], { cwd: ctx.real, env });
      if (rt.code !== 0) throw new Error(rt.stderr.trim() || `read-tree exit ${rt.code}`);
      if (opts.interruptAfterStage === "checkout") {
        // 测试模拟：先把目标树写回（尚未删新增文件）就中断，验证再次恢复能彻底清理残留新增文件
        const coPart = await native.runGit(["checkout-index", "-a", "-f"], { cwd: ctx.real, env, timeoutMs: 120_000 });
        if (coPart.code !== 0) throw new Error(coPart.stderr.trim() || `checkout-index exit ${coPart.code}`);
        journal.stage = "clean-added";
        await writeJournal(journal);
        return {
          ok: false,
          stage: "checkout",
          targetId,
          preRestoreId,
          error: "恢复在写回后、清理新增文件前中断（测试模拟，再次执行恢复可回到目标状态）",
        };
      }
      if (addedFiles.length) {
        journal.stage = "clean-added";
        await writeJournal(journal);
        for (let i = 0; i < addedFiles.length; i += 100) {
          const batch = addedFiles.slice(i, i + 100); // Windows 一条命令最长 32767 字符
          const cl = await native.runGit(["clean", "-f", "--", ...batch], { cwd: ctx.real, env, timeoutMs: 60_000 });
          if (cl.code !== 0) throw new Error(cl.stderr.trim() || `git clean exit ${cl.code}`);
        }
        await native.call("fs.pruneDirs", { path: ctx.real, files: addedFiles }).catch(() => {});
      }
      journal.stage = "checkout";
      await writeJournal(journal);
      const co = await native.runGit(["checkout-index", "-a", "-f"], { cwd: ctx.real, env, timeoutMs: 120_000 });
      if (co.code !== 0) throw new Error(co.stderr.trim() || `checkout-index exit ${co.code}`);
      journal.stage = "done";
      await clearJournal(ctx.projectId);
    } catch (e: any) {
      const stage = journal.stage === "clean-added" ? "clean-added" : "checkout";
      return {
        ok: false,
        stage,
        targetId,
        preRestoreId,
        restoredCount,
        error: `${stage === "clean-added" ? "清理新增文件失败" : "写回目标快照文件失败"}：${e?.message || String(e)}（再次执行恢复可继续完成）`,
      };
    }

    return {
      ok: true,
      stage: "done",
      targetId,
      preRestoreId,
      restoredCount,
      removedCount: addedFiles.length,
    };
  });
}
