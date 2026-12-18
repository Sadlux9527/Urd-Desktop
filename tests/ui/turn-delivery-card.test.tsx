import { chat, conv, fake, got, hide, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { ChangesTab } from "../../src/components/ChangesTab";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { Header } from "../../src/components/Header";
import { PreviewTab } from "../../src/components/Preview";
import { clearPrCacheForTest } from "../../src/devflow";
import { projectSnapId } from "../../src/rewind";
import { clearSelfCheckReportForTest, runSelfCheck, setSelfCheckEnabled } from "../../src/selfcheck";
import { useC2 } from "../../src/store";
import { disk, put, textOf, useDisk } from "./disk";

const folder = "/delivery",
  file = `${folder}/a.ts`;
const at = Math.floor(Date.now() / 1000) - 3600;
const turn = (id: number, at: number) => [
  { id, at, kind: "user", text: `整理代码 ${id}` },
  { id: id + 1, at: at + 4, kind: "text", text: "整理好了。" },
  { id: id + 2, at: at + 4, kind: "mark", text: `done${id}` },
];
const first = turn(1, at),
  both = [...first, ...turn(5, at + 100)];
const session = (id: string, running = false) => conv(id, id, { folder, on_computer: true, running });
const edit = (sec: number, old = "旧", next = "新", path = "a.ts") =>
  push("c2ly-activity", {
    id: String(sec),
    at: (at + sec) * 1000,
    tool: "fs_edit",
    path,
    old,
    new: next,
    root: folder,
    conv: "a",
    ok: true,
  });
const summary = page.getByRole("button", { name: /^改了 \d+ 个文件/ });
const badge = page.getByText(/^(未验证|通过|失败|正在跑)$/);
const button = (name: string) => page.getByRole("button", { name, exact: true });
const withdraw = button("撤回这一轮");
const confirm = page.getByRole("dialog").getByRole("button", { name: "确认撤回" });
const open = (id: string) => useC2.getState().open(id);
let handlers: typeof fake.on;
let protectedFile = false;

beforeEach(async () => {
  handlers = { ...fake.on };
  let index = "";
  useDisk({
    "fs.stat": ({ path }) =>
      [folder, "~"].includes(path)
        ? { path, realpath: path, exists: true, type: "dir" }
        : { path, exists: disk.has(path), type: "file" },
    "fs.large": () => ({ files: protectedFile ? [{ path: "a.ts", size: 900 * 1024 ** 2 }] : [] }),
    "fs.usage": () => ({ freeBytes: 4 * 1024 ** 3 }),
    "proc.run": ({ args }: { args: string[] }) => {
      if (args[0] === "read-tree") index = args[1];
      if (args[0] === "checkout-index" && index === "before") put(file, "旧");
      const stdout =
        args[0] === "write-tree"
          ? "current"
          : args[0] === "commit-tree"
            ? "backup"
            : args[0] === "ls-tree"
              ? "a.ts\0"
              : args.includes("--name-status")
                ? "M\0a.ts\0"
                : args.includes("--numstat")
                  ? "1\t1\ta.ts\0"
                  : "";
      return { code: 0, stdout, stderr: "", truncated: false };
    },
  });
  put(file, "新");
  fake.on.undo_change = ({ root, rel, old, new: next }) => {
    const path = `${root}/${rel}`;
    if (textOf(path) !== next) throw "文件已变";
    put(path, old);
  };
  put(`${folder}/.claude/launch.json`, '{"checks":["npm test"]}');
  fake.on.run_shell = () => ({ code: 1, out: "expected true, received false" });
  useC2.setState((s) => ({ activities: [], turnRev: s.turnRev + 1, panelTurn: null }));
  await list(session("a"), session("b"));
  open("a");
});

afterEach(() => {
  hide();
  protectedFile = false;
  fake.on = handlers;
  disk.clear();
  clearPrCacheForTest();
  clearSelfCheckReportForTest();
  setSelfCheckEnabled(folder, false);
});

test("历史轮立即自检，切走再回来仍显示失败；修复只填草稿，下一轮和同目录另一会话互不覆盖", async () => {
  setSelfCheckEnabled(folder, true);
  await edit(2);
  await edit(102);
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await history("a", both);
  await expect.poll(() => summary.elements().length).toBe(2);
  await runSelfCheck(folder, { session: "b", turnKey: "m:__start__", postToChat: false });
  await expect.element(badge.first()).toHaveTextContent("未验证");
  expect(page.getByRole("status", { name: "本轮自检" }).elements()).toHaveLength(0);
  await summary.first().click();
  expect(withdraw.query()).toBeNull();
  await button("立即自检").click();
  await expect.element(badge.first()).toHaveTextContent("失败");
  open("b");
  await history("b", first);
  await expect.element(button("改后自检")).toBeVisible();
  await expect.element(badge).toHaveTextContent("失败");
  open("a");
  await history("a", both);
  await expect.element(badge.first()).toHaveTextContent("失败");
  await expect.element(badge.last()).toHaveTextContent("未验证");
  await summary.first().click();
  await expect.element(page.getByText("expected true, received false")).toBeVisible();
  await button("修复失败项").click();
  await expect
    .element(page.getByRole("combobox"))
    .toHaveValue(expect.stringContaining("expected true, received false"));
  expect(got("chat_send")).toEqual([]);
  await page.getByRole("combobox").fill("");
  fake.on.run_shell = () => ({ code: 0 });
  await runSelfCheck(folder, { postToChat: false });
  await expect.element(badge.last()).toHaveTextContent("通过");
  await expect.element(badge.first()).toHaveTextContent("失败");
});

test("未开启时折叠行不提示，展开后可立即自检，无检查项时引导配置", async () => {
  disk.delete(`${folder}/.claude/launch.json`);
  await edit(2);
  await show(<Chat />);
  await history("a", first);
  await expect.element(summary).toBeVisible();
  expect(badge.elements()).toHaveLength(0);
  await summary.click();
  await expect.element(page.getByText("未验证")).toBeVisible();
  await button("立即自检").click();
  await expect.element(page.getByText(/没有找到检查项.*launch.json.*package.json/)).toBeVisible();
});

test.each(["恢复", "切走", "继续", "受保护"])("快照撤回：%s", async (action) => {
  protectedFile = action === "受保护";
  const projectId = projectSnapId(folder);
  put(
    `/data/snapshots/${projectId}.meta.json`,
    JSON.stringify({
      snapshots: [
        {
          id: "delivery",
          projectId,
          folder,
          session: "a",
          atMs: at * 1000,
          kind: "turn",
          tree: "before",
          commit: "c",
          afterTurnTree: "after",
          afterTurnAtMs: at * 1000 + 5000,
          skippedLarge: [],
          skippedIgnoredCount: 0,
          skippedIgnoredSample: [],
        },
      ],
    }),
  );
  await show(<Chat />);
  await history("a", first);
  await summary.click();
  await expect.element(page.getByText("这一轮前后都有快照")).toBeVisible();
  await withdraw.click();
  if (protectedFile) {
    await expect.element(page.getByText(/没法自动恢复.*a.ts/)).toBeVisible();
    expect(confirm.query()).toBeNull();
    expect(textOf(file)).toBe("新");
    return;
  }
  await expect.element(confirm).toBeVisible();
  const switched = action === "切走";
  if (switched) open("b");
  if (action === "继续") await list(session("a", true));
  await confirm.click();
  if (switched) {
    open("a");
    await history("a", first);
  }
  await expect
    .element(
      page.getByText(
        switched
          ? /切到了别的对话.*文件也没动/
          : action === "继续"
            ? /对话已继续.*文件也没动/
            : /已恢复工作区到该轮快照/,
      ),
    )
    .toBeVisible();
  expect(textOf(file)).toBe(action === "恢复" ? "旧" : "新");
  expect(got("chat_send")).toEqual([]);
  expect(got("chat_rewind")).toEqual([]);
});

test("无快照只按逆序撤销本轮；运行中不提供撤回", async () => {
  await edit(2, "最早", "旧");
  await edit(102, "旧", "中");
  await edit(103, "中", "新");
  await show(<Chat />);
  await history("a", both);
  await expect.poll(() => summary.elements().length).toBe(2);
  await summary.last().click();
  await expect.element(withdraw).toBeVisible();
  await list(session("a", true));
  await expect.element(withdraw).not.toBeInTheDocument();
  await list(session("a"));
  await expect.poll(() => summary.elements().length).toBe(2);
  await summary.last().click();
  await withdraw.click();
  await confirm.click();
  await expect.element(page.getByText(/已撤销 2 处改动/)).toBeVisible();
  expect(textOf(file)).toBe("旧");
  expect(got("chat_send")).toEqual([]);
});

test("无快照不撤上一秒、同目录另一会话或来源不明的编辑", async () => {
  await edit(99.5, "最早", "旧");
  await edit(102);
  for (const [path, conv, root] of [
    ["b.ts", "b", folder],
    ["c.ts", undefined, undefined],
  ] as const) {
    put(`${folder}/${path}`, "另改");
    await push("c2ly-activity", {
      id: path,
      at: (at + 103) * 1000,
      tool: "fs_edit",
      path,
      old: "旧",
      new: "另改",
      root,
      conv,
      ok: true,
    });
  }
  await show(<Chat />);
  await history("a", both);
  await summary.last().click();
  await withdraw.click();
  await confirm.click();
  await expect.element(page.getByText(/已撤销/)).toBeVisible();
  expect([file, `${folder}/b.ts`, `${folder}/c.ts`].map(textOf)).toEqual(["旧", "另改", "另改"]);
});

test("确认期间从改动页撤过的编辑不重复撤销", async () => {
  await edit(2, "旧", "中");
  await edit(3, "中", "新");
  await show(<Chat />);
  await history("a", first);
  await summary.click();
  await withdraw.click();
  await expect.element(confirm).toBeVisible();
  await useC2.getState().undoChange("3");
  expect(textOf(file)).toBe("中");
  await confirm.click();
  await expect.element(page.getByText(/已撤销/)).toBeVisible();
  expect(textOf(file)).toBe("旧");
  expect(page.getByText(/遇到冲突停下/).query()).toBeNull();
});

test("向上翻页补入同 mark 的历史轮后，最新轮能看到新报告并撤回", async () => {
  const mark = (id: number, time: number) => ({ id, at: time, kind: "mark", text: "m1" });
  await edit(102);
  await show(<Chat />);
  await chat({
    t: "history",
    session: "a",
    more: true,
    events: [mark(4, at), ...turn(5, at).slice(0, 2), ...turn(8, at + 100)],
  });
  await summary.click();
  await expect.element(withdraw).toBeVisible();
  useC2.getState().loadOlder();
  await chat({
    t: "history",
    session: "a",
    before: 4,
    more: false,
    events: [mark(1, at - 100), ...turn(2, at - 100).slice(0, 2)],
  });
  await expect.element(page.getByText("整理代码 2").first()).toBeInTheDocument();
  await runSelfCheck(folder, { postToChat: false });
  await expect.element(button("修复失败项")).toBeVisible();
  await withdraw.click();
  await confirm.click();
  await expect.element(page.getByText(/已撤销 1 处改动/)).toBeVisible();
  expect(textOf(file)).toBe("旧");
});

test("纯问答不显示；只有最新轮显示顶栏的 PR 和 CI，不额外查询", async () => {
  let calls = 0;
  let release!: () => void;
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  fake.on.run_shell = async ({ command }) => {
    if (!command.startsWith("gh pr view ")) return { code: 1, out: "" };
    calls++;
    await response;
    return {
      code: 0,
      out: JSON.stringify({ number: 42, state: "OPEN", statusCheckRollup: [{ conclusion: "FAILURE" }] }),
    };
  };
  await edit(102);
  await edit(202);
  await show(
    <>
      <Header sideHidden={false} onToggleSide={() => {}} />
      <Chat />
    </>,
  );
  await history("a", [...both, ...turn(9, at + 200)]);
  try {
    await expect.poll(() => summary.elements().length).toBe(2);
    expect(badge.elements()).toHaveLength(0);
    await summary.first().click();
    await expect.element(button("看改动")).toBeVisible();
    await summary.last().click();
    await expect.element(withdraw).toBeVisible();
  } finally {
    release();
  }
  await expect.element(page.getByRole("button", { name: /PR #42/ })).toBeVisible();
  await expect.element(page.getByText(/PR #42.*CI 失败/)).toBeVisible();
  expect(button("修复失败项").query()).toBeNull();
  await summary.last().click();
  await expect.element(withdraw).not.toBeInTheDocument();
  expect(page.getByText(/CI 失败/).query()).toBeNull();
  expect(calls).toBe(1);
});

test("改动页没有编辑也可开启自检，预览页同步", async () => {
  await show(<ChangesTab items={[]} root={folder} />);
  const toggle = page.getByRole("checkbox", { name: "改后自检" });
  await toggle.click();
  await button("立即自检").click();
  hide();
  await show(<PreviewTab root={folder} outputs={[]} />);
  await expect.element(toggle).toBeChecked();
  await expect.element(page.getByText(/自检失败/)).toBeVisible();
});

test("切深色后回答正文用当前主题的前景色，不继承容器留下的浅色字色", async () => {
  const root = document.documentElement;
  const { mode, palette } = root.dataset;
  try {
    root.dataset.palette = "claude";
    root.dataset.mode = "light";
    const host = await show(<Chat />);
    await history("a", first);
    await expect.element(page.getByText("整理好了。").first()).toBeVisible();
    const answer = host.querySelector(".prose p")!;
    host.style.color = getComputedStyle(answer).color;
    root.dataset.mode = "dark";
    expect(getComputedStyle(answer).color).toBe(getComputedStyle(document.body).color);
  } finally {
    if (mode === undefined) delete root.dataset.mode;
    else root.dataset.mode = mode;
    if (palette === undefined) delete root.dataset.palette;
    else root.dataset.palette = palette;
  }
});
