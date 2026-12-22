import { chat, conv, fake, got, hide, history, list, pickInMenu, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import App from "../../src/App";
import { PreviewTab } from "../../src/components/Preview";
import { RightPanel } from "../../src/components/Panel";
import { closePreview, previewSnapshot } from "../../src/preview";
import { useC2 } from "../../src/store";
import { seal, step, stepDone, user } from "../unit/events";

const state = useC2.getState;
const area = page.getByLabelText("工作区侧栏");
const entry = page.getByRole("button", { name: "云端端口", exact: true });
const tab = page.getByRole("tab", { name: "云端 3000" });
const address = page.getByRole("textbox", { name: "预览地址" });
const loopback = "http://127.0.0.1:43123/";
const opens: object[] = [];
let rows: { local: number; remote: number; connections: number; error: string }[] = [];
let handlers: typeof fake.on;
let pollCount: number;

beforeEach(async () => {
  handlers = { ...fake.on };
  opens.length = 0;
  rows = [];
  pollCount = 0;
  fake.on.port_list = () => {
    pollCount++;
    return rows;
  };
  fake.on.port_forward = (args) => {
    opens.push(args);
    rows = [{ remote: args.port, local: 43123, connections: 0, error: "" }];
    return 43123;
  };
  fake.on.port_stop = ({ local }) => {
    const before = rows.length;
    rows = rows.filter((row) => row.local !== local);
    return rows.length !== before;
  };
  state().newChat();
  await push("c2ly-status", "online");
  state().setPanelTab("preview");
  state().setPanel(true);
});

afterEach(() => {
  hide();
  vi.useRealTimers();
  state().setPanel(false);
  state().setPick({ folder: "" });
  for (const { id } of previewSnapshot().tabs) closePreview(id);
  localStorage.removeItem("c2-refresh-preview");
  localStorage.removeItem("c2-cloud-ports");
  fake.on = handlers;
});

async function open3000() {
  await expect.element(entry).toBeEnabled();
  await entry.click();
  await page.getByRole("textbox", { name: "云端端口号" }).fill("3000");
  await page.getByRole("button", { name: "转发并预览" }).click();
}

test("没有本机项目文件夹的云端对话能打开转发标签", async () => {
  await list(conv("port-cloud"));
  state().open("port-cloud");
  await show(<RightPanel />);
  await open3000();
  await expect.element(tab).toBeVisible();
  await expect.element(address).toHaveValue(loopback);
  expect(opens).toEqual([{ port: 3000 }]);
});

test("新云端对话用了上次的文件夹，发出第一条消息后预览仍在", async () => {
  await list();
  state().setPick({ folder: "/previous-work" });
  await show(<App />, false);
  await pickInMenu(
    page.getByRole("button", { name: "本机", exact: true }),
    page.getByRole("menuitemradio", { name: /云端/ }),
  );
  await open3000();
  await expect.element(tab).toBeVisible();
  await page.getByRole("combobox").fill("看一下网页");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => got("chat_send").map((msg) => msg.place)).toEqual(["cloud"]);
  const id = got("chat_send")[0].id;
  await chat({ t: "event", session: "", kind: "accepted", text: id });
  await chat({ t: "event", session: "first-cloud", kind: "created", text: "" });
  await list(conv("first-cloud"));
  await history("first-cloud", seal([user("看一下网页")]));
  await expect.element(page.getByRole("main").getByText("看一下网页", { exact: true })).toBeVisible();
  await expect.element(tab).toBeVisible();
  await expect.element(address).toHaveValue(loopback);
});

test("切到本机对话仍能看到转发，在浏览器打开，停止后移除行和标签", async () => {
  await list(conv("stop-cloud"), conv("stop-local", "本机对话", { on_computer: true, folder: "/work" }));
  state().open("stop-cloud");
  const opened: string[] = [];
  fake.on["plugin:opener|open_url"] = ({ url }) => {
    opened.push(url);
  };
  await show(<RightPanel />);
  await open3000();
  await expect.element(tab).toBeVisible();
  state().open("stop-local");
  const row = area.getByRole("listitem").filter({ hasText: "云端 3000" });
  await expect.element(row).toBeVisible();
  await row.getByRole("button", { name: "在浏览器打开" }).click();
  await expect.poll(() => opened).toEqual([loopback]);
  await row.getByRole("button", { name: "停止", exact: true }).click();
  await expect.element(row).not.toBeInTheDocument();
  await expect.element(tab).not.toBeInTheDocument();
});

test("核心断开时禁用转发入口，再次上线后恢复", async () => {
  await show(<RightPanel />);
  await expect.element(entry).toBeEnabled();
  await push("c2ly-status", "stopped");
  await expect.element(entry).toBeDisabled();
  await expect.element(area.getByText("尚未连接服务器，连接后可转发云端端口。")).toBeVisible();
  await push("c2ly-status", "online");
  await expect.element(entry).toBeEnabled();
});

test("预览隐藏和卸载时停止轮询，恢复可见后继续", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await show(<RightPanel />);
  await expect.poll(() => pollCount).toBe(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(pollCount).toBe(2);
  state().setPanelTab("details");
  await expect.element(page.elementLocator(document.querySelector(".p-preview")!)).not.toBeVisible();
  await vi.advanceTimersByTimeAsync(4000);
  expect(pollCount).toBe(2);
  state().setPanelTab("preview");
  await expect.poll(() => pollCount).toBe(3);
  hide();
  await vi.advanceTimersByTimeAsync(4000);
  expect(pollCount).toBe(3);
});

test("弹出的预览只显示标签，不显示转发区或发 port_list", async () => {
  await show(<RightPanel />);
  await open3000();
  await expect.element(tab).toBeVisible();
  hide();
  const count = pollCount;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await show(<PreviewTab root="" outputs={[]} popout />);
  await expect.element(tab).toBeVisible();
  await expect.element(entry).not.toBeInTheDocument();
  await vi.advanceTimersByTimeAsync(4000);
  expect(pollCount).toBe(count);
});

test("命令输出保留本机地址，点云端地址时先转发", async () => {
  const folder = "/port-chip-work";
  await list(conv("chip-cloud", "云端对话", { folder }));
  state().open("chip-cloud");
  await history(
    "chip-cloud",
    seal([user("跑开发服务器"), step("dev"), stepDone("dev", "Ready at http://localhost:3000/app")]),
  );
  await push("c2ly-activity", {
    tool: "exec",
    command: "pnpm dev",
    ok: true,
    root: folder,
    stdout: "Ready at http://localhost:5173/local",
  });
  await show(<RightPanel />);
  const local = area.getByRole("button", { name: "localhost:5173/local" });
  await expect.element(local).toBeVisible();
  await local.click();
  await expect.element(address).toHaveValue("http://localhost:5173/local");
  expect(opens).toEqual([]);

  const chip = area.getByRole("button", { name: "localhost:3000/app" });
  await expect.element(chip).toBeVisible();
  await chip.click();
  await expect.poll(() => opens).toEqual([{ port: 3000 }]);
  await expect.element(address).toHaveValue(loopback + "app");
});

test("云端命令输出里同一端口出现两次时，取最新的地址", async () => {
  await list(conv("chip-order"));
  state().open("chip-order");
  await history(
    "chip-order",
    seal([
      user("跑两次开发服务器"),
      step("old"),
      stepDone("old", "Ready at http://localhost:3000/old"),
      step("new"),
      stepDone("new", "Ready at http://localhost:3000/new"),
    ]),
  );
  await show(<RightPanel />);
  await expect.element(area.getByRole("button", { name: "localhost:3000/new" })).toBeVisible();
  await expect.element(area.getByRole("button", { name: "localhost:3000/old" })).not.toBeInTheDocument();
});
