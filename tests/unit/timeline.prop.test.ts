// 随机生成对话，检查不管怎么分页、实时收还是重新打开，看到的都一样。
// 失败时会打印 seed 和 path，照着重现：FC_SEED=<seed> FC_PATH=<path> pnpm exec vitest run tests/unit/timeline.prop.test.ts
import fc from "fast-check";
import { expect, test } from "vitest";
import { Timeline, type ChatEvent } from "../../src/timeline";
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
  text,
  totals,
  user,
} from "./events";

const { FC_SEED, FC_PATH } = import.meta.env;
const runs = { numRuns: 400, ...(FC_SEED ? { seed: Number(FC_SEED), path: FC_PATH || undefined } : {}) };

/** 一轮里的一小段。late：结果不紧跟着来，插到后面某处（云端步骤、子代理可以这样；可能隔到下一轮）。 */
type Block = { now: ChatEvent[]; late?: ChatEvent[]; gap?: number };
const word = fc.constantFrom("好", "看一下", "a\nb", "```js\nx\n```", "第二段");
const block = (id: string) =>
  fc.oneof<fc.MaybeWeightedArbitrary<Block>[]>(
    { weight: 3, arbitrary: word.map((w) => ({ now: [text(w)] })) },
    { weight: 2, arbitrary: word.map((w) => ({ now: [ev("thinking", w)] })) },
    {
      weight: 4,
      arbitrary: fc.tuple(fc.boolean(), fc.boolean(), fc.boolean()).map(([err, img, lost]) => ({
        now: [
          call("exec", { command: id }),
          ...(img ? [ev("tool_image", { media_type: "image/png", data: id })] : []),
          ...(lost ? [] : [err ? ev("tool_error", `坏 ${id}`) : result(`出 ${id}`)]),
        ],
      })),
    },
    {
      weight: 1,
      arbitrary: fc.constant({
        now: [call("fs_read", { path: id }), call("fs_list", { path: id }), result(`一 ${id}`), result(`二 ${id}`)],
      }),
    },
    { weight: 4, arbitrary: fc.nat(6).map((gap) => ({ now: [step(id)], late: [stepDone(id, `云 ${id}`)], gap })) },
    {
      weight: 2,
      arbitrary: fc.nat(8).map((gap) => ({
        now: [agent(id)],
        late: [ev("agent_text", { id, text: "在看" }), agentDone(id, `报告 ${id}`)],
        gap,
      })),
    },
    { weight: 1, arbitrary: fc.constant({ now: [agent(id)] }) }, // 一直没等到报告
    // @ 点名的其他助手：先「正在回答」，隔几条答完或失败（可能隔到下一轮、下一页）。
    // 同一个助手没答完时服务器不收再点它，所以每段用自己的助手，不会有同一个助手的两张卡同时在答
    {
      weight: 2,
      arbitrary: fc.tuple(fc.nat(6), fc.boolean()).map(([gap, ok]) => ({
        now: [ev("guest", { agent: `a-${id}`, name: "ChatGPT", state: "running", child: `g-${id}` })],
        late: [
          ok
            ? ev("guest", { agent: `a-${id}`, name: "ChatGPT", state: "done", text: `答 ${id}`, child: `g-${id}` })
            : ev("guest", { agent: `a-${id}`, name: "ChatGPT", state: "failed", error: "busy" }),
        ], // 没答成不带 child（协议原样）
        gap,
      })),
    },
    { weight: 1, arbitrary: fc.boolean().map((said) => ({ now: [question(id), ...(said ? [answer(id)] : [])] })) },
    {
      weight: 1,
      arbitrary: fc.constant({
        now: [ev("approve", { id, tool: "Bash" }), ev("answer", { id, act: true, approve: true })],
      }),
    },
    {
      weight: 1,
      arbitrary: fc
        .constantFrom(
          ev("web_search", { query: "x" }),
          ev("file", { path: "out/a.txt", size: 3 }),
          ev("mcp_off", { server: "db" }),
          ev("todos", { todos: [] }),
          ev("mark", `m-${id}`),
          ev("compaction", "(9000 tokens before)"),
          ev("turn_cap"),
          ev("error", "出错了"),
        )
        .map((e) => ({ now: [e] })),
    },
  );

const conversation = fc
  .array(
    fc.record({ blocks: fc.array(fc.nat(), { maxLength: 7 }), end: fc.constantFrom("stats", "stats", "stats", "cut") }),
    { minLength: 1, maxLength: 4 },
  )
  .chain((turns) =>
    fc.tuple(
      ...turns.map((t, i) =>
        fc
          .tuple(...t.blocks.map((_, j) => block(`${i}-${j}`)))
          .map((blocks) => ({ blocks: blocks as Block[], end: t.end, i })),
      ),
    ),
  )
  .map((turns) => {
    const out: ChatEvent[] = [],
      late: { due: number; e: ChatEvent }[] = [];
    const push = (e: ChatEvent) => {
      out.push(e);
      for (const l of late) l.due--;
      while (late.length && late[0].due <= 0) out.push(late.shift()!.e);
    };
    for (const t of turns) {
      push(user(`第 ${t.i} 问`));
      for (const b of t.blocks) {
        b.now.forEach(push);
        for (const e of b.late ?? []) late.push({ due: b.gap! + 1, e });
      }
      if (t.end === "stats") push(stats(1000 + t.i, 7));
    }
    return seal([...out, ...late.map((l) => l.e)]);
  });

test("分两页、三页加载，和一次加载完一样", () => {
  fc.assert(
    fc.property(conversation, fc.boolean(), fc.nat(), fc.nat(), (events, running, x, y) => {
      const whole = open(events, [], running);
      const cuts = [1 + (x % events.length), 1 + (y % events.length)]
        .filter((c) => c < events.length)
        .sort((a, b) => a - b);
      for (const at of [[...new Set(cuts)], cuts.slice(0, 1)]) {
        const paged = open(events, at, running);
        expect(seen(paged.items)).toEqual(seen(whole.items));
        expect(totals(paged.stats)).toEqual(totals(whole.stats));
        expect(new Set(paged.items.map((i) => i.id)).size).toBe(paged.items.length); // 界面拿编号当 key，不能重
      }
    }),
    runs,
  );
});

test("一段多轮的对话，在每一个位置切成两页，和一次加载完一样", () => {
  const events = seal([
    user("一"),
    ev("thinking", "想"),
    call("exec"),
    result("甲"),
    step("s1"),
    step("s2"),
    stepDone("s2", "乙"),
    agent("a1"),
    stepDone("s1", "丙"),
    text("说一句"),
    call("exec"),
    ev("tool_image", { media_type: "image/png", data: "AA" }),
    ev("tool_error", "坏"),
    question("q1"),
    answer("q1"),
    agentDone("a1", "报告"),
    text("完"),
    ev("mark", "m1"),
    stats(),
    user("二"),
    ev("mcp_off", { server: "db" }),
    step("s3"),
    text("先停"),
    user("三"),
    stepDone("s3", "迟到"),
    ev("mcp_off", { server: "db" }),
    call("fs_read"),
    result("丁"),
    text("好"),
    stats(),
  ]);
  for (const running of [false, true]) {
    const whole = seen(open(events, [], running).items);
    for (let at = 1; at < events.length; at++)
      expect(seen(open(events, [at], running).items), `切在第 ${at} 条`).toEqual(whole);
  }
});

test("翻页之后继续实时收，和没翻过页一样", () => {
  fc.assert(
    fc.property(conversation, fc.nat(), fc.nat(), (events, x, y) => {
      const [cut, now] = [1 + (x % events.length), 1 + (y % events.length)].sort((a, b) => a - b);
      const go = (t: Timeline) => {
        for (const e of events.slice(now)) t.apply(e.kind, e.text, e.at, true);
        t.closeTurn();
        t.expireCards();
        return seen(t.items);
      };
      if (cut === now) return;
      expect(go(open(events.slice(0, now), [cut], true))).toEqual(go(open(events.slice(0, now), [], true)));
    }),
    runs,
  );
});

test("实时一段段收下来，和重新打开看到的一样", () => {
  fc.assert(
    fc.property(conversation, (events) => {
      const t = new Timeline("s", null);
      for (const e of events) {
        // 历史里只有写完的整段，实时先来一截一截的
        if (e.kind === "text" || e.kind === "thinking")
          for (const c of e.text.match(/[\s\S]{1,3}/g) ?? [])
            t.apply(e.kind === "text" ? "delta" : "thinking_delta", c, e.at, true);
        t.apply(e.kind, e.text, e.at, true);
      }
      t.closeTurn();
      t.expireCards();
      expect(seen(t.items)).toEqual(seen(open(events).items));
      expect(totals(t.stats)).toEqual(totals(open(events).stats));
    }),
    runs,
  );
});

test("什么样的事件都不会抛异常", () => {
  const kind = fc.constantFrom(
    "user",
    "attach",
    "delta",
    "text",
    "thinking_delta",
    "thinking",
    "tool_call",
    "tool_result",
    "tool_error",
    "tool_image",
    "step",
    "step_done",
    "todos",
    "web_search",
    "agent",
    "agent_text",
    "agent_done",
    "stats",
    "question",
    "plan",
    "approve",
    "answer",
    "file",
    "notes_sync",
    "resume_at",
    "restarted",
    "compaction",
    "mark",
    "mcp_off",
    "auto_model",
    "turn_cap",
    "error",
    "guest",
    "没见过的",
  );
  const body = fc.oneof(
    fc.string(),
    fc.json(),
    fc.constantFrom("", "null", "[]", "{}", '{"id":"1"}', '{"id":1}', '{"id":"1","error":true}', "12", "exec({"),
  );
  const events = fc.array(fc.record({ kind, text: body }), { maxLength: 30 }).map(seal);
  fc.assert(
    fc.property(events, fc.boolean(), fc.nat(), (list, running, x) => {
      const t = open(list, list.length > 1 ? [1 + (x % (list.length - 1))] : [], running);
      for (const e of list) t.apply(e.kind, e.text);
      t.closeTurn();
      t.expireCards();
    }),
    runs,
  );
});
