import { useEffect, useState } from "react";
import { measureRepos, priority, snapshotHealth, type HealthRow, type SnapshotHealth } from "../../rewind/health";
import { useC2 } from "../../store";
import { DEFAULT_MIN_FREE_BYTES } from "../../rewind/types";

const when = (ms: number) => new Date(ms).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" });
function bytes(n: number) {
  const unit = n >= 1024 ** 3 ? 3 : n >= 1024 ** 2 ? 2 : n >= 1024 ? 1 : 0;
  return `${Number((n / 1024 ** unit).toFixed(1))} ${["B", "KB", "MB", "GB"][unit]}`;
}
function total({ rows, metadataBytes }: SnapshotHealth) {
  if (rows.some((r) => r.hasRepo && r.size === undefined)) return "计算中…";
  if (rows.some((r) => r.size === null)) return "部分仓库无法计算";
  return bytes(rows.reduce((sum, r) => sum + (r.size?.sizeBytes ?? 0), metadataBytes));
}

function Workspace({ row }: { row: HealthRow }) {
  const { lastAttempt: attempt, lastTurnEndError: end, size } = row;
  const name = row.folder || row.id;
  return (
    <article className="set-block" aria-label={name}>
      <div className="set-t">{name}</div>
      <div>
        {row.orphan && <div className="set-d bad">孤儿仓库：没有快照元数据，无法还原。</div>}
        {row.missingRepo && <div className="set-d bad">找不到快照仓库，无法还原。</div>}
        {row.unreadable && <div className="set-d bad">快照记录读取失败</div>}
        {attempt ? (
          attempt.ok ? (
            <div className="set-d">最近轮初快照成功 · {when(attempt.atMs)}</div>
          ) : (
            <div className="p-err">
              轮初快照连续 {attempt.streak} 轮未拍到 · {when(attempt.atMs)}
              <br />
              {attempt.reason}
            </div>
          )
        ) : row.lastSuccess ? (
          <div className="set-d">最近一次成功拍到 · {when(row.lastSuccess)}</div>
        ) : (
          !row.orphan && !row.unreadable && <div className="set-d">尚未拍过轮初快照</div>
        )}
        {end && (
          <div className="set-d bad">
            轮末存档已跳过（{when(end.atMs)}）：{end.reason}
          </div>
        )}
        {row.interrupted && <div className="set-d bad">有中断的恢复</div>}
        {row.coolingUntil && <div className="set-d bad">清理冷却中，直到 {when(row.coolingUntil)}</div>}
        {!!size?.tempPackCount && (
          <div className="set-d bad">
            发现 {size.tempPackCount} 个临时打包文件（{bytes(size.tempPackBytes ?? 0)}）
          </div>
        )}
        <div className="set-d">
          可还原 {row.turns} 轮
          {row.earliest !== undefined &&
            row.latest !== undefined &&
            (row.earliest === row.latest
              ? `（${when(row.latest)}）`
              : `（最早 ${when(row.earliest)} — 最新 ${when(row.latest)}）`)}{" "}
          · 恢复前备份 {row.backups} 份
        </div>
        <div className="set-d">
          {row.hasRepo
            ? `仓库 ${size === null ? "无法计算" : size ? bytes(size.sizeBytes) : "计算中…"}`
            : "没有快照仓库"}
        </div>
      </div>
    </article>
  );
}

export function SnapshotsTab() {
  const [revision, refresh] = useState(0);
  const [health, setHealth] = useState<SnapshotHealth>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setHealth(undefined);
    setError("");
    snapshotHealth(useC2.getState().prefs.folders)
      .then((result) => {
        if (signal.aborted) return;
        if (!result) return setError("原生通道不可用");
        setHealth(result);
        measureRepos(result, signal, (row) =>
          setHealth(
            (prev) =>
              prev && {
                ...prev,
                rows: prev.rows.map((r) => (r.id === row.id ? row : r)).sort((a, b) => priority(b) - priority(a)),
              },
          ),
        );
      })
      .catch((e) => {
        if (!signal.aborted) setError(e.message || String(e));
      });
    return () => controller.abort();
  }, [revision]);

  if (error.includes("原生通道不可用")) return <div className="set-d">这个窗口连不上本机，读不了工作区快照状态。</div>;
  const disk = health?.disk;
  return (
    <div className="set-pane" style={{ overflowWrap: "anywhere" }}>
      <div className="set-row">
        <div className="set-meta">
          {health ? (
            <>
              <div className="set-t">快照总占用 {total(health)}</div>
              <div className={disk && disk.freeBytes < DEFAULT_MIN_FREE_BYTES ? "set-d bad" : "set-d"}>
                {disk
                  ? `所在磁盘剩余 ${bytes(disk.freeBytes)}${disk.totalBytes ? ` / 共 ${bytes(disk.totalBytes)}` : ""}`
                  : "无法读取磁盘余量"}
              </div>
            </>
          ) : error ? (
            <div className="set-d bad">读取快照失败：{error}</div>
          ) : (
            "读取中…"
          )}
        </div>
        <div className="set-ctl">
          <button type="button" className="ghost" onClick={() => refresh((v) => v + 1)}>
            刷新
          </button>
        </div>
      </div>
      <div className="set-d">要还原文件，请在对话里找到对应消息，点消息下方的「从这里重来」。</div>
      {health?.rows.length === 0 && <div className="set-d">还没有工作区或快照。</div>}
      {health?.rows.map((row) => (
        <Workspace key={row.id} row={row} />
      ))}
    </div>
  );
}
