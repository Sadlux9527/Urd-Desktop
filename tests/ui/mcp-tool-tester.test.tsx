import { fake, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { McpTab } from "../../src/components/settings/McpTab";
import { useC2 } from "../../src/store";
import { put, textOf, useDisk } from "./disk";

const tool = {
  name: "search.docs",
  description: "按关键词搜索项目文档",
  inputSchema: {
    properties: { query: { type: "string", description: "搜索关键词" }, limit: { type: "integer" } },
    required: ["query"],
  },
};
const run = page.getByRole("button", { name: "试调工具" });
const input = page.getByRole("textbox", { name: "工具参数 JSON" });
const original = useC2.getState().prefs.mcp;
afterEach(() => {
  for (const cmd of ["test_mcp", "call_mcp", "mcp_status", "native", "list_dir", "find_file", "read_text", "run_shell"])
    delete fake.on[cmd];
  useC2.setState((s) => ({ prefs: { ...s.prefs, mcp: original }, mcpState: [] }));
});

async function openTools() {
  useDisk({ "fs.list": () => ({ entries: [] }) });
  useC2.setState((s) => ({ prefs: { ...s.prefs, mcp: [{ name: "my.docs", command: "uvx docs" }] } }));
  fake.on.mcp_status = () => [{ name: "mydocs", state: "ready", tools: [tool.name] }];
  let lists = 0;
  fake.on.test_mcp = () => {
    lists++;
    return {
      tools: [
        { ...tool, name: "mydocs2__other", original: "other" },
        {
          ...tool,
          name: "mydocs__searchdocs",
          original: tool.name,
          description: `[mydocs on the user's computer] ${tool.description}`,
        },
      ],
    };
  };
  await show(<McpTab />);
  const toggle = page.getByText(/已连接.*1 个工具/);
  await expect.element(toggle).toBeVisible();
  expect(lists).toBe(0);
  await userEvent.click(toggle);
  await expect.element(page.getByText(tool.description, { exact: true })).toBeVisible();
  expect(lists).toBe(1);
  // 名字前缀相同的 mydocs2 的工具不混进来
  expect(
    [...document.querySelectorAll<HTMLOptionElement>('select[aria-label="工具"] option')].map((o) => o.value),
  ).toEqual([tool.name]);
  return { toggle, lists: () => lists };
}

test("展开才取当前服务器的工具，试调传内核名和原工具名", async () => {
  let received;
  fake.on.call_mcp = (args) => {
    received = args;
    return {
      content: [
        { type: "text", text: "找到 1 篇文档" },
        { type: "resource", uri: "docs://intro" },
      ],
    };
  };
  await openTools();
  expect(document.body.textContent).not.toContain("on the user's computer");
  await expect.element(page.getByText(/query.*string.*必填.*搜索关键词/)).toBeVisible();
  await expect.element(page.getByText(/limit.*integer.*可选/)).toBeVisible();
  expect(JSON.parse((input.element() as HTMLTextAreaElement).value)).toEqual({ query: "" });
  await input.fill('{"query":"设置"}');
  await userEvent.click(run);
  await expect.element(page.getByText(/找到 1 篇文档/)).toBeVisible();
  expect(document.body.textContent).toContain('"uri": "docs://intro"');
  expect(received).toEqual({ server: "mydocs", tool: tool.name, arguments: { query: "设置" } });
});

test("错误 JSON 不调用，区分工具报错和原生调用失败", async () => {
  let calls = 0;
  fake.on.call_mcp = () => {
    if (++calls > 1) throw new Error("服务器连接断开");
    return { isError: true, content: [{ type: "text", text: "关键词不能为空" }] };
  };
  await openTools();
  for (const bad of ["{", "123", "[1]", "null"]) {
    await input.fill(bad);
    await userEvent.click(run);
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("参数要是一个 JSON 对象（用 { } 包起来），请检查后再试。");
    await expect.element(input).toHaveAttribute("aria-invalid", "true");
  }
  expect(calls).toBe(0);
  await input.fill("{}");
  await userEvent.click(run);
  await expect.element(page.getByRole("alert")).toHaveTextContent("关键词不能为空");
  await userEvent.click(run);
  await expect.element(page.getByRole("alert")).toHaveTextContent("调用失败：服务器连接断开");
});

test("收起再展开重新读取工具，展开按钮标明展开状态", async () => {
  const { toggle, lists } = await openTools();
  const btn = page.getByRole("button", { name: /查看与试调/ });
  await expect.element(btn).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(toggle);
  await expect.element(btn).toHaveAttribute("aria-expanded", "false");
  expect(document.querySelector('select[aria-label="工具"]')).toBeNull();
  await userEvent.click(toggle);
  await expect.element(page.getByText(tool.description, { exact: true })).toBeVisible();
  expect(lists()).toBe(2);
});

test(".mcpb 显示参数说明，仍用已安装扩展的 runner 试调", async () => {
  let received;
  useDisk({
    "fs.list": () => ({ entries: [{ name: "demo", type: "dir" }] }),
    "fs.write": ({ path, text }) => {
      put("/data/" + path, text);
      return { path: "/data/" + path, length: text.length };
    },
    "fs.remove": () => null,
    "proc.run": ({ args: [, act, id, name, path] }) => {
      received = [act, id, name, JSON.parse(textOf(path))];
      return {
        code: 0,
        stdout: JSON.stringify({ ok: true, result: { content: [{ type: "text", text: "扩展已返回" }] } }),
      };
    },
  });
  // findNode 先看常见位置：macOS 和 Windows 各放一个，免得落到问 PATH（模拟的 proc.run 只认 runner 的调用）
  put("/usr/local/bin/node", "");
  put("C:/Program Files/nodejs/node.exe", "");
  put(
    "/data/extensions/demo/meta.json",
    JSON.stringify({
      extId: "demo",
      displayName: "演示",
      mcpName: "demo",
      activeVersion: "1",
      versions: ["1"],
      secretKeys: [],
      enabled: true,
      tools: [tool],
    }),
  );
  fake.on.mcp_status = () => [];
  await show(<McpTab />);
  await userEvent.click(page.getByRole("button", { name: /工具与试调/ }));
  await expect.element(page.getByText(/query.*必填/)).toBeVisible();
  await input.fill('{"query":"扩展"}');
  await userEvent.click(run);
  await expect.element(page.getByText("扩展已返回", { exact: true })).toBeVisible();
  expect(received).toEqual(["call-installed", "demo", tool.name, { query: "扩展" }]);
});
