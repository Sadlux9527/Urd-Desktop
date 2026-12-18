import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  collectGitCandidates,
  needsFullCandidateScan,
  requireCompleteGitCandidates,
} from "../../src/rewind/git-candidates.ts";

const roots = [];
function repo() {
  const root = mkdtempSync(join(tmpdir(), "urd-git-candidates-"));
  roots.push(root);
  const git = (...args) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  return { root, git };
}

test("unborn HEAD candidates use diff-files and ls-files, not every staged A entry", () => {
  const { root, git } = repo();
  try {
    writeFileSync(join(root, "deleted.bin"), "old");
    writeFileSync(join(root, "swap"), "old");
    writeFileSync(join(root, "rename-from"), "old");
    writeFileSync(join(root, "unchanged.bin"), "old");
    git("add", "--all");
    git("commit", "-qm", "base");
    git("update-ref", "-d", "HEAD");
    rmSync(join(root, "deleted.bin"));
    rmSync(join(root, "swap"));
    mkdirSync(join(root, "swap"));
    writeFileSync(join(root, "swap", "child"), "new");
    rmSync(join(root, "rename-from"));
    writeFileSync(join(root, "rename-to"), "old");
    const stagedAllAsAdded = git("status", "--porcelain", "-z", "-uall").toString("utf8");
    assert.match(stagedAllAsAdded, /A  unchanged\.bin/);
    const changed = git("diff-files", "--name-only", "-z").toString("utf8");
    const others = git("ls-files", "--others", "--exclude-standard", "-z").toString("utf8");
    const paths = new Set(collectGitCandidates(changed, others, []));
    assert.deepEqual(paths, new Set(["deleted.bin", "rename-from", "rename-to", "swap", "swap/child"]));
    assert.ok(!paths.has("unchanged.bin"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("truncated Git candidate output is rejected before treating it as complete", () => {
  const { root, git } = repo();
  try {
    for (let i = 0; i < 40; i++) writeFileSync(join(root, `candidate-${String(i).padStart(2, "0")}.txt`), "x");
    const full = git("status", "--porcelain", "-z", "-uall").toString("utf8");
    assert.ok(full.length > 64);
    assert.equal(needsFullCandidateScan({ truncated: true }, { truncated: false }), true);
    assert.equal(needsFullCandidateScan({ truncated: false }, { truncated: false }), false);
    assert.throws(() => requireCompleteGitCandidates({ code: 0, truncated: true, stdout: full.slice(0, 64) }, "test"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
