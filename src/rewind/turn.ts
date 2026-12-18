// 一轮改了哪些文件：比较这一轮开始前和结束后的两份快照。只读，不占项目锁，不拖慢拍快照。
import * as native from "../native";
import type { SnapshotRecord, TurnChanges, TurnFile } from "./types";
import { REPO_REL, gitEnv, resolveWorkTree } from "./repository";
import { parseDiffNameStatusZ } from "./restore";
import { listSnapshots, pickSnapshot } from "./snapshots";

/** 几十轮一起问时快照清单只读一次。rev 变了（又拍了一份）就重读 */
let listing: { key: string; list: Promise<SnapshotRecord[]> } | null = null;
/** 比较过的：快照不会再变，存下来不重跑 */
const done = new Map<string, Promise<TurnFile[]>>();

/** 找不到这一轮开始或结束时的快照，返回 null。near：前后两条消息的时间，没记下接在哪条后面的快照，只算给离得近的那一轮 */
export async function turnChanges(q: {
  folder: string;
  session: string;
  atMs: number;
  mark?: string | null;
  near: number[];
  rev: number;
}): Promise<TurnChanges | null> {
  const key = `${q.folder}\n${q.rev}`;
  if (listing?.key !== key) listing = { key, list: listSnapshots(q.folder) };
  const list = await listing.list;
  const snap = pickSnapshot(list, q.session, q.atMs, q.mark);
  if (!snap?.afterTurnTree) return null;
  if (
    (snap.turnMark ?? null) !== q.mark &&
    q.near.some((ms) => Math.abs(snap.atMs - ms) < Math.abs(snap.atMs - q.atMs))
  )
    return null;
  const range = { from: snap.tree, to: snap.afterTurnTree };
  let files = done.get(snap.id);
  if (!files) {
    files = range.from === range.to ? Promise.resolve([]) : diffTrees(q.folder, range.from, range.to);
    done.set(snap.id, files);
    files.catch(() => done.delete(snap.id));
  }
  return { ...range, startMs: snap.atMs, endMs: snap.afterTurnAtMs ?? Date.now(), files: await files };
}

async function repoOf(folder: string) {
  const ctx = await resolveWorkTree(folder);
  if (!ctx.ok) throw new Error(ctx.error);
  return { cwd: ctx.real, env: gitEnv(`${ctx.dataDir}/${REPO_REL(ctx.projectId)}`, ctx.real) };
}

async function diffTrees(folder: string, from: string, to: string): Promise<TurnFile[]> {
  const opts = { ...(await repoOf(folder)), maxOutput: 8 << 20 };
  const [names, nums] = await Promise.all(
    ["--name-status", "--numstat"].map((how) => native.runGit(["diff", how, "-M", "-z", from, to], opts)),
  );
  if (names.code !== 0) throw new Error(names.stderr.trim() || `git diff ${names.code}`);
  // 1\t2\t路径\0；改名是 1\t2\t\0旧\0新\0；不是文本的写成 -\t-
  const lines = new Map<string, [number, number] | null>(),
    parts = nums.stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i]);
    if (!m) continue;
    const path = m[3] || parts[(i += 2)];
    lines.set(path, m[1] === "-" ? null : [Number(m[1]), Number(m[2])]);
  }
  return parseDiffNameStatusZ(names.stdout).map((f) => ({ ...f, lines: lines.get(f.path) ?? null }));
}

/** 一个文件在这一轮前后的内容。太大的、不是文本的返回 null */
export async function turnFileText(
  folder: string,
  range: { from: string; to: string },
  f: TurnFile,
): Promise<{ old: string | null; new: string } | null> {
  if (!f.lines) return null;
  const opts = { ...(await repoOf(folder)), maxOutput: 1 << 20 };
  const read = async (tree: string, path: string) => {
    const r = await native.runGit(["cat-file", "blob", `${tree}:${path}`], opts);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `git cat-file ${r.code}`);
    return r.truncated ? null : r.stdout;
  };
  const [a, b] = await Promise.all([
    f.status === "A" ? "" : read(range.from, f.oldPath ?? f.path),
    f.status === "D" ? "" : read(range.to, f.path),
  ]);
  return a === null || b === null ? null : { old: f.status === "A" ? null : a, new: b };
}
