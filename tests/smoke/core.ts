import { invoke } from "@tauri-apps/api/core";
import { assertReady } from "./common";
import { isCoreMode, transport } from "../../src/bridge";
import * as native from "../../src/native";

// Run only with the dedicated identifier. Neither phase reads a device identity.
async function run() {
  const hello = await native.hello();
  if (hello?.bundleId !== "io.urd.desktop.coretest" || !isCoreMode) throw new Error("需要独立内测构建");
  if (hello.win) {
    await native.call("win.post", { to: 0, msg: { phase: "child-ready" } });
    native.on("win.message", async (e) => {
      if ((e.msg as any)?.phase === "host-ready")
        await native.call("win.post", { to: 0, msg: { phase: "child-rejoined" } });
    });
    return;
  }
  await new Promise<void>((resolve, reject) => {
    transport.onConn((s) => {
      if (s === "ready") resolve();
      if (s === "disconnected") reject(new Error("通道未启动"));
    });
    transport.start();
  });
  assertReady(transport);
  if (await transport.invoke("is_running")) throw new Error("启动或刷新触发了连接");
  const id = Number(sessionStorage.getItem("core-smoke-child"));
  if (!id) {
    // Reject start before preflight. Never pass a profile or read any OS credential.
    try {
      await invoke("start");
      throw new Error("意外启动");
    } catch (e) {
      if (!/预检|退出官方/.test(String(e))) throw e;
    }
    await invoke("core_prefs", { patch: { active: "fixture", consent: "all" } });
    const childReady = new Promise<void>((resolve) =>
      native.on("win.message", (e) => {
        if ((e.msg as any)?.phase === "child-ready") resolve();
      }),
    );
    const child = await native.call<{ id: number }>("win.open", {
      path: "tests/smoke/core.html?popout=files",
      title: "内置冒烟",
    });
    sessionStorage.setItem("core-smoke-child", String(child.id));
    await childReady;
    location.reload();
  } else {
    const p = await transport.invoke<Record<string, string>>("__prefs");
    if (JSON.parse(p["c2ly-prefs"]).consent !== "all") throw new Error("刷新丢失权限");
    const rejoined = new Promise<void>((resolve) =>
      native.on("win.message", (e) => {
        if (e.from === id && (e.msg as any)?.phase === "child-rejoined") resolve();
      }),
    );
    await native.call("win.post", { to: id, msg: { phase: "host-ready" } });
    await rejoined;
    await native.call("win.close", { id });
    sessionStorage.removeItem("core-smoke-child");
    await result("通过：内置通道、刷新、权限和多窗报到");
  }
}
async function result(text: string) {
  document.getElementById("log")!.textContent = text;
  await native.writeData("test/core-smoke.json", JSON.stringify({ text, ok: text.startsWith("通过") }));
}
void run().catch(() => result("失败：内置核心冒烟未通过"));
