import { chat, conv, history, list } from "./mount";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { SplitPane } from "../../src/components/SplitPane";
import { useC2 } from "../../src/store";

test("主栏和分屏按同一顺序显示混合流式事件，stats 刷出最后一段", async () => {
  const ids = ["stream-main", "stream-split"];
  await list(...ids.map((id) => conv(id)));
  const state = useC2.getState();
  state.open(ids[0]);
  state.openSplit(ids[1]);
  for (const id of ids) await history(id, []);

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  root.render(
    <div style={{ display: "flex", height: "100vh" }}>
      <section aria-label="主栏" style={{ display: "flex", width: "55%" }}>
        <Chat />
      </section>
      <SplitPane />
    </div>,
  );
  const panes = ["主栏", "分屏对话窗格"].map((name) => page.getByRole("region", { name }));
  const event = async (kind: string, text: string | object) => {
    for (const session of ids)
      await chat({ t: "event", session, kind, text: typeof text === "string" ? text : JSON.stringify(text) });
  };

  try {
    await expect.element(panes[1]).toBeInTheDocument();
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    try {
      await event("user", "帮我校验");
      await event("delta", "先给");
      await event("delta", "初步答复");
      await event("thinking_delta", "交叉");
      await event("thinking_delta", "校验");
      await event("tool_call", 'exec({"command":"echo test"})');
      await event("tool_result", "工具校验成功");
      await event("agent", { id: "a", description: "第二次校验" });
      await event("agent_text", { id: "a", text: "找到一处差异" });
      vi.advanceTimersToNextFrame();

      for (const pane of panes) {
        await pane.getByRole("button", { name: "子任务：第二次校验", exact: true }).last().click();
        await expect.element(pane.getByText("找到一处差异", { exact: true })).toBeVisible();
      }

      await event("agent_done", { id: "a", text: "差异已核对" });
      await event("question", { id: "q", questions: [{ question: "要继续吗？", options: [{ label: "继续" }] }] });
      await event("delta", "等待");
      await event("delta", "确认");
      await event("stats", { input: 12, output: 8, ms: 1000 });
      for (const pane of panes) {
        const answer = pane.getByText("等待确认", { exact: true });
        await expect.element(answer).toBeVisible();
        await expect.poll(() => answer.query()?.closest(".m.ai")?.classList.contains("streaming")).toBe(false);
      }
    } finally {
      vi.useRealTimers();
    }

    for (const pane of panes) {
      const rows = () =>
        [...pane.element().querySelectorAll(".m.user .bubble, .m.ai .prose, .steps, .qcard .qt")].map((el) =>
          el.classList.contains("steps") ? "步骤" : el.textContent?.trim(),
        );
      expect(rows()).toEqual(["帮我校验", "先给初步答复", "步骤", "要继续吗？", "等待确认"]);
      const steps = page.elementLocator(pane.element().querySelector(".steps-head")!);
      await expect.element(steps).toHaveAttribute("aria-expanded", "false");
      await steps.click();
      expect([...pane.element().querySelectorAll(".step-head .line")].map((el) => el.textContent)).toEqual([
        "思考：交叉校验",
        "运行 echo test",
        "子任务：第二次校验",
      ]);
      await pane.getByRole("button", { name: "运行 echo test", exact: true }).click();
      await expect.element(pane.getByText("工具校验成功", { exact: true })).toBeVisible();
      await pane.getByRole("button", { name: "子任务：第二次校验", exact: true }).click();
      await expect.element(pane.getByText("差异已核对", { exact: true })).toBeVisible();
    }
  } finally {
    root.unmount();
    host.remove();
    state.closeSplit();
  }
});
