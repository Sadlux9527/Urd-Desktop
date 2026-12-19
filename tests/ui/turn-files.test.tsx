import { chat, conv, history, list, push, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { RightPanel } from "../../src/components/Panel";
import { projectSnapId } from "../../src/rewind";
import { useC2 } from "../../src/store";
import { put, useDisk } from "./disk";

const st = () => useC2.getState();
const AT = Math.floor(Date.now() / 1000) - 3600;
const row = (name: string) => page.getByRole("button", { name: new RegExp(name) });
const summary = page.getByRole("button", { name: /^改了 \d+ 个文件/ });

/** 假 git：每一对树之间差什么，树里的文件写着什么 */
const git = {
  names: {} as Record<string, string>,
  nums: {} as Record<string, string>,
  blobs: {} as Record<string, string>,
  ran: [] as string[],
};
const ok = (stdout: string, code = 0) => ({
  code,
  signal: 0,
  stdout,
  stderr: code ? "没有" : "",
  truncated: false,
  timedOut: false,
  ms: 1,
});
let snapNo = 0;
const snap = (at: number, tree: string, afterTurnTree?: string, session = "a") => ({
  id: `s${++snapNo}`,
  projectId: "p",
  folder: "/work",
  session,
  atMs: at * 1000 - 500,
  kind: "turn",
  tree,
  commit: "c",
  afterTurnTree,
  afterTurnAtMs: afterTurnTree && at * 1000 + 60_000,
  fileCount: 1,
  skippedLarge: [],
  skippedIgnoredCount: 0,
  skippedIgnoredSample: [],
  ms: 1,
  maxFileBytes: 1,
});
const snapshots = (...l: object[]) => {
  put(`/data/snapshots/${projectSnapId("/work")}.meta.json`, JSON.stringify({ projectId: "p", snapshots: l }));
  useC2.setState({ turnRev: st().turnRev + 1 });
};
let turnNo = 0;
const turn = (at: number, ask: string, reply: string, tools: string[] = []) => {
  const id = (turnNo += 20);
  return [
    { id, at, kind: "user", text: ask },
    ...tools.flatMap((t, i) => [
      { id: id + 1 + i * 2, at: at + 1, kind: "tool_call", text: t },
      { id: id + 2 + i * 2, at: at + 1, kind: "tool_result", text: "ok" },
    ]),
    { id: id + 15, at: at + 5, kind: "text", text: reply },
    { id: id + 16, at: at + 5, kind: "mark", text: `m${id}` },
    { id: id + 17, at: at + 5, kind: "stats", text: JSON.stringify({ ms: 5000, requests: 1, input: 1, output: 1 }) },
  ];
};
const RUN = 'mcp__device__exec({"command":"make"})',
  EDIT = 'mcp__device__fs_edit({"path":"src/a.ts"})';
const edited = (path: string, at: number, more: object = {}) =>
  push("c2ly-activity", {
    id: `${path}-${at}-${Math.random()}`,
    tool: "fs_edit",
    path,
    old: "旧\n",
    new: "新一\n新二\n",
    ok: true,
    at: at * 1000,
    root: "/work",
    conv: "a",
    ...more,
  });

beforeEach(async () => {
  Object.assign(git, { names: {}, nums: {}, blobs: {}, ran: [] });
  useDisk({
    "fs.stat": ({ path }: { path: string }) =>
      path === "/work" || path === "~"
        ? { path, realpath: path, exists: true, type: "dir" }
        : { path, exists: true, type: "file", size: 9, mtimeMs: 1 },
    "proc.run": ({ args }: { args: string[] }) => {
      git.ran.push(args.join(" "));
      const [from, to] = args.slice(-2);
      if (args.includes("--name-status")) return ok(git.names[`${from} ${to}`] ?? "");
      if (args.includes("--numstat")) return ok(git.nums[`${from} ${to}`] ?? "");
      if (args[0] === "cat-file") return to in git.blobs ? ok(git.blobs[to]) : ok("", 128);
      return ok("");
    },
  });
  useC2.setState({
    activities: [],
    panelTabs: ["changes", "files"],
    panelTab: "files",
    panelOpen: false,
    panelTurn: null,
  });
  await list(conv("a", "甲", { folder: "/work", on_computer: true }));
  st().open("a");
  await show(
    <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <div className="main" style={{ flex: 1, display: "flex", minWidth: 0 }}>
        <Chat />
      </div>
      <RightPanel />
    </div>,
  );
});

test("一轮里编辑、命令新建、删除、改名的都算，点开改动页只看这一轮", async () => {
  git.names["T1 T2"] = "M\0src/a.ts\0A\0生成.txt\0D\0旧的.txt\0R090\0原名.md\0新名.md\0A\0图.png\0";
  git.nums["T1 T2"] =
    "1\t1\tsrc/a.ts\0" + "120\t0\t生成.txt\0" + "0\t30\t旧的.txt\0" + "2\t3\t\0原名.md\0新名.md\0" + "-\t-\t图.png\0";
  Object.assign(git.blobs, {
    "T1:src/a.ts": "开头\n改之前\n",
    "T2:src/a.ts": "开头\n改之后\n",
    "T1:原名.md": "一\n二\n",
    "T2:新名.md": "一\n三\n",
  });
  snapshots(snap(AT, "T1", "T2"));
  await edited("src/a.ts", AT + 2);
  await edited("别的轮.ts", AT - 500);
  await history("a", turn(AT, "整理一下", "整理好了", [EDIT, RUN]));

  await expect.element(summary).toHaveTextContent("改了 5 个文件+123−34");
  await userEvent.click(summary);
  await expect.element(row("src/a.ts")).toHaveTextContent("src/a.ts修改+1−1");
  await expect.element(row("生成.txt")).toHaveTextContent("生成.txt新建+120");
  await expect.element(row("旧的.txt")).toHaveTextContent("旧的.txt删除−30");
  await expect.element(row("新名.md")).toHaveTextContent("原名.md → 新名.md改名+2−3");
  expect(page.getByText(/可能不是这一轮改的/).query()).toBeNull();

  await userEvent.click(row("src/a.ts"));
  const panel = page.getByRole("complementary", { name: "工作区侧栏" });
  await expect.element(panel.getByText("改之后")).toBeVisible();
  await expect.element(panel.getByText("改之前")).toBeVisible();
  await expect.element(panel.getByText("生成.txt")).toBeVisible();
  expect(panel.getByText("别的轮.ts").query()).toBeNull();
  await userEvent.click(panel.getByRole("button", { name: "整个对话" }));
  await expect.element(panel.getByText("别的轮.ts")).toBeVisible();

  // 没法比的在文件页打开
  await userEvent.click(page.getByRole("button", { name: /图.png/ }));
  await expect.element(panel.getByRole("tab", { name: /^文件/ })).toHaveAttribute("aria-selected", "true");
  expect(st().panelFile).toBe("图.png");
});

test("超出一百个文件时，即使下一项是图片也打开改动列表", async () => {
  const paths = Array.from({ length: 100 }, (_, i) => `file-${String(i).padStart(3, "0")}.ts`);
  git.names["T1 T2"] = paths.map((path) => `M\0${path}\0`).join("") + "A\0last.png\0";
  git.nums["T1 T2"] = paths.map((path) => `1\t1\t${path}\0`).join("") + "-\t-\tlast.png\0";
  snapshots(snap(AT, "T1", "T2"));
  await history("a", turn(AT, "批量编辑", "完成", [EDIT]));
  await userEvent.click(summary);
  await userEvent.click(page.getByRole("button", { name: "还有 1 个，去改动页看" }));
  const panel = page.getByRole("complementary", { name: "工作区侧栏" });
  await expect.element(panel.getByRole("tab", { name: /^改动/ })).toHaveAttribute("aria-selected", "true");
  await expect.element(panel.getByRole("button", { name: "last.png", exact: true })).toBeVisible();
});

test("没有快照：只列 Claude 直接编辑的，写明不含命令改的", async () => {
  snapshots(snap(AT, "T1")); // 结束时 Urd 没开着
  await edited("src/a.ts", AT + 2);
  await edited("src/a.ts", AT + 3);
  await edited("后一轮.ts", AT + 605);
  await edited("没改成.ts", AT + 3, { ok: false });
  await edited("撤掉的.ts", AT + 3, { undone: true });
  await edited("别的对话.ts", AT + 3, { conv: "b" });
  await history("a", [...turn(AT, "改一处", "改好了", [EDIT]), ...turn(AT + 600, "再来", "不用改")]);
  await expect.element(summary.first()).toHaveTextContent("改了 1 个文件+4−2");
  await userEvent.click(summary.first());
  await expect.element(page.getByText(/不含命令改的/)).toBeVisible();
  await userEvent.click(row("^src/a.ts"));
  const panel = page.getByRole("complementary", { name: "工作区侧栏" });
  await expect.element(panel.getByText("src/a.ts").first()).toBeVisible();
  expect(panel.getByText("后一轮.ts").query()).toBeNull();
});

test("没改文件的一轮什么都不显示，也不去跑 git", async () => {
  snapshots(snap(AT, "T1", "T1"), snap(AT + 600, "T1", "T3"));
  git.names["T1 T3"] = "M\0a.ts\0";
  git.nums["T1 T3"] = "1\t0\ta.ts\0";
  await history("a", [...turn(AT, "问一句", "答一句"), ...turn(AT + 600, "改一下", "改了", [EDIT])]);
  await expect.element(summary).toHaveTextContent("改了 1 个文件+1");
  expect(summary.elements()).toHaveLength(1);
  expect(git.ran.filter((x) => x.includes("T1 T1"))).toEqual([]);
});

test("跟编辑记录对不上的，标出可能不是这一轮改的", async () => {
  snapshots(snap(AT, "T1", "T2"), snap(AT + 600, "T3", "T4"));
  git.names["T1 T2"] = "M\0src/a.ts\0M\0我改的.ts\0";
  git.nums["T1 T2"] = "1\t1\tsrc/a.ts\0" + "1\t1\t我改的.ts\0";
  git.names["T3 T4"] = "M\0乙改的.ts\0M\0命令改的.ts\0";
  git.nums["T3 T4"] = "1\t1\t乙改的.ts\0" + "1\t1\t命令改的.ts\0";
  await edited("src/a.ts", AT + 2);
  await edited("乙改的.ts", AT + 605, { conv: "b" });
  await history("a", [...turn(AT, "只编辑", "好了", [EDIT]), ...turn(AT + 600, "跑命令", "跑了", [RUN])]);
  await expect.poll(() => summary.elements().length).toBe(2);
  // 这一轮没跑命令，编辑记录里又没有，多半是你自己改的
  await userEvent.click(summary.first());
  await expect.element(row("我改的.ts")).toHaveTextContent("我改的.ts修改+1−1可能不是这一轮改的");
  await expect.element(row("src/a.ts")).toHaveTextContent("src/a.ts修改+1−1");
  // 跑了命令：命令改的算这一轮的，另一个对话改的标出来
  await userEvent.click(summary.last());
  await expect.element(row("乙改的.ts")).toHaveTextContent("乙改的.ts修改+1−1可能不是这一轮改的");
  await expect.element(row("^命令改的.ts")).toHaveTextContent("命令改的.ts修改+1−1");
});

// 核心发的编辑记录不带对话号；两个对话同时跑时，靠服务器的 tool_call 认出是谁改的
test("两个对话同时在跑：另一个对话改的文件标出可能不是这一轮改的，自己改的不标", async () => {
  const now = Math.floor(Date.now() / 1000);
  await list(
    conv("a", "甲", { folder: "/work", on_computer: true, running: true }),
    conv("b", "乙", { folder: "/work", on_computer: true, running: true }),
  );
  snapshots(snap(now - 5, "T1", "T2"));
  git.names["T1 T2"] = "M\0乙改的.ts\0M\0src/a.ts\0";
  git.nums["T1 T2"] = "1\t1\t乙改的.ts\0" + "1\t1\tsrc/a.ts\0";
  await chat({
    t: "event",
    session: "b",
    kind: "tool_call",
    text: 'mcp__device__fs_edit({"path":"乙改的.ts","old_text":"旧"',
  });
  await chat({ t: "event", session: "a", kind: "tool_call", text: EDIT });
  await edited("乙改的.ts", now - 3, { conv: undefined });
  await edited("src/a.ts", now - 2, { conv: undefined });
  await list(
    conv("a", "甲", { folder: "/work", on_computer: true }),
    conv("b", "乙", { folder: "/work", on_computer: true }),
  );
  await history("a", turn(now - 5, "跑命令", "跑了", [RUN]));
  await userEvent.click(summary);
  await expect.element(row("乙改的.ts")).toHaveTextContent("乙改的.ts修改+1−1可能不是这一轮改的");
  await expect.element(row("^src/a.ts")).toHaveTextContent("src/a.ts修改+1−1");
  await expect.element(row("^src/a.ts")).not.toHaveTextContent("可能不是这一轮改的");
});

test("另一个对话早先要改同一个文件但没改成、已经停了：这一轮自己改的不算到它头上", async () => {
  const now = Math.floor(Date.now() / 1000);
  await list(
    conv("a", "甲", { folder: "/work", on_computer: true, running: true }),
    conv("b", "乙", { folder: "/work", on_computer: true, running: true }),
  );
  // 乙要改 src/a.ts，没改成（没有编辑记录），乙这一轮就结束了
  await chat({ t: "event", session: "b", kind: "tool_call", text: EDIT });
  await list(
    conv("a", "甲", { folder: "/work", on_computer: true, running: true }),
    conv("b", "乙", { folder: "/work", on_computer: true }),
  );
  snapshots(snap(now - 5, "T1", "T2"));
  git.names["T1 T2"] = "M\0src/a.ts\0";
  git.nums["T1 T2"] = "1\t1\tsrc/a.ts\0";
  await chat({ t: "event", session: "a", kind: "tool_call", text: EDIT });
  await edited("src/a.ts", now - 2, { conv: undefined });
  await list(
    conv("a", "甲", { folder: "/work", on_computer: true }),
    conv("b", "乙", { folder: "/work", on_computer: true }),
  );
  await history("a", turn(now - 5, "改一下", "改了", [EDIT]));
  await userEvent.click(summary);
  await expect.element(row("^src/a.ts")).toHaveTextContent("src/a.ts修改+1−1");
  await expect.element(row("^src/a.ts")).not.toHaveTextContent("可能不是这一轮改的");
});
