import { fake, hide, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import App from "../../src/App";
import { closePreview, previewSnapshot } from "../../src/preview";
import { useC2 } from "../../src/store";

const savedPortsKey = "c2-cloud-ports";
const previewKey = "c2-refresh-preview";
const state = useC2.getState;
const calls: unknown[] = [];
const addr = page.getByRole("textbox", { name: "预览地址" });
let handlers: typeof fake.on;

beforeEach(async () => {
  handlers = { ...fake.on };
  calls.length = 0;
  fake.on.port_list = () => [];
  fake.on.port_forward = (args) => {
    calls.push(args);
    return args.local ?? 43123;
  };
  state().setPanel(false);
  await push("c2ly-status", "stopped");
});

afterEach(async () => {
  hide();
  state().setPanel(false);
  for (const { id } of previewSnapshot().tabs) closePreview(id);
  localStorage.removeItem(previewKey);
  localStorage.removeItem(savedPortsKey);
  fake.on = handlers;
  if (state().prefs.active !== "c1") await state().switchAccount("c1");
});

const save = (...entries: object[]) => localStorage.setItem(savedPortsKey, JSON.stringify(entries));
const alpha = { account: "c1", remote: 3000, local: 3000 };

test("启动后和之后每次重新上线都按记住的端口转发", async () => {
  save(alpha);
  await show(<App />, false);
  await push("c2ly-status", "online");
  await expect.poll(() => calls).toEqual([{ port: 3000, local: 3000 }]);
  await push("c2ly-status", "stopped");
  await push("c2ly-status", "online");
  await expect
    .poll(() => calls)
    .toEqual([
      { port: 3000, local: 3000 },
      { port: 3000, local: 3000 },
    ]);
});

test("本机端口被占时重选地址，刷新已打开的预览并保存新端口", async () => {
  save(alpha);
  localStorage.setItem(
    previewKey,
    JSON.stringify({
      tabs: [{ id: "saved", folder: "cloud:c1", cloudPort: 3000, url: "http://127.0.0.1:3000/a?b=1", title: "" }],
      active: { "cloud:c1": "saved" },
    }),
  );
  dispatchEvent(new StorageEvent("storage", { key: previewKey }));
  fake.on.port_forward = (args) => {
    calls.push(args);
    if (args.local === 3000) throw "port 3000 is not free on this computer (Address already in use)";
    return 43123;
  };
  state().setPanelTab("preview");
  state().setPanel(true);
  await show(<App />, false);
  await push("c2ly-status", "online");
  await expect.poll(() => calls).toEqual([{ port: 3000, local: 3000 }, { port: 3000 }]);
  await expect.element(addr).toHaveValue("http://127.0.0.1:43123/a?b=1");
  await expect.element(page.getByTitle("预览：云端 3000")).toHaveAttribute("src", "http://127.0.0.1:43123/a?b=1");
  expect(JSON.parse(localStorage.getItem(savedPortsKey)!)).toEqual([{ ...alpha, local: 43123 }]);
});

test("自动重连时还在监听的端口不重开，预览也不重新加载", async () => {
  save(alpha, { account: "c1", remote: 4000, local: 4000 });
  localStorage.setItem(
    previewKey,
    JSON.stringify({
      tabs: [{ id: "live", folder: "cloud:c1", cloudPort: 3000, url: "http://127.0.0.1:3000/a", title: "" }],
      active: { "cloud:c1": "live" },
    }),
  );
  dispatchEvent(new StorageEvent("storage", { key: previewKey }));
  // 内核重连没有经过 halt()：3000 的监听还在，4000 的没有
  fake.on.port_list = () => [{ remote: 3000, local: 3000, connections: 0, error: "" }];
  await show(<App />, false);
  await push("c2ly-status", "online");
  await expect.poll(() => calls).toEqual([{ port: 4000, local: 4000 }]);
  expect(previewSnapshot().tabs.find((t) => t.id === "live")?.rev).toBe(0);
});

test("转发还没回来就切了账号：关掉刚开的监听，不记到任何账号下", async () => {
  const stopped: unknown[] = [];
  let answer!: (local: number) => void;
  fake.on.port_forward = (args) => {
    calls.push(args);
    return new Promise<number>((r) => {
      answer = r;
    });
  };
  fake.on.port_stop = (args) => {
    stopped.push(args);
    return true;
  };
  state().setPanelTab("preview");
  state().setPanel(true);
  await show(<App />, false);
  await push("c2ly-status", "online");
  await page.getByRole("button", { name: "云端端口", exact: true }).click();
  await page.getByRole("textbox", { name: "云端端口号" }).fill("3000");
  await page.getByRole("button", { name: "转发并预览" }).click();
  await expect.poll(() => calls).toEqual([{ port: 3000 }]);
  await state().switchAccount("c2");
  await expect.poll(() => state().prefs.active).toBe("c2");
  answer(43123);
  await expect.poll(() => stopped).toEqual([{ local: 43123 }]);
  expect(JSON.parse(localStorage.getItem(savedPortsKey) || "[]")).toEqual([]);
});

test("切到乙账号后只恢复乙账号的转发", async () => {
  save(alpha, { account: "c2", remote: 4000, local: 44567 });
  await show(<App />, false);
  await state().switchAccount("c2");
  await expect.poll(() => state().prefs.active).toBe("c2");
  await push("c2ly-status", "online");
  await expect.poll(() => calls).toEqual([{ port: 4000, local: 44567 }]);
});

test("手动转发会记住本机端口，停止后再次上线不会重开", async () => {
  let rows: object[] = [];
  fake.on.port_forward = (args) => {
    calls.push(args);
    rows = [{ remote: 3000, local: 43123, connections: 0, error: "" }];
    return 43123;
  };
  fake.on.port_list = () => rows;
  fake.on.port_stop = () => {
    rows = [];
    return true;
  };
  state().setPanelTab("preview");
  state().setPanel(true);
  await show(<App />, false);
  await push("c2ly-status", "online");
  await page.getByRole("button", { name: "云端端口", exact: true }).click();
  await page.getByRole("textbox", { name: "云端端口号" }).fill("3000");
  await page.getByRole("button", { name: "转发并预览" }).click();
  await expect.element(addr).toHaveValue("http://127.0.0.1:43123/");
  expect(JSON.parse(localStorage.getItem(savedPortsKey)!)).toEqual([{ ...alpha, local: 43123 }]);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect.element(page.getByRole("region", { name: "已转发的云端端口" })).not.toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem(savedPortsKey)!)).toEqual([]);
  await push("c2ly-status", "stopped");
  await push("c2ly-status", "online");
  await expect.element(page.getByRole("button", { name: "云端端口", exact: true })).toBeEnabled();
  expect(calls).toEqual([{ port: 3000 }]);
});
