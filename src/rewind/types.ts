export const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024; // 单文件 20 MB 以上不收
export const DEFAULT_MAX_SNAPSHOTS = 60;
export const DEFAULT_MAX_REPO_BYTES = 512 * 1024 * 1024; // 快照仓库总上限 512 MB
export const DEFAULT_MIN_FREE_BYTES = 100 * 1024 * 1024; // 剩余磁盘低于 100 MB 时拒绝操作
export const DEFAULT_GC_BACKOFF_MS = 6 * 60 * 60 * 1000; // git gc 失败/超时后冷却 6 小时，避免大仓库反复撞墙堆积 tmp_pack_*
// 每轮自动快照一次最多新存 2 GB：Git 默认打包约 40 MB/s，再大 120 秒内 add 和 gc 都跑不完（决策 0057）
export const DEFAULT_MAX_CAPTURE_BYTES = 2 * 1024 * 1024 * 1024;
// 淘汰时仓库还超限、里面有 pack：离上次 gc 至少这么多张快照才再跑全量 gc，不然每轮都重写整个仓库
export const GC_MIN_SNAPS_BETWEEN = 5;

export interface SkippedLargeFile {
  path: string;
  size: number;
}

export interface SnapshotRecord {
  id: string;
  projectId: string;
  folder: string;
  session: string | null;
  atMs: number;
  turnMark?: string | null;
  kind: "turn" | "pre-restore";
  tree: string;
  commit: string;
  afterTurnTree?: string;
  afterTurnAtMs?: number;
  fileCount: number;
  skippedLarge: SkippedLargeFile[];
  /** 项目里面的其他 Git 仓库，快照不收 */
  skippedRepos?: string[];
  skippedIgnoredCount: number;
  skippedIgnoredSample: string[];
  ms: number;
  maxFileBytes: number;
  label?: string;
}

/** 一轮里改了的一个文件。lines 是增减行数，不是文本的没有 */
export interface TurnFile {
  status: "M" | "A" | "D" | "R";
  path: string;
  oldPath?: string;
  lines: [added: number, removed: number] | null;
}
/** 一轮开始前和结束后的两份快照，和它们的差别 */
export interface TurnChanges {
  from: string;
  to: string;
  startMs: number;
  endMs: number;
  files: TurnFile[];
}

export interface RestoreDiffItem {
  /** 从目标快照到当前现场的变化：M=修改，A=快照后新增（恢复将删除），D=快照后删除（恢复将写回），R=改名（恢复将改回原名） */
  status: "M" | "A" | "D" | "R";
  path: string;
  oldPath?: string;
  /** 是否在对话停下后由用户手动 / 外部终端修改过 */
  manual: boolean;
  /** 同一目录内是否检测到其他会话在目标时间之后也有改动 */
  otherSession?: boolean;
}

export interface ProtectedConflict {
  path: string;
  protectedPath: string;
  reason: "large" | "ignored" | "repo";
}

export interface RestorePreview {
  target: SnapshotRecord;
  currentTree: string;
  diffs: RestoreDiffItem[];
  manualCount: number;
  otherSessionCount: number;
  protectedConflicts: ProtectedConflict[];
  skippedLarge: SkippedLargeFile[];
  skippedRepos?: string[];
  skippedIgnoredCount: number;
  skippedIgnoredSample: string[];
}

export type RestoreStage =
  "disk-check" | "stale-preview" | "conflict-check" | "backup-current" | "checkout" | "clean-added" | "done";

export interface RestoreJournal {
  projectId: string;
  folder: string;
  targetId: string;
  targetTree: string;
  preRestoreId?: string;
  preRestoreTree?: string;
  stage: RestoreStage;
  startedAt: number;
}

export interface RestoreResult {
  ok: boolean;
  stage: RestoreStage;
  targetId: string;
  preRestoreId?: string;
  restoredCount?: number;
  removedCount?: number;
  stalePreview?: boolean;
  conflicts?: ProtectedConflict[];
  error?: string;
}

export interface SnapshotOptions {
  session?: string | null;
  atMs?: number;
  turnMark?: string | null;
  /** 上一轮还在跑就接着发了：这份快照也是那一轮的结尾 */
  closes?: string;
  kind?: "turn" | "pre-restore";
  label?: string;
  maxFileBytes?: number;
  /** 这次一共要新存进去多少字节以内（不算超过 maxFileBytes 跳过的）。只管 kind 为 turn 的快照，默认 DEFAULT_MAX_CAPTURE_BYTES */
  maxCaptureBytes?: number;
  minFreeBytes?: number;
  maxSnapshots?: number;
  maxRepoBytes?: number;
  skipPrune?: boolean;
  /** 让当前快照先返回。淘汰与 git gc 在后台继续占用同一项目锁。 */
  backgroundPrune?: boolean;
  /** 自动快照最多让发送等多久，包括等项目锁的时间。手动快照和恢复不设这个期限。 */
  maxWaitMs?: number;
}

export interface RestoreOptions {
  minFreeBytes?: number;
  maxFileBytes?: number;
  /** 传入预览阶段拿到的 currentTree；若确认期间工作区又发生了变化，立即中止恢复并提示重新预览。 */
  expectedCurrentTree?: string;
  /** 测试专用：在指定阶段结束后人为中断，用于验收恢复中断后的二次恢复能力。 */
  interruptAfterStage?: "backup-current" | "checkout";
}

export interface SnapshotFailure {
  atMs: number;
  code: "over-limit" | "timeout" | "low-disk" | "other";
  reason: string;
}

export interface SnapshotMetaFile {
  lastAttempt?: { ok: true; atMs: number; streak: 0 } | (SnapshotFailure & { ok: false; streak: number });
  lastTurnEndError?: SnapshotFailure;
  projectId: string;
  folder: string;
  snapshots: SnapshotRecord[];
  lastLarge: string[];
  snapsSinceGc: number;
  /** 上次 git gc 失败或超时后的退避截止时间戳（ms）。 */
  gcBackoffUntilMs?: number;
}
