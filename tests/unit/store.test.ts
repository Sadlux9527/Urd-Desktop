// 整个 store 照常跑，只有 Tauri 那一侧是假的：命令由这里回答，服务器的消息从这里推。
// 固定成 Mac：Windows 上 Urd 会往长期指令末尾补一段（决策 0064），这里测的切账号不该跟着平台变
import "../as-mac";
import { chat, fake, push } from "./fake-tauri";
import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { switchTo } from "../../src/core/conn";
import { useC2 } from "../../src/store";
import type { ChatEvent, Item } from "../../src/timeline";
import { ev, seal, stats, text, user } from "./events";

const { sent } = fake;
const history = (session: string, events: ChatEvent[], more = false, before?: number) =>
  chat({ t: "history", session, events, more, before });
const live = (session: string, e: ChatEvent) => chat({ t: "event", session, kind: e.kind, text: e.text });
const says = (items: Item[]) =>
  items.flatMap((i) => (i.k === "user" || i.k === "ai" || i.k === "note" ? [i.text] : []));
const shown = () => says(useC2.getState().items);
const conv = (id: string, running = false) => ({ id, title: id, running, updated_at: 1 });
const turn = (q: string, a: string) => seal([user(q), text(a), stats()]);
const frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok)));
const asked = (t: string, session?: string) =>
  sent.filter((m) => m.t === t && (!session || m.session === session)).length;

beforeAll(async () => {
  await vi.waitFor(() => expect(useC2.getState().prefs.active).toBe("c1"));
  await push("c2ly-status", "online");
});
beforeEach(async () => {
  await chat({ t: "sessions", sessions: ["a", "b", "c", "d"].map((id) => conv(id)) });
  useC2.getState().newChat();
  sent.length = 0;
});

test("快速连点三个对话：晚到的历史不会画到当前对话里", async () => {
  const { open } = useC2.getState();
  open("a");
  open("b");
  open("c");
  expect(["a", "b", "c"].map((id) => asked("chat_history", id))).toEqual([1, 1, 1]);
  await history("a", turn("问甲", "答甲"));
  expect(shown()).toEqual([]);
  await history("c", turn("问丙", "答丙"));
  await history("b", turn("问乙", "答乙"));
  expect([useC2.getState().current, ...shown()]).toEqual(["c", "问丙", "答丙"]);
  // 往上翻的那一页也一样：等的时候切走了就不要
  await history(
    "c",
    turn("问丙", "答丙").map((e) => ({ ...e, id: e.id + 400 })),
    true,
  );
  useC2.getState().loadOlder();
  expect(sent.at(-1)).toMatchObject({ t: "chat_history", session: "c", before: 401 });
  open("a");
  await history("c", turn("更早的丙", "答"), false, 401);
  expect(shown()).toEqual([]);
  await history("a", turn("问甲", "答甲"));
  expect(shown()).toEqual(["问甲", "答甲"]);
});

test("流式到一半切走：攒着没画的字不会进下一个对话", async () => {
  useC2.getState().open("a");
  await history("a", turn("问甲", "答甲"));
  await live("a", ev("delta", "写到一半"));
  useC2.getState().open("d");
  await frame();
  expect(shown()).toEqual([]);
  await history("d", turn("问丁", "答丁"));
  expect(shown()).toEqual(["问丁", "答丁"]);
});

test("缓存先画、服务器回来内容一样：列表还是同一个，不重画", async () => {
  const page = turn("问甲", "答甲");
  useC2.getState().open("a");
  await history("a", page);
  useC2.getState().open("b");
  await history("b", turn("问乙", "答乙"));
  useC2.getState().open("a");
  const before = useC2.getState().items;
  expect(says(before)).toEqual(["问甲", "答甲"]);
  await history("a", page);
  expect(useC2.getState().items).toBe(before);
});

test("断线重连：补上断开期间的内容，收过的不重复", async () => {
  await chat({ t: "sessions", sessions: [conv("a", true)] });
  useC2.getState().open("a");
  const all = seal([
    user("问"),
    text("第一段"),
    ev("tool_call", 'exec({"command":"ls"})'),
    ev("tool_result", "文件"),
    text("第二段"),
  ]);
  await history("a", all.slice(0, 1));
  await live("a", ev("delta", "第一"));
  await live("a", ev("delta", "段"));
  await live("a", all[1]);
  await live("a", all[2]);
  await live("a", ev("delta", "没写完的"));
  const n = asked("chat_history", "a");
  await push("c2ly-status", "error|the server could not be reached");
  await push("c2ly-status", "online");
  expect(asked("chat_history", "a")).toBe(n + 1);
  await history("a", all);
  await frame();
  expect(shown()).toEqual(["问", "第一段", "第二段"]);
  // 接着收
  await live("a", ev("delta", "第三"));
  await live("a", text("第三段"));
  await live("a", stats());
  expect(shown()).toEqual(["问", "第一段", "第二段", "第三段"]);
  expect(useC2.getState().items.filter((i) => i.k === "steps")).toHaveLength(1);
});

test("切账号：上一个账号的东西都清掉，晚到的也不收", async () => {
  await push("c2ly-usage", { me: "me-a", quota: [{ name: "5h", utilization: 50, resets_at: 0 }] });
  await push("c2ly-member", { name: "员工甲" });
  await push("c2ly-consent", { id: 7, tool: "exec", summary: "rm" });
  await chat({ t: "settings", values: { autoCompactWindow: 300_000 } });
  await chat({ t: "instructions", text: "甲的长期指令" });
  await chat({ t: "account", state: { email: "a@example.com" } });
  useC2.getState().open("a");
  await history("a", turn("问甲", "答甲"));
  await useC2.getState().exportChat("md");
  useC2.getState().loadOlder();
  expect(useC2.getState()).toMatchObject({ current: "a", instructions: "甲的长期指令" });

  await switchTo("c2");
  await vi.waitFor(() => expect(useC2.getState().prefs.active).toBe("c2"));
  expect(useC2.getState()).toMatchObject({
    current: null,
    items: [],
    sessions: [],
    consents: [],
    usage: null,
    ccValues: null,
    instructions: null,
    accountInfo: null,
    context: 0,
    exporting: false,
  });
  expect(useC2.getState().member).not.toBe("员工甲");
  await history("a", turn("更早的甲", "答"), false, 1);
  await live("a", text("甲还在说"));
  expect(shown()).toEqual([]);

  await push("c2ly-status", "online");
  await chat({ t: "sessions", sessions: [conv("z")] });
  expect(useC2.getState().sessions.map((s) => s.id)).toEqual(["z"]);
  await switchTo("c1");
});

test("服务器的英文：出错说中文，更新重启时不说成繁忙", async () => {
  useC2.getState().open("a");
  await history("a", turn("问甲", "答甲"));
  await live("a", ev("queued", "the server is restarting for an update; your message goes as soon as it is back"));
  expect(shown().at(-1)).toMatch(/服务器正在更新/);
  await live("a", ev("queued", "the server is busy; your message waits for memory"));
  expect(shown().at(-1)).toMatch(/服务器繁忙/);
  await live("a", ev("error", "this conversation is working on another of your computers; stop it there first"));
  expect(shown().at(-1)).toMatch(/另一台电脑/);
});

test("导出期间分页历史仍正常进入当前对话", async () => {
  useC2.getState().open("a");
  await history("a", turn("最新问题", "最新回答"));
  await useC2.getState().exportChat("md");
  useC2.getState().loadOlder();
  await history("a", turn("更早问题", "更早回答"), false, 1);
  expect(shown()).toContain("更早问题");
  expect(useC2.getState().loading).toBe(false);
  expect(useC2.getState().exporting).toBe(false);
});

test("普通会话错误不会被同会话的导出任务吞掉", async () => {
  useC2.getState().open("a");
  await history("a", turn("问题", "回答"));
  useC2.setState({ loading: false });
  await useC2.getState().exportChat("md");
  await live("a", ev("error", "普通发送失败"));
  expect(shown().at(-1)).toContain("普通发送失败");
  expect(useC2.getState().exporting).toBe(true);
});

test("同会话正常历史请求会撤销摘要读取，历史仍交给时间线", async () => {
  useC2.getState().open("a");
  await history("a", turn("最新问题", "最新回答"));
  useC2.setState({ loading: false });
  const digest = useC2
    .getState()
    .fetchSessionDigest("a")
    .catch(() => "cancelled");
  useC2.getState().loadOlder();
  await history("a", turn("摘要期间的旧问题", "旧回答"), false, 1);
  expect(await digest).toBe("cancelled");
  expect(shown()).toContain("摘要期间的旧问题");
});

test("导出超时与断线都会解除导出锁", async () => {
  useC2.getState().open("a");
  await history("a", turn("问题", "回答"));
  vi.useFakeTimers();
  try {
    await useC2.getState().exportChat("md");
    await vi.advanceTimersByTimeAsync(30001);
    expect(useC2.getState().exporting).toBe(false);
    await useC2.getState().exportChat("full");
    await vi.advanceTimersByTimeAsync(30001);
    expect(useC2.getState().exporting).toBe(false);
    await useC2.getState().exportChat("md");
    await push("c2ly-status", "disconnected");
    expect(useC2.getState().exporting).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("本机导出等待期间切账号会取消任务并忽略迟到的文件结果", async () => {
  let release!: (events: [number, string, string][]) => void;
  const delayed = new Promise<[number, string, string][]>((resolve) => {
    release = resolve;
  });
  fake.on.conv_events = () => delayed;
  useC2.setState({ sessions: [...useC2.getState().sessions, { ...conv("local-a"), local: true } as any] });
  useC2.getState().open("local-a");
  const pending = useC2.getState().exportChat("md");
  await switchTo("c2");
  await vi.waitFor(() => expect(useC2.getState().prefs.active).toBe("c2"));
  release([[1, "user", "旧账号内容"]]);
  await pending;
  expect(useC2.getState().exporting).toBe(false);
  expect(shown()).not.toContain("旧账号内容");
  delete fake.on.conv_events;
  await switchTo("c1");
});
