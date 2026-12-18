// 第三阶段：/handoff 接到别的助手。C2 不能在对话中途换助手，就让原对话写交接摘要，
// 带着它开新对话，新对话的助手默认和原对话一样，用户可以在输入框旁换。
import { chat, conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fetchAgents, resetAgents, type AgentInfo } from "../../src/cloud/agents";
import { HANDOFF_PROMPT } from "../../src/cloud/handoff";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { Header } from "../../src/components/Header";
import { flushDrafts, useDrafts } from "../../src/drafts";
import { useC2 } from "../../src/store";
import { mark, seal, stats, text, user } from "../unit/events";

const state = useC2.getState;
const codex: AgentInfo = { id: "codex", signed_in: true };
const gemini: AgentInfo = { id: "gemini", signed_in: true };
const agents = (items: AgentInfo[], on = true) => chat({ t: "agents", state: { on, agents: items } });
const event = (session: string, kind: string, text = "") => chat({ t: "event", session, kind, text });
const chip = page.getByTitle(/^新对话用 .*点一下换助手。$/);
const place = page.getByRole("button", { name: /^(本机|云端)$/ });
const box = page.getByRole("combobox");
/** 输入框上方那句说明 */
const tip = () => document.querySelector("[data-cloud=draft-tip]")?.textContent ?? "";

/** 和 App 一样：没打开对话时是首页的输入框 */
function Main() {
  const cur = useC2((s) => s.current);
  return (
    <>
      <Header sideHidden={false} onToggleSide={() => {}} />
      {cur && <Chat />}
      <Composer key={cur ? "chat" : "home"} home={!cur} />
    </>
  );
}

const open = async (id: string) => {
  state().open(id);
  await history(id, seal([user("先看看"), text("看完了"), mark("m1"), stats()]));
  await expect.element(page.getByText("看完了")).toBeVisible();
};
/** 原对话把摘要写完 */
const summarize = async (id: string, summary = "目标：修好登录页") => {
  await expect.poll(() => got("chat_send").find((m) => m.text === HANDOFF_PROMPT)).toBeTruthy();
  await event(id, "user", HANDOFF_PROMPT);
  await event(id, "text", summary);
  await event(id, "status", "idle");
  await expect.element(box).toHaveValue(expect.stringContaining(summary));
};
const sendDraft = async () => {
  fake.sent.length = 0;
  await box.click();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_send")).toHaveLength(1);
  return got("chat_send")[0];
};

beforeEach(async () => {
  state().newChat();
  await push("c2ly-usage", { me: "m1", cloud: true });
  await push("c2ly-status", "online");
  await list(
    conv("cx", "修登录页", { agent: "codex", updated_at: 300 }),
    conv("cl", "写测试", { updated_at: 200 }),
    conv("lc", "本机项目", { on_computer: true, folder: "/Users/me/proj", updated_at: 100 }),
  );
  fetchAgents();
  fake.sent.length = 0;
});

afterEach(() => {
  resetAgents();
  state().newChat();
  useC2.setState({ handoff: null, error: "" });
  useDrafts.setState({ buckets: {} });
  flushDrafts();
});

test("ChatGPT 对话做 /handoff：新对话默认还是 ChatGPT；换回 Claude 后发出去不带 agent", async () => {
  await agents([codex, gemini]);
  await show(<Main />);
  await open("cx");
  await box.fill("/handoff");
  await userEvent.keyboard("{Enter}");
  await summarize("cx");

  await expect.element(chip).toHaveTextContent("ChatGPT");
  await expect.element(place).toHaveTextContent("云端");
  await expect.poll(tip).toContain("要换个助手接着做，在输入框旁选。");
  expect(tip()).not.toContain("这台电脑上的项目文件夹");

  await chip.click();
  await page.getByRole("menuitemradio", { name: /^Claude/ }).click();
  await expect.element(chip).toHaveTextContent("Claude");
  const msg = await sendDraft();
  expect(msg.text).toContain("目标：修好登录页");
  expect(msg.agent).toBeUndefined();
  expect(msg.session).toBeNull();
});

test("ChatGPT 已经退出登录：/handoff 的新对话用 Claude", async () => {
  await agents([{ ...codex, signed_in: false }, gemini]);
  await show(<Main />);
  await open("cx");
  await box.fill("/handoff");
  await userEvent.keyboard("{Enter}");
  await summarize("cx");

  await expect.element(chip).toHaveTextContent("Claude");
  const msg = await sendDraft();
  expect(msg.agent).toBeUndefined();
});

test("本机的 Claude 对话从菜单「换个助手接着做」：写完摘要直接让选助手，选 Gemini 后还在本机同一个文件夹开", async () => {
  await agents([codex, gemini]);
  await show(<Main />);
  await open("lc");
  await page.getByRole("button", { name: "对话操作" }).click();
  await page.getByRole("menuitem", { name: /^换个助手接着做/ }).click();
  await summarize("lc");

  // 默认和原对话一样：Claude、在这台电脑上；助手菜单已经打开
  await expect.element(page.getByRole("menuitemradio", { name: /^Gemini/ })).toBeVisible();
  await expect.element(chip).toHaveTextContent("Claude");
  await expect.element(place).toHaveTextContent("本机");
  // 官方 0.1.56 起其他助手也能在本机对话里用：不再提示「只在云端」，选了也不换运行位置
  await expect.poll(tip).toContain("要换个助手接着做，在输入框旁选。");
  expect(tip()).not.toContain("云端");
  await page.getByRole("menuitemradio", { name: /^Gemini/ }).click();
  await expect.element(chip).toHaveTextContent("Gemini");
  await expect.element(place).toHaveTextContent("本机");

  const msg = await sendDraft();
  expect(msg).toMatchObject({ agent: "gemini", place: "computer", folder: "/Users/me/proj", session: null });
  expect(msg.text).toContain("目标：修好登录页");
});

test("「换个助手接着做」写摘要时切到别的对话：回来点「带摘要开新对话」，助手菜单照样打开", async () => {
  await agents([codex, gemini]);
  await show(<Main />);
  await open("cl");
  await page.getByRole("button", { name: "对话操作" }).click();
  await page.getByRole("menuitem", { name: /^换个助手接着做/ }).click();
  await expect.poll(() => got("chat_send").find((m) => m.text === HANDOFF_PROMPT)).toBeTruthy();
  await open("cx");
  await event("cl", "user", HANDOFF_PROMPT);
  await event("cl", "text", "目标：补测试");
  await event("cl", "status", "idle");
  expect(state().current).toBe("cx");

  await open("cl");
  await page.getByRole("button", { name: "带摘要开新对话" }).click();
  await expect.element(box).toHaveValue(expect.stringContaining("目标：补测试"));
  await expect.element(page.getByRole("menuitemradio", { name: /^ChatGPT/ })).toBeVisible();
  await expect.element(chip).toHaveTextContent("Claude");
});

test("服务器没开放其他助手：菜单里没有「换个助手接着做」，/handoff 的提示不提换助手", async () => {
  await agents([], false);
  await show(<Main />);
  await open("cl");
  await page.getByRole("button", { name: "对话操作" }).click();
  await expect.element(page.getByRole("menuitem", { name: /^导出 Markdown/ })).toBeVisible();
  expect(page.getByRole("menuitem", { name: /换个助手/ }).elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");

  await box.fill("/handoff");
  await userEvent.keyboard("{Enter}");
  await summarize("cl");
  await expect.poll(tip).toBe("交接摘要已放进输入框。看一遍，需要的话改一改，再发送。");
  expect(tip()).not.toContain("助手");
  await expect.element(chip).not.toBeInTheDocument();
});
