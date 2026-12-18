import type { SnapshotRecord, RestoreDiffItem, RestorePreview } from "./types";

/** 将快照跳过信息（被忽略文件 + 超限大文件）格式化为简短可读说明。 */
export function formatSnapshotSkipSummary(
  s: Pick<SnapshotRecord, "skippedLarge" | "skippedRepos" | "skippedIgnoredCount" | "skippedIgnoredSample">,
): string {
  const parts: string[] = [];
  if (s.skippedIgnoredCount > 0) {
    const sample = s.skippedIgnoredSample.slice(0, 3).join("、");
    parts.push(`跳过 ${s.skippedIgnoredCount} 项被忽略的文件或文件夹${sample ? `（如 ${sample}）` : ""}`);
  }
  if (s.skippedLarge.length > 0) {
    const sample = s.skippedLarge
      .slice(0, 3)
      .map((f) => `${f.path} (${(f.size / (1024 * 1024)).toFixed(1)} MB)`)
      .join("、");
    parts.push(`跳过 ${s.skippedLarge.length} 个超过上限的大文件：${sample}`);
  }
  if (s.skippedRepos?.length)
    parts.push(`跳过 ${s.skippedRepos.length} 个里面的 Git 仓库：${s.skippedRepos.slice(0, 3).join("、")}`);
  return parts.join("；");
}

/** 将恢复预览 Diff 格式化为确认框正文。 */
export function formatRestoreConfirmBody(preview: RestorePreview): string {
  const lines: string[] = [];
  if (preview.protectedConflicts.length > 0) {
    lines.push(
      `⛔ 检测到 ${preview.protectedConflicts.length} 项受保护文件冲突（当前已超限、被忽略或在里面的 Git 仓库里，未进入备份），无法直接覆盖：`,
    );
    for (const c of preview.protectedConflicts.slice(0, 6)) {
      lines.push(
        `• ${c.protectedPath}（${c.reason === "large" ? "超限大文件" : c.reason === "repo" ? "里面的 Git 仓库" : "被忽略文件"}，与快照内 ${c.path} 冲突）`,
      );
    }
    lines.push("请先手动备份或移走上述文件后再尝试恢复。\n");
  }
  if (!preview.diffs.length) {
    lines.push("当前工作区与该轮次快照完全一致，没有需要恢复的文件差异。");
  } else {
    lines.push(`恢复前会先备份当前现场，共涉及 ${preview.diffs.length} 项文件变化：`);
    if (preview.manualCount > 0) {
      lines.push(`⚠ 其中 ${preview.manualCount} 项在你停下对话后被手动修改过，恢复将会覆盖这些改动！`);
    }
    if (preview.otherSessionCount > 0) {
      lines.push(`⚠ 其中 ${preview.otherSessionCount} 项同时被当前目录里的其他对话改过。`);
    }
    const labelOf = (d: RestoreDiffItem) => {
      const tag =
        d.status === "A"
          ? "将删除(新增)"
          : d.status === "D"
            ? "将恢复(已删)"
            : d.status === "R"
              ? "将改回原名"
              : "将还原(修改)";
      const name = d.status === "R" && d.oldPath ? `${d.path} → ${d.oldPath}` : d.path;
      const flags = [d.manual ? "⚠ 手动修改" : "", d.otherSession ? "其他对话改过" : ""].filter(Boolean);
      return `• [${tag}] ${name}${flags.length ? `（${flags.join("，")}）` : ""}`;
    };
    for (const d of preview.diffs.slice(0, 15)) lines.push(labelOf(d));
    if (preview.diffs.length > 15) lines.push(`… 其余 ${preview.diffs.length - 15} 项`);
  }
  const skipInfo = formatSnapshotSkipSummary(preview);
  if (skipInfo) lines.push(`\n快照未包含：${skipInfo}（恢复不会改动这些文件）`);
  return lines.join("\n");
}
