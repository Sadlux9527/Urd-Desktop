// 内存草稿和保存回执、重读、切账号、异步安装交错时（前端查漏 F2a，评审找到的反例）
// 固定成 Mac：Windows 上 Urd 会往长期指令末尾补一段（决策 0064），这里测的草稿不该跟着平台变
import "../as-mac";
import { chat, fake, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ProjectPage } from "../../src/components/ProjectPage";
import { SettingsModal } from "../../src/components/Settings";
import { switchTo } from "../../src/core/conn";
import { discardDraft } from "../../src/edit-drafts";
import { projectId, useProject } from "../../src/project/store";
import { useC2 } from "../../src/store";
import { disk, put, textOf, useDisk } from "./disk";

const st = useC2.getState;
const nav = (name: string | RegExp) => page.getByRole("button", { name });
const box = () => page.getByRole("textbox").first();
const unsaved = () => page.getByText("未保存", { exact: true });
const conflict = () => page.getByText("服务器上的内容已经变了");
const dot = (tab: string) => nav(new RegExp(`${tab}.*有未保存的修改`));
const receive = (text: string) => chat({ t: "instructions", text });
/** 手动放行的闸：外部事件（读盘、注册）停在这里，等测试放行 */
function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

let pick = 0;
let runner: (args: string[]) => unknown;
const ran = (v: object) => ({
  code: 0,
  signal: 0,
  stdout: JSON.stringify({ ok: true, ...v }),
  stderr: "",
  truncated: false,
  timedOut: false,
  ms: 1,
});
function unpack(src: string, dest: string) {
  const name = src.includes("one.mcpb") ? "one" : "two";
  const manifest = {
    name,
    displayName: name,
    version: "1.0.0",
    description: "",
    author: "",
    serverType: "node",
    userConfig: { city: { type: "string", title: "城市", sensitive: false } },
  };
  put(dest + "/manifest.json", JSON.stringify(manifest));
  return ran({ manifest, issues: [] });
}

// 原生能力一个文件只探测一次：每个用例都装上全套操作
beforeEach(() => {
  pick = 0;
  runner = ([, act, src, dest]) => (act === "unpack" ? unpack(src, dest) : ran({}));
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
      return { path: "/data/" + path, length: text.length };
    },
    "fs.remove": ({ path }: { path: string }) => {
      const p = "/data/" + path;
      for (const k of [...disk.keys()]) if (k === p || k.startsWith(p + "/")) disk.delete(k);
      return null;
    },
    "dlg.open": () => ({ paths: [++pick === 1 ? "/u/one.mcpb" : "/u/two.mcpb"] }),
    "proc.run": ({ args }: { args: string[] }) => runner(args),
  });
  put("/usr/local/bin/node", "");
  put("/u/one.mcpb", "zip");
  put("/u/two.mcpb", "zip");
  fake.on.mcp_status = () => [];
});
afterEach(async () => {
  st().closeSettings();
  useProject.getState().closePage();
  // 草稿在内存里，跨用例会留着
  const notes = `proj::${(await projectId("/work")).id}::notes`;
  for (const k of ["c1::inst", "c2::inst", "mcpb", notes]) discardDraft(k);
  delete fake.on.mcp_status;
  delete fake.on.native;
  delete fake.on.set_mcp;
});

async function instructions() {
  st().openSettings("instructions");
  await show(<SettingsModal />);
  await receive("原文");
  await expect.element(box()).toHaveValue("原文");
  await userEvent.fill(box(), "原文补充");
  await expect.element(unsaved()).toBeVisible();
}
async function change(id: string, text: string) {
  await switchTo(id);
  await expect.poll(() => st().prefs.active).toBe(id);
  await push("c2ly-status", "online");
  await receive(text);
  await expect.element(box()).toHaveValue(text);
}

test("保存后又删回原文：回执到了，删回的原文还在，算没存的修改", async () => {
  await instructions();
  await userEvent.click(nav("保存指令"));
  await userEvent.fill(box(), "原文");
  await receive("原文补充");
  await expect.element(page.getByText("已保存", { exact: true })).toBeVisible();
  await expect.element(box()).toHaveValue("原文");
  await expect.element(unsaved()).toBeVisible();
});

test("服务器上改了：删回起稿的原文不丢；改成和服务器一样，草稿和页签上的点都没了", async () => {
  await instructions();
  await receive("另一台电脑写的");
  await expect.element(conflict()).toBeVisible();
  await expect.element(box()).toHaveValue("原文补充");
  await userEvent.fill(box(), "原文");
  await expect.element(box()).toHaveValue("原文");
  await expect.element(unsaved()).toBeVisible();
  await userEvent.fill(box(), "另一台电脑写的");
  await expect.element(unsaved()).not.toBeInTheDocument();
  await expect.element(dot("长期指令")).not.toBeInTheDocument();
});

test("甲保存后没等回执就切去乙：切回甲读到存好的值，点没了，之后别处改的照常显示", async () => {
  await instructions();
  await userEvent.click(nav("保存指令"));
  await change("c2", "乙的指令");
  await change("c1", "原文补充");
  await expect.element(unsaved()).not.toBeInTheDocument();
  await expect.element(dot("长期指令")).not.toBeInTheDocument();
  await change("c2", "乙的指令");
  await change("c1", "甲在另一台电脑改的");
});

test("项目约定还在读：不给编辑框；读完是文件里的内容", async () => {
  const { id } = await projectId("/work");
  const path = `/data/projects/${id}/notes.md`;
  put(path, "已有约定");
  const read = latch(),
    resume = latch();
  const native = fake.on.native!;
  fake.on.native = async (a) => {
    if (a.op === "fs.read" && (a.args ?? a).path === path) {
      read.release();
      await resume.ready;
    }
    return native(a);
  };
  useProject.getState().openPage("/work", "notes");
  await show(<ProjectPage />);
  await read.ready;
  await expect.element(page.getByText("读取中…")).toBeVisible();
  expect(page.getByRole("textbox").query()).toBeNull();
  resume.release();
  await expect.element(box()).toHaveValue("已有约定");
});

test("项目约定：放弃修改回到文件里的；保存时编辑框不闪回旧内容", async () => {
  const { id } = await projectId("/work");
  const path = `/data/projects/${id}/notes.md`;
  put(path, "已有约定");
  useProject.getState().openPage("/work", "notes");
  await show(<ProjectPage />);
  await expect.element(box()).toHaveValue("已有约定");
  await userEvent.fill(box(), "不要了");
  await userEvent.click(nav("放弃修改"));
  await expect.element(box()).toHaveValue("已有约定");
  // 保存后的重读停住：看「已保存」那一刻编辑框里是什么
  const resume = latch();
  const native = fake.on.native!;
  fake.on.native = async (a) => {
    if (a.op === "fs.read" && (a.args ?? a).path === path) await resume.ready;
    return native(a);
  };
  await userEvent.fill(box(), "新约定");
  await userEvent.click(nav("保存约定"));
  await expect.element(page.getByText("已保存，下一个新对话起生效")).toBeVisible();
  expect((box().element() as HTMLTextAreaElement).value).toBe("新约定");
  expect(textOf(path)).toBe("新约定");
  resume.release();
  await expect.element(unsaved()).not.toBeInTheDocument();
  await expect.element(dot("项目约定")).not.toBeInTheDocument();
});

const install = () => nav(/安装 .*mcpb/);
const city = () => page.getByRole("textbox", { name: "城市" });
async function firstPackage() {
  st().openSettings("mcp");
  await show(<SettingsModal />);
  await userEvent.click(install());
  await userEvent.fill(city(), "深圳");
  await expect.element(city()).toHaveValue("深圳");
}
async function reopen() {
  await userEvent.click(nav("外观与动效"));
  await userEvent.click(nav(/MCP 扩展/));
}
const manifests = () => [...disk.keys()].filter((k) => k.endsWith("/manifest.json"));

test("重选第二个包时打不开：第一个包的预览和暂存都还在，还能装", async () => {
  await firstPackage();
  expect(manifests()).toHaveLength(1);
  runner = () => {
    throw new Error("启动解包进程失败");
  };
  await userEvent.click(install());
  await expect.element(page.getByText(/打开或校验 .*失败/)).toBeVisible();
  await reopen();
  await expect.element(city()).toHaveValue("深圳");
  await expect.element(nav("安装并校验工具")).toBeEnabled();
  expect(manifests()).toHaveLength(1);
});

test("第一个包注册晚到：不清掉切页后新选的第二个包", async () => {
  const sent = latch(),
    resume = latch();
  fake.on.set_mcp = async () => {
    sent.release();
    await resume.ready;
    return null;
  };
  await firstPackage();
  await userEvent.click(nav("安装并校验工具"));
  await sent.ready;
  await reopen();
  await userEvent.click(install());
  await expect.element(page.getByText("two v1.0.0")).toBeVisible();
  await userEvent.fill(city(), "杭州");
  resume.release();
  await expect.poll(() => st().prefs.mcp.some((m) => m.name === "one")).toBe(true);
  await reopen();
  await expect.element(city()).toHaveValue("杭州");
});
