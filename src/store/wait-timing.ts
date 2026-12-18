import { avgTtft, noteTtft } from "../ctx-stats";

/* 照 DSH chat-wait/wait-state.ts：等待行「想得比较久」的门槛（12-02 起不再直接喊暂未响应，见 Chat.tsx Working）是本会话平均首字时间的两倍，最少 10 秒。
   首字时间 = 轮到模型（发出消息 / 工具结果回来）到它第一次出声（思考、回答、调工具）之间的间隔。 */
export const WAIT_OVERTIME_MS = 10_000;
/** 轮到模型的那一刻：之后它出声之前都在等它。 */
export const MOVE_TO_MODEL = new Set([
  "user",
  "send",
  "tool_result",
  "tool_error",
  "agent_done",
  "answer",
  "compaction",
  "step_done",
]);
const FIRST_TOKEN = new Set([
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
export function noteFirstToken(session: string, prevKind: string, prevAt: number, kind: string) {
  if (!MOVE_TO_MODEL.has(prevKind) || !FIRST_TOKEN.has(kind)) return;
  const gap = Date.now() - prevAt;
  if (gap <= 0 || gap > 10 * 60_000) return;
  noteTtft(session, gap);
}
export function overtimeMargin(session: string | null): number {
  return Math.max(2 * avgTtft(session), WAIT_OVERTIME_MS);
}
