import { chat, conv, history, list, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { SplitPane } from "../../src/components/SplitPane";
import { useC2 } from "../../src/store";
import { seal, text, user } from "../unit/events";

afterEach(() => {
  useC2.getState().closeSplit();
  delete document.body.dataset.markdownTestExecuted;
});

test("公式渲染失败时主区和分屏显示原文，不丢相邻回答，也不执行原文里的脚本", async () => {
  const raw = `**公式无法渲染**：${"这里原本是一行说明。".repeat(14)} $x\uD800$\n第二行 <script>document.body.dataset.markdownTestExecuted = 'yes'</script>`;
  await list(conv("main", "主区"), conv("split", "分屏"));
  useC2.getState().open("main");
  useC2.getState().openSplit("split");
  const host = await show(
    <div className="split-stage is-split">
      <section className="primary-pane" aria-label="主区">
        <Chat />
      </section>
      <div className="secondary-pane">
        <SplitPane />
      </div>
    </div>,
  );
  const main = page.getByRole("region", { name: "主区" });
  const split = page.getByRole("region", { name: "分屏对话窗格" });
  const mainRaw = main.getByText(/公式无法渲染/);
  const splitRaw = split.getByText(/公式无法渲染/);
  await history("main", seal([user("上一问"), text("主区上一条回答"), user("请写公式")]));
  await history("split", seal([user("上一问"), text("分屏上一条回答")]));
  await expect.element(main.getByText("主区上一条回答")).toBeVisible();
  await expect.element(split.getByText("分屏上一条回答")).toBeVisible();

  const live = (kind: string, text: string) => chat({ t: "event", session: "main", kind, text });
  await live("status", "running");
  await live("delta", raw);
  await expect.poll(() => mainRaw.elements()[0]?.textContent).toBe(raw);
  await live("text", raw);
  await live("status", "idle");
  await history(
    "split",
    seal([user("上一问"), text("分屏上一条回答"), user("请写公式"), text(raw), user("下一问"), text("分屏下一条回答")]),
  );
  await expect.poll(() => mainRaw.elements()[0]?.textContent).toBe(raw);
  await expect.poll(() => splitRaw.elements()[0]?.textContent).toBe(raw);
  await expect.element(main.getByText("主区上一条回答")).toBeVisible();
  await expect.element(split.getByText("分屏上一条回答")).toBeVisible();
  await expect.element(split.getByText("分屏下一条回答")).toBeVisible();
  expect(host.querySelector("script")).toBeNull();
  expect(document.body.dataset.markdownTestExecuted).toBeUndefined();
});
