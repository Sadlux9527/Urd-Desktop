import { chat, conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fetchAgents, resetAgents, setAgentPick, type AgentInfo } from "../../src/cloud/agents";
import { AgentLoginDialog } from "../../src/components/AgentLogin";
import { Chat } from "../../src/components/Chat";
import { CloudTab } from "../../src/components/CloudSettings";
import { Composer } from "../../src/components/Composer";
import { SettingsModal } from "../../src/components/Settings";
import { tell } from "../../src/components/ui";
import { runSchedule } from "../../src/core/auto";
import { flushDrafts, useDrafts } from "../../src/drafts";
import { useC2 } from "../../src/store";

const codex: AgentInfo = {
  id: "codex",
  signed_in: false,
  models: {
    current: "standard",
    options: [
      { value: "standard", name: "GPT Standard" },
      { value: "advanced", name: "GPT Advanced", description: "适合复杂任务" },
    ],
  },
  efforts: {
    current: "medium",
    options: [
      { value: "medium", name: "中等" },
      { value: "high", name: "深入" },
    ],
  },
};
const gemini: AgentInfo = { id: "gemini", signed_in: false };
const signedCodex = { ...codex, signed_in: true };
const loginUrl = "https://example.com/device";
const expires = () => Math.floor(Date.now() / 1000) + 600;

const agents = (items: AgentInfo[], on = true) => chat({ t: "agents", state: { on, agents: items } });
const event = (session: string, kind: string, text = "") => chat({ t: "event", session, kind, text });
const state = useC2.getState;
const home = () =>
  show(
    <>
      <Chat />
      <Composer home />
      <AgentLoginDialog />
    </>,
  );
const settings = () =>
  show(
    <>
      <CloudTab />
      <Composer home />
      <AgentLoginDialog />
    </>,
  );
const section = page.getByRole("region", { name: "其他助手" });
const chip = page.getByTitle(/^新对话用 .*点一下换助手。$/);
const place = page.getByRole("button", { name: /^(本机|云端)$/ });
const claudeModel = page.getByTitle("选择模型（对话中途切换也从下一条消息生效）");
const agentModel = page.getByTitle("这个助手用的模型");
const agentEffort = page.getByTitle("这个助手的思考强度");
const login = (name: string) => page.getByRole("dialog", { name: `登录 ${name}` });
const row = (name: string) => section.getByRole("group", { name });
const send = async (text: string) => {
  await page.getByRole("combobox").fill(text);
  await userEvent.keyboard("{Enter}");
};
const sent = (text: string) => got("chat_send").find((m) => m.text === text);
const finish = async (text: string, session: string) => {
  await event("", "accepted", sent(text)!.id);
  await event(session, "created");
  await event(session, "status", "running");
  await event(session, "status", "idle");
};
const chooseAgent = async (name = "ChatGPT") => {
  await expect.element(chip).toBeVisible();
  await chip.click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${name}`) }).click();
};
const startGemini = async () => {
  await settings();
  await agents([gemini]);
  await expect.element(row("Gemini")).toBeVisible();
  await row("Gemini").getByRole("button", { name: "登录", exact: true }).click();
  await agents([{ ...gemini, login: { url: loginUrl, paste: true, code: "", expires_at: expires() } }]);
  const dialog = login("Gemini");
  return { dialog, input: dialog.getByRole("textbox", { name: "粘贴授权码" }) };
};

beforeEach(async () => {
  state().newChat();
  await push("c2ly-usage", { me: "m1", cloud: true });
  await push("c2ly-status", "online");
  fetchAgents();
  fake.sent.length = 0;
});

afterEach(async () => {
  for (const key of Object.keys(fake.on)) delete fake.on[key];
  if (state().prefs.active !== "c1") await state().switchAccount("c1");
  await push("c2ly-status", "online");
  resetAgents();
  state().newChat();
  state().closeSettings();
  useDrafts.setState({ buckets: {} });
  flushDrafts();
  localStorage.removeItem("c2-refresh-agent-picks");
  vi.restoreAllMocks();
  useC2.setState({ error: "" });
});

test("服务器开关同时控制云端与登录设置和首页助手按钮", async () => {
  resetAgents();
  state().openSettings("general");
  await show(
    <>
      <Composer home />
      <SettingsModal />
    </>,
  );
  await page.getByRole("button", { name: "云端与登录" }).click();
  await expect.element(page.getByText("正在查询…", { exact: true })).toBeVisible();
  expect(got("agents_get")).toEqual([{ t: "agents_get" }]);
  await agents([], false);
  await expect.element(section).not.toBeInTheDocument();
  await expect.element(chip).not.toBeInTheDocument();
  await agents([codex], false);
  await expect.element(section).not.toBeInTheDocument();
  await expect.element(chip).not.toBeInTheDocument();
  await agents([codex]);
  await expect.element(section.getByText("未登录")).toBeVisible();
  await expect.element(chip).toHaveTextContent("Claude");
});

test("同一天第二次上线只收到 online 也会查询助手", async () => {
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await expect.poll(() => got("agents_get")).toEqual([{ t: "agents_get" }]);
});

test("断线：云端设置的按钮放开，准备中的登录收掉；链接已经给了的留着", async () => {
  await settings();
  await agents([codex]);
  await page.getByRole("button", { name: "获取云端容器" }).click();
  const preparing = page.getByRole("button", { name: "正在准备…" });
  await expect.element(preparing).toBeDisabled();
  await row("ChatGPT").getByRole("button", { name: "登录", exact: true }).click();
  await expect.element(login("ChatGPT").getByText("正在准备登录…")).toBeVisible();
  await push("c2ly-status", "offline|session ended; reconnecting");
  await expect.element(login("ChatGPT")).not.toBeInTheDocument();
  await expect.element(preparing).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "获取云端容器" })).toBeEnabled();
  await page.getByRole("button", { name: "确定", exact: true }).click();

  await push("c2ly-status", "online");
  await row("ChatGPT").getByRole("button", { name: "登录", exact: true }).click();
  await agents([{ ...codex, login: { url: loginUrl, code: "ABCD-1234", expires_at: expires() } }]);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await expect.element(login("ChatGPT").getByText("ABCD-1234", { exact: true })).toBeVisible();
  await agents([signedCodex]);
  await expect.element(page.getByText(/^ChatGPT 已登录/)).toBeVisible();
  await page.getByRole("button", { name: "确定", exact: true }).click();
});

test("ChatGPT 登录显示一次性码和链接，成功后新对话用 ChatGPT，运行位置不动", async () => {
  await settings();
  await expect.element(place).toHaveTextContent("本机");
  await agents([codex]);
  await expect.element(row("ChatGPT")).toBeVisible();
  await row("ChatGPT").getByRole("button", { name: "登录", exact: true }).click();
  await expect.poll(() => got("agent_login")).toEqual([{ t: "agent_login", agent: "codex" }]);
  const dialog = login("ChatGPT");
  await expect.element(dialog.getByText("正在准备登录…")).toBeVisible();
  await agents([{ ...codex, login: { url: loginUrl, code: "ABCD-1234", expires_at: expires() } }]);
  await expect.element(dialog.getByText("ABCD-1234", { exact: true })).toBeVisible();
  const links: string[] = [];
  fake.on["plugin:opener|open_url"] = ({ url }) => {
    links.push(url);
  };
  await dialog.getByRole("link", { name: loginUrl }).click();
  await dialog.getByRole("button", { name: "打开登录页" }).click();
  await expect.poll(() => links).toEqual([loginUrl, loginUrl]);
  await agents([signedCodex]);
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByText("ChatGPT 已登录。新对话已切换到 ChatGPT。", { exact: true })).toBeVisible();
  await expect.element(chip).toHaveTextContent("ChatGPT");
  // 官方 0.1.56 起其他助手本机也能用：登录后不再把新对话换到云端
  await expect.element(place).toHaveTextContent("本机");
  await page.getByRole("button", { name: "确定", exact: true }).click();
});

test("Gemini 空授权码留在原处，提交后清空并提示服务器拒绝", async () => {
  const { dialog, input } = await startGemini();
  const el = input.element() as HTMLInputElement;
  await input.fill("  ");
  await dialog.getByRole("button", { name: "完成登录" }).click();
  await expect.element(input).toHaveValue("");
  expect(got("agent_login")).toEqual([{ t: "agent_login", agent: "gemini" }]);
  await input.fill("4/abc");
  await dialog.getByRole("button", { name: "完成登录" }).click();
  await expect.poll(() => got("agent_login").at(-1)).toEqual({ t: "agent_login", agent: "gemini", code: "4/abc" });
  expect(el.value).toBe("");
  await expect.element(dialog.getByText("正在完成登录…")).toBeVisible();
  await agents([gemini]);
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByText(/Gemini 没有登录成功/)).toBeVisible();
  await page.getByRole("button", { name: "确定", exact: true }).click();
});

test("全局提示和登录弹窗各自保留", async () => {
  await settings();
  await agents([codex]);
  await expect.element(row("ChatGPT")).toBeVisible();
  await row("ChatGPT").getByRole("button", { name: "登录", exact: true }).click();
  void tell({ title: "其他通知", body: "这是一条全局提示" });
  await expect.element(page.getByRole("dialog", { name: "其他通知" })).toBeVisible();
  await expect.element(login("ChatGPT")).toBeVisible();
  await page.getByRole("button", { name: "确定", exact: true }).click();
});

test("Esc 和点外面只关闭登录弹窗，设置页仍开着", async () => {
  state().openSettings("cloud");
  await show(
    <>
      <SettingsModal />
      <AgentLoginDialog />
    </>,
  );
  await agents([codex]);
  const button = row("ChatGPT").getByRole("button", { name: "登录", exact: true });
  await expect.element(button).toBeVisible();
  await button.click();
  await expect.element(login("ChatGPT").getByRole("button", { name: "关闭" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(login("ChatGPT")).not.toBeInTheDocument();
  await expect.element(button).toBeVisible();
  await button.click();
  const dialog = login("ChatGPT");
  await expect.element(dialog).toBeVisible();
  const scrim = dialog.element().previousElementSibling!;
  await userEvent.click(page.elementLocator(scrim), { position: { x: 6, y: 6 } });
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(button).toBeVisible();
});

test("无会话的错误关闭登录弹窗并显示中文", async () => {
  await home();
  await agents([codex]);
  await expect.element(chip).toBeVisible();
  await chip.click();
  await expect.poll(() => got("agents_get")).toEqual([{ t: "agents_get" }]);
  await page.getByRole("menuitemradio", { name: /^ChatGPT.*未登录/ }).click();
  await expect.element(login("ChatGPT")).toBeVisible();
  await event("", "error", "ChatGPT is not offered on this server");
  await expect.element(login("ChatGPT")).not.toBeInTheDocument();
  await expect.element(page.getByText("这台服务器没有开放 ChatGPT。")).toBeVisible();
  await page.getByRole("button", { name: "确定", exact: true }).click();
});

test("切账号清除已选助手和等待中的登录", async () => {
  await home();
  await agents([signedCodex, gemini]);
  await chooseAgent();
  await expect.element(chip).toHaveTextContent("ChatGPT");
  await chooseAgent("Gemini");
  await expect.element(login("Gemini")).toBeVisible();
  await state().switchAccount("c2");
  await expect.element(login("Gemini")).not.toBeInTheDocument();
  await expect.element(chip).not.toBeInTheDocument();
  await push("c2ly-usage", { me: "m2", cloud: true });
  await push("c2ly-status", "online");
  await agents([signedCodex]);
  await expect.element(chip).toHaveTextContent("Claude");
});

test("新账号还没查询时丢掉旧账号晚到的助手状态", async () => {
  state().openSettings("general");
  await show(
    <>
      <Composer home />
      <SettingsModal />
    </>,
  );
  await agents([signedCodex]);
  await expect.element(chip).toHaveTextContent("Claude");
  await state().switchAccount("c2");
  fake.sent.length = 0;
  await agents([{ ...signedCodex, id: "old-agent", name: "旧账号助手" }]);
  expect(got("agents_get")).toEqual([]);
  await expect.element(chip).not.toBeInTheDocument();
  await push("c2ly-usage", { me: "m2", cloud: true });
  await page.getByRole("button", { name: "云端与登录" }).click();
  await expect.element(page.getByText("正在查询…", { exact: true })).toBeVisible();
  await expect.element(page.getByText("旧账号助手")).not.toBeInTheDocument();
});

test("退出正在使用的助手后，新对话的请求省略 agent", async () => {
  await settings();
  await agents([signedCodex]);
  await chooseAgent();
  await row("ChatGPT").getByRole("button", { name: "退出登录" }).click();
  const confirm = page.getByRole("dialog");
  await expect.element(confirm.getByText("退出你云端容器里的 ChatGPT 登录？之后要用它得重新登录。")).toBeVisible();
  await confirm.getByRole("button", { name: "退出登录" }).click();
  await expect.poll(() => got("agent_logout")).toEqual([{ t: "agent_logout", agent: "codex" }]);
  await agents([codex]);
  await expect.element(page.getByText("已退出 ChatGPT 登录。")).toBeVisible();
  await page.getByRole("button", { name: "确定", exact: true }).click();
  await expect.element(chip).toHaveTextContent("Claude");
  await send("退出后发消息");
  await expect.poll(() => sent("退出后发消息")).toBeDefined();
  expect(sent("退出后发消息")).not.toHaveProperty("agent");
  await finish("退出后发消息", "after-signout");
});

test("新对话发送所选模型和强度，已移除的模型按默认发送", async () => {
  await home();
  await agents([signedCodex]);
  await chooseAgent();
  await expect.element(agentModel).toHaveTextContent("默认模型（GPT Standard）");
  await expect.element(agentEffort).toHaveTextContent("默认强度（中等）");
  await agentModel.click();
  const advanced = page.getByRole("menuitemradio", { name: /^GPT Advanced/ });
  await expect.element(advanced.getByText("适合复杂任务", { exact: true })).toBeVisible();
  await advanced.click();
  await agentEffort.click();
  await page.getByRole("menuitemradio", { name: "深入" }).click();
  await send("用选定的模型");
  await expect.poll(() => sent("用选定的模型")).toMatchObject({ agent: "codex", model: "advanced", effort: "high" });
  await finish("用选定的模型", "advanced-model");
  await agents([{ ...signedCodex, models: { ...codex.models!, options: codex.models!.options.slice(0, 1) } }]);
  state().newChat();
  await chooseAgent();
  await expect.element(agentModel).toHaveTextContent("默认模型（GPT Standard）");
  await send("模型移除之后");
  await expect.poll(() => sent("模型移除之后")).toMatchObject({ agent: "codex", model: null, effort: "high" });
  await finish("模型移除之后", "default-model");
});

test("已开始的 ChatGPT 对话接着发：带它自己的模型和强度，Claude 的对话照旧带 Claude 的", async () => {
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await agents([signedCodex]);
  setAgentPick("model", "codex", "advanced");
  setAgentPick("effort", "codex", "high");
  state().setPick({ model: "opus", effort: "max" });
  await list(conv("codex-conv", "ChatGPT 对话", { agent: "codex" }), conv("claude-conv", "Claude 对话"));
  try {
    state().open("codex-conv");
    await history("codex-conv", []);
    await send("接着问 ChatGPT");
    await expect
      .poll(() => sent("接着问 ChatGPT"))
      .toMatchObject({ session: "codex-conv", model: "advanced", effort: "high" });
    await event("", "accepted", sent("接着问 ChatGPT")!.id);

    await state().sendToSession("codex-conv", "从别处发给 ChatGPT");
    expect(sent("从别处发给 ChatGPT")).toMatchObject({ session: "codex-conv", model: "advanced", effort: "high" });
    await event("", "accepted", sent("从别处发给 ChatGPT")!.id);

    state().open("claude-conv");
    await history("claude-conv", []);
    await send("接着问 Claude");
    await expect
      .poll(() => sent("接着问 Claude"))
      .toMatchObject({ session: "claude-conv", model: "opus", effort: "max" });
    await event("", "accepted", sent("接着问 Claude")!.id);
  } finally {
    state().setPick({ model: "", effort: "" });
  }
});

test("选着 ChatGPT 时运行定时任务，请求仍省略 agent", async () => {
  await home();
  await agents([signedCodex]);
  await chooseAgent();
  await runSchedule({ id: "agents-schedule", n: "定时检查", v: "运行定时任务", at: "08:00", days: "daily", on: true });
  await expect.poll(() => sent("运行定时任务")).toBeDefined();
  expect(sent("运行定时任务")).not.toHaveProperty("agent");
  await finish("运行定时任务", "scheduled");
});

test("断线时写的新对话重连发送，仍带上原来选的 agent", async () => {
  await home();
  await agents([signedCodex]);
  await chooseAgent();
  await push("c2ly-status", "offline|session ended; reconnecting");
  await send("断线时写的 ChatGPT 消息");
  await expect.element(page.getByText("没连上服务器，连上后自动发出")).toBeVisible();
  expect(got("chat_send")).toEqual([]);
  await push("c2ly-status", "online");
  await expect.poll(() => sent("断线时写的 ChatGPT 消息")).toMatchObject({ agent: "codex" });
  await finish("断线时写的 ChatGPT 消息", "reconnected");
});

test("Gemini 回车提交的授权码不进入本机存储、草稿或控制台", async () => {
  const consoleOutput = (["log", "info", "debug", "warn", "error"] as const).map((key) => vi.spyOn(console, key));
  const { dialog, input } = await startGemini();
  const code = "4/secret-code";
  await input.fill(` ${code} `);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("agent_login").at(-1)).toEqual({ t: "agent_login", agent: "gemini", code });
  await expect.element(dialog.getByText("正在完成登录…")).toBeVisible();
  flushDrafts();
  expect(Object.values(localStorage).some((value) => String(value).includes(code))).toBe(false);
  expect(JSON.stringify(useDrafts.getState().buckets).includes(code)).toBe(false);
  expect(
    consoleOutput.some((spy) =>
      spy.mock.calls.some(
        (args) => args.some((arg) => String(arg).includes(code)) || JSON.stringify(args).includes(code),
      ),
    ),
  ).toBe(false);
});

test.each([
  { where: "本机", place: "computer", folder: "/Users/me/proj" },
  { where: "云端", place: "cloud", folder: undefined },
])("选了 ChatGPT 再选$where：新对话带 agent 和这个运行位置", async ({ where, place: p, folder }) => {
  useC2.setState({ folder: "/Users/me/proj" });
  try {
    await home();
    await agents([signedCodex]);
    await chooseAgent();
    await place.click();
    await page.getByRole("menuitemradio", { name: new RegExp(`^${where}`) }).click();
    await expect.element(chip).toHaveTextContent("ChatGPT");
    await send(`在${where}用 ChatGPT`);
    await expect
      .poll(() => sent(`在${where}用 ChatGPT`))
      .toMatchObject({ agent: "codex", place: p, session: null, ...(folder ? { folder } : {}) });
    await finish(`在${where}用 ChatGPT`, `codex-${p}`);
  } finally {
    useC2.setState({ folder: "" });
  }
});

test("新对话收到 created 后显示正在启动对应助手", async () => {
  await home();
  await agents([signedCodex]);
  await chooseAgent();
  await send("开始 ChatGPT 对话");
  await expect.poll(() => sent("开始 ChatGPT 对话")).toBeDefined();
  await event("", "accepted", sent("开始 ChatGPT 对话")!.id);
  await event("started-codex", "created");
  await expect.element(page.getByText("正在启动 ChatGPT…", { exact: true })).toBeVisible();
});

test("输入框替换 Claude 的选项，切到本机仍用选的助手，已开始的对话不放助手按钮", async () => {
  await show(<Composer />);
  await agents([signedCodex, { ...gemini, signed_in: true }]);
  await expect.element(claudeModel).toBeVisible();
  await chooseAgent();
  await expect.element(claudeModel).not.toBeInTheDocument();
  await expect.element(agentModel).toBeVisible();
  await chooseAgent("Gemini");
  await expect.element(agentModel).not.toBeInTheDocument();
  await expect.element(agentEffort).not.toBeInTheDocument();
  await chooseAgent("Claude");
  await expect.element(claudeModel).toBeVisible();
  await chooseAgent();
  await place.click();
  await page.getByRole("menuitemradio", { name: /^本机/ }).click();
  await expect.element(place).toHaveTextContent("本机");
  await expect.element(chip).toHaveTextContent("ChatGPT");
  await expect.element(agentModel).toBeVisible();

  await list(conv("started", "已开始", { agent: "codex" }));
  state().open("started");
  await history("started", []);
  // 开放了其他助手：已开始的对话里换成「回答：ChatGPT」（选谁答下一条，官方 0.1.63），不再另放一个写着助手名的按钮
  await expect.element(page.getByRole("button", { name: "回答：ChatGPT", exact: true })).toBeVisible();
  expect(page.getByRole("button", { name: "ChatGPT", exact: true }).query()).toBeNull();
  await expect.element(chip).not.toBeInTheDocument();
});

test("新对话选了 ChatGPT：/goal 不发出去，/model 说明在哪选", async () => {
  await home();
  await agents([signedCodex]);
  await chooseAgent();
  // 新对话还没有时间线，提示进顶上的出错横幅（App.tsx 原样显示 error）
  await send("/goal 测试");
  await expect.poll(() => state().error).toBe("/goal 只有 Claude 的对话能用。");
  await send("/model opus");
  await expect.poll(() => state().error).toBe("新对话用的是 ChatGPT，它的模型在输入框旁选。");
  expect(state().model).toBe("");
  expect(got("chat_send")).toEqual([]);
  expect(document.querySelector(".goalbar")).toBeNull();
});

test("服务器关掉其他助手后，选着的 ChatGPT 回到 Claude", async () => {
  await home();
  await agents([signedCodex]);
  await chooseAgent();
  await agents([signedCodex], false);
  await expect.element(chip).not.toBeInTheDocument();
  await send("关掉之后");
  await expect.poll(() => sent("关掉之后")).toBeDefined();
  expect(sent("关掉之后")).not.toHaveProperty("agent");
  await finish("关掉之后", "after-off");
});

test("一次性码过期：弹窗关掉并说明；刚又点了登录的，旧码的过期推送不关新弹窗", async () => {
  await settings();
  await agents([codex]);
  const button = row("ChatGPT").getByRole("button", { name: "登录", exact: true });
  await expect.element(button).toBeVisible();
  await button.click();
  await agents([{ ...codex, login: { url: loginUrl, code: "ABCD-1234", expires_at: expires() } }]);
  await expect.element(login("ChatGPT").getByText("ABCD-1234", { exact: true })).toBeVisible();
  await agents([codex]);
  await expect.element(login("ChatGPT")).not.toBeInTheDocument();
  await expect.element(page.getByText("ChatGPT 的登录码已过期，没有登录。需要时请再点一次登录。")).toBeVisible();
  await page.getByRole("button", { name: "确定", exact: true }).click();

  await button.click();
  await agents([{ ...codex, login: { url: loginUrl, code: "OLD-0001", expires_at: expires() } }]);
  await login("ChatGPT").getByRole("button", { name: "关闭" }).click();
  await button.click();
  await agents([codex]); // 旧码过期的推送，比新登录的码先到
  await expect.element(login("ChatGPT").getByText("正在准备登录…")).toBeVisible();
});

test("停在已有对话时登录成功：提示到新对话里选，不改这个对话", async () => {
  await list(conv("cl", "写测试"));
  state().open("cl");
  await history("cl", []);
  await settings();
  await agents([codex]);
  await expect.element(row("ChatGPT")).toBeVisible();
  await row("ChatGPT").getByRole("button", { name: "登录", exact: true }).click();
  await agents([signedCodex]);
  await expect.element(page.getByText("ChatGPT 已登录。开新对话时，在输入框旁的助手按钮里选它。")).toBeVisible();
  await page.getByRole("button", { name: "确定", exact: true }).click();
  state().newChat();
  await expect.element(chip).toHaveTextContent("Claude");
});

test("切账号后，上一个账号的登录请求晚到失败，不关新账号的登录弹窗", async () => {
  let fail: (e: unknown) => void = () => {};
  fake.on.control = ({ msg }) => {
    if (msg.t === "agent_login" && msg.agent === "codex")
      return new Promise((_, reject) => {
        fail = reject;
      });
    fake.sent.push(msg);
    return null;
  };
  await settings();
  await agents([codex, gemini]);
  await expect.element(row("ChatGPT")).toBeVisible();
  await row("ChatGPT").getByRole("button", { name: "登录", exact: true }).click();
  await expect.element(login("ChatGPT")).toBeVisible();
  await state().switchAccount("c2");
  await push("c2ly-usage", { me: "m2", cloud: true });
  await push("c2ly-status", "online");
  await expect.poll(() => got("agents_get").length).toBeGreaterThan(0);
  await agents([gemini]);
  await expect.element(row("Gemini")).toBeVisible();
  await row("Gemini").getByRole("button", { name: "登录", exact: true }).click();
  await expect.element(login("Gemini")).toBeVisible();
  fail("not connected to the server");
  await expect.element(page.getByText("没有连接到服务器")).not.toBeInTheDocument();
  await expect.element(login("Gemini")).toBeVisible();
});
