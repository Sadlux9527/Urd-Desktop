import { chat, conv, fake, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { ProjectPage } from "../../src/components/ProjectPage";
import { SettingsModal } from "../../src/components/Settings";
import { discardDraft } from "../../src/edit-drafts";
import { resetCloudSet, useCloudSet, type MemFile } from "../../src/cloud/settings";
import { useProject, projectId, saveDesign } from "../../src/project/store";
import { useC2 } from "../../src/store";
import { ev, seal, stats, text, user } from "../unit/events";
import { disk, put, useDisk } from "./disk";

const st = useC2.getState;
const settings = () => page.getByRole("dialog", { name: "设置中心" });
const nav = (name: string | RegExp) => settings().getByRole("button", { name });
const unsaved = () => page.getByText("未保存", { exact: true });
function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

beforeEach(() => {
  useDisk({
    "fs.list": ({ path }: { path: string }) => {
      const dir = "/data/" + path + "/";
      const names = new Set(
        [...disk.keys()].filter((k) => k.startsWith(dir)).map((k) => k.slice(dir.length).split("/")[0]),
      );
      return { entries: [...names].map((name) => ({ name, type: "file" })) };
    },
    "fs.write": ({ path, text }: { path: string; text: string }) => {
      put("/data/" + path, text);
      return { path, length: text.length };
    },
    "fs.remove": ({ path }: { path: string }) => {
      const p = "/data/" + path;
      for (const k of [...disk.keys()]) if (k === p || k.startsWith(p + "/")) disk.delete(k);
      return null;
    },
    "fs.stat": ({ path }: { path: string }) => {
      const f = disk.get(path);
      if (f) return { path, realpath: path, exists: true, type: "file", size: f.bytes.length, mtimeMs: f.mtime };
      return { path, realpath: path, exists: path === "/work", type: "dir" };
    },
  });
});

afterEach(async () => {
  const pid = (await projectId("/work")).id;
  for (const key of [
    "c1::mem::-project/MEMORY.md",
    "c1::s1::msg::m1::1700000001",
    `proj::${pid}::design::v1`,
    `proj::${pid}::design::v2`,
  ])
    discardDraft(key);
  delete fake.on.native;
  resetCloudSet();
  useProject.getState().closePage();
  st().closeSettings();
});

test("云端记忆切页回来保留草稿；服务器更新时提示并可放弃到新内容", async () => {
  await push("c2ly-usage", { me: "m1", cloud: true });
  const original: MemFile = { project: "-project", name: "MEMORY.md", text: "旧记忆", modified: 1 };
  st().openSettings("cloud");
  await show(<SettingsModal />);
  await chat({ t: "memory", state: { files: [original] } });
  await userEvent.click(page.getByText("MEMORY.md"));
  const memory = page.getByRole("textbox", { name: "记忆 MEMORY.md" });
  await expect.element(memory).toHaveValue("旧记忆");
  await userEvent.fill(memory, "本地修改中的记忆");
  await userEvent.click(nav("通用与权限"));
  await expect.element(nav(/云端与登录.*有未保存的修改/)).toBeVisible();
  await userEvent.click(nav(/云端与登录/));
  await userEvent.click(page.getByText("MEMORY.md"));
  await expect.element(memory).toHaveValue("本地修改中的记忆");

  await chat({ t: "memory", state: { files: [{ ...original, text: "服务器新记忆", modified: 2 }] } });
  await expect.element(page.getByText("服务器上的内容已经变了")).toBeVisible();
  await expect.element(memory).toHaveValue("本地修改中的记忆");
  await userEvent.click(page.getByRole("button", { name: "放弃修改" }));
  await expect.element(memory).toHaveValue("服务器新记忆");
});

test("云端记忆删除、保存失败恢复、卸载后回执都会清草稿", async () => {
  await push("c2ly-usage", { me: "m1", cloud: true });
  const original: MemFile = { project: "-project", name: "MEMORY.md", text: "原文", modified: 1 };
  st().openSettings("cloud");
  await show(<SettingsModal />);
  await chat({ t: "memory", state: { files: [original] } });
  await userEvent.click(page.getByText("MEMORY.md"));
  const memory = page.getByRole("textbox", { name: "记忆 MEMORY.md" });
  await userEvent.fill(memory, "删除前修改");
  await userEvent.click(settings().getByRole("button", { name: "删除", exact: true }));
  await userEvent.click(
    page.getByRole("dialog", { name: "删除记忆“MEMORY.md”？" }).getByRole("button", { name: "删除", exact: true }),
  );
  await expect.element(nav(/云端与登录.*有未保存的修改/)).not.toBeInTheDocument();
  await chat({ t: "memory", state: { files: [] } });

  await chat({ t: "memory", state: { files: [original] } });
  await userEvent.click(page.getByText("MEMORY.md"));
  await userEvent.fill(memory, "失败的新文本");
  fake.on.control = ({ msg }) => {
    if (msg.t === "memory_set") throw new Error("保存失败");
    return null;
  };
  await userEvent.click(page.getByRole("button", { name: "保存", exact: true }));
  await expect.element(page.getByText("保存失败")).toBeVisible();
  await userEvent.fill(memory, "原文");
  await expect.element(nav(/云端与登录.*有未保存的修改/)).not.toBeInTheDocument();
  delete fake.on.control;

  await userEvent.fill(memory, "保存中的文本");
  await userEvent.click(page.getByRole("button", { name: "保存", exact: true }));
  await userEvent.click(nav("通用与权限"));
  await chat({ t: "memory", state: { files: [{ ...original, text: "保存中的文本" }] } });
  await expect.element(nav(/云端与登录.*有未保存的修改/)).not.toBeInTheDocument();
});

test("设计规范按版本保留草稿；保存后旧版本没有未保存状态", async () => {
  await saveDesign("/work", { tokens: { color: { $value: "#111111" } }, usage: "第一版", components: [] });
  await saveDesign("/work", { tokens: { color: { $value: "#222222" } }, usage: "第二版", components: [] });
  useProject.getState().openPage("/work", "design");
  await show(<ProjectPage />);
  const dialog = page.getByRole("dialog", { name: "项目资料：work" });
  const version = dialog.getByRole("combobox", { name: "查看" });
  const usage = dialog.getByRole("textbox").nth(1);
  await expect.element(usage).toHaveValue("第二版");
  await userEvent.fill(usage, "第一版");
  await expect.element(dialog.getByRole("button", { name: /设计规范.*有未保存的修改/ })).toBeVisible();
  await userEvent.selectOptions(version, "1");
  await expect.element(usage).toHaveValue("第一版");
  await userEvent.selectOptions(version, "2");
  await expect.element(usage).toHaveValue("第一版");
  await expect.element(unsaved()).toBeVisible();

  await userEvent.click(dialog.getByRole("button", { name: "保存为 v3" }));
  await expect.element(page.getByText(/已存为 v3/)).toBeVisible();
  await userEvent.selectOptions(version, "2");
  await expect.element(usage).toHaveValue("第二版");
  await expect.element(unsaved()).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: /设计规范.*有未保存的修改/ })).not.toBeInTheDocument();
});

test("设计规范切版本读盘期间不显示旧版内容，也不清掉新版本草稿", async () => {
  await saveDesign("/work", { tokens: {}, usage: "第一版", components: [] });
  await saveDesign("/work", { tokens: {}, usage: "第二版", components: [] });
  const { id } = await projectId("/work");
  const started = latch();
  const release = latch();
  const native = fake.on.native!;
  fake.on.native = async (args) => {
    const nested = args.args ?? args;
    if (args.op === "fs.read" && String(nested.path).includes(`/projects/${id}/design/v1.json`)) {
      started.release();
      await release.ready;
    }
    return native(args);
  };
  useProject.getState().openPage("/work", "design");
  await show(<ProjectPage />);
  const dialog = page.getByRole("dialog", { name: "项目资料：work" });
  const version = dialog.getByRole("combobox", { name: "查看" });
  const usage = dialog.getByRole("textbox").nth(1);
  await expect.element(usage).toHaveValue("第二版");
  await userEvent.fill(usage, "第一版");
  await userEvent.selectOptions(version, "1");
  await started.ready;
  await expect.element(usage).not.toBeInTheDocument();
  release.release();
  await expect.element(usage).toHaveValue("第一版");
  await userEvent.selectOptions(version, "2");
  await expect.element(usage).toHaveValue("第一版");
  await expect.element(unsaved()).toBeVisible();
});

test("历史消息改到一半切换对话回来仍在编辑；取消后不再编辑", async () => {
  await list(conv("s1", "第一段"), conv("s2", "第二段"));
  st().open("s1");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  const first = seal([ev("mark", "m1"), user("原始提问"), text("回答"), stats()]);
  const second = seal([user("另一条提问")]);
  await history("s1", first);
  await expect.element(page.getByText("原始提问")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "编辑", exact: true }));
  const editor = () => page.getByRole("textbox").first();
  await userEvent.fill(editor(), "改到一半");
  st().open("s2");
  await history("s2", second);
  await expect.element(page.getByText("另一条提问")).toBeVisible();
  st().open("s1");
  await history("s1", first);
  await expect.element(editor()).toHaveValue("改到一半");
  await userEvent.click(page.getByRole("button", { name: "取消", exact: true }));
  st().open("s2");
  await history("s2", second);
  await expect.element(page.getByText("另一条提问")).toBeVisible();
  st().open("s1");
  await history("s1", first);
  await expect.element(page.getByRole("button", { name: "编辑", exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "取消", exact: true })).not.toBeInTheDocument();
});

test("历史消息保存并重来成功后切回不再自动编辑", async () => {
  await list(conv("s1", "第一段"), conv("s2", "第二段"));
  st().open("s1");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  const first = seal([ev("mark", "m1"), user("原始提问"), text("回答"), stats()]);
  const second = seal([user("另一条提问")]);
  await history("s1", first);
  await userEvent.click(page.getByRole("button", { name: "编辑", exact: true }));
  await userEvent.fill(page.getByRole("textbox").first(), "保存的提问");
  fake.on.control = () => null;
  await userEvent.click(page.getByRole("button", { name: "保存并重来" }));
  await expect.element(page.getByRole("button", { name: "编辑", exact: true })).toBeVisible();
  st().open("s2");
  await history("s2", second);
  st().open("s1");
  await history("s1", first);
  await expect.element(page.getByRole("button", { name: "编辑", exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "取消", exact: true })).not.toBeInTheDocument();
  delete fake.on.control;
});
