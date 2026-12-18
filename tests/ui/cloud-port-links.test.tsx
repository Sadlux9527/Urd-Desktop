import { conv, fake, hide, history, list, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import App from "../../src/App";
import { closePreview, previewSnapshot } from "../../src/preview";
import { useC2 } from "../../src/store";
import { seal, text } from "../unit/events";

const state = useC2.getState;
const href = "http://localhost:3000/a?b=1";
const address = page.getByRole("textbox", { name: "预览地址" });
let handlers: typeof fake.on;
const routes: object[] = [];

beforeEach(() => {
  handlers = { ...fake.on };
  routes.length = 0;
  fake.on.port_forward = (args) => {
    routes.push(args);
    return 43123;
  };
  fake.on.port_list = () => [];
  fake.on["plugin:opener|open_url"] = (args) => {
    routes.push(args);
  };
  state().setPanel(false);
});

afterEach(() => {
  hide();
  state().closeSplit();
  state().setPanel(false);
  for (const { id } of previewSnapshot().tabs) closePreview(id);
  localStorage.removeItem("c2-refresh-preview");
  localStorage.removeItem("c2-cloud-ports");
  fake.on = handlers;
});

test("云端对话里的 localhost 链接打开预览，保留路径和查询串", async () => {
  await list(conv("cloud-link"));
  state().open("cloud-link");
  await history("cloud-link", seal([text(`[开发服务器](${href})`)]));
  await show(<App />, false);

  await page.getByRole("link", { name: "开发服务器" }).click();
  await expect.poll(() => routes).toEqual([{ port: 3000 }]);
  await expect.element(page.getByRole("tab", { name: "云端 3000" })).toBeVisible();
  await expect.element(address).toHaveValue("http://127.0.0.1:43123/a?b=1");
});

test.each([true, false])("分屏按被点的对话决定链接去向（云端在左：%s）", async (cloudOnLeft) => {
  const cloud = conv(`cloud-${cloudOnLeft}`);
  const local = conv(`local-${cloudOnLeft}`, "本机对话", { on_computer: true, folder: "/work" });
  await list(cloud, local);
  state().open(cloudOnLeft ? cloud.id : local.id);
  state().openSplit(cloudOnLeft ? local.id : cloud.id);
  await history(cloud.id, seal([text(`[云端页面](${href})`)]));
  await history(local.id, seal([text(`[本机页面](${href})`)]));
  await show(<App />, false);

  await page.getByRole("link", { name: "本机页面" }).click();
  await expect.poll(() => routes).toEqual([{ url: href }]);
  await expect.element(address).not.toBeInTheDocument();
  await page.getByRole("link", { name: "云端页面" }).click();
  await expect.poll(() => routes).toEqual([{ url: href }, { port: 3000 }]);
  await expect.element(address).toHaveValue("http://127.0.0.1:43123/a?b=1");
});
