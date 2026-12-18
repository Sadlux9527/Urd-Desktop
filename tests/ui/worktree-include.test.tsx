import { fake } from "./mount";
import { afterEach, expect, test } from "vitest";
import { applyWorktreeInclude } from "../../src/worktree";
import { put, useDisk } from "./disk";

afterEach(() => {
  delete fake.on.native;
});

test("只排除同名目录里的文件，仍复制匹配的普通文件", async () => {
  const paths = ["assets", "nested/assets/private.txt"];
  let copied: string[] = [];
  useDisk({
    "fs.stat": ({ path }) => ({
      exists: true,
      realpath: path,
      type: path.endsWith(".worktreeinclude") ? "file" : "dir",
    }),
    "proc.run": () => ({ code: 0, truncated: false, stdout: paths.join("\0") + "\0" }),
    "fs.copyFiles": ({ files }) => {
      copied = files;
      return { copied, skippedExisting: [], skippedSymlink: [], failed: [] };
    },
  });
  put("/source/.worktreeinclude", "*\n!assets/\n");
  const report = await applyWorktreeInclude("/source", "/target");
  expect(report.copied).toEqual(["assets"]);
  expect(copied).toEqual(["assets"]);
});
