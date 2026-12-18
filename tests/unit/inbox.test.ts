import "./fake-tauri";
import { expect, test } from "vitest";
import { deriveInboxItems, retainPendingCards } from "../../src/inbox";
import { sendScope, type Waiting } from "../../src/cloud/send";

const sessions = ["current", "split", "task", "older", "newer", "ask", "plan", "held", "returned", "check"].map(
  (id, updated_at) => ({
    id,
    updated_at,
    title: id === "task" ? "(A task handed to you by Claude, from another conversation" : id,
    waiting: id === "plan" ? "plan" : undefined,
  }),
);
const state = {
  account: "a",
  sessions,
  current: "current",
  splitSession: "split",
  awaitingSessions: { ask: true, plan: true } as const,
  unreadSessions: Object.fromEntries(sessions.map(({ id }) => [id, true as const])),
  consents: [{ id: "1", tool: "exec", summary: "pwd", at: 1 }],
};
const held = (account: string): Waiting => ({
  account,
  id: account,
  from: "main",
  msg: { session: "held" },
  typed: "hello",
  held: true,
  at: 1,
});
const outbox = {
  list: [held("a"), held("b"), { ...held("a"), held: false }],
  returnNotes: { [sendScope("a", "returned")]: ["一", "二"], [sendScope("b", null)]: ["三"] },
};
const report = {
  account: "a",
  id: "r",
  folder: "/repo",
  session: "check",
  turnKey: "m:start",
  at: 1,
  ok: false,
  ms: 1,
  steps: [],
  engineNote: "",
};

test("没有会话按目录取最新报告，其他账号和目录互不覆盖", () => {
  const manual = { ...report, session: null, turnKey: null };
  const { blocking } = deriveInboxItems(state, outbox, {
    pass: { ...manual, id: "pass", at: 2, ok: true },
    old: manual,
    other: { ...manual, id: "other", folder: "/other" },
    foreign: { ...manual, id: "foreign", account: "b", folder: "/other", at: 3, ok: true },
  });
  expect(blocking.filter((x) => x.kind === "check").map((x) => x.report.id)).toEqual(["other"]);
});

test("只保留仍在等待的卡片，清空等待时不留下旧账号的内容", () => {
  const ask = { k: "card", id: 1, session: "ask", kind: "question", data: { id: "q" } } as const;
  const cards = { ask, plan: { ...ask, session: "plan", kind: "plan" as const } };
  expect(retainPendingCards(cards, { ask: true }, null, null)).toEqual({ ask });
  expect(retainPendingCards(cards, state.awaitingSessions, "ask", "plan")).toEqual({});
  expect(retainPendingCards(cards, {}, null, null)).toEqual({});
});

test("已归档的等待和未读对话都不出现", () => {
  const archived = sessions.map((c) => ({ ...c, archived: true }));
  expect(deriveInboxItems({ ...state, sessions: archived, consents: [] }, { list: [], returnNotes: {} }, {})).toEqual({
    blocking: [],
    unread: [],
  });
});

test("只有缓存里的等待类型不算阻塞", () => {
  expect(
    deriveInboxItems({ ...state, awaitingSessions: {}, consents: [] }, { list: [], returnNotes: {} }, {}).blocking,
  ).toEqual([]);
});

test("权限优先，等待和未读各自最近在前；分屏、当前、交来的任务和所有阻塞项不再列为未读", () => {
  const { blocking, unread } = deriveInboxItems(state, outbox, {
    repo: report,
    other: { ...report, account: "b", id: "b" },
  });
  expect(blocking.map((x) => [x.kind, x.session])).toEqual([
    ["consent", null],
    ["waiting", "plan"],
    ["waiting", "ask"],
    ["held", "held"],
    ["returned", "returned"],
    ["check", "check"],
  ]);
  expect(unread.map((x) => x.id)).toEqual(["newer", "older"]);
});

test("忽略只针对这一份失败报告，新报告重新出现，找不到对话不跳转", () => {
  const checks = (r: typeof report) =>
    deriveInboxItems(state, outbox, { repo: r }, new Set(["r"])).blocking.filter((x) => x.kind === "check");
  expect(checks(report)).toEqual([]);
  expect(checks({ ...report, id: "next", ok: true })).toEqual([]);
  expect(checks({ ...report, id: "next", session: "gone" })).toMatchObject([{ session: null }]);
});
