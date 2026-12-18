// 交给 onChat 的报文（服务器、本机归档翻页、导出都照服务器的格式）。只写 store 用到的字段：
// 没列出的 kind、可选字段照原路处理，不在这里做运行时校验。
import type { ChatEvent } from "../timeline";

/** 一页历史。before 空着是首页；导出、摘要要的页也是这个格式，先交 exports.ts 认领 */
export type HistoryReply = {
  t: "history";
  session: string;
  before?: number | null;
  events?: ChatEvent[];
  more?: boolean;
};

/** 实时事件。kind 不止下面几种；text 按 kind 是字符串，或 JSON 文本 */
export type LiveEvent = { t: "event"; kind: string; session?: string; text?: any };

/** 服务器开好了新对话（新建、重来、分叉）：发件箱按它把还没有会话的那一条绑过去 */
export type CreatedEvent = LiveEvent & { kind: "created"; session: string };

/** 回合开始（running）或结束（idle）：发件箱在 idle 时核销这一轮的消息 */
export type StatusEvent = LiveEvent & { kind: "status"; session: string; text: string };
