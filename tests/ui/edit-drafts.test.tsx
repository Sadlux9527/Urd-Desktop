// 编辑中的内容放在内存草稿里（前端查漏 F2a）：切页签、关设置、切账号回来都还在，「放弃修改」回到服务器上的值
// 固定成 Mac：Windows 上 Urd 会往长期指令末尾补一段（决策 0064），这里测的草稿不该跟着平台变
import "../as-mac";
import { chat, fake, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ProjectPage } from "../../src/components/ProjectPage";
import { SettingsModal } from "../../src/components/Settings";
import { switchTo } from "../../src/core/conn";
import { discardDraft } from "../../src/edit-drafts";
import { cleanStaging } from "../../src/mcpb";
import { projectId, useProject } from "../../src/project/store";
import { useC2 } from "../../src/store";
import { disk, put, textOf, useDisk } from "./disk";

const st = useC2.getState;
const settings = () => page.getByRole("dialog", { name: "设置中心" });
const nav = (name: string | RegExp) => settings().getByRole("button", { name });
const box = () => settings().getByRole("textbox").first();
const unsaved = () => page.getByText("未保存", { exact: true });
const discard = () => page.getByRole("button", { name: "放弃修改" });

// 原生能力一个文件只探测一次：每个用例都装上全套操作
beforeEach(() => projectDisk());
afterEach(async () => {
  // 草稿在内存里，跨用例会留着
  const notes = `proj::${(await projectId("/work")).id}::notes`;
  for (const k of ["c1::inst", "c2::inst", "mcpb", notes]) discardDraft(k);
  delete fake.on.control;
  delete fake.on.native;
  st().closeSettings();
  useProject.getState().closePage();
});

async function instructions(server: string) {
  st().openSettings("instructions");
  await show(<SettingsModal />);
  await chat({ t: "instructions", text: server });
  await expect.element(box()).toHaveValue(server);
}

test("长期指令改了：切到外观页再回来还在，关掉设置再开也在；页签上有个点", async () => {
  await instructions("服务器上的指令");
  await userEvent.fill(box(), "改到一半的指令");
  await expect.element(unsaved()).toBeVisible();
  await userEvent.click(nav("外观与动效"));
  await expect.element(nav(/长期指令.*有未保存的修改/)).toBeVisible();
  await userEvent.click(nav(/长期指令/));
  await expect.element(box()).toHaveValue("改到一半的指令");
  st().closeSettings();
  await expect.element(settings()).not.toBeInTheDocument();
  st().openSettings("instructions");
  await expect.element(box()).toHaveValue("改到一半的指令");
  await userEvent.click(discard());
  await expect.element(box()).toHaveValue("服务器上的指令");
  await expect.element(unsaved()).not.toBeInTheDocument();
});

test("长期指令没存上：草稿还在，放弃修改回到服务器上原来的", async () => {
  await instructions("原来的指令");
  fake.on.control = ({ msg }) => {
    if (msg.t === "instructions_set") throw "没连上";
    return null;
  };
  await userEvent.fill(box(), "想存的指令");
  await userEvent.click(settings().getByRole("button", { name: "保存指令" }));
  await expect.element(settings().getByRole("button", { name: "保存指令" })).toBeEnabled();
  await expect.element(box()).toHaveValue("想存的指令");
  await expect.element(unsaved()).toBeVisible();
  await userEvent.click(discard());
  await expect.element(box()).toHaveValue("原来的指令");
});

test("存了以后接着打字：晚到的回执不清掉新打的字", async () => {
  await instructions("旧指令");
  await userEvent.fill(box(), "新指令");
  await userEvent.click(settings().getByRole("button", { name: "保存指令" }));
  await userEvent.type(box(), "，再加一句");
  await chat({ t: "instructions", text: "新指令" });
  await expect.element(settings().getByText("已保存")).toBeVisible();
  await expect.element(box()).toHaveValue("新指令，再加一句");
  await expect.element(unsaved()).toBeVisible();
  await userEvent.fill(box(), "新指令");
  await expect.element(unsaved()).not.toBeInTheDocument();
});

test("切到账号乙看不到甲的草稿，切回甲还在", async () => {
  await instructions("甲的指令");
  await userEvent.fill(box(), "甲改到一半");
  await switchTo("c2");
  await vi.waitFor(() => expect(st().prefs.active).toBe("c2"));
  await push("c2ly-status", "online");
  await chat({ t: "instructions", text: "乙的指令" });
  await expect.element(box()).toHaveValue("乙的指令");
  await expect.element(unsaved()).not.toBeInTheDocument();
  await switchTo("c1");
  await vi.waitFor(() => expect(st().prefs.active).toBe("c1"));
  await push("c2ly-status", "online");
  await chat({ t: "instructions", text: "甲的指令" });
  await expect.element(box()).toHaveValue("甲改到一半");
});

const ran = (stdout: object) => ({
  code: 0,
  signal: 0,
  stdout: JSON.stringify({ ok: true, ...stdout }),
  stderr: "",
  truncated: false,
  timedOut: false,
  ms: 1,
});
const manifest = {
  name: "demo",
  displayName: "演示",
  version: "1.0.0",
  description: "",
  author: "",
  serverType: "node",
  userConfig: { city: { type: "string", title: "城市", sensitive: false } },
};

function projectDisk() {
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
    "dlg.open": () => ({ paths: ["/u/demo.mcpb"] }),
    "proc.run": ({ args: [, act] }: { args: string[] }) => (act === "unpack" ? ran({ manifest, issues: [] }) : ran({})),
  });
}

test("项目约定改了：切到别的页签再回来还在", async () => {
  useProject.getState().openPage("/work", "notes");
  await show(<ProjectPage />);
  const proj = page.getByRole("dialog", { name: "项目资料：work" });
  const notes = proj.getByRole("textbox");
  await expect.element(notes).toBeVisible();
  await userEvent.fill(notes, "用两个空格缩进");
  await expect.element(unsaved()).toBeVisible();
  await userEvent.click(proj.getByRole("button", { name: "已记住的决定" }));
  await expect.element(proj.getByRole("button", { name: /项目约定.*有未保存的修改/ })).toBeVisible();
  await userEvent.click(proj.getByRole("button", { name: /项目约定/ }));
  await expect.element(notes).toHaveValue("用两个空格缩进");
  await userEvent.click(proj.getByRole("button", { name: "保存约定" }));
  await expect.element(unsaved()).not.toBeInTheDocument();
  await expect.element(notes).toHaveValue("用两个空格缩进");
  expect([...disk.keys()].filter((k) => k.endsWith("/notes.md")).map(textOf)).toEqual(["用两个空格缩进"]);
});

test(".mcpb 扩展预览填了一半：切到别的页签再回来还在", async () => {
  put("/usr/local/bin/node", "");
  put("/u/demo.mcpb", "zip");
  fake.on.mcp_status = () => [];
  try {
    st().openSettings("mcp");
    await show(<SettingsModal />);
    await userEvent.click(settings().getByRole("button", { name: /\.mcpb/ }));
    const city = settings().getByRole("textbox", { name: "城市" });
    await userEvent.fill(city, "深圳");
    await userEvent.click(nav("外观与动效"));
    await expect.element(nav(/MCP 扩展.*有未保存的修改/)).toBeVisible();
    await userEvent.click(nav(/MCP 扩展/));
    await expect.element(city).toHaveValue("深圳");
    await expect.element(settings().getByText("演示 v1.0.0")).toBeVisible();
  } finally {
    delete fake.on.mcp_status;
  }
});

test("启动时删掉上次留下的 .mcpb 暂存目录，.keep 留着", async () => {
  put("/data/extensions/.staging/.keep", "");
  put("/data/extensions/.staging/k3x9/manifest.json", "{}");
  put("/data/extensions/.staging/probe-1.json", "{}");
  put("/data/extensions/demo/meta.json", "{}");
  await cleanStaging();
  expect([...disk.keys()].filter((k) => k.startsWith("/data/extensions/")).sort()).toEqual([
    "/data/extensions/.staging/.keep",
    "/data/extensions/demo/meta.json",
  ]);
});
