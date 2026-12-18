// 官方 0.1.63：在对话里 @ 点名另一个助手。服务器把这条交给被点的助手，原对话里出 guest 事件
// （正在回答 → 回答或失败，child 是它自己的对话），见上游 docs/chat.md 第 8 节「用户直接点名（@）」。
import { chat, conv, got, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fetchAgents, resetAgents, type AgentInfo } from "../../src/cloud/agents";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { SplitPane } from "../../src/components/SplitPane";
import { useC2 } from "../../src/store";
import { ev, mark, seal, stats, text, user } from "../unit/events";

const state = useC2.getState;
const event = (session: string, kind: string, body: unknown) =>
  chat({ t: "event", session, kind, text: typeof body === "string" ? body : JSON.stringify(body) });
const agents = (items: AgentInfo[], on = true) => chat({ t: "agents", state: { on, agents: items } });
const box = page.getByRole("combobox");
const replyChip = page.getByRole("button", { name: /^回答：/ });
const cards = () => [...document.querySelectorAll(".m.ai.guest")];

beforeEach(async () => {
  await push("c2ly-usage", { me: "m1", cloud: true });
  await push("c2ly-status", "online");
  fetchAgents();
  await agents([
    { id: "codex", signed_in: true },
    { id: "gemini", signed_in: false },
  ]);
  await list(
    conv("cl", "写测试", { updated_at: 200 }),
    conv("cx", "修登录页", { agent: "codex", updated_at: 100 }),
    conv("gx", "ChatGPT 帮忙看", { agent: "codex", updated_at: 50 }),
  );
});
afterEach(() => {
  useC2.getState().closeSplit();
  resetAgents();
});

const open = async (id: string) => {
  state().open(id);
  await history(id, seal([user("先看看"), text("看完了"), mark("m1"), stats()]));
};

test("被点名的助手：先是「ChatGPT 正在回答…」，答完换成它的回答，同一张卡；点「看它的过程」打开它的对话", async () => {
  await open("cl");
  await show(<Chat />);
  await event("cl", "user", "@ChatGPT 你怎么看");
  await event("cl", "guest", { agent: "codex", name: "ChatGPT", state: "running", child: "gx" });
  await expect.element(page.getByText("正在回答…")).toBeVisible();
  expect(cards()).toHaveLength(1);
  expect(cards()[0].textContent).toContain("ChatGPT");
  await event("cl", "guest", { agent: "codex", name: "ChatGPT", state: "done", text: "我觉得**可以**", child: "gx" });
  await expect.element(page.getByText("可以", { exact: true })).toBeVisible();
  expect(cards()).toHaveLength(1);
  expect(page.getByText("正在回答…").query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "看它的过程" }));
  await vi.waitFor(() => expect(state().current).toBe("gx"));
});

test("没答成：说原因（中文），不给「看它的过程」", async () => {
  await open("cl");
  await show(<Chat />);
  await event("cl", "guest", { agent: "codex", name: "ChatGPT", state: "running", child: "gx" });
  // 协议里没答成不带 child：换掉同一个助手那张还在答的卡
  await event("cl", "guest", {
    agent: "codex",
    name: "ChatGPT",
    state: "failed",
    error: "ChatGPT (Codex) is not signed in: sign in to it from the app first",
  });
  await expect.element(page.getByText(/ChatGPT 没能回答：ChatGPT \(Codex\) 还没有登录/)).toBeVisible();
  expect(page.getByText("正在回答…").query()).toBeNull();
  expect(page.getByRole("button", { name: "看它的过程" }).query()).toBeNull();
  expect(cards()).toHaveLength(1);
});

test("重新打开对话：历史里的正在回答和回答并成一张卡；分屏里也显示", async () => {
  const events = seal([
    user("先看看"),
    text("看完了"),
    stats(),
    user("@ChatGPT 你怎么看"),
    ev("guest", { agent: "codex", name: "ChatGPT", state: "running", child: "gx" }),
    ev("guest", { agent: "codex", name: "ChatGPT", state: "done", text: "历史里的回答", child: "gx" }),
  ]);
  state().open("cx");
  await history("cx", []);
  state().openSplit("cl");
  await history("cl", events);
  await show(<SplitPane />);
  await expect.element(page.getByText("历史里的回答")).toBeVisible();
  expect(cards()).toHaveLength(1);
});

test("输入框旁选「回答：ChatGPT」：发出的这条以 @ChatGPT 开头，发完回到对话自己的助手", async () => {
  await open("cl");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await expect.element(replyChip).toHaveTextContent("回答：Claude");
  await userEvent.click(replyChip);
  await userEvent.click(page.getByRole("menuitemradio", { name: /^ChatGPT/ }));
  await expect.element(replyChip).toHaveTextContent("回答：ChatGPT");
  await userEvent.fill(box, "你怎么看");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(got("chat_send").map((m) => [m.session, m.text])).toEqual([["cl", "@ChatGPT 你怎么看"]]),
  );
  await expect.element(replyChip).toHaveTextContent("回答：Claude");
});

test("选了 ChatGPT 但自己打了 ＠gemini 开头：听打的，交给 Gemini，不再加 @ChatGPT", async () => {
  await agents([
    { id: "codex", signed_in: true },
    { id: "gemini", signed_in: true },
  ]);
  await open("cl");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await userEvent.click(replyChip);
  await userEvent.click(page.getByRole("menuitemradio", { name: /^ChatGPT/ }));
  await userEvent.fill(box, "＠gemini 你来");
  await userEvent.keyboard("{Escape}{Enter}");
  await vi.waitFor(() => expect(got("chat_send").map((m) => m.text)).toEqual(["@Gemini 你来"]));
  await expect.element(replyChip).toHaveTextContent("回答：Claude");
});

test("选了 ChatGPT：@文件 开头的引用不算点名，照样加 @ChatGPT；压缩这类内部发送不加、也不用掉这次选择", async () => {
  await open("cl");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await userEvent.click(replyChip);
  await userEvent.click(page.getByRole("menuitemradio", { name: /^ChatGPT/ }));
  await state().send("/compact", []);
  await vi.waitFor(() => expect(got("chat_send").map((m) => m.text)).toEqual(["/compact"]));
  await expect.element(replyChip).toHaveTextContent("回答：ChatGPT");
  await userEvent.fill(box, "@src/a.ts 看看这个文件");
  await userEvent.keyboard("{Escape}{Enter}");
  await vi.waitFor(() =>
    expect(got("chat_send").map((m) => m.text)).toEqual(["/compact", "@ChatGPT @src/a.ts 看看这个文件"]),
  );
});

test("点名的这条被服务器拒收：字带着 @ChatGPT 还回输入框，再发还是给它", async () => {
  await open("cl");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await userEvent.click(replyChip);
  await userEvent.click(page.getByRole("menuitemradio", { name: /^ChatGPT/ }));
  await userEvent.fill(box, "你怎么看");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1));
  await event("", "accepted", got("chat_send")[0].id);
  await event("cl", "error", "ChatGPT (Codex) is not signed in: sign in to it from the app first");
  await expect.element(box).toHaveValue("@ChatGPT 你怎么看");
  await userEvent.fill(box, "");
});

test("ChatGPT 的对话里：菜单第一项是它自己，可以点 Claude；没登录的 Gemini 点一下去登录", async () => {
  await open("cx");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await expect.element(replyChip).toHaveTextContent("回答：ChatGPT");
  await userEvent.click(replyChip);
  const items = () =>
    [...document.querySelectorAll(".agent-pop [role=menuitemradio]")].map((x) => x.textContent!.slice(0, 7));
  await expect
    .poll(items)
    .toEqual([expect.stringMatching(/^ChatGPT/), expect.stringMatching(/^Claude/), expect.stringMatching(/^Gemini/)]);
  await userEvent.click(page.getByRole("menuitemradio", { name: /^Gemini/ }));
  await vi.waitFor(() => expect(got("agent_login").map((m) => m.agent)).toEqual(["gemini"]));
  await expect.element(replyChip).toHaveTextContent("回答：ChatGPT");
});

test("消息开头打 @：补全里先列能点名的助手（不含这个对话自己的、没登录的），选了接着打字", async () => {
  await open("cx");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  const opts = () => [...document.querySelectorAll(".popup [role=option]")].map((x) => x.textContent!);
  await userEvent.fill(box, "@");
  await expect.poll(opts).toEqual([expect.stringMatching(/^@Claude/)]);
  await userEvent.keyboard("{Enter}");
  await expect.element(box).toHaveValue("@Claude ");
  // 不在开头的 @ 不列助手：先在开头打出来、看到它，再挪到中间，列表收起
  await userEvent.fill(box, "@Cl");
  await expect.poll(opts).toEqual([expect.stringMatching(/^@Claude/)]);
  await userEvent.fill(box, "看看 @Cl");
  await expect.poll(opts).toEqual([]);
  await userEvent.fill(box, "");
});

test("服务器没开放其他助手：不显示「回答」按钮", async () => {
  await agents([], false);
  await open("cl");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await expect.element(box).toBeVisible();
  expect(replyChip.query()).toBeNull();
});

test("选了「回答：ChatGPT」又点「从这里重来」：重来的这条原样发，选择留到下一条", async () => {
  await open("cl");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await userEvent.click(replyChip);
  await userEvent.click(page.getByRole("menuitemradio", { name: /^ChatGPT/ }));
  state().startRewind("cl", "previous", "先看看", 1000);
  await expect.element(box).toHaveValue("先看看");
  await userEvent.fill(box, "改成这样");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(got("chat_rewind").map((m) => m.text)).toEqual(["改成这样"]));
  await expect.element(replyChip).toHaveTextContent("回答：ChatGPT");
});

test("点名和 ! 命令输出一起发：@ChatGPT 在最前面，输出跟在后面", async () => {
  await open("cl");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  useC2.setState({ shell: [{ id: 1, command: "ls", folder: "", cloud: true, running: false, code: 0, out: "a.ts" }] });
  await state().send("@ChatGPT 你看看", [], "cl");
  await vi.waitFor(() =>
    expect(got("chat_send").map((m) => m.text)).toEqual([
      "@ChatGPT <bash-input>ls</bash-input>\n<bash-stdout>a.ts</bash-stdout>\n\n你看看",
    ]),
  );
});
