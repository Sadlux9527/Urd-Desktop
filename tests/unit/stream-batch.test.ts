import { expect, test } from "vitest";
import { createStreamBatch } from "../../src/store/stream-batch";
import { Timeline } from "../../src/timeline";
import { seen } from "./events";

/** 一条真的时间线接一个合批队列；synced 记每次同步时带的活动类型 */
function batch(trackActivity = false) {
  let tl: Timeline | null = new Timeline("s");
  const synced: string[] = [];
  const b = createStreamBatch({ timeline: () => tl, sync: (kind) => synced.push(kind), trackActivity });
  const shown = () =>
    (tl ?? { items: [] }).items.map((it) =>
      it.k === "ai"
        ? `答:${it.text}`
        : it.k === "steps"
          ? `想:${it.steps.map((s) => (s.k === "think" ? s.text : s.k)).join("|")}`
          : it.k,
    );
  return {
    b,
    tl: tl!,
    synced,
    shown,
    drop: () => {
      tl = null;
    },
  };
}

/** 条目的内容，不带写进去的时刻：两条时间线不是同一毫秒建的 */
const view = (tl: Timeline) => seen(tl.items).map(({ at: _at, ...rest }) => rest);
/** 同样的事件不经过合批、按到的顺序一条条写进去的样子 */
const inOrder = (events: [string, string][]) => {
  const tl = new Timeline("s");
  for (const [kind, text] of events) tl.apply(kind, text);
  return view(tl);
};

test("同一帧里答和想来回换：换了一种就先把前一种写进去，和一条条按顺序写的一样", () => {
  const { b, tl } = batch();
  b.enqueue("delta", "先答");
  b.enqueue("delta", "一句");
  b.enqueue("thinking_delta", "后想");
  b.enqueue("delta", "再答");
  b.enqueue("thinking_delta", "又想");
  b.flush();
  expect(view(tl)).toEqual(
    inOrder([
      ["delta", "先答一句"],
      ["thinking_delta", "后想"],
      ["delta", "再答"],
      ["thinking_delta", "又想"],
    ]),
  );
});

test("答到一半来了子任务的字：先把攒着的答写进去，子任务的字只多同步一次", () => {
  const { b, tl, synced } = batch();
  const agent = JSON.stringify({ id: "a1", description: "子任务", prompt: "去查" }),
    said = JSON.stringify({ id: "a1", text: "查到了" });
  b.enqueue("delta", "前半");
  b.flushText();
  expect(synced).toHaveLength(1);
  tl.apply("agent", agent);
  tl.apply("agent_text", said);
  b.queueAgentSync();
  b.enqueue("delta", "后半");
  expect(synced).toHaveLength(1);
  b.flush();
  expect(synced).toHaveLength(2);
  expect(view(tl)).toEqual(
    inOrder([
      ["delta", "前半"],
      ["agent", agent],
      ["agent_text", said],
      ["delta", "后半"],
    ]),
  );
});

test("重置以后攒着的字不要了；时间线换掉以后也不写、不同步", () => {
  const a = batch();
  a.b.enqueue("delta", "不要了");
  a.b.reset();
  a.b.flush();
  expect([a.shown(), a.synced]).toEqual([[], []]);

  const c = batch();
  c.b.enqueue("delta", "对话已经换了");
  c.drop();
  c.b.flush();
  expect(c.synced).toEqual([]);
  // 攒着的也清掉了，换回来不会补写
  c.b.flush();
  expect(c.synced).toEqual([]);
});

test("主栏记最后一次是什么活动，分屏不记", () => {
  const main = batch(true),
    split = batch();
  for (const x of [main, split]) {
    x.b.enqueue("thinking_delta", "想");
    x.b.queueAgentSync();
  }
  expect([main.b.lastKind, split.b.lastKind]).toEqual(["agent_text", ""]);
  expect(main.b.lastAt).toBeGreaterThan(0);
  expect(split.b.lastAt).toBe(0);
  main.b.flush();
  split.b.flush();
  expect([main.synced, split.synced]).toEqual([["agent_text"], [""]]);
  expect(main.b.lastKind).toBe("");
});
