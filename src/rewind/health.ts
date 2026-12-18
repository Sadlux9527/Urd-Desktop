import * as native from "../native";
import { JOURNAL_REL, projectSnapId, readMeta, REPO_REL } from "./repository";
import type { RestoreJournal, SnapshotMetaFile } from "./types";

interface RepoSize {
  sizeBytes: number;
  tempPackCount?: number;
  tempPackBytes?: number;
}
interface Entry {
  name: string;
  type: string;
  size?: number;
}

export interface HealthRow extends Pick<SnapshotMetaFile, "lastAttempt" | "lastTurnEndError"> {
  id: string;
  folder: string;
  hasRepo: boolean;
  orphan: boolean;
  missingRepo: boolean;
  unreadable: boolean;
  interrupted: boolean;
  coolingUntil?: number;
  lastSuccess?: number;
  turns: number;
  earliest?: number;
  latest?: number;
  backups: number;
  size?: RepoSize | null;
}

export function priority(row: HealthRow) {
  if (row.lastAttempt?.ok === false) return 2;
  return row.orphan ||
    row.missingRepo ||
    row.unreadable ||
    row.interrupted ||
    row.coolingUntil ||
    row.lastTurnEndError ||
    row.size === null ||
    row.size?.tempPackCount
    ? 1
    : 0;
}

export async function snapshotHealth(folders: string[]) {
  const dataDir = (await native.hello())?.dataDir;
  if (!dataDir) return null;
  const [disk, listing] = await Promise.all([
    native.call<{ freeBytes: number; totalBytes?: number }>("fs.usage", { path: dataDir }).catch(() => null),
    native.call<{ entries: Entry[] }>("fs.list", { path: "snapshots" }).catch((error) => {
      if (error.message === "文件夹不存在") return { entries: [] };
      throw error;
    }),
  ]);
  const ids = new Set<string>(),
    files = new Set<string>();
  let metadataBytes = 0;
  for (const { name, type, size } of listing.entries) {
    const match = type === "dir" ? /^(.+)\.git$/.exec(name) : /^(.+)\.(?:meta|journal)\.json$/.exec(name);
    if (!match) continue;
    ids.add(match[1]);
    files.add(name);
    if (type === "file") metadataBytes += size ?? 0;
  }
  const added = new Map<string, string>();
  await Promise.all(
    folders.map(async (folder) => {
      const st = await native.stat(folder).catch(() => null);
      // 目录不在了就只能用设置里存的路径算 id：Windows 上存的是反斜杠，原生给的是正斜杠，统一了才对得上同一个仓库
      const id = projectSnapId((st?.realpath || st?.path || folder).replace(/\\/g, "/").replace(/\/+$/, "") || "/");
      added.set(id, folder);
      ids.add(id);
    }),
  );
  const rows = await Promise.all(
    [...ids].map(async (id): Promise<HealthRow> => {
      const hasRepo = files.has(`${id}.git`),
        hasMeta = files.has(`${id}.meta.json`);
      const meta = hasMeta ? await readMeta(dataDir, id, "", true).catch(() => null) : null;
      const hasJournal = files.has(`${id}.journal.json`);
      const journal = hasJournal
        ? await native
            .readText(`${dataDir}/${JOURNAL_REL(id)}`, 256 * 1024)
            .then((text) => JSON.parse(text) as RestoreJournal)
            .catch(() => null)
        : null;
      const snapshots = meta?.snapshots ?? [];
      const starts = snapshots.filter((s) => s.kind === "turn");
      const times = hasRepo ? starts.filter((s) => s.session).map((s) => s.atMs) : [];
      return {
        id,
        folder: meta?.folder || journal?.folder || added.get(id) || "",
        hasRepo,
        orphan: hasRepo && !hasMeta,
        missingRepo: !hasRepo && snapshots.length > 0,
        unreadable: (hasMeta && !meta) || (hasJournal && !journal),
        interrupted: !!journal && journal.stage !== "done",
        coolingUntil: meta?.gcBackoffUntilMs && meta.gcBackoffUntilMs > Date.now() ? meta.gcBackoffUntilMs : undefined,
        lastAttempt: meta?.lastAttempt,
        lastTurnEndError: meta?.lastTurnEndError,
        lastSuccess: starts.at(-1)?.atMs,
        turns: times.length,
        earliest: times.length ? Math.min(...times) : undefined,
        latest: times.length ? Math.max(...times) : undefined,
        backups: hasRepo ? snapshots.filter((s) => s.kind === "pre-restore").length : 0,
      };
    }),
  );
  rows.sort((a, b) => priority(b) - priority(a));
  return { dataDir, disk, metadataBytes, rows };
}

export type SnapshotHealth = NonNullable<Awaited<ReturnType<typeof snapshotHealth>>>;

// 已发给原生的遍历不能撤回。刷新或重开时沿用两个队列，旧页面不再派下一项。
const lanes = [Promise.resolve(), Promise.resolve()];
export function measureRepos(health: SnapshotHealth, signal: AbortSignal, update: (row: HealthRow) => void) {
  const repos = health.rows.filter((r) => r.hasRepo).values();
  lanes.forEach((lane, i) => {
    lanes[i] = lane
      .then(async () => {
        for (const row of repos) {
          if (signal.aborted) return;
          const size = await native
            .call<RepoSize>("fs.usage", {
              path: health.dataDir,
              sizeOf: `${health.dataDir}/${REPO_REL(row.id)}`,
            })
            .catch(() => null);
          if (!signal.aborted) update({ ...row, size });
        }
      })
      .catch(() => {}); // 一次出错不能把这条队列永远堵死
  });
}
