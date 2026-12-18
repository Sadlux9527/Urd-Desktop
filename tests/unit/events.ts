// 对话事件的写法，照服务器真实的格式；几个测试共用。
import { Timeline, type ChatEvent, type Item } from "../../src/timeline";

export const ev = (kind: string, v: unknown = ""): ChatEvent => ({
  kind,
  text: typeof v === "string" ? v : JSON.stringify(v),
  at: 0,
});
export const user = (text: string) => ev("user", text);
export const text = (t: string) => ev("text", t);
export const call = (name: string, args: object = {}) => ev("tool_call", `${name}(${JSON.stringify(args)})`);
export const result = (t: string) => ev("tool_result", t);
export const step = (id: string, title = `Bash(${id})`) => ev("step", { id, name: "Bash", title, command: id });
export const stepDone = (id: string, out: string) => ev("step_done", { id, text: out });
export const agent = (id: string) => ev("agent", { id, description: `子任务 ${id}`, prompt: "去查" });
export const agentDone = (id: string, out: string) => ev("agent_done", { id, text: out });
export const question = (id: string) =>
  ev("question", { id, questions: [{ question: `选哪个 ${id}`, options: [{ label: "甲" }, { label: "乙" }] }] });
export const answer = (id: string) => ev("answer", { id, answers: { q: "甲" } });
export const mark = (m: string) => ev("mark", m);
export const stats = (ms = 1000, output = 10) => ev("stats", { ms, output, input: 5, requests: 1, context: 1234 });

/** 编上时间和编号。历史里的编号从 1 连着往上。 */
export const seal = (list: ChatEvent[]) => list.map((e, i) => ({ ...e, id: i + 1, at: 1_700_000_000 + i }));

/** 照 store.ts 的做法：先加载最新一页，再一页页往前翻。cuts 是每一页从哪条开始（从小到大）。 */
export function open(events: ChatEvent[], cuts: number[] = [], running = false): Timeline {
  const t = new Timeline("s");
  const at = [0, ...cuts, events.length];
  for (let p = at.length - 2; p >= 0; p--) {
    const newest = p === at.length - 2;
    t.loadPage(events.slice(at[p], at[p + 1]), !newest, running, p > 0);
    if (newest && !running) t.expireCards();
  }
  return t;
}

/** 界面上看得见的内容：去掉条目编号，和只对新消息有意义的标记。 */
export const seen = (items: Item[]) =>
  items.map((it) => {
    const { id: _id, eventId: _eventId, ...rest } = it as Item & { fresh?: boolean; mark?: unknown };
    delete rest.fresh;
    delete rest.mark;
    return JSON.parse(JSON.stringify(rest));
  });
export const steps = (t: Timeline) => t.items.flatMap((it) => (it.k === "steps" ? it.steps : []));
export const totals = ({ turns, steps: n, agents, ms, requests, input, output }: Timeline["stats"]) => ({
  turns,
  steps: n,
  agents,
  ms,
  requests,
  input,
  output,
});
