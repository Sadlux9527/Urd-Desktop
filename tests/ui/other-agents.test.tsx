// 官方「其他助手」的对话（ChatGPT / Codex、Gemini，chat.md 第 8 节）：认得出是哪个助手，
// 只有 Claude 能用的操作不给，服务器的相关报错是中文。用户在官方 App 里开的这种对话会出现在 Urd 的列表里。
import { chat, conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { Header } from "../../src/components/Header";
import { Sidebar } from "../../src/components/Sidebar";
import { SplitPane } from "../../src/components/SplitPane";
import { CloudTerminalTab } from "../../src/components/CloudTerminal";
import { moveTick } from "../../src/core/auto";
import { writeParentPrefs } from "../../src/bridge";
import { useC2 } from "../../src/store";
import { mark, seal, stats, text, user } from "../unit/events";

const event = (session: string, kind: string, text = "") => chat({ t: "event", session, kind, text });
const waiting = () => [...document.querySelectorAll(".outbox-row")].map((x) => x.textContent!);
const box = page.getByRole("combobox");

beforeEach(async () => {
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("cx", "修登录页", { agent: "codex", updated_at: 100 }), conv("cl", "写测试", { updated_at: 200 }));
});
afterEach(() => {
  useC2.getState().closeSplit();
  for (const k of Object.keys(fake.on)) delete fake.on[k];
  useC2.setState({ error: "", convMove: null });
});

const openWithTurn = async (id: string) => {
  useC2.getState().open(id);
  await history(id, seal([user("先看看"), text("看完了"), mark("m1"), stats()]));
};

test("侧栏和顶栏标出是哪个助手；Claude 的对话不标", async () => {
  await openWithTurn("cx");
  await show(
    <>
      <Sidebar width={268} onResize={() => {}} />
      <Header sideHidden={false} onToggleSide={() => {}} />
    </>,
  );
  const row = (title: string) =>
    [...document.querySelectorAll(".conv")].find((x) => x.querySelector(".t")?.textContent === title)!;
  await expect.poll(() => row("修登录页")?.textContent).toContain("ChatGPT");
  expect(row("写测试").textContent).not.toContain("ChatGPT");
  await expect.element(page.getByRole("banner").getByText("ChatGPT", { exact: true })).toBeVisible();
});

test("分屏：标题和切换列表里都标出 ChatGPT", async () => {
  await openWithTurn("cl");
  useC2.getState().openSplit("cx");
  await history("cx", []);
  await show(<SplitPane />);
  const pane = page.getByRole("region", { name: "分屏对话窗格" });
  await expect.element(pane.getByRole("button", { name: /修登录页.*ChatGPT/ })).toBeVisible();
  await userEvent.click(pane.getByRole("button", { name: /修登录页/ }));
  const items = () => [...document.querySelectorAll("[role=menu] [role=menuitemradio]")].map((x) => x.textContent);
  await expect.poll(items).toEqual(expect.arrayContaining(["修登录页ChatGPT", "写测试"]));
  await userEvent.keyboard("{Escape}");
});

test("ChatGPT 的对话里没有「从这里重来」「编辑」「重跑这一轮」，Claude 的对话里有", async () => {
  await openWithTurn("cx");
  await show(<Chat />);
  await expect.element(page.getByText("看完了")).toBeVisible();
  expect(page.getByRole("button", { name: "从这里重来", exact: true }).elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "编辑", exact: true }).elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "重跑这一轮", exact: true }).elements()).toHaveLength(0);

  await openWithTurn("cl");
  await expect.element(page.getByRole("button", { name: "从这里重来", exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "重跑这一轮", exact: true })).toBeVisible();
});

test("对话菜单：ChatGPT 的对话没有完整记录、原始 JSONL 导出和「移到这台电脑」，通用的还在", async () => {
  await openWithTurn("cx");
  await show(<Header sideHidden={false} onToggleSide={() => {}} />);
  await userEvent.click(page.getByRole("button", { name: "对话操作" }));
  await expect.element(page.getByRole("menuitem", { name: /导出 Markdown/ })).toBeVisible();
  for (const name of [/导出完整记录/, /导出原始 JSONL/, /移到这台电脑/])
    expect(page.getByRole("menuitem", { name }).elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");

  await openWithTurn("cl");
  await userEvent.click(page.getByRole("button", { name: "对话操作" }));
  for (const name of [/导出完整记录/, /导出原始 JSONL/, /^移到这台电脑/])
    await expect.element(page.getByRole("menuitem", { name })).toBeVisible();
  await userEvent.keyboard("{Escape}");
});

test("终端：ChatGPT 的对话里只能开新的 Claude Code，不接着这个对话", async () => {
  fake.on.term_list = () => null;
  await openWithTurn("cx");
  await show(<CloudTerminalTab />);
  await expect.element(page.getByRole("button", { name: "打开终端" }).last()).toBeVisible();
  expect(page.getByText("在终端里接着这个对话").elements()).toHaveLength(0);
  await userEvent.click(page.getByRole("button", { name: "打开终端" }).last());
  await expect.poll(() => fake.sent.filter((m) => m.t === "term_open").map((m) => m.session)).toEqual([""]);
});

test("输入框：ChatGPT 的对话不给 Claude 的模型和强度，只显示用的是哪个助手；切回 Claude 又有", async () => {
  await openWithTurn("cx");
  await show(<Composer />);
  await expect.element(page.getByRole("button", { name: /ChatGPT/ })).toBeVisible();
  expect(document.querySelector(".modelchip")).toBeNull();
  await openWithTurn("cl");
  await expect.poll(() => document.querySelector(".modelchip")).not.toBeNull();
  expect(page.getByRole("button", { name: /ChatGPT/ }).elements()).toHaveLength(0);
});

test("斜杠命令：ChatGPT 的对话里不列 /compact、/goal，直接打 /goal 不发出去", async () => {
  await openWithTurn("cx");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  const opts = () =>
    [...document.querySelectorAll(".popup [role=option]")].map((x) => x.textContent!.split(/[^/\w-]/)[0]);
  await userEvent.fill(box, "/");
  await expect.poll(opts).toContain("/btw");
  expect(opts()).not.toContain("/compact");
  expect(opts()).not.toContain("/goal");
  await userEvent.fill(box, "/goal 测试都通过");
  await userEvent.keyboard("{Escape}{Enter}");
  await expect.element(page.getByText("/goal 只有 Claude 的对话能用。")).toBeVisible();
  expect(got("chat_send")).toEqual([]);
  expect(document.querySelector(".goalbar")).toBeNull();
});

test("自动移到这台电脑：跳过 ChatGPT 的对话", async () => {
  fake.on.conv_list = () => [];
  // 只有两个对话，都在「最近 20 个」里；这里只看跳不跳过 ChatGPT，留在云端的个数设成 0
  await writeParentPrefs({ keepRecent: 0 });
  useC2.setState((s) => ({ prefs: { ...s.prefs, me: "m1" } }));
  await push("c2ly-usage", { me: "m1", cloud: true, move_min: 1 });
  // ChatGPT 的那个更旧，按理该先搬
  void moveTick();
  await expect.poll(() => got("conv_move").map((m) => m.session)).toEqual(["cl"]);
  await event(
    "cl",
    "conv_error",
    JSON.stringify({ session: "cl", error: "this conversation is in use again; it stays on the server" }),
  );
  await vi.waitFor(() => expect(useC2.getState().convMove).toBeNull());
});

test("ChatGPT 没登录：服务器不收这条，字放回输入框，原因是中文", async () => {
  useC2.getState().open("cx");
  await history("cx", []);
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await userEvent.fill(box, "接着改");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_send").map((m) => m.text)).toEqual(["接着改"]));
  await event("", "accepted", got("chat_send")[0].id);
  await event("cx", "error", "ChatGPT (Codex) is not signed in: sign in to it from the app first");
  await expect.element(box).toHaveValue("接着改");
  await expect.element(page.getByText(/ChatGPT \(Codex\) 还没有登录/)).toBeVisible();
  expect(waiting()).toEqual([]);
  await userEvent.fill(box, "");
});

test("只有 Claude 能用、服务器没开放：报错是中文", async () => {
  useC2.getState().open("cx");
  await history("cx", []);
  await show(<Chat />);
  await event("cx", "error", "this is only available in a conversation with Claude");
  await expect.element(page.getByText("这个操作只有 Claude 的对话能用。")).toBeVisible();
  await event("cx", "error", "Gemini is not offered on this server");
  await expect.element(page.getByText("这台服务器没有开放 Gemini。")).toBeVisible();
});
