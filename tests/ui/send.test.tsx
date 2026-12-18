// 发出去的消息：服务器没回话、没连上、不收的时候，人看到什么、服务器收到什么。按一次就该够。
import { chat, conv, fake, got, history, list, push, show } from "./mount";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { invoke } from "@tauri-apps/api/core";
import { Chat } from "../../src/components/Chat";
import { mark, seal, stats, text, user } from "../unit/events";
import { Composer } from "../../src/components/Composer";
import { restoreUnacked, type Unacked } from "../../src/cloud/send";
import { useC2 } from "../../src/store";
import { HANDOFF_PROMPT } from "../../src/cloud/handoff";
import type { ChatEvent } from "../../src/timeline";

vi.hoisted(() => vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] }));
afterAll(() => {
  vi.useRealTimers();
});

const box = page.getByRole("combobox");
const waiting = () => [...document.querySelectorAll(".outbox-row")].map((x) => x.textContent!);
const notes = () => useC2.getState().items.flatMap((x) => (x.k === "note" ? [x.text] : []));
const event = (session: string, kind: string, text = "") => chat({ t: "event", session, kind, text });
const texts = () => got("chat_send").map((m) => [m.session, m.text]);
const type = async (text: string) => {
  await userEvent.fill(box, text);
  await userEvent.keyboard("{Enter}");
};
/** 服务器收下并开始处理，免得留到下一个测试 */
const arrive = async () => {
  for (const m of got("chat_send")) {
    await event("", "accepted", m.id);
    await event(m.session || "new1", m.session ? "user" : "created", m.text);
  }
  for (const session of new Set(
    got("chat_send")
      .map((m) => m.session)
      .filter(Boolean),
  ))
    await event(session, "status", "idle");
};

beforeEach(async () => {
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("a"), conv("b"));
  await history("a", []);
});
afterEach(async () => {
  for (const k of Object.keys(fake.on)) delete fake.on[k];
  await push("c2ly-status", "online");
  await arrive();
  useC2.setState({ error: "", convMove: null });
});
const inChat = async (session = "a") => {
  useC2.getState().open(session);
  await history(session, [[1, "user", "旧的一句"]] as unknown as ChatEvent[]);
  await show(<Composer />);
};

test("分屏、@另一个对话、交接摘要发的纯文字：带主区选的模型和强度，不带图，不开计划", async () => {
  await list(conv("a"), conv("b"), conv("c"));
  useC2.getState().open("a");
  await history("a", seal([user("先说一句"), text("好的")]));
  useC2.getState().openSplit("b");
  await history("b", []);
  useC2.setState({ model: "claude-opus", effort: "high", planBy: { a: true, b: true, c: true } });
  try {
    expect(await useC2.getState().sendSplit("  分屏这句 ")).toBe(true);
    await useC2.getState().sendToSession("c", " 跨对话这句 ");
    await useC2.getState().startHandoff("a");
    const base = {
      t: "chat_send",
      model: "claude-opus",
      effort: "high",
      images: [],
      plan: false,
      place: null,
      ask: false,
      id: expect.any(String),
    };
    expect(got("chat_send")).toEqual([
      { ...base, session: "b", text: "分屏这句" },
      { ...base, session: "c", text: "跨对话这句" },
      { ...base, session: "a", text: HANDOFF_PROMPT, folder: null },
    ]);
  } finally {
    useC2.setState({ model: "", effort: "", planBy: {} });
    useC2.getState().closeSplit();
  }
});

test("服务器一直没回话：看得到这条还在送，开始处理后收起来", async () => {
  await inChat();
  await type("在吗");
  await expect.element(box).toHaveValue("");
  await expect.poll(waiting, { timeout: 4000 }).toEqual([expect.stringMatching(/在吗.*服务器还没回话/)]);
  await event("", "accepted", got("chat_send")[0].id);
  await expect.poll(waiting).toEqual([expect.stringMatching(/在吗.*服务器已收到/)]);
  await event("a", "user", "在吗");
  await expect.poll(waiting).toEqual([]);
});

test("新对话也一样，建好就收起来", async () => {
  await show(<Composer home />);
  await type("帮我看看");
  await expect.poll(waiting, { timeout: 4000 }).toEqual([expect.stringContaining("帮我看看")]);
  await event("", "accepted", got("chat_send")[0].id);
  await event("new1", "created", "看看");
  await expect.poll(() => useC2.getState().current).toBe("new1");
  expect(waiting()).toEqual([]);
});

// 别的对话用 ask_agent 交出的任务也是新对话。created 的 text 是服务器拿第一条消息起的标题，截到 60 个字
const HANDED =
  "(A task handed to you by Claude, from another conversation of this user. Do it on the user's computer, in the same folder.)\n\n审一下侧栏";
const HANDED_TITLE = HANDED.slice(0, 60);

test("新对话还在等的时候别的对话交出任务：不认领这条，主区也不跳过去", async () => {
  await show(<Composer home />);
  await type("帮我看看");
  await expect.poll(waiting, { timeout: 4000 }).toEqual([expect.stringContaining("帮我看看")]);
  await event("", "accepted", got("chat_send")[0].id);
  await event("sub1", "created", HANDED_TITLE);
  await event("sub1", "status", "running");
  expect(useC2.getState().current).toBe(null);
  expect(waiting()).toEqual([expect.stringContaining("帮我看看")]);
  await event("new1", "created", "帮我看看");
  await expect.poll(() => useC2.getState().current).toBe("new1");
  expect(waiting()).toEqual([]);
});

test("停在首页时别的对话交出任务：主区不跳过去", async () => {
  await show(<Composer home />);
  const lists = got("chat_list").length;
  await event("sub2", "created", HANDED_TITLE);
  await event("sub2", "status", "running");
  expect(useC2.getState().current).toBe(null);
  await expect.poll(() => got("chat_list").length).toBeGreaterThan(lists); // 列表里要有这条子任务
});

test("自己发的话正好是那句开头：标题截短了也照样认领、照样打开", async () => {
  await show(<Composer home />);
  await type(HANDED);
  await expect.poll(waiting, { timeout: 4000 }).toHaveLength(1);
  await event("", "accepted", got("chat_send")[0].id);
  await event("mine", "created", HANDED_TITLE);
  await expect.poll(() => useC2.getState().current).toBe("mine");
  expect(waiting()).toEqual([]);
});

test("在交来的任务里「从这里重来」：新分支还是原来的标题，也照样认领、照样打开", async () => {
  await list(conv("a", HANDED_TITLE));
  await inChat();
  useC2.getState().startRewind("a", "previous", "旧的一句", 1000);
  await expect.element(box).toHaveValue("旧的一句");
  await type("改成这样");
  await vi.waitFor(() => expect(got("chat_rewind").map((m) => m.text)).toEqual(["改成这样"]));
  await event("a2", "created", HANDED_TITLE);
  await expect.poll(() => useC2.getState().current).toBe("a2");
});

test("正在重连时按一次 Enter 就够：连上后自动发出，只发一次", async () => {
  await inChat();
  let online = false;
  fake.on.core_send_tracked = ({ entry, hold }) => {
    if (online) {
      fake.sent.push(entry.msg);
      return true;
    }
    if (!hold) throw "尚未连接";
    return false;
  };
  await push("c2ly-status", "offline|session ended; reconnecting");
  await type("断线时写的");
  await expect.element(box).toHaveValue("");
  await expect.poll(waiting).toEqual([expect.stringMatching(/断线时写的.*连上后自动发出/)]);
  expect(texts()).toEqual([]);
  online = true;
  await push("c2ly-status", "online");
  await expect.poll(texts).toEqual([["a", "断线时写的"]]);
});

test("等连接的消息可以取回来改", async () => {
  await inChat();
  fake.on.core_send_tracked = ({ hold }) => {
    if (!hold) throw "尚未连接";
    return false;
  };
  await push("c2ly-status", "connecting");
  await type("先别发");
  await page.getByRole("button", { name: "取回" }).click();
  await expect.element(box).toHaveValue("先别发");
  expect(waiting()).toEqual([]);
  await push("c2ly-status", "online");
  expect(texts()).toEqual([]);
});

const openRecoveryChat = async (session: string) => {
  useC2.getState().open(session);
  await history(session, []);
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
};
const expireSends = () => vi.advanceTimersByTimeAsync(4 * 60_000);
const sendOfflinePair = async () => {
  fake.on.core_send_tracked = () => false;
  await push("c2ly-status", "connecting");
  for (const line of ["断线第一条", "断线第二条"]) {
    await type(line);
    await expect.element(box).toHaveValue("");
  }
  await expect.poll(waiting).toHaveLength(2);
};

for (const draft of ["", "正在输入的新草稿"]) {
  test(`同时过期的两条都能找回，${draft ? "不覆盖已有草稿" : "第一条回到空输入框"}`, async () => {
    const session = draft ? "expiry-busy" : "expiry-empty";
    await openRecoveryChat(session);
    await sendOfflinePair();
    if (draft) await userEvent.fill(box, draft);
    await expireSends();
    await expect.element(box).toHaveValue(draft || "断线第一条");
    await expect.element(page.getByText(/请再发一次：\s*断线第二条/)).toBeVisible();
    if (draft) await expect.element(page.getByText(/请再发一次：\s*断线第一条/)).toBeVisible();
    await history(session, []);
    await expect.element(page.getByText(/请再发一次：\s*断线第二条/)).toBeVisible();
    await userEvent.fill(box, "");
  });
}

test("在另一个账号时过期：不串到那边，切回来后两条都还在", async () => {
  const session = "expiry-account";
  await openRecoveryChat(session);
  await sendOfflinePair();
  try {
    await useC2.getState().switchAccount("c2");
    await expect.poll(() => useC2.getState().prefs.active).toBe("c2");
    await list(conv(session));
    useC2.getState().open(session);
    await history(session, []);
    await expireSends();
    await expect.element(box).toHaveValue("");
    await expect.element(page.getByText(/断线第一条|断线第二条/)).not.toBeInTheDocument();
  } finally {
    await useC2.getState().switchAccount("c1");
    await expect.poll(() => useC2.getState().prefs.active).toBe("c1");
  }
  await list(conv(session));
  useC2.getState().open(session);
  await history(session, []);
  await expect.element(box).toHaveValue("断线第一条");
  await expect.element(page.getByText(/请再发一次：\s*断线第二条/)).toBeVisible();
  await userEvent.fill(box, "");
});

test("对话里下一条成功发出后，重载历史不再显示退回提示", async () => {
  const session = "expiry-sent";
  await openRecoveryChat(session);
  await sendOfflinePair();
  await expireSends();
  const note = page.getByText(/请再发一次：\s*断线第二条/);
  await expect.element(note).toBeVisible();
  await useC2.getState().send("断线第一条", []);
  await expect.element(note).toBeVisible();
  delete fake.on.core_send_tracked;
  await push("c2ly-status", "online");
  await expect.poll(texts).toEqual([[session, "断线第一条"]]);
  await history(session, []);
  await expect.element(note).not.toBeInTheDocument();
  await userEvent.fill(box, "");
});

test("首页下一条成功发出后，收起发件箱里的退回提示", async () => {
  await show(<Composer home />);
  await sendOfflinePair();
  await expireSends();
  const note = page.getByText(/请再发一次：\s*断线第二条/);
  await expect.element(note).toBeVisible();
  delete fake.on.core_send_tracked;
  await push("c2ly-status", "online");
  await userEvent.keyboard("{Enter}");
  await expect.poll(texts).toEqual([[null, "断线第一条"]]);
  await expect.element(note).not.toBeInTheDocument();
});

for (const secondsBehind of [0, 2]) {
  test(`历史核销漏确认的发送（服务器时钟差 ${secondsBehind} 秒），重连不再发`, async () => {
    const session = `history-clock-${secondsBehind}`;
    const { send } = useC2.getState();
    await inChat(session);
    const at = Math.floor(Date.now() / 1000);
    await history(session, [{ id: 20, kind: "user", at: at - 3, text: "旧消息" }]);
    await send("继续", []);
    const first = got("chat_send")[0];
    await history(session, [{ id: 21, kind: "user", at: at - secondsBehind, text: first.text }]);
    await push("c2ly-status", "offline|session ended; reconnecting");
    await push("c2ly-status", "online");
    expect(got("chat_send").map((m) => m.id)).toEqual([first.id]);
  });
}

test("同文旧历史不核销新消息，重连用原来的确认 ID", async () => {
  const session = "history-old";
  await inChat(session);
  const at = Math.floor(Date.now() / 1000);
  const old = { id: 20, kind: "user", at: at + 2, text: "继续" };
  await history(session, [old]);
  vi.setSystemTime((at + 1) * 1000);
  await useC2.getState().send("继续", []);
  const first = got("chat_send")[0];
  await history(session, [old]);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await expect.poll(() => got("chat_send").map((m) => m.id)).toEqual([first.id, first.id]);
});

test("还没拉到历史就发的消息：之后才到的旧历史不核销它", async () => {
  const session = "history-unknown";
  useC2.getState().open(session);
  await useC2.getState().send("继续", []);
  const first = got("chat_send")[0];
  await history(session, [{ id: 5, kind: "user", at: 1, text: "继续" }]);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await expect.poll(() => got("chat_send").map((m) => m.id)).toEqual([first.id, first.id]);
});

test("两条同文里只有后发的被服务器接受：历史新增一条算它的，先发的重连再发", async () => {
  const session = "history-accepted-first";
  await inChat(session);
  const old = { id: 20, kind: "user", at: 1, text: "旧消息" };
  await history(session, [old]);
  await useC2.getState().send("继续", []);
  await useC2.getState().send("继续", []);
  const [first, second] = got("chat_send");
  await event("", "accepted", second.id);
  await history(session, [old, { id: 21, kind: "user", at: 2, text: "继续" }]);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await expect.poll(() => got("chat_send").map((m) => m.id)).toEqual([first.id, second.id, first.id]);
});

test("历史只补回已实时核销的同文旧句时重发新句，补到第二句后不再重发", async () => {
  const session = "history-after-live";
  const { send } = useC2.getState();
  await inChat(session);
  const at = Math.floor(Date.now() / 1000);
  vi.setSystemTime(at * 1000);
  await history(session, [{ id: 20, kind: "user", at: at - 1, text: "旧消息" }]);
  await send("继续", []);
  await event(session, "user", "继续");
  await send("继续", []);
  const [first, second] = got("chat_send");
  const records = [{ id: 21, kind: "user", at: at + 1, text: "继续" }];
  await history(session, records);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  const ids = [first.id, second.id, second.id];
  await expect.poll(() => got("chat_send").map((m) => m.id)).toEqual(ids);

  await history(session, [...records, { id: 22, kind: "user", at, text: "继续" }]);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  expect(got("chat_send").map((m) => m.id)).toEqual(ids);
});

test("一条新历史不能替两条同文消息核销，重放历史也不行", async () => {
  const session = "history-replayed";
  await inChat(session);
  const at = Math.floor(Date.now() / 1000);
  vi.setSystemTime(at * 1000);
  const initial = { id: 20, kind: "user", at: at - 1, text: "旧消息" };
  await history(session, [initial]);
  await useC2.getState().send("继续", []);
  vi.setSystemTime((at + 2) * 1000);
  await useC2.getState().send("继续", []);
  const [first, second] = got("chat_send");
  const records = [initial, { id: 21, kind: "user", at: at + 1, text: "继续" }];
  await history(session, records);
  await history(session, records);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await expect.poll(() => got("chat_send").map((m) => m.id)).toEqual([first.id, second.id, second.id]);
});

test("两条同文都在等：第一条历史核销先发项，重放不再核销，补到第二条才核销余项", async () => {
  const session = "history-ambiguous";
  await inChat(session);
  const at = Math.floor(Date.now() / 1000);
  vi.setSystemTime(at * 1000);
  await history(session, []);
  const forgotten: string[] = [];
  const nativeOutbox = new Map<string, Unacked>();
  fake.on.core_send_tracked = ({ entry }) => {
    fake.sent.push(entry.msg);
    nativeOutbox.set(entry.msg.id, { ...entry, sent: true });
    return true;
  };
  fake.on.core_forget_send = ({ id }) => {
    forgotten.push(id);
    nativeOutbox.delete(id);
  };
  fake.on.core_update_send_skips = ({ skips }) => {
    for (const [id, skip] of Object.entries(skips as Record<string, number>)) {
      const entry = nativeOutbox.get(id);
      if (entry) entry.skip = skip;
    }
  };
  fake.on.core_snapshot = () => ({ outbox: [...nativeOutbox.values()] });
  await useC2.getState().send("继续", []);
  await useC2.getState().send("继续", []);
  const [first, second] = got("chat_send");
  const record = { id: 1, kind: "user", at: at + 1, text: "继续" };
  await history(session, [record]);
  expect(forgotten).toEqual([first.id]);
  await history(session, [record]);
  expect(forgotten).toEqual([first.id]);
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await expect.poll(() => got("chat_send").map((m) => m.id)).toEqual([first.id, second.id, second.id]);
  const snap = await invoke<{ outbox: Unacked[] }>("core_snapshot");
  restoreUnacked(snap.outbox);
  await history(session, [record, { ...record, id: 2, at }]);
  expect(forgotten).toEqual([first.id, second.id]);
});

test("回答中两条同文都被接受，实时用户消息逐条收起发件箱", async () => {
  const session = "live-pair";
  await inChat(session);
  await list(conv(session, session, { running: true }));
  await useC2.getState().send("继续", []);
  await useC2.getState().send("继续", []);
  for (const m of got("chat_send")) await event("", "accepted", m.id);
  const accepted = page.getByText("服务器已收到，等 Claude 开始处理");
  await expect.element(accepted.nth(1)).toBeVisible();
  await event(session, "user", "继续");
  await expect.element(accepted.nth(1)).not.toBeInTheDocument();
  await expect.element(accepted.first()).toBeVisible();
  await event(session, "user", "继续");
  await expect.element(accepted.first()).not.toBeInTheDocument();
});

test("重连时确认已到但历史未到：只重发未确认的消息", async () => {
  await inChat();
  const { send } = useC2.getState();
  await send("服务器已确认", []);
  const first = got("chat_send")[0];
  await event("", "accepted", first.id);
  await send("还在等确认", []);
  const second = got("chat_send")[1];
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  await expect.poll(() => got("chat_send").map((m) => m.id)).toEqual([first.id, second.id, second.id]);
});

test("别处的实时用户消息不核销已确认项；一轮闲下来后正常收起", async () => {
  await inChat();
  await useC2.getState().send("等这一轮", []);
  await event("", "accepted", got("chat_send")[0].id);
  await expect.element(page.getByText("服务器已收到，等 Claude 开始处理")).toBeVisible();
  await event("a", "user", "别的设备写的");
  await expect.element(page.getByText("服务器已收到，等 Claude 开始处理")).toBeVisible();
  await event("a", "status", "idle");
  await expect.element(page.getByText("服务器已收到，等 Claude 开始处理")).not.toBeInTheDocument();
});

const holdTrackedReply = () => {
  let resolve!: (queued: boolean) => void;
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test("重发 IPC 未返回时不能取回，服务器只收到一次", async () => {
  await inChat();
  const reply = holdTrackedReply();
  let linked = false;
  let stale: HTMLButtonElement;
  const enqueue = (msg: { t: string }) => {
    fake.sent.push(msg);
    stale.click();
    return reply.promise;
  };
  fake.on.core_send_tracked = ({ entry }) => {
    if (!linked) return false;
    return enqueue(entry.msg);
  };
  fake.on.control = ({ msg }) => {
    if (msg.t === "chat_send") return enqueue(msg);
    fake.sent.push(msg);
  };
  await push("c2ly-status", "connecting");
  await type("即将送出");
  const take = page.getByRole("button", { name: "取回" });
  await expect.element(take).toBeVisible();
  stale = take.element() as HTMLButtonElement;
  try {
    linked = true;
    await push("c2ly-status", "online");
    await expect.poll(texts).toEqual([["a", "即将送出"]]);
    await expect.element(take).not.toBeInTheDocument();
    await expect.element(box).toHaveValue("");
  } finally {
    reply.resolve(true);
    await reply.promise;
  }
  expect(texts()).toEqual([["a", "即将送出"]]);
});

test("重发明确没有入队才恢复取回按钮", async () => {
  await inChat();
  const reply = holdTrackedReply();
  let attempting = false;
  fake.on.core_send_tracked = () => (attempting ? reply.promise : false);
  fake.on.control = ({ msg }) => {
    if (msg.t === "chat_send") return reply.promise;
    fake.sent.push(msg);
  };
  await push("c2ly-status", "connecting");
  await type("还没入队");
  const take = page.getByRole("button", { name: "取回" });
  await expect.element(take).toBeVisible();
  try {
    attempting = true;
    await push("c2ly-status", "online");
    await expect.element(take).not.toBeInTheDocument();
  } finally {
    reply.resolve(false);
    await reply.promise;
  }
  await take.click();
  await expect.element(box).toHaveValue("还没入队");
  expect(texts()).toEqual([]);
  await userEvent.fill(box, "");
});

test("暂存消息刷新后还能取回，曾经入队的不能取回", async () => {
  await inChat();
  await type("刷新前已发");
  await expect.poll(texts).toEqual([["a", "刷新前已发"]]);
  await push("c2ly-status", "connecting");
  await type("刷新前没发");
  await expect.element(page.getByRole("button", { name: "取回" })).toBeVisible();
  // 窗口刷新：页面里的发件箱没了，照启动时那样从核心的快照恢复
  const snap = await invoke<{ outbox: Unacked[] }>("core_snapshot");
  restoreUnacked(snap.outbox);
  await expect.poll(waiting).toEqual([expect.stringContaining("刷新前已发"), expect.stringContaining("刷新前没发")]);
  await page.getByRole("button", { name: "取回" }).click();
  await expect.element(box).toHaveValue("刷新前没发");
  await expect.poll(waiting).toEqual([expect.stringContaining("刷新前已发")]);
  expect(texts()).toEqual([["a", "刷新前已发"]]);
  await userEvent.fill(box, "");
});

test("假 Tauri 跟真实发送命令一样区分已入队、暂存和未连接", async () => {
  const entry = { msg: { t: "chat_send", session: "a", id: "fake-contract", text: "已入队" } };
  await expect(invoke("core_send_tracked", { entry, hold: false })).resolves.toBe(true);
  expect(texts()).toEqual([["a", "已入队"]]);
  await push("c2ly-status", "connecting");
  await expect(invoke("core_send_tracked", { entry, hold: true })).resolves.toBe(false);
  await expect(invoke("core_send_tracked", { entry, hold: false })).rejects.toBe("尚未连接");
  expect(texts()).toEqual([["a", "已入队"]]);
});

test("已经断开、没在重连：不替人排队，照旧说没发出", async () => {
  await inChat();
  fake.on.core_send_tracked = ({ hold }) => {
    if (hold) return false;
    throw "尚未连接";
  };
  await push("c2ly-status", "stopped");
  await type("没人接");
  await expect.poll(notes).toContainEqual("没有发出：尚未连接");
  await expect.element(box).toHaveValue("没人接");
  await userEvent.fill(box, "");
});

test("服务器不收这条：字和图放回输入框，不用重打", async () => {
  await inChat();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const dt = new DataTransfer();
  dt.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], "a.png", { type: "image/png" }));
  box.element().dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  await vi.waitFor(() => expect(document.querySelectorAll(".composer img").length).toBe(1));
  await type("第二件事");
  await vi.waitFor(() => expect(texts()).toEqual([["a", "第二件事"]]));
  await expect.element(box).toHaveValue("");
  await event("", "accepted", got("chat_send")[0].id);
  await event("a", "error", "1 conversations are already working (your limit); wait for one or stop it first");
  await expect.element(box).toHaveValue("第二件事");
  expect(document.querySelectorAll(".composer img").length).toBe(1);
  expect(waiting()).toEqual([]);
  expect(notes().join()).toContain("已有 1 个对话在运行");
  await userEvent.fill(box, "");
  (document.querySelector(".composer img")!.parentElement!.querySelector("button") as HTMLButtonElement).click();
});

test("服务器不收新对话：字放回首页的输入框；别处的报错不动它", async () => {
  await show(<Composer home />);
  await type("开个新的");
  await vi.waitFor(() => expect(texts()).toEqual([[null, "开个新的"]]));
  await event("", "accepted", got("chat_send")[0].id);
  await event("", "error", "the sign-in failed; start again");
  await expect.element(box).toHaveValue("");
  await event("", "error", "the server is busy (memory); try again in a moment");
  await expect.element(box).toHaveValue("开个新的");
  await userEvent.fill(box, "");
});

test("「从这里重来」发出时断了线：字放回来，还停在重来", async () => {
  await inChat();
  useC2.getState().startRewind("a", null, "旧的一句", 1000);
  await expect.element(box).toHaveValue("旧的一句");
  await type("改成这样");
  await vi.waitFor(() => expect(got("chat_rewind").map((m) => m.text)).toEqual(["改成这样"]));
  await expect.element(box).toHaveValue("");
  await push("c2ly-status", "offline|session ended; reconnecting");
  await expect.element(box).toHaveValue("改成这样");
  expect(useC2.getState().rewind?.session).toBe("a");
  expect(notes().join()).toContain("不确定");
  useC2.getState().cancelRewind();
  await userEvent.fill(box, "");
});

test("「从这里重来」发出去以后，之前没发的字放回输入框；换个对话再重来，各放各的", async () => {
  await inChat();
  await userEvent.fill(box, "甲的草稿");
  useC2.getState().startRewind("a", null, "旧的一句", 1000);
  await expect.element(box).toHaveValue("旧的一句");
  await type("改成这样");
  await vi.waitFor(() => expect(got("chat_rewind").map((m) => m.text)).toEqual(["改成这样"]));
  await expect.element(box).toHaveValue("甲的草稿");
  await event("a2", "created", "改成这样");
  await expect.element(box).toHaveValue("");

  useC2.getState().open("a");
  await expect.element(box).toHaveValue("甲的草稿");
  useC2.getState().startRewind("a", null, "旧的一句", 1000);
  await expect.element(box).toHaveValue("旧的一句");
  useC2.getState().open("b");
  await expect.element(box).toHaveValue("");
  await userEvent.fill(box, "乙的草稿");
  useC2.getState().startRewind("b", null, "乙的旧话", 1000);
  await expect.element(box).toHaveValue("乙的旧话");
  await type("乙改了");
  await vi.waitFor(() => expect(got("chat_rewind").map((m) => m.text)).toEqual(["改成这样", "乙改了"]));
  await expect.element(box).toHaveValue("乙的草稿");
  await event("b2", "created", "乙改了");
  useC2.getState().open("b");
  await userEvent.fill(box, "");
  useC2.getState().open("a");
  await userEvent.fill(box, "");
});

async function showRewindActions() {
  useC2.getState().open("a");
  await history(
    "a",
    seal([user("第一问"), text("第一答"), mark("previous"), stats(), user("第二问"), text("第二答"), stats()]),
  );
  await show(
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <Chat />
      <Composer />
    </div>,
  );
  await userEvent.fill(box, "底部还有一份草稿");
}

test("行内编辑发送失败，保留行内改动和底部草稿", async () => {
  await showRewindActions();
  fake.on.control = ({ msg }) => {
    if (msg.t === "chat_rewind") throw new Error("回退请求未送达");
    fake.sent.push(msg);
  };
  await userEvent.click(page.getByRole("button", { name: "编辑", exact: true }).last());
  const inline = page.getByRole("textbox");
  await userEvent.fill(inline, "编辑后的问题");
  await userEvent.click(page.getByRole("button", { name: "保存并重来" }));
  await expect.element(page.getByText(/没有发出.*回退请求未送达/)).toBeVisible();
  await expect.element(inline).toHaveValue("编辑后的问题");
  expect((box.element() as HTMLTextAreaElement).value).toBe("底部还有一份草稿");
  expect(useC2.getState().rewind).toBeNull();
});

test("重跑等待发送和发送后断线都保留底部草稿", async () => {
  await showRewindActions();
  let finishSend!: () => void;
  const held = new Promise<void>((resolve) => {
    finishSend = resolve;
  });
  fake.on.control = ({ msg }) => {
    fake.sent.push(msg);
    if (msg.t === "chat_rewind") return held;
  };
  await userEvent.click(page.getByRole("button", { name: "重跑这一轮" }).last());
  await userEvent.click(page.getByRole("button", { name: "重跑", exact: true }));
  try {
    await expect.poll(() => got("chat_rewind").at(-1)).toMatchObject({ session: "a", at: "previous", text: "第二问" });
    expect((box.element() as HTMLTextAreaElement).value).toBe("底部还有一份草稿");
    expect(useC2.getState().rewind).toBeNull();
  } finally {
    finishSend();
  }
  await push("c2ly-status", "offline|session ended; reconnecting");
  await expect.element(page.getByText(/不确定.*请再发一次/s)).toBeVisible();
  await expect.element(box).toHaveValue("底部还有一份草稿");
  expect(useC2.getState().rewind).toBeNull();
});

test("@ 后面没有匹配的文件，或者路径已经打全：一次 Enter 就发出", async () => {
  fake.on.list_dir = () => [
    ["a.ts", false],
    ["a.tsx", false],
  ];
  await list(conv("a", "a", { folder: "/tmp/p1" }), conv("b"));
  await inChat();
  await userEvent.fill(box, "问一下 @zzz");
  await expect.element(page.getByText("文件夹里没有匹配的文件")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.poll(texts, { timeout: 8000 }).toEqual([["a", "问一下 @zzz"]]);
  await expect.element(box).toHaveValue("");
  await userEvent.fill(box, "看 @a.ts");
  await vi.waitFor(() => expect(page.getByRole("option").elements().length).toBe(2));
  await userEvent.keyboard("{Enter}");
  await expect.poll(texts, { timeout: 8000 }).toContainEqual(["a", "看 @a.ts"]);
});

test("正在搬另一个对话时发给存在本机的对话：等它搬完就发，不用再按", async () => {
  let held = [{ id: "old", head: { title: "旧对话", updated_at: 1 }, size: 1000 }];
  Object.assign(fake.on, {
    conv_list: () => held,
    conv_events: () => [[1, "user", "你好"]],
    conv_digest: () => ({ digest: "d", size: 1000 }),
    conv_read: () => btoa("x".repeat(1000)),
    conv_remove: () => {
      held = [];
      return null;
    },
  });
  await push("c2ly-usage", { me: "m2", cloud: true });
  await useC2.getState().reloadLocal();
  await vi.waitFor(() => expect(useC2.getState().sessions.some((c) => c.id === "old" && c.local)).toBe(true));
  useC2.getState().open("old");
  await show(<Composer />);
  useC2.setState({ convMove: { id: "b", to: "here" } }); // 后台自动在搬别的
  await type("接着说");
  await expect.element(page.getByText(/正在搬另一个对话/)).toBeVisible();
  expect(got("conv_put")).toEqual([]);
  useC2.setState({ convMove: null });
  await vi.waitFor(() => expect(got("conv_put").length).toBe(1));
  await chat({ t: "event", session: "old", kind: "conv_back", text: JSON.stringify({ session: "old" }) });
  await expect.poll(texts).toEqual([["old", "接着说"]]);
});
