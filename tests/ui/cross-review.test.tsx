import { chat, conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fetchAgents, resetAgents } from "../../src/cloud/agents";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { RightPanel } from "../../src/components/Panel";
import { SplitPane } from "../../src/components/SplitPane";
import { buildReviewDraft, reviewDiffs } from "../../src/review-draft";
import { projectSnapId } from "../../src/rewind";
import { useC2 } from "../../src/store";
import type { ShownFile } from "../../src/turn-files";
import { put, useDisk } from "./disk";

const box = page.getByRole("combobox");
const chip = page.getByRole("button", { name: /^回答：/ });
const review = page.getByRole("button", { name: "请 ChatGPT 复核" });
const folder = "/review";
const at = Math.floor(Date.now() / 1000) - 100;
const session = (id: string, running = false) => conv(id, "整理代码", { folder, on_computer: true, running });

async function open(id: string, cloud = true, on = true, multiple = false) {
  useDisk(
    id === "snapshot"
      ? {
          "fs.stat": ({ path }) =>
            [folder, "~"].includes(path)
              ? { path, realpath: path, exists: true, type: "dir" }
              : { path, exists: true, type: "file" },
          "proc.run": ({ args }: { args: string[] }) => {
            const stdout = args.includes("--name-status")
              ? "M\0a.ts\0"
              : args.includes("--numstat")
                ? "1\t1\ta.ts\0"
                : args.includes("before:a.ts")
                  ? "快照前"
                  : args.includes("after:a.ts")
                    ? "快照后"
                    : "";
            return { code: 0, stdout, stderr: "", truncated: false };
          },
        }
      : {},
  );
  if (id === "snapshot") {
    const projectId = projectSnapId(folder);
    put(
      `/data/snapshots/${projectId}.meta.json`,
      JSON.stringify({
        snapshots: [
          {
            id,
            projectId,
            folder,
            session: id,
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
  }
  useC2.setState((s) => ({ turnRev: s.turnRev + 1 }));
  put(`${folder}/a.ts`, "first\nsecond\nthird");
  await push("c2ly-usage", { me: "m1", cloud });
  await push("c2ly-status", "online");
  fetchAgents();
  await chat({
    t: "agents",
    state: {
      on,
      agents: [
        { id: "codex", signed_in: true },
        { id: "gemini", signed_in: multiple },
      ],
    },
  });
  await list(session(id));
  useC2.getState().open(id);
  await push("c2ly-activity", {
    id,
    at: (at + 2) * 1000,
    tool: "fs_edit",
    path: "a.ts",
    old: "旧",
    new: "新",
    root: folder,
    conv: id,
    ok: true,
  });
  await show(
    <div className="app">
      <main className="main">
        <div className="split-stage">
          <div className="primary-pane">
            <Chat />
            <div className="dock">
              <Composer />
            </div>
          </div>
        </div>
      </main>
      {id === "guest" && <RightPanel />}
    </div>,
  );
  await history(id, [
    { id: 1, at, kind: "user", text: "整理代码" },
    { id: 2, at: at + 4, kind: "text", text: "整理好了。" },
    { id: 3, at: at + 4, kind: "mark", text: "done" },
  ]);
  await page.getByRole("button", { name: /^改了 1 个文件/ }).click();
  await expect.element(page.getByRole("button", { name: "看改动" })).toBeVisible();
}

afterEach(() => {
  resetAgents();
  useC2.getState().closeSplit();
  delete fake.on.open_in_editor;
});

test("键盘打开复核菜单，方向键选择 Gemini 后回车写草稿", async () => {
  await open("keys", true, true, true);
  const trigger = page.getByRole("button", { name: "请其他助手复核" });
  await expect.element(trigger).toBeVisible();
  (trigger.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("menuitem", { name: "ChatGPT" })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(chip).toHaveTextContent("回答：Gemini");
  await expect.element(box).toHaveValue(expect.stringContaining("请复核这一轮"));
});

test("复核菜单里选未登录的助手只发登录请求", async () => {
  await open("login", true, true, true);
  await chat({
    t: "agents",
    state: {
      on: true,
      agents: [
        { id: "codex", signed_in: true },
        { id: "gemini", signed_in: true },
        { id: "other", name: "Other", signed_in: false },
      ],
    },
  });
  await page.getByRole("button", { name: "请其他助手复核" }).click();
  await page.getByRole("menuitem", { name: "登录 Other" }).click();
  await expect.poll(() => got("agent_login").map((m) => m.agent)).toEqual(["other"]);
  expect(got("chat_send")).toEqual([]);
});

test("运行中隐藏复核入口", async () => {
  await open("busy");
  await expect.element(review).toBeVisible();
  await chat({ t: "event", session: "busy", kind: "user", text: "继续" });
  await list(session("busy", true));
  await expect.element(page.getByRole("button", { name: "看改动" })).toBeVisible();
  await expect.element(review).not.toBeInTheDocument();
});

test.each(["running", "failed"])("Guest %s 没有待修卡片", async (state) => {
  await open(state);
  await chat({
    t: "event",
    session: state,
    kind: "guest",
    text: JSON.stringify({
      agent: "codex",
      state,
      text: "- [严重] `a.ts:2` — 空值",
      child: "gx",
      error: "失败",
    }),
  });
  await expect.element(page.getByText(state === "running" ? "正在回答…" : /ChatGPT 没能回答/)).toBeVisible();
  expect(page.getByRole("region", { name: "代码审查结果卡片" }).query()).toBeNull();
});

test("重来后确认替换复核草稿，发送的是点名消息而非重来", async () => {
  await open("rewind");
  await page.getByRole("button", { name: "从这里重来", exact: true }).click();
  await expect.element(box).toHaveValue("整理代码");
  await review.click();
  await page.getByRole("dialog").getByRole("button", { name: "替换", exact: true }).click();
  await expect.element(box).toHaveValue(expect.stringContaining("请复核这一轮"));
  await box.click();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => [...got("chat_send"), ...got("chat_rewind")])
    .toEqual([expect.objectContaining({ t: "chat_send", text: expect.stringMatching(/^@ChatGPT /) })]);
});

test.each(["same", "home", "different"])("分屏定位不换窗格：%s", async (mode) => {
  useDisk();
  put(`${folder}/a.ts`, "first\nsecond\nthird");
  await list(
    conv("left", "左边", { folder: mode === "same" ? folder : "/other", on_computer: true }),
    session("right"),
  );
  if (mode !== "home") {
    useC2.getState().open("left");
    await history("left", [{ id: 1, at, kind: "user", text: "左边的问题" }]);
  }
  useC2.getState().openSplit("right");
  await history("right", [
    {
      id: 1,
      at,
      kind: "guest",
      text: JSON.stringify({
        agent: "codex",
        state: "done",
        text: "- [严重] `a.ts:2` — 空值",
        child: "gx",
      }),
    },
  ]);
  const requests: unknown[] = [];
  fake.on.open_in_editor = (args) => {
    requests.push(args);
    throw new Error("没有安装编辑器");
  };
  await show(
    <div className="app">
      <main className="main">
        <div className="split-stage">
          <div className="primary-pane">
            <Chat />
          </div>
          <SplitPane />
        </div>
      </main>
      <RightPanel />
    </div>,
  );
  const pane = page.getByRole("region", { name: "分屏对话窗格" });
  const path = pane.getByRole("button", { name: "a.ts:2" });
  await path.click();
  if (mode === "same") {
    await expect.poll(() => document.querySelector(".p-code-ln.is-focus")?.textContent).toContain("second");
  } else {
    await expect.element(pane.getByText(/没有安装编辑器/)).toBeVisible();
    expect(requests).toEqual([expect.objectContaining({ root: folder, rel: "a.ts", line: 2 })]);
  }
  await expect.element(path).toBeVisible();
  if (mode !== "home") await expect.element(page.getByText("左边的问题")).toBeVisible();
});

test("快照多段行号、改名、新建、删除和读不到的文本", async () => {
  const middle = Array.from({ length: 10 }, (_, i) => `line${i}`).join("\n");
  useDisk({
    "fs.stat": ({ path }) => ({ path, realpath: path, exists: true, type: "dir" }),
    "proc.run": ({ args }: { args: string[] }) => ({
      code: 0,
      stderr: "",
      truncated: args.includes("before:big"),
      stdout: args.includes("before:old")
        ? `旧\n${middle}\n末`
        : args.includes("after:new")
          ? `新\n插入\n${middle}\n尾`
          : "",
    }),
  });
  const files: ShownFile[] = [
    { path: "new", oldPath: "old", status: "R", lines: [3, 2] },
    { path: "created", status: "A", lines: [0, 0] },
    { path: "deleted", status: "D", lines: [0, 0] },
    { path: "big", status: "M", lines: [5, 7] },
    { path: "new.png", oldPath: "old.png", status: "R", lines: null },
  ];
  const diffs = await reviewDiffs(
    { folder, session: "snap", startMs: 0, endMs: 1, range: { from: "before", to: "after" }, files },
    [],
  );
  const draft = buildReviewDraft({ ask: "修改", files, diffs, report: null });
  expect(draft).toContain("@@ -1 +1 @@");
  expect(draft).toContain("@@ -9 +10 @@");
  for (const part of [
    "改名 old → new",
    "新建 created",
    "删除 deleted",
    "big（省略 12 行）",
    "改名 old.png → new.png（二进制文件）",
  ])
    expect(draft).toContain(part);
});

test("复核只填可编辑草稿，内部压缩不点名也不消耗选择", async () => {
  await open("review");
  await expect.element(review).toBeVisible();
  await review.click();
  await expect.element(chip).toHaveTextContent("回答：ChatGPT");
  await expect.element(page.getByText("已生成给 ChatGPT 的复核草稿，可以先改再发")).toBeVisible();
  const draft = (box.element() as HTMLTextAreaElement).value;
  expect(draft).toContain("整理代码");
  expect(draft).toContain("-旧");
  expect(draft).toContain("+新");
  expect(draft).not.toMatch(/^@ChatGPT/);
  expect(got("chat_send")).toEqual([]);
  await useC2.getState().send("/compact", []);
  await expect.poll(() => got("chat_send").map((m) => m.text)).toEqual(["/compact"]);
  await expect.element(chip).toHaveTextContent("回答：ChatGPT");
  await box.fill(draft + "，重点看边界");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_send").map((m) => m.text)).toEqual(["/compact", `@ChatGPT ${draft}，重点看边界`]);
  await expect.element(chip).toHaveTextContent("回答：Claude");
});

test("多个助手从菜单选，取消替换保留原稿和回答助手", async () => {
  await open("cancel", true, true, true);
  await box.fill("先别替换");
  const menu = page.getByRole("button", { name: "请其他助手复核" });
  await expect.element(menu).toBeVisible();
  await menu.click();
  await page.getByRole("menuitem", { name: "Gemini" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await expect.element(box).toHaveValue("先别替换");
  await expect.element(chip).toHaveTextContent("回答：Claude");
});

test("Guest 复核定位文件行，修复交还原助手", async () => {
  await open("guest");
  await chat({
    t: "event",
    session: "guest",
    kind: "guest",
    text: JSON.stringify({
      agent: "codex",
      name: "ChatGPT",
      state: "done",
      text: "- [严重] `a.ts:2` — 没有处理空值",
      child: "gx",
    }),
  });
  const card = page.getByRole("region", { name: "代码审查结果卡片" });
  await expect.element(card).toBeVisible();
  await card.getByRole("button", { name: "a.ts:2" }).click();
  await expect.poll(() => document.querySelector(".p-code-ln.is-focus")?.textContent).toContain("second");
  await chip.click();
  await page.getByRole("menuitemradio", { name: /^ChatGPT/ }).click();
  await expect.element(chip).toHaveTextContent("回答：ChatGPT");
  await card.getByRole("button", { name: "修复" }).click();
  await expect.element(chip).toHaveTextContent("回答：Claude");
  await expect.element(box).toHaveValue(expect.stringContaining("请修复 `a.ts:2` 的问题：没有处理空值"));
  expect(got("chat_send")).toEqual([]);
});

test.each(["local", "off"])("%s 不显示复核入口", async (id) => {
  await open(id, id !== "local", id !== "off");
  expect(page.getByRole("button", { name: /复核/ }).query()).toBeNull();
});

test("有快照时复核前后净变化，不混入编辑过程", async () => {
  await open("snapshot");
  await expect.element(page.getByText("这一轮前后都有快照")).toBeVisible();
  await review.click();
  await expect.element(box).toHaveValue(expect.stringContaining("-快照前"));
  await expect.element(box).toHaveValue(expect.stringContaining("+快照后"));
  expect((box.element() as HTMLTextAreaElement).value).not.toContain("+新");
});
