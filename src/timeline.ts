// C2 对话事件 → 时间线条目。规则照搬原版 app.js 的 render()（见 ../c2-frontend/app.js 约 1018 行）：
// 两段回复之间的思考、工具调用归进同一个「步骤」折叠组；stats 事件表示一轮结束，折叠组收起并记下用时。
// 每次改动都换掉被改的那个条目对象，React 只重画变了的条目。

import { isTemporary, translateServerText } from "./cloud/server-text";
import { noteFirstTurn, roughTokens } from "./ctx-stats";
import { finishStep, json, notesSync, parseStep, resumeText, stepDoneId, type CloudStep } from "./cloud/steps";

export type Step =
  | CloudStep
  | { k: "think"; text: string; live: boolean }
  | { k: "tool"; name: string; raw: string; result: string; err: boolean; live: boolean; image?: string }
  | {
      k: "agent";
      id: string;
      desc: string;
      prompt: string;
      log: { text: string; done: boolean }[];
      running: boolean;
      err: boolean;
    }
  | { k: "web"; q: string };

export interface TurnStats {
  tokens: number;
  ms: number;
  costUsd: number;
}

export type Item = { eventId?: number } &
  // mark：从这条重来时接在哪里（上一轮最后一条的 Claude Code id）；null 是对话开头；undefined 是不知道，不能重来
  (
    | { k: "user"; id: number; text: string; at: number; images?: string[]; mark?: string | null; fresh?: boolean }
    // mark：这一轮的最后一条回答记着这一轮结束的 mark，从这里分叉就接在它后面；没有就不能分叉
    | { k: "ai"; id: number; text: string; streaming: boolean; at: number; turnStats?: TurnStats; mark?: string }
    | { k: "steps"; id: number; steps: Step[]; closed: boolean; ms?: number }
    | {
        k: "card";
        id: number;
        kind: "question" | "plan" | "approve";
        data: any;
        answer?: any;
        expired?: boolean;
        session: string;
      }
    // 下面两条只有 C2 Cloud 有：交过来的文件（在云端容器里，path 是容器里的路径）；额度重置后自动继续（live 的能取消）
    | { k: "file"; id: number; path: string; name: string; size: number; note: string }
    | { k: "resume"; id: number; text: string; live: boolean; canceled?: boolean; session: string }
    // 在对话里 @ 点名的其他助手的回答（官方 0.1.63 的 guest 事件）。child 是它自己那个对话，正在答和答完是同一张卡
    | {
        k: "guest";
        id: number;
        agent: string;
        state: "running" | "done" | "failed";
        text: string;
        error: string;
        child: string;
      }
    // more：任务到了单次上限，带「继续」；handoff：带「带摘要开新对话」
    // back：分叉出来的对话，点了回到原对话
    | {
        k: "note";
        id: number;
        text: string;
        tone?: "err" | "warn" | "starting";
        more?: boolean;
        handoff?: boolean;
        back?: string;
      }
  );

export interface ChatEvent {
  kind: string;
  text: string;
  at?: number;
  id?: number;
}

/** 当前会话的逐轮 stats 累计汇总（供右侧面板「会话详情」页展示，与逐条 stats 事件一致）。 */
export interface SessionStats {
  turns: number;
  steps: number;
  agents: number;
  ms: number;
  /** 等模型、等工具各用了多久：按事件的先后时间算，历史里的时间只精确到秒。等你回答、等额度重置的时间不算。 */
  modelMs: number;
  toolMs: number;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
  context: number;
}

export const emptyStats = (): SessionStats => ({
  turns: 0,
  steps: 0,
  agents: 0,
  ms: 0,
  modelMs: 0,
  toolMs: 0,
  requests: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  costUsd: 0,
  context: 0,
});

let seq = 1;
const nid = () => seq++;

/** 判断新旧两条时间线条目是否内容完全一致（用于历史回包覆盖缓存页时复用旧对象引用和 key，避免整页闪烁重建 DOM）。 */
function sameStep(a: Step, b: Step): boolean {
  if (a.k !== b.k) return false;
  switch (a.k) {
    case "think":
      return b.k === "think" && a.live === b.live && a.text === b.text;
    case "tool":
      return (
        b.k === "tool" &&
        a.name === b.name &&
        a.live === b.live &&
        a.err === b.err &&
        a.raw === b.raw &&
        a.result === b.result &&
        a.image === b.image
      );
    case "agent":
      return (
        b.k === "agent" &&
        a.id === b.id &&
        a.running === b.running &&
        a.err === b.err &&
        a.log.length === b.log.length &&
        a.desc === b.desc
      );
    case "web":
      return b.k === "web" && a.q === b.q;
    case "cc":
      return (
        b.k === "cc" &&
        a.id === b.id &&
        a.title === b.title &&
        a.running === b.running &&
        a.done === b.done &&
        a.err === b.err &&
        a.text === b.text &&
        a.summary === b.summary
      );
  }
}
function sameItem(a: Item, b: Item): boolean {
  if (a.k !== b.k || a.eventId !== b.eventId) return false;
  switch (a.k) {
    case "user":
      return b.k === "user" && a.text === b.text && a.mark === b.mark && a.at === b.at;
    case "ai":
      return (
        b.k === "ai" &&
        a.text === b.text &&
        a.streaming === b.streaming &&
        a.mark === b.mark &&
        a.turnStats?.tokens === b.turnStats?.tokens &&
        a.turnStats?.ms === b.turnStats?.ms
      );
    case "steps":
      return (
        b.k === "steps" &&
        a.closed === b.closed &&
        a.ms === b.ms &&
        a.steps.length === b.steps.length &&
        a.steps.every((s, i) => sameStep(s, b.steps[i]))
      );
    case "card":
      return (
        b.k === "card" &&
        a.kind === b.kind &&
        String(a.data?.id) === String(b.data?.id) &&
        a.expired === b.expired &&
        Boolean(a.answer) === Boolean(b.answer)
      );
    case "note":
      return b.k === "note" && a.text === b.text && a.tone === b.tone;
    case "file":
      return b.k === "file" && a.path === b.path && a.size === b.size && a.note === b.note;
    case "resume":
      return b.k === "resume" && a.text === b.text && a.live === b.live && a.canceled === b.canceled;
    case "guest":
      return b.k === "guest" && a.child === b.child && a.state === b.state && a.text === b.text && a.error === b.error;
  }
}
/** 模型自己发出来的事件（不含工具结果）。 */
const MODEL_OUTPUT = new Set([
  "thinking_delta",
  "thinking",
  "delta",
  "text",
  "tool_call",
  "web_search",
  "agent",
  "question",
  "plan",
  "step",
  "approve",
]);

/** 等工具（含子任务）等到的结果。 */
const TOOL_BACK = new Set(["tool_result", "tool_error", "step_done", "agent_text", "agent_done"]);
/** 从这里起重新计时：前面那段是在等人，不是在等模型或工具。 */
const CLOCK_START = new Set(["user", "answer"]);
export const RESTARTED = "服务器更新打断了这一步，重启后会自动接着做。";
/** 到这里停表，下一段从 CLOCK_START 或下一个事件重新开始。 */
const CLOCK_STOP = new Set(["stats", "error", "budget", "locked", "resume_at", "restarted", "turn_cap"]);

/** 历史分页切在一轮中间时，这一页开头接着更早那一页的什么。翻出更早一页时靠它接上，和一次加载完一样。 */
class PageHead {
  /** 还没碰到这一轮的结尾 */
  turn = true;
  /** 更早那一页最后一组步骤还没收起；接着它的那组在 items 里的下标 */
  group = true;
  at: number | null = null;
  /** 更早那一页最后一个工具还在等结果 */
  tool = true;
  /** 没找到开始的结果，按先后。note 是找不到时临时写的那条提示 */
  waiting: { kind: string; text: string; at: number; note?: number }[] = [];
  /** 一轮结束时报的用时和用量，这一轮的步骤或回答都在更早那一页 */
  ms?: number;
  turnStats?: TurnStats;
}

export class Timeline {
  items: Item[] = [];
  todos: { content: string; status: string; activeForm?: string }[] = [];
  context = 0;
  /** 压缩过、还没拿到压缩后的用量时，记下压缩前的 token 数；拿到了就回到 null。
   *  C2 只在一轮结束时报一次用量（stats.context），压缩事件只带「压缩前多少」，所以中间这段只能如实说「已压缩」。 */
  compactedFrom: number | null = null;
  /** 压缩之后模型又发过请求：这一轮结束时报上来的用量就是压缩后的。手动 /compact 那一轮没有，报的还是压缩前的。 */
  private outputSinceCompact = false;
  stats: SessionStats = emptyStats();
  private streaming: number | null = null; // ai 条目下标
  private group: number | null = null; // steps 条目下标
  private thinking: [number, number] | null = null;
  private lastTool: [number, number] | null = null;
  private agents = new Map<string, [number, number]>();
  /** 云端的步骤按 id 回填：step_done 可能在这组收起之后才到。 */
  private cc = new Map<string, [number, number]>();
  private inTurn = false;
  /** 这一轮的计时，报 stats 时并进 stats。at 是上一个算数的事件的时间（秒），0 是没在计。 */
  private clock = { at: 0, model: 0, tool: 0 };
  /** 从头开始的对话，第一轮里看得见的内容大约多少 token；第一轮报完用量、或者不是从头看的，就是 null。 */
  private firstTurn: { user: number; results: number } | null = null;
  /** 没在运行的 MCP 服务 → 说这件事的那条提示，每个只说一次 */
  private mcpOff = new Map<string, number>();
  private head = new PageHead();
  /** 最近一个 mark 事件（原版 app.js 的 lastMark）。发消息时记进快照，以后按它找这一轮的快照 */
  lastMark: string | null | undefined;
  /** loadPage 批量重放期间原地修改数组，避免 O(N^2) 拷贝。 */
  private batching = false;

  /** startMark：全新的对话传 null（第一条前面什么都没有）；重来出来的对话和加载历史时不传。 */
  constructor(
    readonly session: string,
    startMark?: null,
  ) {
    this.lastMark = startMark;
    if (startMark === null) this.firstTurn = { user: 0, results: 0 };
  }

  private tick(kind: string, at: number) {
    const c = this.clock;
    if (CLOCK_STOP.has(kind)) {
      c.at = 0;
      return;
    }
    const tool = TOOL_BACK.has(kind),
      model = MODEL_OUTPUT.has(kind) || kind === "compaction";
    if (!tool && !model && !CLOCK_START.has(kind)) return;
    if (kind === "user") c.model = c.tool = 0;
    else if (c.at && at > c.at) {
      if (tool) c.tool += at - c.at;
      else if (model) c.model += at - c.at;
    }
    c.at = at;
  }

  private eventId?: number;
  private push(it: Item) {
    if (this.eventId !== undefined) it.eventId = this.eventId;
    if (this.batching) {
      this.items.push(it);
      return this.items.length - 1;
    }
    this.items = [...this.items, it];
    return this.items.length - 1;
  }
  private set(i: number, it: Item) {
    if (this.batching) {
      this.items[i] = it;
      return;
    }
    const a = this.items.slice();
    a[i] = it;
    this.items = a;
  }
  private setStep(g: number, s: number, fn: (st: any) => Step) {
    const grp = this.items[g] as Extract<Item, { k: "steps" }>;
    if (this.batching) {
      grp.steps[s] = fn({ ...grp.steps[s] });
      return;
    }
    const steps = grp.steps.slice();
    steps[s] = fn({ ...steps[s] });
    this.set(g, { ...grp, steps });
  }
  private newTurn() {
    this.closeTurn();
    this.inTurn = true;
    this.streaming = this.group = null;
    this.thinking = this.lastTool = null;
  }
  /** 回答开始写了：上一组步骤收起（Claude Code Desktop 的做法；原版要等一轮结束才收）。 */
  private endGroup() {
    this.head.group = false;
    if (this.group === null) return;
    const g = this.items[this.group];
    if (g.k === "steps" && !g.closed)
      this.set(this.group, {
        ...g,
        closed: true,
        steps: g.steps.map((s) => ("live" in s ? { ...s, live: false } : s)) as Step[],
      });
    this.group = null;
  }
  private ensureGroup() {
    if (!this.inTurn) this.newTurn();
    if (this.group === null) {
      this.group = this.push({ k: "steps", id: nid(), steps: [], closed: false });
      if (this.head.group && this.head.at === null) this.head.at = this.group;
    }
    return this.group;
  }
  private addStep(st: Step) {
    const g = this.ensureGroup();
    const grp = this.items[g] as Extract<Item, { k: "steps" }>;
    if (this.batching) {
      for (let i = 0; i < grp.steps.length; i++) {
        const x = grp.steps[i];
        if ("live" in x && x.live) grp.steps[i] = { ...x, live: false } as Step;
      }
      grp.steps.push(st);
      return [g, grp.steps.length - 1] as [number, number];
    }
    // 同一时间只有一步在「进行中」
    const steps = grp.steps.map((x) => ("live" in x && x.live ? { ...x, live: false } : x)) as Step[];
    steps.push(st);
    this.set(g, { ...grp, steps });
    return [g, steps.length - 1] as [number, number];
  }
  /** 写到一半停下来的回答不再算正在写。停下后服务端不一定再报用量，等不到 stats 来收尾 */
  private endAnswer() {
    this.items.forEach((it, i) => {
      if (it.k === "ai" && it.streaming) this.set(i, { ...it, streaming: false });
    });
  }
  closeTurn(ms?: number, turnStats?: TurnStats) {
    if (!this.inTurn && ms === undefined && !turnStats) return;
    this.endAnswer();
    this.items.forEach((it, i) => {
      if (it.k === "steps" && !it.closed)
        this.set(i, {
          ...it,
          closed: true,
          ms,
          steps: it.steps.map((s) => ("live" in s ? { ...s, live: false } : s)) as Step[],
        });
      // 一轮结束还没等到结果的云端步骤：不再算运行中（之后真到了照样填上）
      const now = this.items[i];
      if (now.k === "steps" && now.steps.some((s) => s.k === "cc" && s.running))
        this.set(i, {
          ...now,
          steps: now.steps.map((s) => (s.k === "cc" && s.running ? { ...s, running: false } : s)),
        });
    });
    // 一轮的总用时记在这一轮最后一组步骤上，本轮用量记在最后一条回答上；不在这一页就留着，翻出来再记
    const last = (k: "steps" | "ai") => {
      for (let i = this.items.length - 1; i >= 0; i--) {
        const x = this.items[i].k;
        if (x === k) return i;
        if (x === "user") return null;
      }
      return -1;
    };
    if (ms) {
      const i = last("steps"),
        it = i !== null && i >= 0 ? this.items[i] : null;
      if (it?.k === "steps") {
        if (it.ms === undefined) this.set(i!, { ...it, ms });
      } else if (i === -1) this.head.ms ??= ms;
    }
    if (turnStats) {
      const i = last("ai"),
        it = i !== null && i >= 0 ? this.items[i] : null;
      if (it?.k === "ai") this.set(i!, { ...it, streaming: false, turnStats });
      else if (i === -1) this.head.turnStats = turnStats;
    }
    this.inTurn = false;
    this.streaming = this.group = null;
    // lastTool 留到下一轮再清：停下时服务器先发 error、stats 收轮，正在跑的命令的报错之后才到，要记回那一步
    this.thinking = null;
  }
  note(text: string, tone?: "err" | "warn" | "starting", handoff?: boolean, back?: string) {
    this.push({ k: "note", id: nid(), text, tone, handoff, back });
  }
  removeStarting() {
    if (this.items.some((i) => i.k === "note" && i.tone === "starting"))
      this.items = this.items.filter((i) => !(i.k === "note" && i.tone === "starting"));
  }
  cancelResume(id: number) {
    const i = this.items.findIndex((it) => it.k === "resume" && it.id === id);
    if (i >= 0) this.set(i, { ...(this.items[i] as Extract<Item, { k: "resume" }>), canceled: true });
  }
  /** 对话停了：没写完的回答收尾，没回答的卡片失效，没等到报告的子代理不再算运行中（之后真到了照样填上） */
  expireCards() {
    this.endAnswer();
    this.items.forEach((it, i) => {
      if (it.k === "card" && !it.answer && !it.expired) this.set(i, { ...it, expired: true });
      else if (it.k === "steps" && it.steps.some((s) => s.k === "agent" && s.running))
        this.set(i, {
          ...it,
          steps: it.steps.map((s) => (s.k === "agent" && s.running ? { ...s, running: false } : s)),
        });
    });
  }

  apply(kind: string, text: string, at = Date.now() / 1000, replaying = false) {
    text = text ?? "";
    if ((kind === "error" || kind === "text") && /^\s*\[Request interrupted by user/.test(text)) return;
    if (this.compactedFrom !== null && MODEL_OUTPUT.has(kind)) this.outputSinceCompact = true;
    this.tick(kind, at);
    if (this.firstTurn) {
      if (kind === "user") this.firstTurn.user += roughTokens(text);
      else if (kind === "attach")
        this.firstTurn.user += 1500 * (Number(text) || 1); // 图片按 1.5k 一张
      else if (kind === "tool_result" || kind === "tool_error") this.firstTurn.results += roughTokens(text);
      else if (kind === "tool_image") this.firstTurn.results += 1500;
      else if (kind === "compaction") this.firstTurn = null;
    }
    switch (kind) {
      case "user":
        this.newTurn();
        this.endHead();
        this.stats = { ...this.stats, turns: this.stats.turns + 1 };
        this.push({ k: "user", id: nid(), text, at, mark: this.lastMark, fresh: !replaying });
        return;
      case "attach":
        this.note(`（附带了 ${text} 张图片）`);
        return;
      case "delta": {
        if (!this.inTurn) this.newTurn();
        this.endGroup();
        if (this.streaming === null) this.streaming = this.push({ k: "ai", id: nid(), text: "", streaming: true, at });
        const m = this.items[this.streaming] as Extract<Item, { k: "ai" }>;
        this.set(this.streaming, { ...m, text: m.text + text });
        return;
      }
      case "text": {
        if (!this.inTurn) this.newTurn();
        this.endGroup();
        if (this.streaming !== null) {
          const m = this.items[this.streaming] as Extract<Item, { k: "ai" }>;
          this.set(this.streaming, { ...m, eventId: this.eventId ?? m.eventId, text, streaming: false });
        } else this.push({ k: "ai", id: nid(), text, streaming: false, at });
        this.streaming = null;
        return;
      }
      case "thinking_delta":
        if (!this.thinking) this.thinking = this.addStep({ k: "think", text: "", live: true });
        this.setStep(...this.thinking, (s) => ({ ...s, text: s.text + text }));
        return;
      case "thinking":
        if (!this.thinking) this.thinking = this.addStep({ k: "think", text: "", live: false });
        this.setStep(...this.thinking, (s) => ({ ...s, text, live: false }));
        this.thinking = null;
        return;
      case "tool_call": {
        const name = (text.match(/^([\w-]+)\(/) || [])[1] || "";
        this.head.tool = false;
        this.stats = { ...this.stats, steps: this.stats.steps + 1 };
        this.lastTool = this.addStep({ k: "tool", name, raw: text, result: "", err: false, live: true });
        return;
      }
      case "step": {
        const st = { ...parseStep(text), at: at * 1000 };
        this.stats = { ...this.stats, steps: this.stats.steps + 1 };
        const pos = this.addStep(st);
        if (st.id) this.cc.set(st.id, pos);
        return;
      }
      case "step_done": {
        const id = stepDoneId(text),
          pos = this.cc.get(id);
        if (!pos) {
          this.head.waiting.push({ kind, text, at });
          return;
        }
        this.cc.delete(id);
        this.setStep(...pos, (s) => finishStep(s, text));
        return;
      }
      case "todos": {
        try {
          const v = JSON.parse(text);
          this.todos = Array.isArray(v.todos) ? v.todos : [];
        } catch {
          /* */
        }
        return;
      }
      case "web_search": {
        let q = "";
        try {
          q = JSON.parse(text).query || "";
        } catch {
          /* */
        }
        this.addStep({ k: "web", q });
        return;
      }
      case "agent": {
        const a = json(text);
        this.stats = { ...this.stats, agents: this.stats.agents + 1 };
        const pos = this.addStep({
          k: "agent",
          id: a.id,
          desc: a.description || a.type || "",
          prompt: a.prompt || "",
          log: [],
          running: true,
          err: false,
        });
        this.agents.set(a.id, pos);
        return;
      }
      case "agent_text":
      case "agent_done": {
        const a = json(text);
        const pos = this.agents.get(a.id);
        if (!pos) {
          this.head.waiting.push({ kind, text, at });
          return;
        }
        const done = kind === "agent_done";
        this.setStep(...pos, (s) => ({
          ...s,
          log: [...s.log, { text: a.text || "", done }],
          running: !done && s.running,
          err: s.err || (done && !!a.error),
        }));
        if (done) this.agents.delete(a.id);
        return;
      }
      case "tool_image": {
        const im = json(text);
        if (this.lastTool && im.data)
          this.setStep(...this.lastTool, (s) => ({ ...s, image: `data:${im.media_type};base64,${im.data}` }));
        else if (this.head.tool) this.head.waiting.push({ kind, text, at });
        return;
      }
      case "tool_result":
      case "tool_error": {
        let err = kind === "tool_error";
        if (err && /the device disconnected during this call/.test(text)) {
          err = false;
          text = "这一步执行时设备断开了，已重新连上。";
        }
        if (this.lastTool) {
          this.setStep(...this.lastTool, (s) => ({
            ...s,
            result: s.result ? s.result + "\n\n" + text : text,
            err: s.err || err,
            live: false,
          }));
          this.lastTool = null;
        } else {
          this.note(text, err ? "err" : undefined);
          if (this.head.tool) this.head.waiting.push({ kind, text, at, note: this.items[this.items.length - 1].id });
          this.head.tool = false;
        }
        return;
      }
      case "stats": {
        const s = json(text);
        // 压缩后模型还没发过请求（手动 /compact 那一轮）：这次的 context 还是压缩前的，不拿
        const stale = this.compactedFrom !== null && !this.outputSinceCompact;
        if (s.context && !stale) this.context = s.context;
        if (!stale) this.compactedFrom = null;
        const input = Number(s.input) || 0;
        const output = Number(s.output) || 0;
        const cacheRead = Number(s.cache_read) || 0;
        const cacheWrite = Number(s.cache_write) || 0;
        const costUsd = Number(s.cost_usd) || 0;
        const ms = Number(s.ms) || 0;
        this.stats = {
          ...this.stats,
          ms: this.stats.ms + ms,
          modelMs: this.stats.modelMs + this.clock.model * 1000,
          toolMs: this.stats.toolMs + this.clock.tool * 1000,
          requests: this.stats.requests + (Number(s.requests) || 0),
          input: this.stats.input + input,
          output: this.stats.output + output,
          cacheRead: this.stats.cacheRead + cacheRead,
          cacheWrite: this.stats.cacheWrite + cacheWrite,
          costUsd: this.stats.costUsd + costUsd,
          context: (!stale && Number(s.context)) || this.stats.context,
        };
        this.clock.model = this.clock.tool = 0;
        if (this.firstTurn) {
          noteFirstTurn(
            this.session,
            {
              context: Number(s.context) || 0,
              sent: input + cacheRead + cacheWrite,
              output,
              requests: Number(s.requests) || 0,
            },
            this.firstTurn,
          );
          this.firstTurn = null;
        }
        const tokens = input + output + cacheRead + cacheWrite;
        this.closeTurn(ms, { tokens, ms, costUsd });
        // 页头那一步（命令在前一页）留着：停下时报错在 stats 之后才到，翻到前一页时要记回那一步
        const tool = this.head.tool;
        this.endHead();
        this.head.tool = tool;
        return;
      }
      case "question":
      case "plan":
      case "approve": {
        const data = json(text);
        if (!Object.keys(data).length) return;
        if (!this.inTurn) this.newTurn();
        this.endGroup();
        this.streaming = null;
        this.push({ k: "card", id: nid(), kind, data, session: this.session });
        return;
      }
      case "answer": {
        const v = json(text);
        const i = this.items.findIndex((it) => it.k === "card" && String(it.data?.id) === String(v.id));
        if (i >= 0) this.set(i, { ...(this.items[i] as any), answer: v });
        else this.head.waiting.push({ kind, text, at });
        return;
      }
      case "file": {
        const v = json(text);
        if (!v.path) return;
        if (!this.inTurn) this.newTurn();
        this.endGroup();
        this.streaming = null;
        const path = String(v.path);
        this.push({
          k: "file",
          id: nid(),
          path,
          name: String(v.name || path.slice(path.lastIndexOf("/") + 1)),
          size: Number(v.size) || 0,
          note: String(v.note || ""),
        });
        return;
      }
      case "guest": {
        // 用户 @ 了另一个助手：它在自己的对话里答，这里先放「正在回答」，答完或失败时按 child 换掉同一张卡
        const g = json(text);
        if (!g.agent && !g.child) return;
        this.endGroup();
        this.streaming = null;
        const state = g.state === "done" || g.state === "failed" ? g.state : "running";
        const card = {
          k: "guest" as const,
          id: nid(),
          agent: String(g.agent || ""),
          state,
          text: String(g.text || ""),
          error: String(g.error || ""),
          child: String(g.child || ""),
        };
        // 只换还在答的那张：再点同一个助手会接着用它那个对话，child 和上次一样，上次的回答要留着。
        // 没答成不一定带 child：换掉同一个助手最近那张还在答的卡
        const i = card.child
          ? this.items.findIndex((it) => it.k === "guest" && it.child === card.child && it.state === "running")
          : state === "failed"
            ? lastRunningGuest(this.items, card.agent)
            : -1;
        if (i >= 0) {
          this.set(i, { ...card, id: this.items[i].id, eventId: this.eventId ?? this.items[i].eventId });
          return;
        }
        this.push(card);
        // 那张卡可能在更早的一页：翻出来时再换（join）
        if (!card.child && state === "failed") this.head.waiting.push({ kind, text, at, note: card.id });
        return;
      }
      case "notes_sync": {
        const n = notesSync(text);
        if (n) this.note(n.text, n.err ? "err" : undefined);
        return;
      }
      case "resume_at": {
        if (!Number(text)) return;
        this.push({ k: "resume", id: nid(), text: resumeText(Number(text)), live: !replaying, session: this.session });
        return;
      }
      // 服务器更新打断了这一轮：重启后它自己接着做，和 resume_at 一样可以取消（照官方 62c191c）
      case "restarted":
        this.push({ k: "resume", id: nid(), text: RESTARTED, live: !replaying, session: this.session });
        return;
      case "compaction": {
        const before = Number((text.match(/\((\d+) tokens before\)/) || [])[1]) || this.context;
        this.compactedFrom = before || 1;
        this.outputSinceCompact = false;
        this.note("之前的对话已压缩为摘要，以节省上下文");
        return;
      }
      case "mark": {
        this.lastMark = text;
        // 记到这一轮（最后一条提问之后）的最后一条回答上；这一轮没有回答就不记。
        // 不拿下一条提问的 mark 推：一轮中途停掉、没有 mark 时，推出来的是更早一轮的，分叉会少一轮
        for (let i = this.items.length - 1; i >= 0; i--) {
          const it = this.items[i];
          if (it.k === "user") break;
          if (it.k === "ai") {
            this.set(i, { ...it, mark: text });
            break;
          }
        }
        return;
      }
      case "mcp_off": {
        const v = json(text);
        const n = v.server || "?";
        if (this.mcpOff.has(n)) return;
        this.note(`本机的 MCP 服务 ${n} 没在运行，这一轮用不了它的工具。`);
        this.mcpOff.set(n, this.items[this.items.length - 1].id);
        return;
      }
      case "auto_model":
        if (text === "haiku") this.note("自动选择了 Haiku（简单任务，更省）。要用更强的模型，可以在下面手动选。");
        if (text === "fable_off") this.note("订阅里的 Fable 额度现在用不了，这条改用默认模型。");
        if (text === "fable_refused")
          this.note("这条用 Fable 要额外花钱，没有发出去；重发一次会改用默认模型。", "warn");
        return;
      case "turn_warn":
        return;
      case "turn_cap":
        this.push({ k: "note", id: nid(), text: "这个任务步骤比较多，先暂停一下。", tone: "warn", more: !replaying });
        return;
      case "error":
      case "budget":
      case "locked":
        this.push({
          k: "note",
          id: nid(),
          text: translateServerText(text),
          tone: "err",
          more: !replaying && isTemporary(text),
        });
        return;
      default:
        return;
    }
  }

  /** 一页历史：整段重放。older=true 时是更早的一页，放到最前面。
   *  对话还在运行时最后一轮不收：接下来推过来的工具结果要接在它的步骤上。 */
  loadPage(events: ChatEvent[], older: boolean, running = false, more = false) {
    if (!older) {
      const prevItems = this.items;
      this.items = [];
      this.todos = [];
      this.context = 0;
      this.compactedFrom = null;
      this.outputSinceCompact = false;
      this.stats = emptyStats();
      this.inTurn = false;
      this.lastMark = more ? undefined : null; // 整个对话都在这一页时，开头是已知的
      this.clock = { at: 0, model: 0, tool: 0 };
      this.firstTurn = more ? null : { user: 0, results: 0 };
      this.streaming = this.group = null;
      this.thinking = this.lastTool = null;
      this.agents.clear();
      this.cc.clear();
      this.mcpOff.clear();
      this.head = new PageHead();
      this.batching = true;
      try {
        this.replay(events);
        if (!running) {
          this.closeTurn();
          this.endHead();
        }
        // 缓存先画后再收服务器回包：相同前缀直接复用旧 Item 对象与 id，React 跳过重渲染且不闪屏
        if (prevItems.length) {
          const lim = Math.min(prevItems.length, this.items.length);
          const notes = new Map<number, number>();
          for (let i = 0; i < lim; i++) {
            const item = this.items[i],
              prev = prevItems[i];
            if (!sameItem(prev, item)) break;
            if (item.k === "note" || item.k === "guest") notes.set(item.id, prev.id); // 等着翻页时再认的条目：换成了缓存里的编号
            this.items[i] = prev;
          }
          for (const waiting of this.head.waiting) {
            if (waiting.note !== undefined) waiting.note = notes.get(waiting.note) ?? waiting.note;
          }
          for (const [server, note] of this.mcpOff) {
            const reused = notes.get(note);
            if (reused !== undefined) this.mcpOff.set(server, reused);
          }
        }
      } finally {
        this.batching = false;
      }
      return;
    }
    const sub = new Timeline(this.session);
    if (!more) {
      sub.lastMark = null;
      sub.firstTurn = { user: 0, results: 0 };
    }
    sub.batching = true;
    try {
      sub.replay(events);
      // 只补原来那一页的第一条。拼接之后第一条可能已经属于更早的页。
      const first = this.items.findIndex((it) => it.k === "user");
      const user = this.items[first];
      const known =
        typeof sub.lastMark === "string" || (sub.lastMark === null && !sub.items.some((it) => it.k === "user"));
      if (user?.k === "user" && user.mark === undefined && known) this.set(first, { ...user, mark: sub.lastMark });
      this.join(sub, running);
    } finally {
      sub.batching = false;
    }
    // 合并更早一页的统计（context 仍取最新一页的）
    this.stats = {
      turns: sub.stats.turns + this.stats.turns,
      steps: sub.stats.steps + this.stats.steps,
      agents: sub.stats.agents + this.stats.agents,
      ms: sub.stats.ms + this.stats.ms,
      modelMs: sub.stats.modelMs + this.stats.modelMs,
      toolMs: sub.stats.toolMs + this.stats.toolMs,
      requests: sub.stats.requests + this.stats.requests,
      input: sub.stats.input + this.stats.input,
      output: sub.stats.output + this.stats.output,
      cacheRead: sub.stats.cacheRead + this.stats.cacheRead,
      cacheWrite: sub.stats.cacheWrite + this.stats.cacheWrite,
      costUsd: sub.stats.costUsd + this.stats.costUsd,
      context: this.stats.context || sub.stats.context,
    };
  }

  private replay(events: ChatEvent[]) {
    try {
      for (const r of events) {
        this.eventId = r.id || undefined;
        this.apply(r.kind, r.text, r.at, true);
      }
    } finally {
      this.eventId = undefined;
    }
  }

  /** 这一轮结束了：后面的内容和更早那一页的结尾无关 */
  private endHead() {
    this.head.turn = this.head.group = this.head.tool = false;
  }

  /** 把更早的一页（sub，还没收尾）接到前面。同一轮被切成两段的，结果填回去，步骤并成一组。
   *  不从头重放整段：条目编号会全变，界面整列重画，滚动位置也会跳。 */
  private join(sub: Timeline, running: boolean) {
    const h = this.head,
      gone = new Set<number>();
    for (const w of h.waiting) {
      if (w.kind === "guest") {
        const i = lastRunningGuest(sub.items, String(json(w.text).agent || ""));
        const failed = this.items.find((it) => it.id === w.note);
        if (i >= 0 && failed) {
          sub.items[i] = { ...failed, id: sub.items[i].id };
          gone.add(failed.id);
        } else sub.head.waiting.push(w);
        continue;
      }
      if (w.kind !== "tool_result" && w.kind !== "tool_error" && w.kind !== "tool_image") {
        sub.apply(w.kind, w.text, w.at, true);
        continue;
      } // 按编号找；还找不到就记在 sub 里，等再往上翻
      if (sub.lastTool) {
        sub.apply(w.kind, w.text, w.at, true);
        if (w.note) gone.add(w.note);
      } else if (sub.head.tool) {
        sub.head.waiting.push(w);
        if (w.note) sub.head.tool = false;
      }
    }
    for (const [name, id] of this.mcpOff) if (sub.mcpOff.has(name)) gone.add(id);
    // 被 @ 的助手「正在回答」在更早那一页、答完在这一页：并成一张卡，留在前面那个位置
    sub.items.forEach((it, j) => {
      if (it.k !== "guest" || !it.child || it.state !== "running") return;
      const later = this.items.find((x) => x.k === "guest" && x.child === it.child);
      if (later) {
        sub.items[j] = { ...later, id: it.id };
        gone.add(later.id);
      }
    });
    this.mcpOff = new Map([...this.mcpOff, ...sub.mcpOff]);

    // 这一页接着那组步骤往下做：并成一组
    const into = sub.group,
      from = into === null ? null : h.at;
    if (!h.group && h.at === null) sub.endGroup();
    if (!h.turn) sub.closeTurn(h.ms, h.turnStats);
    if (!running) sub.expireCards();
    const before = into === null ? 0 : (sub.items[into] as Extract<Item, { k: "steps" }>).steps.length;
    if (into !== null && from !== null) {
      const a = sub.items[into] as Extract<Item, { k: "steps" }>,
        b = this.items[from] as Extract<Item, { k: "steps" }>;
      gone.add(b.id);
      // 编号用后一组的，展开着的不会合上；整页只有这一组时用前一组的，界面靠第一条变了没有来认出「往前翻了一页」
      sub.items[into] = {
        ...b,
        id: into === 0 ? a.id : b.id,
        eventId: a.eventId ?? b.eventId,
        steps: [...(a.steps.map((s) => ("live" in s ? { ...s, live: false } : s)) as Step[]), ...b.steps],
      };
    }

    // 下标都要挪
    const at = new Map<number, number>();
    let n = sub.items.length;
    this.items.forEach((it, i) => {
      if (!gone.has(it.id)) at.set(i, n++);
    });
    const move = ([g, s]: [number, number]): [number, number] => (g === from ? [into!, before + s] : [at.get(g)!, s]);
    const one = (g: number | null) => (g === null ? null : move([g, 0])[0]);
    const pos = (p: [number, number] | null) => p && move(p);
    this.items = [...sub.items, ...this.items.filter((it) => !gone.has(it.id))];
    this.streaming = one(this.streaming);
    this.thinking = pos(this.thinking);
    this.lastTool = pos(this.lastTool) ?? (h.tool ? sub.lastTool : null);
    this.group = one(this.group) ?? (h.group ? sub.group : null);
    this.inTurn ||= h.turn && sub.inTurn;
    this.agents = new Map([...sub.agents, ...[...this.agents].map(([k, p]) => [k, move(p)] as const)]);
    this.cc = new Map([...sub.cc, ...[...this.cc].map(([k, p]) => [k, move(p)] as const)]);

    // 接着以后，开头是 sub 的开头；它整页都在一轮中间时，后面这一页的结尾也算
    const s = sub.head;
    if (s.at === null && s.group && from === null) s.at = one(h.at);
    s.turn &&= h.turn;
    s.group &&= h.group;
    s.tool &&= h.tool;
    this.head = s;
  }
}

/** 这个助手最近一张还在答的 @ 点名卡 */
function lastRunningGuest(items: Item[], agent: string) {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.k === "guest" && it.state === "running" && it.agent === agent) return i;
  }
  return -1;
}

/** 提问、计划、权限卡片上你的决定 */
export function said(v: any): string {
  if (v.stopped) return "已停止，没有回答";
  if (v.typed) return "已改为在输入框回复";
  if (v.skipped) return "没有回答，Claude 自己决定";
  if (v.act) return v.approve ? "已允许" : "已拒绝";
  if ("approve" in v)
    return (v.approve ? "已批准，计划模式已关闭" : "已发回修改") + (v.feedback ? "：" + v.feedback : "");
  return "已回答：" + Object.values(v.answers || {}).join("；");
}
