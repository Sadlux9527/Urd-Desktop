// Windows 上让模型用 Git Bash 跑命令（决策 0064）。
// 核心的 exec 在 Windows 上默认是 Windows PowerShell 5.1：吃掉参数里的引号、管道里的中文变成 ?、不认 &&。
// 装了 Git Bash 时 exec 多一个 shell 参数，传 "bash" 就没有这些坑，可模型默认不选它。
// Urd 发消息没有单独的系统提示，能让每个对话都带上一句话的只有长期指令（服务器上的全局 CLAUDE.md），所以补在那里。
import { isCoreMode, readParentPrefs } from "./bridge";
import { IS_WIN } from "./paths";

export const BASH_HINT_MARK = "<!-- urd:windows-bash -->";
export const BASH_HINT = [
  BASH_HINT_MARK,
  "## Windows 上跑命令",
  '在 Windows 电脑上，如果 exec 有 shell 参数，一律传 shell: "bash"（Git Bash），按 bash 写命令；没有这个参数（没装 Git Bash）才用默认的 PowerShell。',
].join("\n");

export const hasBashHint = (text: string) => text.includes(BASH_HINT_MARK);

/** 补在原文末尾，原文不动；已经有了就返回 null */
export function withBashHint(text: string): string | null {
  if (hasBashHint(text)) return null;
  const body = text.trimEnd();
  return `${body ? body + "\n\n" : ""}${BASH_HINT}\n`;
}

// 补过的账号记在这台电脑上：用户删掉那段以后不再补回去
const KEY = "urd-bash-hint";
const doneList = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const isDone = (account: string) => doneList().includes(account);
const markDone = (account: string) => {
  if (isDone(account)) return;
  try {
    localStorage.setItem(KEY, JSON.stringify([...doneList(), account]));
  } catch {
    /* */
  }
};

/**
 * 现在是哪个账号。内置核心还在跑时刷新主窗口，快照里的「上线」比 store 读完设置来得早，store 里的 active 还是空的；
 * 和 connection.ts 补发未确认消息一样，直接问核心。上线和收到回包两处都用它，免得两边对不上。
 */
export const hintAccount = (storeActive: string) =>
  String((isCoreMode ? readParentPrefs()?.active : storeActive) || "");

let waiting: string | null = null;

/** 账号上线时调：Windows 上这个账号在这台电脑上还没补过，就去读一次长期指令 */
export function askBashHint(account: string, fetch: () => void) {
  if (!IS_WIN || !account || isDone(account)) return;
  waiting = account;
  fetch();
}

/**
 * 收到长期指令时调。正等着这个账号的，就看要不要补：要补返回补好的全文，交给 save 存回服务器，存好了才记下；
 * 已经有这段（别的电脑补过）直接记下。返回 null 表示不用动。
 */
export function answerBashHint(account: string, text: string, save: (next: string) => Promise<unknown>): string | null {
  if (!waiting || waiting !== account) return null;
  waiting = null;
  const next = withBashHint(text);
  if (next === null) {
    markDone(account);
    return null;
  }
  save(next).then(
    () => markDone(account),
    () => {},
  );
  return next;
}
