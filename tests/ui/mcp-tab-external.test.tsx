// 不加载 mount：桥接模式要在 bridge 初始化时就没有 Tauri 外壳。
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { McpTab } from "../../src/components/settings/McpTab";
import { useC2 } from "../../src/store";

test("外置内核只显示工具名，不提供试调", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const {
    prefs: { mcp },
    mcpState,
  } = useC2.getState();
  try {
    useC2.setState((s) => ({
      prefs: { ...s.prefs, mcp: [{ name: "docs", command: "uvx docs" }] },
      mcpState: [{ name: "docs", state: "ready", tools: ["search.docs"] }],
    }));
    flushSync(() => root.render(<McpTab />));
    await userEvent.click(page.getByText(/已连接.*1 个工具/));
    await expect.element(page.getByText("search.docs")).toBeVisible();
    expect(host.textContent).not.toContain("试调");
  } finally {
    root.unmount();
    host.remove();
    useC2.setState((s) => ({ prefs: { ...s.prefs, mcp }, mcpState }));
  }
});
