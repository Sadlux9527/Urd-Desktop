// 出错后的「继续」：只给临时性的报错。原文取自 https://code.claude.com/docs/en/errors
import { chat, conv, got, history, list, show } from "./mount";
import { seal, text, user } from "../unit/events";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";

const live = (kind: string, text = "") => chat({ t: "event", session: "a", kind, text });
const go = page.getByRole("button", { name: "继续", exact: true });
const fail = async (why: string) => {
  await live("status", "running");
  await live("user", "改一下");
  await live("error", why);
  await live("status", "idle");
};

beforeEach(async () => {
  await list(conv("a", "甲"));
  useC2.getState().open("a");
  await history("a", seal([user("你好"), text("好")]));
  await show(<Chat />);
});

test.each([
  [
    "API Error: 500 Internal server error. This is a server-side issue, usually temporary — try again in a moment. If it persists, check https://status.claude.com.",
    "Claude 的服务器出错了",
  ],
  ["API Error: 502 Bad Gateway", "Claude 的服务器出错了"],
  [
    "API Error: Repeated 529 Overloaded errors. The API is at capacity — this is usually temporary. Try again in a moment. If it persists, check https://status.claude.com.",
    "Claude 现在太忙",
  ],
  ["API Error: Server is temporarily limiting requests (not your usage limit)", "Claude 现在太忙"],
  ["Request timed out", "等 Claude 回话超时"],
  [
    "API Error: No response from API (waited 3m, then 10m on the retry). If a proxy or gateway on your network holds responses until they complete, raise API_TIMEOUT_MS or CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS to wait longer.",
    "等 Claude 回话超时",
  ],
  ["API Error: Connection lost mid-response. The response above may be incomplete.", "回答到一半断了"],
])("%s：能继续", async (why, shown) => {
  await fail(why);
  await expect.element(page.getByText(new RegExp(shown))).toBeVisible();
  await userEvent.click(go);
  await expect.poll(() => got("chat_send").map((m) => [m.session, m.text])).toEqual([["a", "继续"]]);
  await expect.element(go).not.toBeInTheDocument();
});

test.each([
  "You've hit your weekly limit · resets Dec 9 at 5pm (UTC)",
  "API Error: 400 due to tool use concurrency issues",
  "API Error: 401 Invalid authentication credentials",
  "the message is too long",
  "stopped by the user",
])("%s：点了也没用，不给按钮", async (why) => {
  await fail(why);
  await expect.poll(() => document.querySelectorAll(".note.err").length).toBe(1);
  await expect.element(go).not.toBeInTheDocument();
});

test("还在运行时不显示；后面又发了消息就收起来；翻历史记录时没有", async () => {
  await live("status", "running");
  await live("user", "改一下");
  await live("error", "Request timed out");
  await expect.element(page.getByText(/超时/)).toBeVisible();
  await expect.element(go).not.toBeInTheDocument();
  await live("status", "idle");
  await expect.element(go).toBeVisible();
  await live("user", "换个做法");
  await expect.element(go).not.toBeInTheDocument();

  await history("a", seal([user("改一下"), { id: 9, at: 9, kind: "error", text: "Request timed out" } as never]));
  await expect.element(page.getByText(/超时/)).toBeVisible();
  await expect.element(go).not.toBeInTheDocument();
});
