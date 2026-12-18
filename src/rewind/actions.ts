import { useC2 } from "../store";
import { previewRestore, restoreToSnapshot } from "./restore";
import { formatRestoreConfirmBody } from "./summary";
import type { RestorePreview } from "./types";

export async function prepareSnapshotRestore(folder: string, session: string, atMs: number, targetId: string) {
  const edits = useC2
    .getState()
    .activities.filter((a) => a.at >= atMs && (a.tool === "fs_edit" || a.tool === "fs_write") && a.path);
  const paths = (list: typeof edits) => [...new Set(list.map((a) => a.path as string))];
  return previewRestore(folder, targetId, {
    claudeTouchedPaths: paths(edits.filter((a) => a.conv === session)),
    otherSessionPaths: paths(edits.filter((a) => a.conv && a.conv !== session && a.root === folder)),
  });
}

/** 恢复前再次核对工作区，确认后新改过的文件不能被覆盖。 */
export async function applySnapshotRestore(
  folder: string,
  session: string,
  preview: RestorePreview,
  failureSuffix = "（未重发对话）",
): Promise<boolean> {
  const note = useC2.getState().localNoteFor;
  if (preview.protectedConflicts.length) {
    note(session, formatRestoreConfirmBody(preview), "err");
    return false;
  }
  const res = await restoreToSnapshot(folder, preview.target.id, { expectedCurrentTree: preview.currentTree });
  if (!res.ok) {
    note(session, `文件恢复停在 ${res.stage} 阶段：${res.error || "未知错误"}${failureSuffix}`, "err");
    return false;
  }
  note(
    session,
    `已恢复工作区到该轮快照（还原 ${res.restoredCount ?? 0} 个文件，清理 ${res.removedCount ?? 0} 个新增文件；恢复前现场已备份为 ${res.preRestoreId}）`,
  );
  return true;
}
