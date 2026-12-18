import { conv, fake, got, hide, history, list, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { projectSnapId } from "../../src/rewind";
import { useC2 } from "../../src/store";
import type { ChatEvent } from "../../src/timeline";
import { disk, put, useDisk } from "./disk";

const at = Math.floor(Date.now() / 1000) - 3600;
const events: ChatEvent[] = [
  { id: 1, at: at - 100, kind: "mark", text: "previous" },
  { id: 2, at, kind: "user", text: "把它整理一下" },
  { id: 3, at: at + 4, kind: "text", text: "整理好了" },
  { id: 4, at: at + 4, kind: "mark", text: "done" },
];
const pid = projectSnapId("/work");
const meta = `/data/snapshots/${pid}.meta.json`;
const snap = (id: string, tree: string, turnMark: string, atMs: number) => ({
  id,
  tree,
  turnMark,
  atMs,
  projectId: pid,
  folder: "/work",
  session: "a",
  kind: "turn",
  commit: "commit",
  skippedLarge: [],
  skippedIgnoredCount: 0,
  skippedIgnoredSample: [],
});
const prompt = page.getByRole("dialog", { name: "重跑这一轮？" });
const button = (name: string) => prompt.getByRole("button", { name, exact: true });
const restore = "恢复文件再重跑";
let handlers: typeof fake.on, state: ReturnType<typeof useC2.getState>;

beforeEach(() => {
  handlers = { ...fake.on };
  state = useC2.getState();
});
afterEach(async () => {
  if (button("取消").query() && !prompt.query()?.closest("[data-leaving]")) await userEvent.click(button("取消"));
  hide();
  useC2.setState({ sessions: state.sessions });
  fake.on = handlers;
  disk.clear();
});

let trees = 0;
async function setup({
  snapshot = true,
  changed = true,
  local = true,
  folder = "/work",
  stale = false,
  large = false,
  gate = Promise.resolve(),
} = {}) {
  trees = 0;
  useDisk({
    "fs.stat": ({ path }) =>
      ["/work", "~"].includes(path)
        ? { path, realpath: path, exists: true, type: "dir" }
        : { path, exists: disk.has(path), type: "file" },
    "fs.large": () => ({ files: large ? [{ path: "big.bin", size: 900 * 1024 ** 2 }] : [] }),
    "fs.usage": () => ({ freeBytes: 4 * 1024 ** 3 }),
    "proc.run": ({ args }: { args: string[] }) => {
      const tree = args[0] === "write-tree";
      if (tree) trees++;
      // 第二次算当前的树是在确认之后：stale 时它和确认前不一样
      const stdout = tree
        ? stale && trees > 1
          ? "changed-again"
          : "current"
        : args[0] === "ls-tree"
          ? "big.bin\0a.txt\0"
          : args.includes("--name-status") && args.at(-2) === "before" && changed
            ? "M\0a.txt\0A\0b.txt\0"
            : "";
      const result = { code: 0, stdout, stderr: "", truncated: false };
      return tree ? gate.then(() => result) : result;
    },
  });
  // 有更近的其他轮次时，仍按上一条 mark 找这一轮的快照。
  if (snapshot)
    put(
      meta,
      JSON.stringify({
        snapshots: [snap("target", "before", "previous", at * 1000 - 2000), snap("other", "other", "later", at * 1000)],
      }),
    );
  await list(conv("a", "甲", { folder, on_computer: local }), conv("b", "乙", { folder, on_computer: local }));
  useC2.getState().open("a");
  await show(<Chat />);
  await history("a", events);
}
const rerun = page.getByRole("button", { name: "重跑这一轮" });
async function open(options: Parameters<typeof setup>[0] = {}) {
  await setup(options);
  await userEvent.click(rerun);
  await expect.element(prompt).toBeVisible();
}

test("这轮有快照和文件改动时，显示恢复选项、文件数，也可以只重跑", async () => {
  await open();
  await expect.element(button(restore)).toBeVisible();
  await expect.element(prompt.getByText(/涉及 2 项文件变化/)).toBeVisible();
  await userEvent.click(button("只重跑"));
  await expect
    .poll(() => got("chat_rewind").at(-1))
    .toMatchObject({ session: "a", at: "previous", text: "把它整理一下" });
});

test.each([
  ["没有快照", { snapshot: false }],
  ["没有文件改动", { changed: false }],
  ["云端对话", { local: false }],
  ["没有工作区", { folder: "" }],
] as const)("%s时只显示原来的重跑确认", async (_name, options) => {
  await open(options);
  await expect.element(button("重跑")).toBeVisible();
  expect(button(restore).query()).toBeNull();
  await userEvent.click(button("取消"));
});

test("确认后文件又被修改时说明恢复失败，不发送重跑", async () => {
  await open({ stale: true });
  await userEvent.click(button(restore));
  await expect.element(page.getByText(/工作区又发生了新的文件变化.*未重发对话/)).toBeVisible();
  expect(got("chat_rewind")).toEqual([]);
});

test("检查文件期间按钮点不了，检查完才弹框", async () => {
  let go!: () => void;
  await setup({
    gate: new Promise<void>((ok) => {
      go = ok;
    }),
  });
  await userEvent.click(rerun);
  await expect.element(rerun).toBeDisabled();
  expect(prompt.query()).toBeNull();
  go();
  await expect.element(button(restore)).toBeVisible();
  await userEvent.click(button("取消"));
  await expect.element(rerun).toBeEnabled();
});

test("确认框开着时切到了别的对话：不动文件、不重跑，回来看到说明", async () => {
  await open();
  useC2.getState().open("b");
  await userEvent.click(button(restore));
  useC2.getState().open("a");
  await history("a", events);
  await expect.element(page.getByText("切到了别的对话，这一轮没有重跑，文件也没动。")).toBeVisible();
  expect(trees).toBe(1);
  expect(got("chat_rewind")).toEqual([]);
});

test("有超限的大文件挡着、没法自动恢复时，不给恢复按钮，说明原因", async () => {
  await open({ large: true });
  await expect.element(prompt.getByText(/big\.bin.*没法自动恢复/)).toBeVisible();
  await expect.element(button("只重跑")).toBeVisible();
  expect(button(restore).query()).toBeNull();
  await userEvent.click(button("取消"));
});
