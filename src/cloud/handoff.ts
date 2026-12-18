// C2 Cloud：接力。让 Claude 把这段对话写成交接摘要，再带着它开新对话（对应原版 app.js 的 startHandoff / finishHandoff）。
// 这里只管盯着写摘要的那个对话、收齐摘要；发消息、开新对话由 store.ts 做。
// 谁来做：原版的接力只在原版自己发起时才动（它的 handoffFor），新界面发起的这一条它只当普通消息画出来，不会再开一个新对话。
import { control } from "../bridge";
import { onReconnect } from "./files";

export const HANDOFF_PROMPT =
  "请为这段对话写一份交接摘要，我要在一个新对话里接着做。按这几项写：1) 目标；2) 已经完成的事，以及关键决定和原因；3) 涉及的文件、路径、命令；4) 还没完成的事和下一步；5) 必须遵守的约束和我的偏好。写得让一个没看过这段对话的人能直接接手。只输出摘要本身，不要调用任何工具。";
export const HANDOFF_READY = "交接摘要已放进输入框。看一遍，需要的话改一改，再发送。";
/** 带着摘要开新对话时输入框上方那句。agents：服务器开放了其他助手 */
export function handoffReady(agents: boolean) {
  return agents ? HANDOFF_READY + "要换个助手接着做，在输入框旁选。" : HANDOFF_READY;
}
export const withIntro = (summary: string) => `接着之前的一段对话继续工作。下面是那段对话的交接摘要：\n\n${summary}`;

/** 上下文第一次越过这么多时提醒一次 */
export const CTX_ADVICE_AT = 130_000;
/** 闲置超过这么久且上下文达到这个值时提醒（照原版 app.js:902, 2174） */
export const CTX_IDLE_AT = 80_000;
export const IDLE_MS = 60 * 60 * 1000;
export const ctxAdvice = (n: number) =>
  `上下文已到 ${Math.round(n / 1000)}k，之后每一轮都要重发这么多内容，额度会消耗得很快。换个话题或告一段落时，请新开对话。`;
export const idleAdvice = (n: number, hours: number) =>
  `这个对话已有约 ${Math.round(n / 1000)}k 上下文，并且 ${hours} 小时没有动过：下一条消息要把全部内容重新处理一遍，之后每一轮也都带着它。`;

/** summary 为 null：没写出来（停了、出错了） */
export interface HandoffEnd {
  session: string;
  summary: string | null;
}
let job: {
  session: string;
  at: number;
  last: string;
  buf: string;
  seen: boolean;
  end: (r: HandoffEnd) => void;
} | null = null;
/** 写好了但还没带走的摘要（写的时候用户去了别的对话） */
const ready = new Map<string, string>();
/** 从「换个助手接着做」发起的：带着摘要开新对话时要打开助手选择 */
const pickFor = new Set<string>();
export const wantPick = (session: string) => {
  pickFor.add(session);
};
export const takePick = (session: string) => pickFor.delete(session);
/** 正在看的对话最后一次活动时间（用来在闲置 1 小时后提醒带摘要开新对话） */
let idleFor: { id: string; at: number; said: boolean } | null = null;

/** 历史加载完记下最后一条的时间（秒）。 */
export function noteIdleSession(session: string | null, lastAtSec: number) {
  idleFor = session && lastAtSec ? { id: session, at: lastAtSec * 1000, said: false } : null;
}
/** 刚收到新消息：从现在重新计 1 小时。 */
export function touchIdleSession(session: string) {
  idleFor = { id: session, at: Date.now(), said: false };
}
/** 满足闲置条件时返回提醒文字（同一段对话只说一次），否则返回 null。 */
export function checkIdleAdvice(
  session: string | null,
  context: number,
  running: boolean,
  cloud: boolean,
  handoffActive: boolean,
  now = Date.now(),
): string | null {
  if (!cloud || !session || running || handoffActive || !idleFor || idleFor.said || idleFor.id !== session) return null;
  if (context < CTX_IDLE_AT || now - idleFor.at < IDLE_MS) return null;
  idleFor.said = true;
  const hours = Math.max(1, Math.round((now - idleFor.at) / 3_600_000));
  return idleAdvice(context, hours);
}

export function watchHandoff(session: string, end: (r: HandoffEnd) => void) {
  job = { session, at: Date.now() / 1000, last: "", buf: "", seen: false, end };
}
/** 没发出去：不盯了 */
export function dropHandoff() {
  job = null;
}
export const keepSummary = (session: string, summary: string) => {
  ready.set(session, summary);
};
export const takeSummary = (session: string) => {
  const t = ready.get(session);
  ready.delete(session);
  return t;
};

function finish(summary: string) {
  const j = job;
  job = null;
  j?.end({ session: j.session, summary: summary.trim() || null });
}

/** 旁路：每个对话事件都过一遍，不影响别的处理。 */
export function onHandoffEvent(session: string, kind: string, text: string) {
  // 对话又往下走了，之前的摘要就旧了
  if (kind === "user" && text !== HANDOFF_PROMPT) ready.delete(session);
  if (!job || job.session !== session) return;
  switch (kind) {
    case "user":
      if (text === HANDOFF_PROMPT) job.seen = true;
      return;
    case "delta":
      job.seen = true;
      job.buf += text;
      return;
    case "text":
      job.seen = true;
      job.last = text;
      job.buf = "";
      return;
    case "stats":
      if (job.seen) finish(job.last || job.buf);
      return;
    case "error":
    case "budget":
    case "locked":
      finish("");
      return;
    case "status":
      if (text === "idle" && job.seen) finish(job.last || job.buf);
      return;
  }
}

/** 断线期间可能已经写完了：重连后要一页历史来看。不管历史是谁要的，到了都看一眼。 */
export function onHandoffHistory(session: string, events: { kind: string; text: string; at?: number }[]) {
  if (!job || job.session !== session) return;
  let i = events.length - 1;
  while (i >= 0 && !(events[i].kind === "user" && events[i].text === HANDOFF_PROMPT)) i--;
  // 还没送到，等重发；找到的也可能是上一次接力的那条（两边的钟差一点，放宽 30 秒）
  if (i < 0 || (!job.seen && (events[i].at ?? 0) < job.at - 30)) return;
  let summary = "";
  for (const e of events.slice(i + 1)) {
    if (["error", "budget", "locked", "user"].includes(e.kind)) {
      finish("");
      return;
    }
    if (e.kind === "text") summary = e.text;
    if (e.kind === "stats" || (e.kind === "status" && e.text === "idle")) {
      finish(summary);
      return;
    }
  }
}
onReconnect(() => {
  if (job) control({ t: "chat_history", session: job.session, before: null }).catch(() => {});
});

export function resetHandoff() {
  job = null;
  ready.clear();
  pickFor.clear();
  idleFor = null;
}
