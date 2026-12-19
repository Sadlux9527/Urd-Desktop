import { fake, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { McpForm } from "../../src/components/McpForm";

afterEach(() => {
  delete fake.on.set_mcp;
});

test("粘贴远程地址：替你换成 mcp-remote 命令存下，并说明要本机有 Node", async () => {
  const kernel: any[] = [];
  fake.on.set_mcp = (a) => {
    kernel.push(a.servers);
    return null;
  };
  let said: string | undefined;
  await show(
    <McpForm
      onDone={(m) => {
        said = m;
      }}
    />,
  );
  await userEvent.fill(page.getByLabelText("名称"), "notion");
  await userEvent.fill(page.getByLabelText(/启动命令/), "https://mcp.notion.com/mcp?a=1&b=2");
  await userEvent.click(page.getByRole("button", { name: "添加" }));
  await expect.poll(() => said).toMatch(/已添加 notion.*mcp-remote.*Node/);
  expect(page.getByRole("alert").query()).toBeNull();
  // 内核收到的是一条命令，地址整个加了引号，& 不会被 shell 拆开
  expect(kernel.at(-1)).toContainEqual({
    name: "notion",
    command: 'npx -y mcp-remote "https://mcp.notion.com/mcp?a=1&b=2"',
  });
});

test("远程地址显示使用限制，添加时把每行请求头交给内核", async () => {
  const kernel: any[] = [];
  fake.on.set_mcp = (a) => {
    kernel.push(a.servers);
    return null;
  };
  await show(<McpForm onDone={() => {}} />);
  await userEvent.fill(page.getByLabelText("名称"), "docs");
  await userEvent.fill(page.getByLabelText(/远程地址/), "https://example.org/mcp");
  await expect.element(page.getByText(/本机对话.*云端对话/)).toBeVisible();
  await expect.element(page.getByText(/浏览器.*30 秒.*重连/)).toBeVisible();
  await userEvent.fill(page.getByLabelText(/请求头/), "Authorization: Bearer example\nX-Team: 研发");
  await userEvent.click(page.getByRole("button", { name: "添加" }));
  await expect
    .poll(() => kernel.at(-1))
    .toContainEqual({
      name: "docs",
      command:
        'npx -y mcp-remote "https://example.org/mcp" --header "Authorization: Bearer example" --header "X-Team: 研发"',
    });
});

test("编辑远程配置时还原地址和请求头", async () => {
  const old = { name: "docs", command: 'npx -y mcp-remote "https://example.org/mcp" --header "X-Team: 研发"' };
  await show(<McpForm old={old} onDone={() => {}} />);
  await expect.element(page.getByLabelText(/启动命令/)).toHaveValue("https://example.org/mcp");
  await expect.element(page.getByLabelText(/请求头/)).toHaveValue("X-Team: 研发");
});

test("输入法选字时按 Esc 不关表单，普通 Esc 才关", async () => {
  let closed = 0;
  await show(<McpForm onDone={() => closed++} />);
  const name = page.getByLabelText("名称");
  await userEvent.click(name);
  for (const how of [{ isComposing: true }, { keyCode: 229 }])
    name
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...how }));
  expect(closed).toBe(0);
  await userEvent.keyboard("{Escape}");
  expect(closed).toBe(1);
});
