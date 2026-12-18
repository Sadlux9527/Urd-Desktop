// 项目资料：文件在假硬盘上。
import "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { switchTo } from "../../src/core/conn";
import {
  addDecision,
  CONTEXT_MAX,
  contextBlock,
  correctDecision,
  listDecisions,
  saveDesign,
  setDecisionStatus,
  addSource,
  getProject,
  readNotes,
  refreshSources,
  searchBlocks,
  writeNotes,
} from "../../src/project/store";
import { useC2 } from "../../src/store";
import { fake } from "./mount";
import { disk, put, useDisk } from "./disk";

beforeEach(() =>
  useDisk({
    "fs.list": ({ path }) => {
      const dir = "/data/" + path + "/";
      return {
        entries: [...disk.keys()]
          .filter((k) => k.startsWith(dir))
          .map((k) => ({ name: k.slice(dir.length), type: "file" })),
      };
    },
    "fs.write": ({ path, text }: any) => {
      put("/data/" + path, text);
      return { path, length: text.length };
    },
    "fs.stat": ({ path }: any) => {
      const f = disk.get(path);
      if (f) return { path, realpath: path, exists: true, type: "file", size: f.bytes.length, mtimeMs: f.mtime };
      return { path, realpath: path, exists: path === "/work", type: "dir" };
    },
  }),
);
afterEach(() => {
  delete fake.on.native;
});

test("换了账号，同一个文件夹的约定还在", async () => {
  await writeNotes("/work", "用两个空格缩进");
  await switchTo("c2");
  await expect.poll(() => useC2.getState().prefs.active).toBe("c2");
  const p = await getProject("/work");
  expect(p && (await readNotes(p.id))).toBe("用两个空格缩进");
  await switchTo("c1");
  await expect.poll(() => useC2.getState().prefs.active).toBe("c1");
});

test("资料的原文件没了：不再搜到它", async () => {
  put("/work/报价.md", "# 报价\n\n含税单价三十二元");
  await addSource("/work", "/work/报价.md");
  expect(await searchBlocks("/work", "含税单价")).toHaveLength(1);
  disk.delete("/work/报价.md");
  await refreshSources((await getProject("/work"))!.id);
  expect(await searchBlocks("/work", "含税单价")).toEqual([]);
});

test("长设计规范也算进项目卡的总字数，截断有提示", async () => {
  const folder = "/long-design";
  await writeNotes(folder, "用两个空格缩进");
  await saveDesign(folder, {
    tokens: { brand: { $value: "#abcdef" } },
    usage: "说明".repeat(CONTEXT_MAX),
    components: [],
  });
  const card = (await contextBlock(folder))!;
  expect(card.body).toContain("用两个空格缩进");
  expect(card.body).toContain("--brand: #abcdef");
  expect(card.body.length).toBeLessThanOrEqual(CONTEXT_MAX);
  expect(card.truncated).toContain("说明");
});

test("新决定写好后旧文件更新失败，重读和删除新版都不会让旧决定复活", async () => {
  const folder = "/correct";
  const old = await addDecision(folder, { text: "旧约定", session: null });
  const { id } = (await getProject(folder))!;
  const native = fake.on.native!;
  fake.on.native = (call: any) => {
    if (call.op === "fs.write" && (call.args ?? call).path.endsWith("/" + old.id + ".json"))
      throw new Error("旧文件只读");
    return native(call);
  };
  const next = await correctDecision(folder, old, "新约定");
  const card = (await contextBlock(folder))!;
  expect(card.body).toContain("新约定");
  expect(card.body).not.toContain("旧约定");
  await setDecisionStatus(folder, next, "deleted");
  expect(await contextBlock(folder)).toBeNull();
  expect((await listDecisions(id)).find((d) => d.id === old.id)?.status).toBe("corrected");
});
