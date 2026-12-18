import { fake } from "../unit/fake-tauri";
import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { show } from "./mount";
import { disk, put, textOf, useDisk } from "./disk";
import { ArtifactsTab } from "../../src/components/ArtifactView";
import { useArtifacts } from "../../src/artifacts/store";

vi.hoisted(() => Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" }));

test("Windows 装成应用、打开、定位、补装、卸载和删除", async () => {
  const id = "a1234567",
    title = "记账本",
    dir = `/data/artifacts/${id}`;
  const path = "C:\\Programs\\Urd 成品\\记账本.lnk",
    desktopPath = "C:\\Desktop\\记账本.lnk";
  const calls: unknown[] = [];
  useDisk({
    "fs.list": () => ({ entries: [{ type: "dir", name: id }] }),
    "fs.write": (a) => put("/data/" + a.path, a.text),
    "fs.remove": (a) => {
      calls.push(a.path);
      disk.delete(`${dir}/meta.json`);
    },
    "ws.reveal": (a) => calls.push(a.path),
  });
  put(`${dir}/meta.json`, JSON.stringify({ id, title, kind: "html", current: 1, versions: [{ n: 1, kind: "html" }] }));
  put(`${dir}/v1/source.html`, "<p>记账</p>");
  put(`${dir}/data.json`, '{"余额":10}');
  const app = () => JSON.parse(textOf(`${dir}/meta.json`)).app;
  fake.on.install_artifact_shortcut = ({ id, title, desktop, png }) => {
    calls.push({ id, title, desktop, signature: png.slice(0, 4) });
    put(path, "");
    if (desktop) put(desktopPath, "");
    return { path, desktopPath: desktop ? desktopPath : undefined };
  };
  fake.on.open_artifact_window = (a) => calls.push(a);
  fake.on.uninstall_artifact_shortcut = (a) => {
    calls.push(a);
    disk.delete(path);
    disk.delete(desktopPath);
  };
  await show(<ArtifactsTab />);
  const menu = async (name: string) => {
    await page.getByTitle("换一个成品").click();
    await expect.element(page.getByText(name, { exact: true })).toBeVisible();
    await page.getByText(name, { exact: true }).click();
  };
  const confirm = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await menu("装成应用");
  await expect.element(page.getByRole("checkbox", { name: "同时放一个到桌面" })).toBeChecked();
  await confirm("安装");
  await expect.poll(app).toEqual({ kind: "win-lnk", path, desktopPath, n: 1, at: expect.any(Number) });
  expect(calls.shift()).toEqual({ id, title, desktop: true, signature: [137, 80, 78, 71] });
  await confirm("打开");
  await menu("在资源管理器里显示");
  expect(calls.splice(0)).toEqual([{ id }, path]);
  disk.delete(path);
  await menu("重新装成应用");
  await confirm("安装");
  await expect.poll(() => disk.has(path)).toBe(true);
  await menu("卸载");
  await confirm("卸载");
  await expect.poll(app).toBeUndefined();
  expect(calls.pop()).toEqual({ id });
  expect(textOf(`${dir}/data.json`)).toBe('{"余额":10}');
  await menu("装成应用");
  await page.getByRole("checkbox").click();
  await confirm("安装");
  await expect.poll(app).toEqual({ kind: "win-lnk", path, n: 1, at: expect.any(Number) });
  expect(calls.pop()).toMatchObject({ desktop: false });
  await menu("删除这个成品…");
  await expect.element(page.getByText(/快捷方式也会一并移除/)).toBeVisible();
  await confirm("删除");
  await expect.poll(() => calls.slice(-2)).toEqual([{ id }, `artifacts/${id}`]);
});

test("快捷方式清不掉（被占用）也照样删掉成品", async () => {
  const id = "a7654321",
    dir = `/data/artifacts/${id}`;
  const removed: string[] = [];
  useDisk({
    "fs.list": () => ({ entries: [{ type: "dir", name: id }] }),
    "fs.write": (a) => put("/data/" + a.path, a.text),
    "fs.remove": (a) => {
      removed.push(a.path);
      disk.delete(`${dir}/meta.json`);
    },
  });
  put(
    `${dir}/meta.json`,
    JSON.stringify({
      id,
      title: "日程",
      kind: "html",
      current: 1,
      versions: [{ n: 1, kind: "html" }],
      app: { kind: "win-lnk", path: "C:\\Programs\\Urd 成品\\日程.lnk", n: 1, at: 1 },
    }),
  );
  put(`${dir}/v1/source.html`, "<p>日程</p>");
  put("C:\\Programs\\Urd 成品\\日程.lnk", "");
  fake.on.uninstall_artifact_shortcut = () => {
    throw new Error("另一个程序正在使用此文件");
  };
  useArtifacts.setState({ list: [], openId: null, loaded: false, error: "" });
  try {
    await show(<ArtifactsTab />);
    await page.getByTitle("换一个成品").click();
    await page.getByText("删除这个成品…", { exact: true }).click();
    await page.getByRole("button", { name: "删除", exact: true }).click();
    await expect.poll(() => removed).toEqual([`artifacts/${id}`]);
    expect(document.body.textContent).not.toContain("没删掉");
  } finally {
    delete fake.on.uninstall_artifact_shortcut;
  }
});
