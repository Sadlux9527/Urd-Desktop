import { expect, test } from "vitest";
import { parseReviewFindings } from "../../src/devflow";
import { buildReviewDraft, reviewDiffs } from "../../src/review-draft";
import type { ShownFile } from "../../src/turn-files";

const turn = { session: "s", folder: "/repo", startMs: 0, endMs: 10 };
const write = (path: string, text: string) => ({ id: path, tool: "fs_write", at: 1, ok: true, path, new: text });
const added = (path: string): ShownFile => ({ path, status: "A", lines: [800, 0] });

test("复核只带正文、改动、自检和可解析的格式，不预填点名", () => {
  const draft = buildReviewDraft({
    ask: '<c2-attachment name="资料">\n附件内容\n</c2-attachment>\n整理代码',
    files: [added("a.ts"), added("icon.png")],
    diffs: new Map([["a.ts", { text: "@@ -1 +1 @@\n-旧\n+新", omitted: 0, records: false }]]),
    report: "自检失败：类型错误",
  });
  for (const part of [
    "整理代码",
    "a.ts",
    "icon.png",
    "@@ -1 +1 @@\n-旧\n+新",
    "自检失败：类型错误",
    "- [严重|建议|提示] `path:line` — 问题",
    "没发现问题",
  ])
    expect(draft).toContain(part);
  expect(draft).not.toMatch(/@ChatGPT|附件内容|c2-attachment/);
});

test("单文件截断说明省略行数；其他文件还能看", async () => {
  const files = ["big.ts", "small.ts"];
  const diffs = await reviewDiffs({ ...turn, files: files.map(added) }, [
    write(files[0], "abc\n".repeat(1000)),
    write(files[1], "小改动"),
  ]);
  const draft = buildReviewDraft({ ask: "更新", files: files.map(added), diffs, report: null });
  expect(draft).toMatch(/big.ts[^]*省略 \d+ 行/);
  expect(draft.match(/\+abc/g)!.length).toBeLessThanOrEqual(800);
  expect(draft).toContain("+小改动");
  expect(draft).toContain("没跑自检");
});

test("总预算用尽仍说明省略文件，极长清单也保留末尾格式", async () => {
  const files = Array.from({ length: 10000 }, (_, i) => `file-${i}.ts`);
  const changes = files.map(added);
  changes[6] = { ...changes[6], status: "R", oldPath: "old.ts" };
  const diffs = await reviewDiffs(
    { ...turn, files: changes },
    files.slice(0, 6).map((path) => write(path, "abc\n".repeat(800))),
  );
  const draft = buildReviewDraft({ ask: "甲".repeat(3000), files: changes, diffs, report: "乙".repeat(3000) });
  expect(draft.match(/\+abc/g)!.length).toBeLessThanOrEqual(3600);
  expect(draft.match(/甲/g)!.length).toBeLessThanOrEqual(1500);
  expect(draft.match(/乙/g)!.length).toBeLessThanOrEqual(1500);
  expect(draft).toMatch(/改名.*old.ts → file-6.ts.*省略 800 行/);
  expect(draft.length).toBeLessThan(100000);
  expect(draft).toContain("没发现问题");
});

test("只扣保留下来的行，超长行不挤掉后面文件", async () => {
  const files = ["1", "2", "3", "4", "5", "6"];
  const diffs = await reviewDiffs(
    { ...turn, files: files.map(added) },
    files.map((path) => write(path, path === "6" ? "最后一份" : "开头\n" + "x".repeat(5000))),
  );
  const draft = buildReviewDraft({ ask: "更新", files: files.map(added), diffs, report: null });
  expect(draft).toContain("+最后一份");
  expect(draft.match(/省略 1 行/g)).toHaveLength(5);
});

test("只有附件；局部编辑逐条列出，不把同文或全部替换当作连续改写", async () => {
  const path = "a.ts";
  const diffs = await reviewDiffs({ ...turn, files: [added(path)] }, [
    { ...write(path, "B"), tool: "fs_edit", old: "A" },
    { ...write(path, "C"), tool: "fs_edit", old: "B", all: true, at: 2 },
  ]);
  const draft = buildReviewDraft({
    ask: '<c2-attachment name="资料">\n附件\n</c2-attachment>',
    files: [added(path)],
    diffs,
    report: null,
  });
  expect(draft).toContain("（只有附件，没有文字说明）");
  expect(draft).toContain("没有快照，下面是 Claude 这一轮的编辑记录，不是净改动");
  expect(draft).toMatch(/@@ 局部编辑.*@@\n-A\n\+B\n@@ 局部编辑.*@@\n-B\n\+C/);
  expect(draft).not.toMatch(/@@ -\d/);
  expect(draft).toContain("只写 `path`");
});

test("地址、复选框、命令和版本不是待修项", () => {
  const examples = [
    "example.com:443",
    "api.github.com:443",
    "127.0.0.1:8080",
    "curl example.com:80",
    "vite --host 0.0.0.0:3000",
    "v1.0:2",
    "https://x/a.ts:3",
    "npm test:1",
    "curl x.ts:1",
    "example.dev:3000",
  ];
  const rows = examples.flatMap((x) => [`- \`${x}\` — 说明`, `- ${x} — 说明`]);
  rows.push(
    "- [x] `localhost:3000` — 已启动本地服务",
    "- [ ] `npm test:1` — 运行测试",
    "- [X] `a.ts:1` — 完成",
    "- [步骤1] `localhost:3000` — 启动",
    "- [建议] `example.com:443` — 服务",
  );
  expect(parseReviewFindings(rows.join("\n"))).toEqual([]);
  expect(parseReviewFindings("- Makefile:2 — 错误\n- `app/Dockerfile:4` — 错误").map((f) => f.file)).toEqual([
    "Makefile",
    "app/Dockerfile",
  ]);
});

test("复核意见接受加粗、非 ASCII 和 Windows 路径，不把普通列表当问题", () => {
  const items = parseReviewFindings(
    [
      "- [严重] **`目录/入口.ts:12`** — 未处理失败",
      "1. [提示] `src\\café.js:3` - 建议改名",
      "- [建议] C:\\项目\\程序.rs:20 — 越界",
      "- `项目 甲/🌱.ts:5` — 漏判",
      "- 下午 12:30 — 开会",
      "- 示例见 a.ts:4 — 这里是说明",
      "普通句子 `a.ts:3` — 没问题",
      "- example.com:443 — 服务地址",
      "- 说明:12 — 普通句子",
      "- `12:30` — 开会",
    ].join("\n"),
  );
  expect(items.map((f) => [f.file, f.line, f.severity])).toEqual([
    ["目录/入口.ts", 12, "high"],
    ["src\\café.js", 3, "info"],
    ["C:\\项目\\程序.rs", 20, "medium"],
    ["项目 甲/🌱.ts", 5, "medium"],
  ]);
});
