// 阶段 5：/rewind 文件恢复（基于项目外独立 bare Git 快照仓库）。
// 快照仓库：<数据目录 C2Refresh>/snapshots/<project-id>.git
// 环境变量 GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE 全部指向快照仓库，绝不触碰真实项目的 .git/index 或暂存区。

export {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_SNAPSHOTS,
  DEFAULT_MAX_REPO_BYTES,
  DEFAULT_MIN_FREE_BYTES,
  type SkippedLargeFile,
  type TurnChanges,
  type TurnFile,
  type SnapshotRecord,
  type RestoreDiffItem,
  type ProtectedConflict,
  type RestorePreview,
  type RestoreStage,
  type RestoreJournal,
  type RestoreResult,
  type SnapshotOptions,
  type RestoreOptions,
} from "./rewind/types";
export { projectSnapId, readInterruptedRestore } from "./rewind/repository";
export {
  pruneSnapshots,
  takeSnapshot,
  bindSnapshotById,
  bindPendingSnapshot,
  markTurnEnd,
  listSnapshots,
  findSnapshotForRewind,
} from "./rewind/snapshots";
export { previewRestore, restoreToSnapshot } from "./rewind/restore";
export { turnChanges, turnFileText } from "./rewind/turn";
export { formatSnapshotSkipSummary, formatRestoreConfirmBody } from "./rewind/summary";
