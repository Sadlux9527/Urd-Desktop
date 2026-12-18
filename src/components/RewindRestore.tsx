// 「从这里重来」时恢复工作区文件：找这一轮的快照、勾选同时恢复、仅恢复文件、继续上次中断的恢复。
// 预览后、确认后开始写文件前，都用发起操作那次渲染的账号、会话、目录和重来对象核对（决策 0048）。
import { useState } from "react";
import { folderOf, useC2, type Rewind } from "../store";
import type { RestoreJournal, SnapshotRecord } from "../rewind";
import { ask } from "./ui";

let rewindModP: Promise<typeof import("../rewind")> | null = null;
export const loadRewind = () => (rewindModP ??= import("../rewind"));

/** 发起操作那次渲染看到的目标 */
export interface RestoreTarget {
  current: string | null;
  account: string;
  where: string;
  rewind: Rewind | null;
}

export function useRewindRestore(t: RestoreTarget) {
  const { changesSince, restoreSince, localNote } = useC2.getState();
  const [snap, setSnap] = useState<{ rec: SnapshotRecord; skipSummary: string } | null>(null);
  const [interrupted, setInterrupted] = useState<RestoreJournal | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoreFiles, setRestoreFiles] = useState(false);

  // 预览和确认都可能跨过一次切换。用发起操作的渲染快照核对，不能等写完文件才看。
  const sameTarget = () => {
    const now = useC2.getState();
    return (
      now.current === t.current &&
      now.prefs.active === t.account &&
      folderOf(now) === t.where &&
      now.rewind === t.rewind
    );
  };
  const canRestore = () => {
    if (sameTarget()) return true;
    localNote("重来目标已变化，未恢复文件", "warn");
    return false;
  };

  /** 按快照预览 diff 并让用户确认后执行恢复（与 chat_rewind 状态独立：失败就停在此步）。 */
  const runSnapshotRestore = async (target: SnapshotRecord, onlyFiles: boolean): Promise<boolean> => {
    if (!t.where || !t.rewind || !canRestore()) return false;
    setBusy(true);
    try {
      const rwSession = t.rewind.session;
      const rwAtMs = t.rewind.atMs;
      const [rwMod, actions] = await Promise.all([loadRewind(), import("../rewind/actions")]);
      const preview = await actions.prepareSnapshotRestore(t.where, rwSession, rwAtMs, target.id);
      if (!canRestore()) return false;
      if (preview.protectedConflicts.length > 0) {
        useC2.getState().localNoteFor(rwSession, rwMod.formatRestoreConfirmBody(preview), "err");
        return false;
      }
      const ok = await ask({
        title: onlyFiles ? "仅恢复工作区文件到该轮快照？" : "重来前恢复工作区文件？",
        body: rwMod.formatRestoreConfirmBody(preview),
        ok: onlyFiles ? "仅恢复文件" : "恢复并重来",
        danger: true,
      });
      if (!ok || !canRestore()) return false;
      if (!(await actions.applySnapshotRestore(t.where, rwSession, preview))) {
        const journal = await rwMod.readInterruptedRestore(t.where).catch(() => null);
        if (sameTarget()) setInterrupted(journal);
        return false;
      }
      if (sameTarget()) setInterrupted(null);
      return true;
    } catch (e: any) {
      useC2
        .getState()
        .localNoteFor(t.rewind?.session ?? null, `准备文件恢复失败：${e?.message || String(e)}（未重发对话）`, "err");
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    snap,
    interrupted,
    busy,
    restoreFiles,
    setRestoreFiles,
    /** 重来时勾了「同时恢复改动」：优先走快照恢复（覆盖命令与脚本改的文件），无快照时回退到改动记录。点了取消或失败返回 false。 */
    async restoreIfAsked() {
      if (!t.rewind || !restoreFiles) return true;
      if (snap && t.where) return runSnapshotRestore(snap.rec, false);
      if (!canRestore()) return false;
      const list = changesSince(t.rewind.session, t.rewind.atMs);
      if (!list.length) return true;
      const files = [...new Set(list.map((a) => a.path).filter(Boolean))];
      const ok = await ask({
        title: "重来前恢复文件？",
        body: `将按倒序撤销之后的 ${list.length} 处改动（涉及 ${files.length} 个文件）：\n${files.slice(0, 8).join("\n")}${files.length > 8 ? "\n…" : ""}`,
        ok: "恢复并重来",
        danger: true,
      });
      return ok && canRestore() && restoreSince(t.rewind.session, t.rewind.atMs);
    },
    onlySnapshot: () => snap && runSnapshotRestore(snap.rec, true),
    async resumeInterrupted() {
      if (!t.where || !interrupted) return;
      setBusy(true);
      try {
        const rwMod = await loadRewind();
        const preview = await rwMod.previewRestore(t.where, interrupted.targetId);
        if (!canRestore()) return;
        if (preview.protectedConflicts.length > 0) {
          localNote(rwMod.formatRestoreConfirmBody(preview), "err");
          return;
        }
        const ok = await ask({
          title: "继续完成上次中断的文件恢复？",
          body: rwMod.formatRestoreConfirmBody(preview),
          ok: "确认继续恢复",
          danger: true,
        });
        if (!ok || !canRestore()) return;
        const r = await rwMod.restoreToSnapshot(t.where, interrupted.targetId, {
          expectedCurrentTree: preview.currentTree,
        });
        if (r.ok) {
          if (sameTarget()) setInterrupted(null);
          localNote(
            `已继续完成上次中断的文件恢复（还原 ${r.restoredCount ?? 0} 个文件，清理 ${r.removedCount ?? 0} 个新增文件）`,
          );
        } else {
          localNote(`继续恢复失败（${r.stage}）：${r.error || "未知错误"}`, "err");
        }
      } finally {
        setBusy(false);
      }
    },
    async onlyChanges(count: number, files: string[]) {
      if (!t.rewind) return;
      const ok = await ask({
        title: "仅恢复这些文件？",
        body: `将按倒序撤销 ${count} 处改动（${files.length} 个文件），不重发对话：\n${files.slice(0, 8).join("\n")}${files.length > 8 ? "\n…" : ""}`,
        ok: "仅恢复文件",
        danger: true,
      });
      if (!ok || !canRestore()) return;
      setBusy(true);
      try {
        await restoreSince(t.rewind.session, t.rewind.atMs);
      } finally {
        setBusy(false);
      }
    },
    /** 收掉上一次找到的快照和中断记录；reset 连「同时恢复」的勾也去掉 */
    clear() {
      setSnap(null);
      setInterrupted(null);
    },
    reset() {
      setRestoreFiles(false);
      setSnap(null);
      setInterrupted(null);
    },
    /** 换了重来对象：去找这一轮的快照和中断的恢复记录。返回的函数让晚到的结果作废 */
    lookup(dir: string, rw: Rewind) {
      let dead = false;
      if (dir) {
        void loadRewind().then((m) => {
          if (dead) return;
          m.findSnapshotForRewind(dir, rw.session, rw.atMs, rw.at)
            .then((found) => {
              if (!dead) setSnap(found ? { rec: found, skipSummary: m.formatSnapshotSkipSummary(found) } : null);
            })
            .catch(() => {
              if (!dead) setSnap(null);
            });
          m.readInterruptedRestore(dir)
            .then((j) => {
              if (!dead) setInterrupted(j);
            })
            .catch(() => {
              if (!dead) setInterrupted(null);
            });
        });
      } else {
        setSnap(null);
        setInterrupted(null);
      }
      return () => {
        dead = true;
      };
    },
  };
}

export type RewindRestore = ReturnType<typeof useRewindRestore>;

/** 输入框上沿的重来条：说明会开新对话，能勾同时恢复、只恢复文件、继续中断的恢复、取消 */
export function RewindBar({
  rewind,
  r,
  sending,
  onCancel,
}: {
  rewind: Rewind;
  r: RewindRestore;
  sending: boolean;
  onCancel(): void;
}) {
  useC2((s) => s.activities); // 条开着时又改了文件，数字跟着变
  const changes = useC2.getState().changesSince(rewind.session, rewind.atMs);
  const files = [...new Set(changes.map((a) => a.path).filter((p): p is string => !!p))];
  const skipSummary = r.snap?.skipSummary || "";
  const off = r.busy || sending;
  return (
    <div className="cbar rewindbar">
      <span>↶ 发送后会开一个新对话，从这条消息重新开始；原对话保持不变。</span>
      {r.snap ? (
        <>
          <label className="rwcheck" title={skipSummary || "包含命令与脚本修改的文件"}>
            <input
              type="checkbox"
              checked={r.restoreFiles}
              disabled={off}
              onChange={(e) => r.setRestoreFiles(e.target.checked)}
            />
            <span>
              同时恢复工作区快照（含脚本改动
              {r.snap.rec.skippedLarge.length ? ` · 跳过 ${r.snap.rec.skippedLarge.length} 个大文件` : ""}
              {r.snap.rec.skippedRepos?.length ? ` · 跳过 ${r.snap.rec.skippedRepos.length} 个里面的 Git 仓库` : ""}）
            </span>
          </label>
          <button type="button" className="act" disabled={off} onClick={() => r.onlySnapshot()}>
            {r.busy ? "计算差异…" : "仅恢复文件"}
          </button>
          {r.interrupted && (
            <button type="button" className="act" disabled={off} onClick={() => r.resumeInterrupted()}>
              继续上次中断的恢复
            </button>
          )}
        </>
      ) : (
        changes.length > 0 && (
          <>
            <label className="rwcheck">
              <input
                type="checkbox"
                checked={r.restoreFiles}
                disabled={off}
                onChange={(e) => r.setRestoreFiles(e.target.checked)}
              />
              <span>
                同时恢复之后的 {changes.length} 处改动（{files.length} 个文件）
              </span>
            </label>
            <button type="button" className="act" disabled={off} onClick={() => r.onlyChanges(changes.length, files)}>
              仅恢复文件
            </button>
          </>
        )
      )}
      <button className="act" onClick={onCancel}>
        取消
      </button>
    </div>
  );
}
