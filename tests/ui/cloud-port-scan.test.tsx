// 云端对话的预览页自己认出容器里在跑的网页服务，不用先知道端口号。
import { chat, conv, fake, got, hide, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { RightPanel } from "../../src/components/Panel";
import { closePreview, previewSnapshot } from "../../src/preview";
import { useC2 } from "../../src/store";
import { ev, seal, step, stepDone, user } from "../unit/events";

const state = useC2.getState;
const area = page.getByLabelText("工作区侧栏");
const address = page.getByRole("textbox", { name: "预览地址" });
const chip = (name: string) => area.getByRole("button", { name, exact: true });
const opens: object[] = [];
let handlers: typeof fake.on;

beforeEach(async () => {
  handlers = { ...fake.on };
  opens.length = 0;
  fake.on.port_list = () => [];
  fake.on.port_forward = (args) => {
    opens.push(args);
    return 43123;
  };
  state().newChat();
  await push("c2ly-status", "online");
  state().setPanelTab("preview");
  state().setPanel(true);
});

afterEach(() => {
  hide();
  state().setPanel(false);
  useC2.setState({ shell: [] });
  for (const { id } of previewSnapshot().tabs) closePreview(id);
  localStorage.removeItem("c2-refresh-preview");
  localStorage.removeItem("c2-cloud-ports");
  fake.on = handlers;
});

const asked = () => got("shell_run") as unknown as { id: string; command: string }[];
/** 等到服务器收到第 n 条命令，回它 */
async function reply(n: number, out: string) {
  try {
    await expect.poll(() => asked().length).toBe(n);
  } catch (e) {
    const { status, current, panelTab, shell } = state();
    const diagnostic = {
      status,
      current,
      panelTab,
      shell: shell.length,
      address: !!address.query(),
      requested: asked().map((m) => m.id),
    };
    throw Object.assign(e as Error, { message: `${(e as Error).message}\n${JSON.stringify(diagnostic)}` });
  }
  await chat({
    t: "event",
    session: "",
    kind: "shell_done",
    text: JSON.stringify({ id: asked()[n - 1].id, code: 0, out }),
  });
}
async function openCloud(id: string) {
  await list(conv(id));
  state().open(id);
  await history(id, seal([user("跑一下")]));
  await show(<RightPanel />);
  // 预览页是懒加载的：先等它挂上，reply() 的等待只算挂上之后 200ms 的首次查找。
  // 两段挤在一个默认等待里，慢机器上第一条用例要先加载 Preview 整棵模块，会超时
  await expect.element(address).toBeVisible();
}

test("在跑的端口自动出现，点一下就转发并预览", async () => {
  await openCloud("scan-click");
  await reply(1, "3000 200 0\n");
  await chip("localhost:3000").click();
  await expect.element(address).toHaveValue("http://127.0.0.1:43123/");
  expect(opens).toEqual([{ port: 3000 }]);
  await expect.element(chip("localhost:3000")).not.toBeInTheDocument();
});

test("不是网页的端口不列：数据库、调试口、没有应答的", async () => {
  await openCloud("scan-filter");
  await reply(1, "3000 404 0\n5432 000 52\n6379 000 1\n9229 400 0\n8080 000 28\n");
  await expect.element(chip("localhost:3000")).toBeVisible();
  await expect.element(chip("localhost:8080")).toBeVisible();
  for (const p of [5432, 6379, 9229]) await expect.element(chip(`localhost:${p}`)).not.toBeInTheDocument();
});

test("Claude 后来启动的服务也会出现，停掉的会消失", async () => {
  await openCloud("scan-later");
  await reply(1, "3000 200 0\n");
  await expect.element(chip("localhost:3000")).toBeVisible();
  await chat({ t: "event", session: "scan-later", ...step("dev") });
  await chat({ t: "event", session: "scan-later", ...stepDone("dev", "Running in the background") });
  await reply(2, "5173 200 0\n");
  await expect.element(chip("localhost:5173")).toBeVisible();
  await expect.element(chip("localhost:3000")).not.toBeInTheDocument();
});

test("命令输出里有同一个端口的地址：只出一个按钮，打开那个地址", async () => {
  await list(conv("scan-path"));
  state().open("scan-path");
  await history(
    "scan-path",
    seal([user("跑开发服务器"), step("dev"), stepDone("dev", "Ready at http://localhost:3000/app")]),
  );
  await show(<RightPanel />);
  await reply(1, "3000 200 0\n");
  await expect.element(area.getByText("云端在跑的网页：")).toBeVisible();
  await expect.element(area.getByText("命令输出里的地址：")).not.toBeInTheDocument();
  await chip("localhost:3000/app").click();
  await expect.element(address).toHaveValue("http://127.0.0.1:43123/app");
});

test("没有在跑的：说明怎么让它出现；点「云端端口」再查一次，查到的先填好", async () => {
  await openCloud("scan-none");
  await reply(1, "");
  await expect.element(area.getByText(/云端还没有网页服务在跑/)).toBeVisible();
  await chip("云端端口").click();
  await reply(2, "8123 200 0\n");
  await expect.element(page.getByRole("textbox", { name: "云端端口号" })).toHaveValue("8123");
  await expect.element(chip("localhost:8123")).toBeVisible();
});

test("本机对话不查", async () => {
  await list(conv("scan-local", "本机对话", { on_computer: true, folder: "/work" }));
  state().open("scan-local");
  await history("scan-local", seal([user("看一下"), ev("text", "好")]));
  await show(<RightPanel />);
  await expect.element(area.getByText(/还没有预览/)).toBeVisible();
  await chip("云端端口").click();
  await expect.element(page.getByRole("textbox", { name: "云端端口号" })).toBeVisible();
  expect(asked()).toEqual([]);
});

test("服务器一次只跑一条命令：自己敲的 ! 命令等查端口的先回来", async () => {
  await openCloud("scan-bang");
  await expect.poll(() => asked().length).toBe(1);
  void state().runShell("ls");
  await expect.poll(() => state().shell.map((x) => x.command)).toEqual(["ls"]);
  expect(asked().map((m) => m.command)).not.toContain("ls");
  await reply(1, "");
  await expect.poll(() => asked()[1]?.command).toBe("ls");
});
