// 其他助手的对话里，侧栏的额度条换成它的：用户自己账号在那边的 5 小时和每周用量（官方 0.1.58 的 agents[].usage）。
import { chat, conv, got, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { fetchAgents, pickNewAgent, resetNewAgent, type AgentInfo } from "../../src/cloud/agents";
import { SidebarFooter } from "../../src/components/SidebarFooter";
import { useC2 } from "../../src/store";

const state = useC2.getState;
const now = () => Math.floor(Date.now() / 1000);
const agents = (items: AgentInfo[]) => chat({ t: "agents", state: { on: true, agents: items } });
const codex = (usage?: AgentInfo["usage"]): AgentInfo => ({
  id: "codex",
  signed_in: true,
  ...(usage ? { usage } : {}),
});
const bar = (name: string) => page.getByRole("progressbar", { name, exact: true });

beforeEach(async () => {
  state().newChat();
  // Claude 自己的额度：5 小时用了 77%
  await push("c2ly-usage", {
    me: "m1",
    cloud: true,
    quota: [{ name: "five_hour", utilization: 77, resets_at: now() + 3600 }],
  });
  await push("c2ly-status", "online");
  fetchAgents();
  await list(
    conv("cx", "ChatGPT 对话", { agent: "codex" }),
    conv("gm", "Gemini 对话", { agent: "gemini" }),
    conv("cl", "Claude 对话"),
  );
  await show(<SidebarFooter />);
});
afterEach(() => resetNewAgent());

async function open(id: string) {
  state().open(id);
  await history(id, []);
}

test("ChatGPT 的对话：显示它自己账号的 5 小时和本周，不显示 Claude 的", async () => {
  await open("cx");
  await agents([
    codex({
      plan: "plus",
      at: now(),
      windows: [
        { name: "five_hour", used_pct: 42, resets_at: now() + 2 * 3600 },
        { name: "seven_day", used_pct: 10, resets_at: now() + 3 * 86400 },
      ],
    }),
  ]);
  await expect.element(page.getByText("ChatGPT Plus 额度（你自己的账号）")).toBeVisible();
  await expect.element(bar("5 小时")).toHaveAttribute("value", "42");
  await expect.element(bar("本周")).toHaveAttribute("value", "10");
  await expect.element(page.getByText("42%", { exact: true })).toBeVisible();
  expect(page.getByText("77%", { exact: true }).query()).toBeNull();
});

test("Gemini 有几个模型组：分组显示；过了重置时间的算 0、写已重置", async () => {
  await open("gm");
  await agents([
    {
      id: "gemini",
      signed_in: true,
      usage: {
        at: now(),
        windows: [
          { name: "five_hour", group: "Pro", used_pct: 60, resets_at: now() + 600 },
          { name: "five_hour", group: "Flash", used_pct: 30, resets_at: now() - 60 },
        ],
      },
    },
  ]);
  await expect.element(page.getByText("Gemini 额度（你自己的账号）")).toBeVisible();
  await expect.element(page.getByText("Pro", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Flash", { exact: true })).toBeVisible();
  const bars = page.getByRole("progressbar", { name: "5 小时", exact: true });
  await expect.poll(() => bars.all().map((b) => b.element().getAttribute("value"))).toEqual(["60", "0"]);
  await expect.element(page.getByText("已重置", { exact: true })).toBeVisible();
});

test("还没问到额度：说正在问，并且问了服务器；回到 Claude 的对话显示 Claude 的", async () => {
  await open("cx");
  await agents([codex()]);
  await expect.element(page.getByText("正在向它询问额度…")).toBeVisible();
  await expect.poll(() => got("agents_get").length).toBeGreaterThan(0);
  await open("cl");
  await expect.element(page.getByText("77%", { exact: true })).toBeVisible();
  expect(page.getByText(/额度（你自己的账号）/).query()).toBeNull();
});

test("ChatGPT 的对话做完一轮：再问一次它的额度", async () => {
  await open("cx");
  await agents([codex()]);
  await expect.poll(() => got("agents_get").length).toBeGreaterThan(0);
  const before = got("agents_get").length;
  await chat({ t: "event", session: "cx", kind: "status", text: "running" });
  await chat({ t: "event", session: "cx", kind: "status", text: "idle" });
  await expect.poll(() => got("agents_get").length).toBe(before + 1);
});

test("新对话选了 ChatGPT：显示它的额度；换回 Claude 显示 Claude 的", async () => {
  await agents([codex({ at: now(), windows: [{ name: "five_hour", used_pct: 5, resets_at: now() + 3600 }] })]);
  await expect.element(page.getByText("77%", { exact: true })).toBeVisible();
  pickNewAgent("codex");
  await expect.element(page.getByText("ChatGPT 额度（你自己的账号）")).toBeVisible();
  await expect.element(page.getByText("5%", { exact: true })).toBeVisible();
  pickNewAgent("claude");
  await expect.element(page.getByText("77%", { exact: true })).toBeVisible();
});
