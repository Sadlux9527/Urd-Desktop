// 从某条回答分叉：chat_rewind 接在那一轮结束的 mark 后面，输入框里的字和图归草稿管。
import { chat, conv, got, history, list, push, show } from "./mount";
import { disk, put, useDisk } from "./disk";
import { fake } from "../unit/fake-tauri";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { asDraftImg, useDrafts } from "../../src/drafts";
import { projectSnapId } from "../../src/rewind";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";
import { mark, seal, stats, text, user } from "../unit/events";

const state = useC2.getState;
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL2EAAAAASUVORK5CYII=";
const scope = (id: string) => `${state().prefs.active}::${id}`;
const box = page.getByRole("combobox");
const forks = page.getByRole("button", { name: "分叉", exact: true });
const forkBar = page.getByText("发送后会开一个新对话，接着这条回答往下说；原对话不变。");
const thumb = page.getByRole("button", { name: "去掉这张图" });

const turn = (n: number, end = true) => [user(`问${n}`), text(`答${n}`), stats(), ...(end ? [mark(`m${n}`)] : [])];
const chatAnchor = useUiPrefs.getState().chatAnchor;
// 原生通道的握手只做一次、会被记住：整个文件都用同一个假磁盘，/work 是个文件夹
beforeEach(() =>
  useDisk({
    "fs.stat": ({ path }) =>
      ["/work", "~"].includes(path)
        ? { path, realpath: path, exists: true, type: "dir" }
        : { path, exists: disk.has(path), type: "file" },
    "fs.large": () => ({ files: [] }),
    "fs.usage": () => ({ freeBytes: 4 * 1024 ** 3 }),
    "proc.run": ({ args }: { args: string[] }) => ({
      code: 0,
      stdout: args[0] === "write-tree" ? "current" : "",
      stderr: "",
      truncated: false,
    }),
  }),
);
afterEach(async () => {
  useUiPrefs.getState().setChatAnchor(chatAnchor);
  state().cancelRewind();
  // 发出去的分叉都建好，不留在发件箱里给下一条测试的 created 认领
  for (const m of got("chat_rewind"))
    await chat({ t: "event", session: `${m.session}-${m.id}`, kind: "created", text: "" });
});

async function open(id: string, events = seal([...turn(1), ...turn(2), ...turn(3)]), more: object = {}) {
  useUiPrefs.getState().setChatAnchor(false);
  await list(conv(id, `标题${id}`, more), conv(`${id}-other`, "别的对话"));
  state().open(id);
  await show(
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <Chat />
      <div className="dock">
        <Composer />
      </div>
    </div>,
  );
  await history(id, events);
  await expect.element(page.getByText("答1", { exact: true })).toBeVisible();
}

test("点第二轮回答的「分叉」，打一句发出去：接在第二轮结束的 mark 后面", async () => {
  await open("f1");
  await expect.poll(() => forks.all().length).toBe(3);
  await forks.nth(1).click();
  await expect.element(forkBar).toBeVisible();
  await userEvent.fill(box, "接着第二轮说");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
  expect(got("chat_rewind")[0]).toMatchObject({ session: "f1", at: "m2", text: "接着第二轮说" });
  expect(got("chat_send")).toHaveLength(0);
});

test("最后一轮的回答也能分叉", async () => {
  await open("f2");
  await forks.nth(2).click();
  await userEvent.fill(box, "接着最后一轮");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
  expect(got("chat_rewind")[0]).toMatchObject({ session: "f2", at: "m3" });
});

test("第二轮中途停掉、没有 mark：这一条没有「分叉」，第一轮的有", async () => {
  await open("f3", seal([...turn(1), ...turn(2, false), user("问3"), text("答3（还在写）")]), { running: false });
  await expect.poll(() => forks.all().length).toBe(1);
  await forks.first().click();
  await userEvent.fill(box, "从第一轮接着");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
  expect(got("chat_rewind")[0]).toMatchObject({ at: "m1" });
});

test("输入框里写了一半的字和一张图：点分叉都还在，点取消也都还在", async () => {
  await open("f4");
  await userEvent.fill(box, "写了一半");
  useDrafts.getState().setImgs(scope("f4"), [asDraftImg({ media_type: "image/png", data: pixel })]);
  await expect.element(thumb).toBeVisible();
  await forks.nth(1).click();
  await expect.element(forkBar).toBeVisible();
  await expect.element(box).toHaveValue("写了一半");
  await expect.element(thumb).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect.element(forkBar).not.toBeInTheDocument();
  await expect.element(box).toHaveValue("写了一半");
  await expect.element(thumb).toBeVisible();
});

test("分叉发出、新对话还没建好时断了线：后来打的字还在，发出去那句写成提示，提示条还是分叉那句", async () => {
  await open("f5");
  await forks.nth(1).click();
  await userEvent.fill(box, "发出去的这句");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
  await expect.element(box).toHaveValue("");
  await userEvent.fill(box, "后来又打的");
  await push("c2ly-status", "offline|session ended; reconnecting");
  await expect.element(forkBar).toBeVisible();
  await expect.element(box).toHaveValue("后来又打的");
  await expect.element(page.getByText(/「分叉」发出时断了线.*发出去的这句/s)).toBeVisible();
  await push("c2ly-status", "online");
});

test("先点「从这里重来」再点「分叉」：框里是原来的草稿，不是带回来的旧提问", async () => {
  await open("f6");
  await userEvent.fill(box, "我的草稿");
  await page.getByRole("button", { name: "从这里重来" }).nth(1).click();
  await expect.element(box).toHaveValue("问2");
  await forks.nth(0).click();
  await expect.element(forkBar).toBeVisible();
  await expect.element(box).toHaveValue("我的草稿");
});

test("「重来」勾了同时恢复，再点分叉发出去：不弹恢复文件的框", async () => {
  // 第二轮开头有一张快照，「从这里重来」才给「同时恢复」的勾
  snapMeta("f7");
  try {
    await open("f7", undefined, { folder: "/work", on_computer: true });
    await page.getByRole("button", { name: "从这里重来" }).nth(1).click();
    const restore = page.getByRole("checkbox", { name: /同时恢复/ });
    await restore.click();
    await expect.element(restore).toBeChecked();
    await forks.nth(1).click();
    await userEvent.fill(box, "分叉不退文件");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
    expect(got("chat_rewind")[0]).toMatchObject({ at: "m2", text: "分叉不退文件" });
    expect(page.getByRole("dialog").query()).toBeNull();
  } finally {
    disk.clear();
  }
});

test("点分叉后切到别的对话：提示条没了", async () => {
  await open("f8");
  await forks.nth(1).click();
  await expect.element(forkBar).toBeVisible();
  state().open("f8-other");
  await history("f8-other", seal([user("别的")]));
  await expect.element(forkBar).not.toBeInTheDocument();
});

/** 拦住一个原生调用，直到 release() */
function gate() {
  let release!: () => void;
  const open = new Promise<void>((r) => {
    release = r;
  });
  return { open, release };
}

test("拍快照时改选了另一条回答分叉：这条不发，字还在", async () => {
  const g = gate(),
    held = { hit: false };
  useDisk({
    "fs.stat": ({ path }) =>
      ["/work", "~"].includes(path)
        ? { path, realpath: path, exists: true, type: "dir" }
        : { path, exists: disk.has(path), type: "file" },
    "fs.large": () => ({ files: [] }),
    "fs.usage": () => ({ freeBytes: 4 * 1024 ** 3 }),
    "proc.run": async ({ args }: { args: string[] }) => {
      if (args[0] === "add") {
        held.hit = true;
        await g.open;
      }
      return { code: 0, stdout: args[0] === "write-tree" ? "current" : "", stderr: "", truncated: false };
    },
  });
  try {
    await open("f12", undefined, { folder: "/work", on_computer: true });
    await forks.nth(1).click();
    await userEvent.fill(box, "本来要从第二轮分");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(held.hit).toBe(true));
    await forks.nth(0).click();
    g.release();
    await expect.element(page.getByText("发送准备期间改了分叉或重来的位置", { exact: false })).toBeVisible();
    expect(got("chat_rewind")).toHaveLength(0);
    expect(got("chat_send")).toHaveLength(0);
    await expect.element(box).toHaveValue("本来要从第二轮分");
    await expect.element(forkBar).toBeVisible();
  } finally {
    g.release();
    disk.clear();
  }
});

test("展开项目命令时取消了分叉：这条不发，字还在", async () => {
  const g = gate();
  useDisk({
    "fs.stat": ({ path }) =>
      ["/cmds", "~"].includes(path)
        ? { path, realpath: path, exists: true, type: "dir" }
        : { path, exists: disk.has(path), type: "file" },
  });
  put("/cmds/.claude/commands/go.md", "接着说：$ARGUMENTS");
  const read = fake.on.read_text!;
  fake.on.read_text = async (a: any) => {
    await g.open;
    return read(a);
  };
  try {
    await open("f13", undefined, { folder: "/cmds", on_computer: true });
    await forks.nth(1).click();
    await userEvent.fill(box, "/go 第二轮");
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Enter}");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect.element(forkBar).not.toBeInTheDocument();
    g.release();
    await expect.element(page.getByText("发送准备期间改了分叉或重来的位置", { exact: false })).toBeVisible();
    expect(got("chat_rewind")).toHaveLength(0);
    expect(got("chat_send")).toHaveLength(0);
    await expect.element(box).toHaveValue("/go 第二轮");
  } finally {
    g.release();
    disk.clear();
  }
});

test("展开项目命令时切到了别的对话：哪边都不发，回到原对话能看到说明", async () => {
  const g = gate();
  useDisk({
    "fs.stat": ({ path }) =>
      ["/cmds2", "~"].includes(path)
        ? { path, realpath: path, exists: true, type: "dir" }
        : { path, exists: disk.has(path), type: "file" },
  });
  put("/cmds2/.claude/commands/go.md", "接着说：$ARGUMENTS");
  const read = fake.on.read_text!;
  let asked = false;
  fake.on.read_text = async (a: any) => {
    asked = true;
    await g.open;
    return read(a);
  };
  try {
    await open("f19", undefined, { folder: "/cmds2", on_computer: true });
    await userEvent.fill(box, "/go 原对话");
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(asked).toBe(true));
    state().open("f19-other");
    await history("f19-other", seal([user("别的")]));
    await userEvent.fill(box, "别处的字");
    g.release();
    // 原来那次发送收尾了，发送键才会亮
    await expect.element(page.getByRole("button", { name: "发送" })).toBeEnabled();
    state().open("f19");
    await history("f19", seal([...turn(1), ...turn(2), ...turn(3)]));
    await expect.element(page.getByText("发送准备期间切换了对话，已取消本次发送以免发错对话")).toBeVisible();
    expect(got("chat_send")).toHaveLength(0);
  } finally {
    g.release();
    fake.on.read_text = read;
    disk.clear();
  }
});

test("第一个分叉还没建好时又点了一个分叉：新对话建好后，在新对话里打的字发到新对话", async () => {
  await open("f14");
  await forks.nth(1).click();
  await userEvent.fill(box, "第一个分叉");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
  await forks.nth(0).click();
  await expect.element(forkBar).toBeVisible();
  await chat({ t: "event", session: "f14-new", kind: "created", text: "" });
  await vi.waitFor(() => expect(state().current).toBe("f14-new"));
  await expect.element(forkBar).not.toBeInTheDocument();
  await userEvent.fill(box, "在新对话里说");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1));
  expect(got("chat_send")[0]).toMatchObject({ session: "f14-new", text: "在新对话里说" });
  expect(got("chat_rewind")).toHaveLength(1);
});

test("带图的分叉断线退回时框里只贴了张新图：新图留着，旧图写成要重新添加", async () => {
  const gif = "R0lGODlhAQABAAAAACw=";
  await open("f15");
  await forks.nth(1).click();
  useDrafts.getState().setImgs(scope("f15"), [asDraftImg({ media_type: "image/png", data: pixel })]);
  await userEvent.fill(box, "带图的这句");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
  await expect.element(box).toHaveValue("");
  useDrafts.getState().setImgs(scope("f15"), [asDraftImg({ media_type: "image/gif", data: gif })]);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await expect.element(page.getByText(/「分叉」发出时断了线.*图片要重新添加.*带图的这句/s)).toBeVisible();
  expect(useDrafts.getState().buckets[scope("f15")]?.imgs.map((i) => i.data)).toEqual([gif]);
  await expect.element(box).toHaveValue("");
  await push("c2ly-status", "online");
});

test("「从这里重来」断线退回时框里已经贴了张新图：新图留着，退回的图加在后面", async () => {
  const gif = "R0lGODlhAQABAAAAACw=";
  await open("f16");
  await page.getByRole("button", { name: "从这里重来", exact: true }).nth(1).click();
  useDrafts.getState().setImgs(scope("f16"), [asDraftImg({ media_type: "image/png", data: pixel })]);
  await userEvent.fill(box, "重来带图");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
  await expect.element(box).toHaveValue("");
  useDrafts.getState().setImgs(scope("f16"), [asDraftImg({ media_type: "image/gif", data: gif })]);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await expect.element(box).toHaveValue("重来带图");
  expect(useDrafts.getState().buckets[scope("f16")]?.imgs.map((i) => i.data)).toEqual([gif, pixel]);
  await push("c2ly-status", "online");
});

test("ChatGPT、Gemini 的对话没有「分叉」", async () => {
  await open("f9", undefined, { agent: "chatgpt" });
  await expect.element(page.getByText("答3", { exact: true })).toBeVisible();
  expect(forks.all()).toHaveLength(0);
});

test("缓存那一页没有 mark、服务器那一页有：按钮出得来", async () => {
  const withMarks = seal([...turn(1), ...turn(2)]);
  await open(
    "f10",
    withMarks.filter((e) => e.kind !== "mark"),
  );
  expect(forks.all()).toHaveLength(0);
  await history("f10", withMarks);
  await expect.poll(() => forks.all().length).toBe(2);
});

test("分叉出来的新对话：刚发的那句下面说明是从哪分出来的，点了回到原对话", async () => {
  await open("f11");
  await forks.nth(1).click();
  await userEvent.fill(box, "新对话第一句");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_rewind")).toHaveLength(1));
  await chat({ t: "event", session: "f11-new", kind: "created", text: "" });
  await expect.element(page.getByText("从「标题f11」分出来的，前面的内容在原对话里。", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "回到原对话" }).click();
  await vi.waitFor(() => expect(state().current).toBe("f11"));
});

const snapMeta = (session: string) => {
  const pid = projectSnapId("/work");
  put(
    `/data/snapshots/${pid}.meta.json`,
    JSON.stringify({
      snapshots: [
        {
          id: "s2",
          tree: "before",
          turnMark: "m1",
          atMs: (1_700_000_000 + 3) * 1000,
          projectId: pid,
          folder: "/work",
          session,
          kind: "turn",
          commit: "c",
          skippedLarge: [],
          skippedIgnoredCount: 0,
          skippedIgnoredSample: [],
        },
      ],
    }),
  );
};

test.each([
  ["切到别的对话", () => state().open("r1-other")],
  ["取消重来", () => state().cancelRewind()],
])("「重来」勾了同时恢复、确认框开着时%s再点恢复：不动文件、不发重来，提示目标已变化", async (_name, away) => {
  const ran: string[][] = [];
  useDisk({
    "fs.stat": ({ path }) =>
      ["/work", "~"].includes(path)
        ? { path, realpath: path, exists: true, type: "dir" }
        : { path, exists: disk.has(path), type: "file" },
    "fs.large": () => ({ files: [] }),
    "fs.usage": () => ({ freeBytes: 4 * 1024 ** 3 }),
    "proc.run": ({ args }: { args: string[] }) => {
      ran.push(args);
      const stdout =
        args[0] === "write-tree"
          ? "current"
          : args.includes("--name-status") && args.at(-2) === "before"
            ? "M\0a.txt\0"
            : "";
      return { code: 0, stdout, stderr: "", truncated: false };
    },
  });
  snapMeta("r1");
  try {
    await open("r1", undefined, { folder: "/work", on_computer: true });
    await page.getByRole("button", { name: "从这里重来" }).nth(1).click();
    await page.getByRole("checkbox", { name: /同时恢复/ }).click();
    await box.click();
    await userEvent.keyboard("{Enter}");
    const go = page.getByRole("button", { name: "恢复并重来", exact: true });
    await expect.element(go).toBeVisible();
    const before = ran.length;
    away();
    await go.click();
    await expect.element(page.getByText("重来目标已变化，未恢复文件")).toBeVisible();
    expect(ran.slice(before)).toEqual([]);
    expect(got("chat_rewind")).toHaveLength(0);
  } finally {
    disk.clear();
  }
});

test("「重来」勾了同时恢复、走旧活动记录恢复时撤销失败：不重发，字还在输入框", async () => {
  fake.on.undo_change = () => {
    throw "文件已被改过";
  };
  useC2.setState({
    activities: [
      {
        id: "edit-r2",
        tool: "fs_write",
        root: "/work",
        path: "a.txt",
        old: "旧",
        new: "新",
        ok: true,
        at: 1_700_000_100_000,
        conv: "r2",
      },
    ],
  });
  try {
    await open("r2", undefined, { folder: "/work", on_computer: true });
    await page.getByRole("button", { name: "从这里重来" }).nth(1).click();
    await page.getByRole("checkbox", { name: /同时恢复/ }).click();
    await box.click();
    await userEvent.keyboard("{Enter}");
    await page.getByRole("button", { name: "恢复并重来", exact: true }).click();
    await expect.element(page.getByText(/遇到冲突停下/)).toBeVisible();
    expect(got("chat_rewind")).toHaveLength(0);
    await expect.element(box).toHaveValue("问2");
  } finally {
    useC2.setState({ activities: [] });
    delete fake.on.undo_change;
    disk.clear();
  }
});

test("「重来」条开着时又改了文件：条上的改动数跟着变", async () => {
  const edit = (id: string, path: string, at: number) => ({
    id,
    tool: "fs_write",
    root: "/work",
    path,
    old: "旧",
    new: "新",
    ok: true,
    at,
    conv: "r2",
  });
  useC2.setState({ activities: [edit("edit-a", "a.txt", 1_700_000_100_000)] });
  try {
    await open("r2", undefined, { folder: "/work", on_computer: true });
    await page.getByRole("button", { name: "从这里重来" }).nth(1).click();
    await expect.element(page.getByText("同时恢复之后的 1 处改动（1 个文件）")).toBeVisible();
    useC2.setState((s) => ({ activities: [...s.activities, edit("edit-b", "b.txt", 1_700_000_200_000)] }));
    await expect.element(page.getByText("同时恢复之后的 2 处改动（2 个文件）")).toBeVisible();
    // 都撤销了：勾选和「仅恢复文件」一起消失
    useC2.setState((s) => ({ activities: s.activities.map((x) => ({ ...x, undone: true })) }));
    await expect.element(page.getByRole("checkbox", { name: /同时恢复/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "仅恢复文件" })).not.toBeInTheDocument();
  } finally {
    useC2.setState({ activities: [] });
    disk.clear();
  }
});
