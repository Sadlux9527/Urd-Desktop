import { fake, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { McpTab } from "../../src/components/settings/McpTab";
import { useC2 } from "../../src/store";

const url = "https://example.org/mcp?a=1&b=2";
async function card(rt: { state: string; tools?: string[]; error?: string }) {
  const server = { name: "docs", command: `npx -y mcp-remote "${url}" --header "X-Team: example-team"` };
  useC2.setState((s) => ({ prefs: { ...s.prefs, mcp: [server] } }));
  fake.on.mcp_status = () => [{ name: "docs", tools: [], ...rt }];
  await show(<McpTab />);
}
const failed = (error: string) => card({ state: "failed", error });

const before = useC2.getState().prefs.mcp;
afterEach(() => {
  delete fake.on.mcp_status;
  delete fake.on.mcp_reconnect;
  useC2.setState((s) => ({ prefs: { ...s.prefs, mcp: before } }));
});

test("连上以后只留使用范围，不再显示首次登录的说明", async () => {
  await card({ state: "ready", tools: ["search"] });
  await expect.element(page.getByText(/已连接/)).toBeVisible();
  await expect.element(page.getByText(/本机对话才能使用/)).toBeVisible();
  expect(document.body.textContent).not.toMatch(/30 秒/);
});

test("远程卡片只显示网址，超时后可按提示重连", async () => {
  let requested: unknown;
  fake.on.mcp_reconnect = (a) => {
    requested = a;
    return [];
  };
  await failed("did not start in 30 s");
  await expect.element(page.getByText("远程", { exact: true })).toBeVisible();
  await expect.element(page.getByText(url, { exact: true })).toBeVisible();
  expect(document.body.textContent).not.toContain("example-team");
  await expect.element(page.getByText(/浏览器.*30 秒.*重连/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "重连" }));
  await expect.poll(() => requested).toEqual({ name: "docs" });
});

test.each([
  "sh: npx: command not found",
  "zsh: command not found: npx",
  "'npx' 不是內部或外部命令，也不是可執行的程式或批次檔。",
])("启动报错明确找不到 npx 时提示安装 Node.js：%s", async (error) => {
  await failed(error);
  await expect.element(page.getByText(/安装 Node\.js/)).toBeVisible();
});
