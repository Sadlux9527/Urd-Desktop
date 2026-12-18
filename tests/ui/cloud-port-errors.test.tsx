import { fake, hide, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { RightPanel } from "../../src/components/Panel";
import { useC2 } from "../../src/store";

const state = useC2.getState;
const area = page.getByLabelText("工作区侧栏");
let handlers: typeof fake.on;

beforeEach(async () => {
  handlers = { ...fake.on };
  fake.on.port_list = () => [];
  await push("c2ly-status", "online");
  state().setPanelTab("preview");
  state().setPanel(true);
});

afterEach(() => {
  hide();
  state().setPanel(false);
  fake.on = handlers;
});

test("预览里的 port_forward 调用失败会显示中文", async () => {
  fake.on.port_forward = () => {
    throw "port_forward: ports below 1024 are not forwarded";
  };
  await show(<RightPanel />);
  await area.getByRole("button", { name: "云端端口", exact: true }).click();
  await area.getByRole("textbox", { name: "云端端口号" }).fill("80");
  await area.getByRole("button", { name: "转发并预览" }).click();
  await expect.element(area.getByRole("status")).toHaveTextContent("不能转发低于 1024 的云端端口。");
});

test("列表里最近一次服务器转发错误会显示中文", async () => {
  fake.on.port_list = () => [
    {
      local: 43123,
      remote: 3000,
      connections: 0,
      error: "port_error: nothing answers on port 3000 in your cloud computer",
    },
  ];
  await show(<RightPanel />);
  const row = area.getByRole("listitem").filter({ hasText: "云端 3000" });
  await expect.element(row.getByText("云端电脑的 3000 端口没有服务响应。")).toBeVisible();
});
