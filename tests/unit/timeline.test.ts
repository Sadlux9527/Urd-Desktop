import { describe, expect, test } from "vitest";
import { Timeline } from "../../src/timeline";
import {
  agent,
  agentDone,
  answer,
  call,
  ev,
  open,
  question,
  result,
  seal,
  seen,
  stats,
  step,
  stepDone,
  steps,
  text,
  totals,
  user,
} from "./events";

const live = (t: Timeline, list: { kind: string; text: string }[]) => {
  for (const e of list) t.apply(e.kind, e.text);
};

describe("一轮对话", () => {
  test("思考和工具收进一组步骤，回答在后面，用量记在回答上", () => {
    const t = new Timeline("s", null);
    live(t, [
      user("列一下目录"),
      ev("thinking_delta", "先"),
      ev("thinking_delta", "看看"),
      ev("thinking", "先看看"),
      call("fs_list", { path: "src" }),
    ]);
    expect(t.items.map((i) => i.k)).toEqual(["user", "steps"]);
    expect(steps(t).map((s) => "live" in s && s.live)).toEqual([false, true]); // 同一时间只有一步在进行中
    live(t, [result("a.ts\nb.ts"), ev("delta", "有两个"), ev("delta", "文件"), text("有两个文件"), stats(2500, 40)]);
    expect(seen(t.items)).toMatchObject([
      { k: "user", text: "列一下目录" },
      {
        k: "steps",
        closed: true,
        ms: 2500,
        steps: [
          { k: "think", text: "先看看", live: false },
          { k: "tool", name: "fs_list", result: "a.ts\nb.ts", err: false, live: false },
        ],
      },
      { k: "ai", text: "有两个文件", streaming: false, turnStats: { ms: 2500, tokens: 45 } },
    ]);
    expect(totals(t.stats)).toEqual({ turns: 1, steps: 1, agents: 0, ms: 2500, requests: 1, input: 5, output: 40 });
  });

  test.each(["对话停下来", "接着问下一句"])("回答写到一半停了，服务端没再报用量：%s以后就不算正在写", (how) => {
    const t = new Timeline("s", null);
    live(t, [user("写一段"), ev("delta", "写到一半"), { kind: "error", text: "stopped by the user" }]);
    if (how === "对话停下来") t.expireCards();
    else live(t, [user("接着写")]);
    expect(t.items[1]).toMatchObject({ k: "ai", text: "写到一半", streaming: false });
  });

  test("工具报错标红；设备断开不算错", () => {
    const t = open(
      seal([
        user("x"),
        call("exec", { command: "false" }),
        ev("tool_error", "exit 1"),
        call("exec", { command: "ls" }),
        ev("tool_error", "the device disconnected during this call"),
        text("好"),
        stats(),
      ]),
    );
    expect(steps(t)).toMatchObject([{ result: "exit 1", err: true }, { err: false }]);
    expect(steps(t)[1]).toMatchObject({ result: expect.stringContaining("已重新连上") });
  });

  // 正式版 0.4.5 实测：停掉 Gemini 的子对话时，服务器先发 error 收轮，正在跑的命令的报错在 stats 之后才到
  test.each(["实时", "历史", "历史翻页"])("停下后命令的报错晚到，记在那一步上，不另起一条英文红条（%s）", (how) => {
    const list = [
      user("x"),
      call("exec", { command: "sleep 170" }),
      ev("error", "stopped by the user"),
      stats(),
      ev("tool_error", "stopped by the user"),
    ];
    // 历史翻页：命令在前一页，停下、收轮和晚到的报错在最新一页
    const t = how === "实时" ? new Timeline("s", null) : how === "历史" ? open(list) : open(seal(list), [2]);
    if (how === "实时") live(t, list);
    expect(t.items.filter((i) => i.k === "note").map((i) => i.k === "note" && i.text)).toEqual(["已被你停止"]);
    expect(steps(t)).toMatchObject([
      { k: "tool", name: "exec", result: "stopped by the user", err: true, live: false },
    ]);
  });

  test("子代理：中间的话和报告都在同一步里", () => {
    const t = open(
      seal([
        user("x"),
        agent("a1"),
        agent("a2"),
        ev("agent_text", { id: "a1", text: "在看" }),
        agentDone("a2", "二号好了"),
        agentDone("a1", "一号好了"),
        text("完"),
        stats(),
      ]),
    );
    expect(steps(t)).toMatchObject([
      {
        id: "a1",
        running: false,
        log: [
          { text: "在看", done: false },
          { text: "一号好了", done: true },
        ],
      },
      { id: "a2", running: false, log: [{ text: "二号好了", done: true }] },
    ]);
  });

  test("授权卡：回答后显示结果；没回答而对话停了就失效", () => {
    const approve = ev("approve", { id: "p1", tool: "Bash", command: "rm x" });
    const done = open(
      seal([user("x"), approve, ev("answer", { id: "p1", act: true, approve: false }), text("没删"), stats()]),
    );
    expect(done.items[1]).toMatchObject({ k: "card", kind: "approve", answer: { approve: false } });
    expect((done.items[1] as { expired?: boolean }).expired).toBeFalsy();
    const left = open(seal([user("x"), approve]));
    expect(left.items[1]).toMatchObject({ k: "card", expired: true });
    const waiting = open(seal([user("x"), approve]), [], true);
    expect((waiting.items[1] as { expired?: boolean }).expired).toBeFalsy();
  });

  test("压缩：手动压缩那一轮报的还是压缩前的用量，下一轮才是新的", () => {
    const t = new Timeline("s", null);
    live(t, [user("a"), text("b"), ev("stats", { ms: 1, context: 200_000 })]);
    expect([t.context, t.compactedFrom]).toEqual([200_000, null]);
    live(t, [
      user("/compact"),
      ev("compaction", "compacted (200000 tokens before)"),
      ev("stats", { ms: 1, context: 200_000 }),
    ]);
    expect(t.compactedFrom).toBe(200_000);
    live(t, [user("c"), text("d"), ev("stats", { ms: 1, context: 30_000 })]);
    expect([t.context, t.compactedFrom]).toEqual([30_000, null]);
  });

  test("被打断的一轮：步骤不再转圈，打断那句原文不出现，下一轮从新的一组开始", () => {
    const t = new Timeline("s", null);
    live(t, [
      user("a"),
      step("s1"),
      call("exec", { command: "sleep" }),
      ev("error", "[Request interrupted by user for tool use]"),
      user("换个做法"),
      call("fs_read", { path: "x" }),
    ]);
    expect(t.items.map((i) => i.k)).toEqual(["user", "steps", "user", "steps"]);
    expect(t.items[1]).toMatchObject({
      closed: true,
      steps: [
        { k: "cc", running: false },
        { k: "tool", live: false },
      ],
    });
    expect(t.items[3]).toMatchObject({ closed: false, steps: [{ k: "tool", live: true }] });
    live(t, [stepDone("s1", "迟到的输出")]); // 收起之后才到的结果照样填上
    expect(t.items[1]).toMatchObject({ steps: [{ k: "cc", done: true, text: "迟到的输出" }, {}] });
  });

  test("服务器更新打断：实时到的能取消自动接着做，历史里只是一句说明", () => {
    const t = new Timeline("s", null);
    live(t, [user("a"), call("exec", { command: "make" }), ev("restarted", "")]);
    expect(t.items.at(-1)).toMatchObject({
      k: "resume",
      text: "服务器更新打断了这一步，重启后会自动接着做。",
      live: true,
    });
    t.cancelResume(t.items.at(-1)!.id);
    expect(t.items.at(-1)).toMatchObject({ k: "resume", canceled: true });
    const old = open(seal([user("a"), ev("restarted", ""), text("接着做完了"), stats()]));
    expect(old.items.find((i) => i.k === "resume")).toMatchObject({ live: false });
  });

  test("同一页重新加载：内容没变的条目还是原来的对象，提示不会少", () => {
    const page = seal([user("a"), ev("mcp_off", { server: "db" }), text("b"), stats()]);
    const t = new Timeline("s");
    t.loadPage(page, false);
    const first = t.items;
    t.loadPage(page, false);
    expect(t.items).toHaveLength(first.length);
    t.items.forEach((it, i) => expect(it).toBe(first[i]));
  });
});

describe("往上翻一页，动作和结果接得上", () => {
  const pairs: [string, ReturnType<typeof ev>[], ReturnType<typeof ev>[]][] = [
    ["云端步骤", [step("s1")], [stepDone("s1", "云端输出")]],
    ["本机工具", [call("exec", { command: "ls" })], [result("本机输出")]],
    ["本机工具报错", [call("exec", { command: "ls" })], [ev("tool_error", "坏了")]],
    [
      "带截图的工具",
      [call("screen_capture")],
      [ev("tool_image", { media_type: "image/png", data: "AAAA" }), result("截好了")],
    ],
    ["子代理", [agent("a1")], [ev("agent_text", { id: "a1", text: "在看" }), agentDone("a1", "报告")]],
    ["提问卡", [question("q1")], [answer("q1")]],
    ["计划卡", [ev("plan", { id: "p1", plan: "先这样" })], [ev("answer", { id: "p1", approve: true })]],
    ["授权卡", [ev("approve", { id: "p2", tool: "Bash" })], [ev("answer", { id: "p2", act: true, approve: true })]],
  ];
  for (const [name, start, end] of pairs)
    test(name, () => {
      const events = seal([
        user("做"),
        ...start,
        ...end,
        text("做完了"),
        stats(),
        user("谢谢"),
        text("不客气"),
        stats(),
      ]);
      const whole = open(events),
        paged = open(events, [1 + start.length]);
      expect(seen(paged.items)).toEqual(seen(whole.items));
      expect(totals(paged.stats)).toEqual(totals(whole.stats));
    });

  test("翻页后结果才实时到", () => {
    const events = seal([user("做"), step("s1"), agent("a1"), call("exec", { command: "ls" })]);
    const after = [ev("todos", { todos: [] }), ev("mark", "m1")];
    const t = open(seal([...events, ...after]), [events.length], true);
    live(t, [stepDone("s1", "晚到一"), agentDone("a1", "晚到二"), result("晚到三")]);
    expect(steps(t)).toMatchObject([
      { done: true, text: "晚到一" },
      { running: false, log: [{ text: "晚到二" }] },
      { result: "晚到三", live: false },
    ]);
    expect(t.items.map((i) => i.k)).toEqual(["user", "steps"]);
  });

  test("结果先实时到，之后才翻出开始", () => {
    const events = seal([user("做"), step("s1"), text("先说一句"), ev("mark", "m1")]);
    const t = new Timeline("s");
    t.loadPage(events.slice(2), false, true, true);
    live(t, [stepDone("s1", "输出")]);
    t.loadPage(events.slice(0, 2), true, true, false);
    expect(steps(t)).toMatchObject([{ done: true, text: "输出" }]);
  });

  test("对话停了还没等到报告的子代理，不再显示运行中", () => {
    const t = open(seal([user("做"), agent("a1"), text("先这样"), stats(), user("好"), text("嗯"), stats()]), [4]);
    expect(steps(t)).toMatchObject([{ k: "agent", running: false, log: [] }]);
  });
});

test("往前翻多页：每轮从上一轮的标记回退", () => {
  const events = seal([
    user("甲"),
    text("一"),
    ev("mark", "mA"),
    user("乙"),
    text("二"),
    ev("mark", "mB"),
    user("丙"),
    text("三"),
  ]);
  const marks = (t: Timeline) => t.items.flatMap((it) => (it.k === "user" ? [{ text: it.text, mark: it.mark }] : []));
  expect(marks(open(events, [3, 6]))).toEqual(marks(open(events)));
});

test("翻到的页只有结束标记：只补原来第一轮的回退位置", () => {
  const events = seal([user("甲"), text("一"), ev("mark", "mA"), user("乙")]);
  const t = open(events, [2, 3]);
  expect(t.items.filter((it) => it.k === "user").map((it) => it.mark)).toEqual([null, "mA"]);
});

test("历史重放复用提示后翻页：工具结果归回工具，临时提示消失", () => {
  const events = seal([user("试一下"), call("Bash"), result("工具完成")]);
  const t = new Timeline("s");
  t.loadPage(events.slice(2), false, false, true);
  t.loadPage(events.slice(2), false, false, true);
  t.loadPage(events.slice(0, 2), true);
  expect(steps(t)).toMatchObject([{ result: "工具完成" }]);
  expect(t.items.filter((it) => it.k === "note")).toEqual([]);
});

test("历史重放复用提示后翻页：相邻两页的同一 MCP 提示只显示一次", () => {
  const off = ev("mcp_off", { server: "test" });
  const events = seal([off, off]);
  const t = new Timeline("s");
  t.loadPage(events.slice(1), false, false, true);
  t.loadPage(events.slice(1), false, false, true);
  t.loadPage(events.slice(0, 1), true);
  expect(t.items.filter((it) => it.k === "note")).toHaveLength(1);
});

describe("同一个助手被点两次", () => {
  // 再点同一个助手，服务端接着用它原来那个对话，两次的 child 一样
  const g = (state: string, text = "") => ev("guest", { agent: "codex", name: "ChatGPT", state, text, child: "c1" });
  const events = [
    user("@ChatGPT 一"),
    g("running"),
    g("done", "答一"),
    user("@ChatGPT 二"),
    g("running"),
    g("done", "答二"),
  ];
  const cards = (t: Timeline) => t.items.filter((it) => it.k === "guest").map((it) => it.k === "guest" && it.text);

  test("边收边画：两次回答各在各的位置", () => {
    const t = new Timeline("s", null);
    live(t, events);
    expect(cards(t)).toEqual(["答一", "答二"]);
  });

  test.each([[[]], [[2]], [[3]], [[4]]])("重新打开（分页 %j）：两次回答都在", (cuts) => {
    expect(cards(open(events, cuts))).toEqual(["答一", "答二"]);
  });
});

test("先画缓存再收服务器那一页：上一页那张「正在回答」也会换成没答成", () => {
  const events = [
    user("@ChatGPT 看看"),
    ev("guest", { agent: "codex", name: "ChatGPT", state: "running", child: "c1" }),
    ev("guest", { agent: "codex", name: "ChatGPT", state: "failed", error: "busy" }),
  ];
  const t = new Timeline("s", null);
  t.loadPage(events.slice(2), false, false, true); // 缓存
  t.loadPage(events.slice(2), false, false, true); // 服务器回包，前缀相同
  t.loadPage(events.slice(0, 2), true);
  expect(t.items.filter((it) => it.k === "guest").map((it) => it.k === "guest" && it.state)).toEqual(["failed"]);
});
