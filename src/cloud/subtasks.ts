// 助手之间交任务（内核的 ask_agent）开出来的对话。服务器拿它的第一条消息当标题，开头是固定的一句：
//   (A task handed to you by Claude, from another conversation of this user. …)
//   (A review asked of you by Claude, from another conversation of this user, …)
// 列表里的标题截到 60 个字，正好停在这句中间，后面交代的任务看不到。对话列表里也没有父对话字段，
// 所以只能从这句开头认出「是别的对话交来的」，认不出是哪一个交的。见 docs/计划/侧栏收起子任务.md。

const HANDED = /^\(A (task handed to you|review asked of you) by ([^,()\n]{1,40}), from another/;

/** 是别的对话交来的任务（只认实测过的两种开头；截在这之前的、改过名的都当普通对话） */
export function isHandedTask(title: string | null | undefined): boolean {
  return HANDED.test((title ?? "").trimStart());
}

/** 给人看的短标题：「Claude 交来的任务」「Claude 请你复核」；不是交来的返回 null */
export function handedLabel(title: string | null | undefined): string | null {
  const m = HANDED.exec((title ?? "").trimStart());
  if (!m) return null;
  return m[1].startsWith("task") ? `${m[2].trim()} 交来的任务` : `${m[2].trim()} 请你复核`;
}
