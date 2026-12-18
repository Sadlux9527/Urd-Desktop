import "./legacy-core-choice";
import { fake } from "../unit/fake-tauri";
import { afterAll, expect, test } from "vitest";
import { isCoreMode, transport } from "../../src/bridge";

afterAll(() => {
  localStorage.removeItem("c2desk-core-mode");
  sessionStorage.removeItem("c2desk-core-mode-running");
});

test("desktop uses its built-in core even when a previous version selected the official core", async () => {
  const original = fake.on.kernel_info;
  let official = false;
  fake.on.kernel_info = () => {
    official = true;
    throw Error("Official app is unavailable");
  };
  try {
    expect(isCoreMode).toBe(true);
    transport.start();
    await expect.poll(transport.state).toBe("ready");
    await expect(transport.invoke("__prefs")).resolves.toMatchObject({ "c2ly-prefs": expect.any(String) });
    expect(official).toBe(false);
  } finally {
    if (original) fake.on.kernel_info = original;
    else delete fake.on.kernel_info;
  }
});
