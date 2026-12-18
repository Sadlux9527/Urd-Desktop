import { fake } from "../unit/fake-tauri";
import type { invoke } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { PRIVACY_VERSION } from "../../src/core/privacy-text";

test("设置没读出来时重试握手，不重复注册核心监听", async () => {
  let reads = 0,
    listens = 0,
    starts = 0;
  fake.on.core_prefs = ({ patch }) => {
    expect(patch).toBeUndefined();
    if (++reads === 1) throw "无法读取核心设置";
    return { ...fake.prefs, privacy: PRIVACY_VERSION };
  };
  fake.on.is_running = () => false;
  fake.on.start = () => {
    starts++;
  };
  const tauri = (window as Window & { __TAURI_INTERNALS__?: { invoke: typeof invoke } }).__TAURI_INTERNALS__!;
  const ipc = tauri.invoke;
  tauri.invoke = (cmd, args, options) => {
    if (cmd === "plugin:event|listen" && args && "event" in args && args.event === "core-event") listens++;
    return ipc(cmd, args, options);
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    const { CoreBar } = await import("../../src/components/CoreConn");
    const { initCore } = await import("../../src/core/conn");
    const init = initCore(() => {});
    root.render(<CoreBar />);
    await expect.element(page.getByText(/设置没读出来.*无法读取核心设置/)).toBeVisible();
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect.poll(() => starts).toBe(1);
    await init;
    expect(reads).toBe(2);
    expect(listens).toBe(1);
  } finally {
    root.unmount();
    host.remove();
    tauri.invoke = ipc;
    delete fake.on.core_prefs;
    delete fake.on.is_running;
    delete fake.on.start;
  }
});
