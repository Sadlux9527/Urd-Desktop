// 工作区快照：真的 Git、真的文件，只有原生通道是假的（照 src-tauri/src/native 的返回写）。
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import test from "node:test";

// 源码里引用别的文件不写扩展名，Node 自己找不到
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});

// 和原生 shown() 一样：Windows 上给页面的路径一律用 /（快照仓库名、盘点 id 都从这个路径算）
const slash = (p) => (process.platform === "win32" ? p.replaceAll("\\", "/") : p);
const root = slash(realpathSync(mkdtempSync(join(tmpdir(), "urd-snapshot-"))));
const dataDir = slash(join(root, "data"));
mkdirSync(dataDir);
test.after(() => rmSync(root, { recursive: true, force: true }));

// 非 0 时代替原生给「列未跟踪文件」那条命令的输出上限，用来造出列表被截断，不用真建几十万个文件
let procCap = 0;
let usageOverride = null;
let procHook = null;
// 非空时代替原生报文件大小（返回数字就用它），用来造出几 GB 的工作区，不用真写那么多字节
let statSize = null;
const OTHERS = "ls-files --others --exclude-standard -z";
const inData = (p) => (isAbsolute(p) ? p : join(dataDir, p));
const ops = {
  hello: () => ({ dataDir, ops: [], limits: { readMax: 8 << 20 } }),
  // 和 fs.rs 一样：isLink 看链接本身，type 看链接指向的东西
  "fs.stat": ({ path }) => {
    const p = path === "~" ? homedir() : path,
      lst = lstatSync(p, { throwIfNoEntry: false });
    if (!lst) return { exists: false, path: slash(p) };
    const st = statSync(p, { throwIfNoEntry: false }) ?? lst;
    return {
      exists: true,
      path: slash(p),
      realpath: slash(realpathSync(p)),
      type: st.isDirectory() ? "dir" : "file",
      isLink: lst.isSymbolicLink(),
      size: statSize?.(p) ?? st.size,
      mtimeMs: st.mtimeMs,
    };
  },
  "fs.list": ({ path }) => ({
    entries: readdirSync(inData(path), { withFileTypes: true }).map((e) => ({
      name: e.name,
      type: e.isDirectory() ? "dir" : "file",
    })),
  }),
  "fs.read": ({ path }) => {
    const b = readFileSync(path);
    return { b64: b.toString("base64"), offset: 0, length: b.length, size: b.length, eof: true, mtimeMs: 0 };
  },
  "fs.write": ({ path, text }) => {
    mkdirSync(dirname(inData(path)), { recursive: true });
    writeFileSync(inData(path), text);
    return { path, length: text.length };
  },
  "fs.remove": ({ path }) => rmSync(inData(path), { recursive: true }),
  "fs.usage": (a) => (usageOverride ? usageOverride(a) : { freeBytes: 1e12, sizeBytes: 0 }),
  // 和 tree.rs 一样：整棵树里大于 minBytes 的普通文件，跳过 .git 和 skip 里的路径，分隔符一律用 /；repos 是里面有 .git 的子目录；
  // smallBytes 是不大于 minBytes、也不在里面的仓库里的文件总大小
  "fs.large": ({ path, minBytes, skip = [] }) => {
    const skipped = (rel) => skip.some((s) => (s.endsWith("/") ? rel.startsWith(s) : rel === s));
    const all = readdirSync(path, { recursive: true, withFileTypes: true })
      .map((e) => ({ e, rel: relative(path, join(e.parentPath, e.name)).split(sep).join("/") }))
      .filter(({ rel }) => !rel.split("/").slice(0, -1).includes(".git") && !skipped(rel));
    const repos = all
      .filter(({ rel }) => rel.endsWith("/.git") || rel === ".git")
      .map(({ rel }) => rel.slice(0, -4))
      .filter(Boolean);
    const sized = all
      .filter(({ e, rel }) => e.isFile() && !rel.split("/").includes(".git"))
      .map(({ e, rel }) => ({ path: rel, size: statSync(join(e.parentPath, e.name)).size }));
    return {
      files: sized.filter((f) => f.size > minBytes),
      repos,
      smallBytes: sized
        .filter((f) => f.size <= minBytes && !repos.some((r) => f.path.startsWith(r)))
        .reduce((sum, f) => sum + f.size, 0),
    };
  },
  "fs.pruneDirs": () => null,
  // 和 proc.rs 一样：输出默认收 1 MB，最多 8 MB，超出部分丢掉并标 truncated
  "proc.run": ({ args, cwd, env, maxOutput }) => {
    const hooked = procHook?.({ args, cwd, env, maxOutput });
    if (hooked) return hooked;
    const cap =
      (procCap && args.join(" ") === OTHERS && procCap) || Math.min(Math.max(maxOutput ?? 1 << 20, 1024), 8 << 20);
    const r = spawnSync("git", args, { cwd, env: { ...process.env, ...env }, maxBuffer: 64 << 20 });
    const truncated = r.stdout.length > cap || r.stderr.length > cap;
    return {
      code: r.status,
      signal: 0,
      stdout: r.stdout.subarray(0, cap).toString("utf8"),
      stderr: r.stderr.subarray(0, cap).toString("utf8"),
      truncated,
      timedOut: false,
      ms: 1,
    };
  },
};
globalThis.window = {
  webkit: { messageHandlers: { c2native: { postMessage: async ({ op, ...args }) => ops[op](args) } } },
};
const {
  restoreToSnapshot,
  takeSnapshot,
  pruneSnapshots,
  listSnapshots,
  markTurnEnd,
  formatSnapshotSkipSummary,
  projectSnapId,
} = await import("../../src/rewind.ts");

let n = 0;
const metaPath = (dir) => join(dataDir, "snapshots", `${projectSnapId(dir)}.meta.json`);
const metaOf = (dir) => JSON.parse(readFileSync(metaPath(dir), "utf8"));

test("首次磁盘不足不建仓，建仓失败累计，备份不改轮初状态，拍成功归零", async () => {
  const dir = project({ a: "1" });
  await assert.rejects(takeSnapshot(dir, { minFreeBytes: 2e12 }), /磁盘空间不足/);
  assert.equal(existsSync(join(dataDir, "snapshots", `${projectSnapId(dir)}.git`)), false);
  assert.equal(metaOf(dir).lastAttempt.code, "low-disk");
  procHook = ({ args }) => (args[0] === "init" ? { code: 1, stderr: "init failed" } : null);
  try {
    await assert.rejects(takeSnapshot(dir), /初始化快照仓库失败/);
    const fresh = project({});
    await assert.rejects(takeSnapshot(fresh), /初始化快照仓库失败/);
    assert.equal(metaOf(fresh).lastAttempt.streak, 1);
  } finally {
    procHook = null;
  }
  const failed = metaOf(dir).lastAttempt;
  assert.equal(failed.ok, false);
  assert.equal(failed.streak, 2);
  assert.match(failed.reason, /初始化快照仓库失败/);
  await takeSnapshot(dir, { kind: "pre-restore" });
  assert.deepEqual(metaOf(dir).lastAttempt, failed);
  await takeSnapshot(dir);
  assert.equal(metaOf(dir).lastAttempt.ok, true);
  assert.equal(metaOf(dir).lastAttempt.streak, 0);
});

test("盘点孤儿仓库、未拍工作区、冷却和恢复中断，备份和未绑定不算轮次", async () => {
  const { snapshotHealth } = await import("../../src/rewind/health.ts");
  const dir = project({ a: "1" }),
    fresh = project({});
  const snap = await takeSnapshot(dir, { session: "s" });
  await takeSnapshot(dir);
  await takeSnapshot(dir, { kind: "pre-restore" });
  mkdirSync(join(dataDir, "snapshots", "orphan.git"));
  writeFileSync(metaPath(dir), JSON.stringify({ ...metaOf(dir), gcBackoffUntilMs: Date.now() + 3600000 }));
  writeFileSync(
    join(dataDir, "snapshots", `${snap.projectId}.journal.json`),
    JSON.stringify({ folder: dir, stage: "checkout" }),
  );
  const { rows } = await snapshotHealth([fresh, dir]);
  assert.ok(rows.some((r) => r.id === "orphan" && r.orphan));
  assert.ok(rows.some((r) => r.folder === fresh && !r.hasRepo && !r.lastAttempt));
  const row = rows.find((r) => r.folder === dir);
  assert.ok(row.interrupted && row.coolingUntil);
  assert.equal(row.turns, 1);
  assert.equal(row.earliest, snap.atMs);
  assert.equal(row.backups, 1);
  rmSync(join(dataDir, "snapshots", "orphan.git"), { recursive: true });
});

test("工作区目录不在了、设置里存的是反斜杠路径（Windows），盘点不拆成两行", async () => {
  const { snapshotHealth } = await import("../../src/rewind/health.ts");
  const dir = project({ a: "1" });
  await takeSnapshot(dir, { session: "s" });
  rmSync(dir, { recursive: true });
  const { rows } = await snapshotHealth([dir.replaceAll("/", "\\") + "\\"]);
  assert.equal(rows.filter((r) => r.folder === dir || r.folder.includes("\\")).length, 1);
});
function project(files) {
  const dir = slash(join(root, `p${++n}`));
  mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}
async function restore(dir, id) {
  const r = await restoreToSnapshot(dir, id);
  assert.ok(r.ok, r.error);
}
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, stdio: "pipe" });

test("恢复出来的文件和拍的时候一个字节都不差，不受 .gitattributes 影响", async () => {
  const dir = project({
    ".gitattributes": "* text eol=lf\n*.id ident\n",
    "a.txt": "一\r\n二\r\n",
    "v.id": "$Id: 手写的 $\n",
  });
  const snap = await takeSnapshot(dir);
  writeFileSync(join(dir, "a.txt"), "改了\n");
  writeFileSync(join(dir, "v.id"), "改了\n");
  await restore(dir, snap.id);
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "一\r\n二\r\n");
  assert.equal(readFileSync(join(dir, "v.id"), "utf8"), "$Id: 手写的 $\n");
});

test("以前拍过快照的项目：已经收进索引的文件也改成按字节存", async () => {
  const dir = project({ ".gitattributes": "* text eol=lf\n", "a.txt": "一\r\n" });
  const first = await takeSnapshot(dir);
  // 装成旧版本留下的快照仓库：没有 info/attributes，索引里是换过行的内容
  const repo = join(dataDir, "snapshots", `${first.projectId}.git`);
  rmSync(join(repo, "info/attributes"), { force: true });
  rmSync(join(repo, "c2-index"));
  execFileSync("git", ["add", "-A", "."], {
    cwd: dir,
    env: { ...process.env, GIT_DIR: repo, GIT_WORK_TREE: dir, GIT_INDEX_FILE: join(repo, "c2-index") },
    stdio: "pipe",
  });
  const snap = await takeSnapshot(dir);
  writeFileSync(join(dir, "a.txt"), "改了\n");
  await restore(dir, snap.id);
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "一\r\n");
});

test("项目里面还有别的 Git 仓库：其余文件照样拍，说明哪些没收", async () => {
  const dir = project({ "a.txt": "原来" });
  for (const name of ["新建的", "提交过的"]) {
    const sub = join(dir, name);
    mkdirSync(sub);
    git(sub, "init", "-q");
    writeFileSync(join(sub, "x"), "x");
  }
  git(join(dir, "提交过的"), "add", ".");
  git(join(dir, "提交过的"), "commit", "-qm", "x");
  for (let i = 0; i < 2; i++) {
    const snap = await takeSnapshot(dir);
    assert.deepEqual([...snap.skippedRepos].sort(), ["提交过的/", "新建的/"]);
    assert.match(formatSnapshotSkipSummary(snap), /跳过 2 个里面的 Git 仓库/);
    writeFileSync(join(dir, "a.txt"), "改了");
    await restore(dir, snap.id);
    assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "原来");
    assert.equal(readFileSync(join(dir, "新建的", "x"), "utf8"), "x");
  }
});

test("快照里的文件现在落在里面的 Git 仓库里：那里有同名文件就拦，不盖掉那个仓库的文件", async () => {
  const dir = project({ "a.txt": "原来" });
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "a.txt"), "快照里的");
  const old = await takeSnapshot(dir);
  // 删掉再拍一次，快照索引里就没有 sub/ 了；之后同名位置建成另一个仓库
  rmSync(join(dir, "sub"), { recursive: true });
  await takeSnapshot(dir);
  mkdirSync(join(dir, "sub"));
  git(join(dir, "sub"), "init", "-q");
  writeFileSync(join(dir, "sub", "a.txt"), "仓库里现在的");
  const blocked = await restoreToSnapshot(dir, old.id);
  assert.equal(blocked.ok, false);
  assert.deepEqual(
    blocked.conflicts.map((c) => c.path),
    ["sub/a.txt"],
  );
  assert.match(blocked.error, /Git 仓库/);
  assert.equal(readFileSync(join(dir, "sub", "a.txt"), "utf8"), "仓库里现在的");
});

test("未跟踪文件多到列表被截断：后面的 Git 仓库照样认出来，不让快照整个失败", async () => {
  const dir = project({ "a.txt": "原来" });
  mkdirSync(join(dir, "aa"));
  for (let i = 0; i < 400; i++) writeFileSync(join(dir, "aa", `${"f".repeat(40)}${i}`), "");
  mkdirSync(join(dir, "zz"));
  git(join(dir, "zz"), "init", "-q");
  writeFileSync(join(dir, "zz", "x"), "x");
  procCap = 4096;
  try {
    const snap = await takeSnapshot(dir);
    assert.deepEqual(snap.skippedRepos, ["zz/"]);
  } finally {
    procCap = 0;
  }
});

test("被忽略的文件夹里文件很多：照样拍，说明里按文件夹算", async () => {
  const dir = project({ ".gitignore": "build/\n", "a.txt": "原来" });
  // 一个个列出来远超 4 MB，和 node_modules、target 一样
  const deep = join(dir, "build", ...Array.from({ length: 3 }, (_, i) => `${i}`.repeat(200)));
  mkdirSync(deep, { recursive: true });
  for (let i = 0; i < 7000; i++) writeFileSync(join(deep, `f${i}`), "");
  const snap = await takeSnapshot(dir);
  assert.deepEqual(snap.skippedIgnoredSample, ["build/"]);
  assert.match(formatSnapshotSkipSummary(snap), /build\//);
  writeFileSync(join(dir, "a.txt"), "改了");
  await restore(dir, snap.id);
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "原来");
});

test("被忽略的文件夹里的大文件不算「超过上限的大文件」", async () => {
  const dir = project({ ".gitignore": "build/\n", "big.bin": "x".repeat(2000) });
  mkdirSync(join(dir, "build"));
  writeFileSync(join(dir, "build", "out.bin"), "x".repeat(2000));
  const snap = await takeSnapshot(dir, { maxFileBytes: 1000 });
  assert.deepEqual(
    snap.skippedLarge.map((f) => f.path),
    ["big.bin"],
  );
});

test("快照里的文件现在落在被忽略的文件夹里：那里有同名文件才拦，没有就照常恢复", async () => {
  const dir = project({ "a.txt": "原来" });
  mkdirSync(join(dir, "build"));
  writeFileSync(join(dir, "build", "a.txt"), "快照里的");
  const old = await takeSnapshot(dir);
  rmSync(join(dir, "build"), { recursive: true });
  await takeSnapshot(dir);
  writeFileSync(join(dir, ".gitignore"), "build/\n");
  mkdirSync(join(dir, "build"));
  writeFileSync(join(dir, "build", "a.txt"), "现在的");
  const blocked = await restoreToSnapshot(dir, old.id);
  assert.equal(blocked.ok, false);
  assert.deepEqual(
    blocked.conflicts.map((c) => c.path),
    ["build/a.txt"],
  );
  assert.equal(readFileSync(join(dir, "build", "a.txt"), "utf8"), "现在的");

  rmSync(join(dir, "build", "a.txt"));
  writeFileSync(join(dir, "build", "b.txt"), "别的");
  await restore(dir, old.id);
  assert.equal(readFileSync(join(dir, "build", "a.txt"), "utf8"), "快照里的");
  assert.equal(readFileSync(join(dir, "build", "b.txt"), "utf8"), "别的");
});

/** 快照里有 build/ 下的这些文件，后来 build/ 被忽略、清空 */
async function ignoredLater(files) {
  const dir = project({ "a.txt": "原来" });
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const old = await takeSnapshot(dir);
  rmSync(join(dir, "build"), { recursive: true });
  await takeSnapshot(dir);
  writeFileSync(join(dir, ".gitignore"), "build/\n");
  mkdirSync(join(dir, "build"));
  return { dir, old };
}

test("被忽略的文件夹里半路有个指向文件夹的符号链接：拦下，不把链接换成实体文件夹", async () => {
  const { dir, old } = await ignoredLater({ "build/cache/a.txt": "快照里的" });
  const ext = join(root, `ext${n}`);
  mkdirSync(ext);
  writeFileSync(join(ext, "keep"), "链接那头的");
  symlinkSync(ext, join(dir, "build", "cache"), process.platform === "win32" ? "junction" : "dir");
  const blocked = await restoreToSnapshot(dir, old.id);
  assert.equal(blocked.ok, false);
  assert.deepEqual(
    blocked.conflicts.map((c) => c.path),
    ["build/cache/a.txt"],
  );
  assert.ok(lstatSync(join(dir, "build", "cache")).isSymbolicLink());
  assert.deepEqual(readdirSync(ext), ["keep"]);
});

test("被忽略的文件夹里要写文件的地方是个空文件夹：照常恢复，别的被忽略文件不动", async () => {
  const { dir, old } = await ignoredLater({ "build/out": "快照里的" });
  mkdirSync(join(dir, "build", "out"));
  writeFileSync(join(dir, "build", "other"), "别的");
  await restore(dir, old.id);
  assert.equal(readFileSync(join(dir, "build", "out"), "utf8"), "快照里的");
  assert.equal(readFileSync(join(dir, "build", "other"), "utf8"), "别的");
});

test("被忽略的文件夹里要写文件的地方是个有东西的文件夹：拦下", async () => {
  const { dir, old } = await ignoredLater({ "build/out": "快照里的" });
  mkdirSync(join(dir, "build", "out"));
  writeFileSync(join(dir, "build", "out", "x"), "现在的");
  const blocked = await restoreToSnapshot(dir, old.id);
  assert.equal(blocked.ok, false);
  assert.equal(readFileSync(join(dir, "build", "out", "x"), "utf8"), "现在的");
});

test("项目自己的 .git/info/exclude 后来排除了整个文件夹：之前收进快照的也拿掉", async () => {
  const dir = project({ "a.txt": "a" });
  git(dir, "init", "-q");
  mkdirSync(join(dir, "secret"));
  writeFileSync(join(dir, "secret", "x"), "x");
  assert.equal((await takeSnapshot(dir)).fileCount, 2);
  writeFileSync(join(dir, ".git", "info", "exclude"), "secret/\n");
  assert.equal((await takeSnapshot(dir)).fileCount, 1);
});

test("异常残留的 tmp_pack_*、tmp_idx_* 和 gc.pid 会自动清掉，不影响正式 pack 文件", async () => {
  const dir = project({ "a.txt": "v1" });
  const first = await takeSnapshot(dir);
  const repo = join(dataDir, "snapshots", `${first.projectId}.git`);
  const packDir = join(repo, "objects", "pack");
  mkdirSync(packDir, { recursive: true });
  const tmpPack = join(packDir, "tmp_pack_LEAKED1");
  const tmpIdx = join(packDir, "tmp_idx_LEAKED2");
  const realPack = join(packDir, "pack-keep.pack");
  const gcPid = join(repo, "gc.pid");
  writeFileSync(tmpPack, "junk");
  chmodSync(tmpPack, 0o444);
  writeFileSync(tmpIdx, "junk");
  writeFileSync(realPack, "real");
  writeFileSync(gcPid, "12345 host\n");

  await takeSnapshot(dir);
  assert.deepEqual(readdirSync(packDir), ["pack-keep.pack"]);
  assert.equal(lstatSync(gcPid, { throwIfNoEntry: false }), undefined);
});

test("大仓库只有松散对象时超限淘汰只跑 git prune，不触发全量 git gc", async () => {
  const dir = project({ "a.txt": "v1" });
  const gitOps = [];
  for (let i = 0; i < 3; i++) {
    writeFileSync(join(dir, "a.txt"), `v${i}`);
    await takeSnapshot(dir, { skipPrune: true });
  }
  usageOverride = () => ({ freeBytes: 1e12, sizeBytes: 1024 * 1024 * 1024 });
  procHook = ({ args }) => {
    gitOps.push(args[0]);
    return null;
  };
  try {
    writeFileSync(join(dir, "a.txt"), "v3");
    await takeSnapshot(dir, { maxRepoBytes: 1024 });
  } finally {
    usageOverride = null;
    procHook = null;
  }
  assert.ok(gitOps.includes("prune"), `期望执行 git prune，实际：${gitOps.join(",")}`);
  assert.ok(!gitOps.includes("gc"), `不应触发全量 git gc，实际：${gitOps.join(",")}`);
});

test("git gc 超时会立刻删掉遗留的 tmp_pack_* 并进入冷却期，不再每轮重复撞墙", async () => {
  const dir = project({ "a.txt": "v1" });
  const first = await takeSnapshot(dir, { skipPrune: true });
  const repo = join(dataDir, "snapshots", `${first.projectId}.git`);
  const packDir = join(repo, "objects", "pack");
  const metaPath = join(dataDir, "snapshots", `${first.projectId}.meta.json`);

  let gcCalls = 0;
  let lastGcEnv = null;
  procHook = ({ args, env }) => {
    if (args[0] !== "gc") return null;
    gcCalls++;
    lastGcEnv = env;
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(packDir, `tmp_pack_TIMEOUT_${gcCalls}`), "partial pack");
    return { code: -1, signal: 9, stdout: "", stderr: "", truncated: false, timedOut: true, ms: 120_000 };
  };
  try {
    // 1. 首次 gc 超时：立即清理残留 tmp_pack_*，并写入冷却截止时间
    const failed = await pruneSnapshots(dir, { forceGc: true });
    assert.equal(failed.ranGc, false);
    assert.equal(gcCalls, 1);
    assert.deepEqual(readdirSync(packDir), []);
    assert.equal(lastGcEnv.GIT_CONFIG_KEY_2, "gc.auto");
    assert.equal(lastGcEnv.GIT_CONFIG_VALUE_2, "0");

    const metaAfterFail = JSON.parse(readFileSync(metaPath, "utf8"));
    assert.ok(typeof metaAfterFail.gcBackoffUntilMs === "number" && metaAfterFail.gcBackoffUntilMs > Date.now());

    // 2. 冷却期内即便 snapsSinceGc >= 20 且存在旧 pack 文件也不再自动触发 gc
    writeFileSync(join(packDir, "pack-old.pack"), "old");
    metaAfterFail.snapsSinceGc = 25;
    writeFileSync(metaPath, JSON.stringify(metaAfterFail, null, 2));
    usageOverride = () => ({ freeBytes: 1e12, sizeBytes: 1024 * 1024 * 1024 });
    const cooled = await pruneSnapshots(dir, { maxRepoBytes: 1024 });
    assert.equal(cooled.ranGc, false);
    assert.equal(gcCalls, 1);
  } finally {
    usageOverride = null;
    procHook = null;
  }

  // 3. 手动 forceGc 成功执行后应清掉冷却标记
  rmSync(join(packDir, "pack-old.pack"), { force: true });
  const ok = await pruneSnapshots(dir, { forceGc: true });
  assert.equal(ok.ranGc, true);
  const metaAfterOk = JSON.parse(readFileSync(metaPath, "utf8"));
  assert.equal(metaAfterOk.gcBackoffUntilMs, undefined);
  assert.equal(metaAfterOk.snapsSinceGc, 0);
});

const snapRepoOf = (dir) => join(dataDir, "snapshots", `${projectSnapId(dir)}.git`);
const hashOf = (file) => execFileSync("git", ["hash-object", file]).toString().trim();
const repoHas = (repo, oid) => spawnSync("git", ["--git-dir", repo, "cat-file", "-e", oid]).status === 0;

test("淘汰掉的快照里超过 1 MB 的文件，不等全量 gc 也会从快照仓库里删掉", async () => {
  const dir = project({ "a.txt": "a" });
  const big = (seed) => Buffer.alloc(1536 * 1024, seed);
  writeFileSync(join(dir, "big.bin"), big(1));
  const oldBlob = hashOf(join(dir, "big.bin"));
  const first = await takeSnapshot(dir, { skipPrune: true });
  for (let i = 2; i <= 5; i++) {
    writeFileSync(join(dir, "big.bin"), big(i));
    await takeSnapshot(dir, { skipPrune: true });
  }
  const r = await pruneSnapshots(dir, { maxSnapshots: 3 });
  assert.ok(r.removedIds.includes(first.id));
  assert.equal(r.ranGc, false);
  assert.equal(repoHas(snapRepoOf(dir), oldBlob), false);
});

test("一次要存的文件超过上限：不拍快照、不写进仓库，提示用 .gitignore 排除；被忽略的和里面的仓库不算", async () => {
  const dir = project({ "a.txt": "a" });
  mkdirSync(join(dir, "资料"));
  writeFileSync(join(dir, "资料", "1.pdf"), Buffer.alloc(4000, 1));
  writeFileSync(join(dir, "资料", "2.pdf"), Buffer.alloc(4000, 2));
  await assert.rejects(takeSnapshot(dir, { maxCaptureBytes: 6000 }), /\.gitignore/);
  assert.deepEqual(await listSnapshots(dir), []);
  assert.equal(repoHas(snapRepoOf(dir), hashOf(join(dir, "资料", "1.pdf"))), false);

  writeFileSync(join(dir, ".gitignore"), "资料/\n");
  mkdirSync(join(dir, "sub"));
  git(join(dir, "sub"), "init", "-q");
  writeFileSync(join(dir, "sub", "x.bin"), Buffer.alloc(8000, 3));
  assert.equal((await takeSnapshot(dir, { maxCaptureBytes: 6000 })).fileCount, 2);

  // 后来一次放进来很多：照样拦
  writeFileSync(join(dir, "b.bin"), Buffer.alloc(7000, 4));
  await assert.rejects(takeSnapshot(dir, { maxCaptureBytes: 6000 }), /\.gitignore/);
});

test("一轮里放进来几 GB 资料：轮末存档也拦，恢复前的备份不拦", async () => {
  const dir = project({ "a.txt": "a" });
  const snap = await takeSnapshot(dir, { session: "s1" });
  mkdirSync(join(dir, "资料"));
  for (let i = 0; i < 150; i++) writeFileSync(join(dir, "资料", `${i}.pdf`), `pdf ${i}`);
  // 每个报 15 MB（不到单文件上限），合计约 2.2 GB
  // 传给原生的是「工作区/相对路径」，Windows 上前半截是反斜杠、后半截是 Git 的正斜杠
  statSize = (p) => (/[\\/]资料[\\/]/.test(p) ? 15 * 1024 * 1024 : null);
  try {
    const before = metaOf(dir).lastAttempt;
    await assert.rejects(markTurnEnd(dir, "s1", snap.id), /\.gitignore/);
    assert.equal(metaOf(dir).lastTurnEndError.code, "over-limit");
    assert.deepEqual(metaOf(dir).lastAttempt, before);
    await assert.rejects(takeSnapshot(dir), /\.gitignore/);
    assert.equal(metaOf(dir).lastAttempt.code, "over-limit");
    assert.equal((await listSnapshots(dir))[0].afterTurnTree, undefined);
    await restore(dir, snap.id);
  } finally {
    statSize = null;
  }
  assert.deepEqual(
    (await listSnapshots(dir)).map((s) => s.kind),
    ["turn", "pre-restore"],
  );
  assert.equal(lstatSync(join(dir, "资料", "0.pdf"), { throwIfNoEntry: false }), undefined);
  await markTurnEnd(dir, "s1", snap.id);
  assert.equal(metaOf(dir).lastTurnEndError, undefined);
});

test("存文件超时：说清是工作区太大，提示用 .gitignore 排除", async () => {
  const dir = project({ "a.txt": "a" });
  procHook = ({ args }) =>
    args[0] === "add"
      ? { code: -1, signal: 9, stdout: "", stderr: "", truncated: false, timedOut: true, ms: 120_000 }
      : null;
  try {
    await assert.rejects(takeSnapshot(dir), /超时[\s\S]*\.gitignore/);
    assert.equal(metaOf(dir).lastAttempt.code, "timeout");
  } finally {
    procHook = null;
  }
});

test("仓库超限但离上次 gc 不到 5 张：不跑全量 gc，也不接着删快照", async () => {
  const dir = project({ "a.txt": "v0" });
  for (let i = 1; i <= 6; i++) {
    writeFileSync(join(dir, "a.txt"), `v${i}`);
    await takeSnapshot(dir, { skipPrune: true });
  }
  await pruneSnapshots(dir, { forceGc: true });
  writeFileSync(join(dir, "a.txt"), "v7");
  const last = await takeSnapshot(dir, { skipPrune: true });
  const metaPath = join(dataDir, "snapshots", `${last.projectId}.meta.json`);

  const gitOps = [];
  usageOverride = () => ({ freeBytes: 1e12, sizeBytes: 1024 * 1024 * 1024 });
  procHook = ({ args }) => {
    gitOps.push(args[0]);
    return null;
  };
  try {
    const early = await pruneSnapshots(dir, { maxRepoBytes: 1024 });
    assert.ok(!gitOps.includes("gc"), `不该跑全量 gc，实际：${gitOps.join(",")}`);
    assert.equal(early.removedIds.length, 1);

    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    meta.snapsSinceGc = 5;
    writeFileSync(metaPath, JSON.stringify(meta));
    const due = await pruneSnapshots(dir, { maxRepoBytes: 1024 });
    assert.equal(due.ranGc, true);
    assert.equal(due.removedIds.length, 1);
  } finally {
    usageOverride = null;
    procHook = null;
  }
});

test("张数满了又超限：按张数删一张、按体积再删一张就停，不一轮连删好几张", async () => {
  const dir = project({ "a.txt": "v0" });
  for (let i = 1; i <= 7; i++) {
    writeFileSync(join(dir, "a.txt"), `v${i}`);
    await takeSnapshot(dir, { skipPrune: true });
  }
  await pruneSnapshots(dir, { forceGc: true });
  writeFileSync(join(dir, "a.txt"), "v8");
  await takeSnapshot(dir, { skipPrune: true });

  usageOverride = () => ({ freeBytes: 1e12, sizeBytes: 1024 * 1024 * 1024 });
  try {
    const r = await pruneSnapshots(dir, { maxSnapshots: 7, maxRepoBytes: 1024 });
    assert.equal(r.removedIds.length, 2);
    assert.equal((await listSnapshots(dir)).length, 6);
  } finally {
    usageOverride = null;
  }

  // 按张数删完 prune 一次就回到上限以内：不再按体积多删
  let measured = 0;
  usageOverride = () => ({ freeBytes: 1e12, sizeBytes: ++measured === 1 ? 1024 * 1024 * 1024 : 10 });
  try {
    const r = await pruneSnapshots(dir, { maxSnapshots: 5, maxRepoBytes: 1024 });
    assert.equal(r.removedIds.length, 1);
    assert.equal(r.repoBytesAfter, 10);
  } finally {
    usageOverride = null;
  }
});
