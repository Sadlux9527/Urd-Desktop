// 定时任务到没到点（对应原版 app.js 的 scheduleDue），纯判断；到点后怎么跑见 auto.ts。
/** 最近一次运行：开始时间（毫秒）、开的对话、结果。sent 是发出了、还没等到结束（Urd 中途关了也停在这） */
export interface ScheduleRun {
  at: number;
  day?: string;
  account?: string;
  session?: string;
  state: "sent" | "done" | "error" | "stopped" | "failed" | "deferred" | "skipped";
  note?: string;
  delayedBy?: string;
}
export interface Schedule {
  id: string;
  n: string;
  v: string;
  folder?: string;
  at: string;
  days: "daily" | "weekdays";
  on: boolean;
  last?: string;
  run?: ScheduleRun;
  runs?: ScheduleRun[];
}

export const runHistory = (s: Schedule) => s.runs ?? (s.run ? [s.run] : []);
export function pushScheduleRun(s: Schedule, run: ScheduleRun): Schedule {
  const prev = runHistory(s);
  // 延后、补跑或跳过是同一天的同一次任务。
  const replace = prev[0]?.state === "deferred" && prev[0].day === run.day;
  const runs = [run, ...prev.slice(replace ? 1 : 0)].slice(0, 10);
  return { ...s, run, runs, last: run.state === "deferred" ? s.last : (run.day ?? s.last) };
}
export const skipReason = (reason?: string) =>
  reason ? `${reason}，已超过 2 小时补跑时间` : "错过运行时间已满 2 小时";
export const runFailed = (run: ScheduleRun) => ["error", "failed", "skipped"].includes(run.state);
export const runText = {
  sent: "发出了",
  done: "跑完了",
  error: "出错",
  stopped: "被停下",
  failed: "没发出去",
  deferred: "已延后",
  skipped: "已跳过",
};

const two = (n: number) => String(n).padStart(2, "0");
export const dayKey = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/** 一天一次；错过两小时以内还补，再久就等明天 */
function lateness(s: Schedule, now: Date) {
  if (!s.on || !s.v?.trim() || !/^\d{1,2}:\d{2}$/.test(s.at || "") || s.last === dayKey(now)) return -1;
  if (s.days === "weekdays" && (now.getDay() === 0 || now.getDay() === 6)) return -1;
  const [h, m] = s.at.split(":").map(Number),
    due = new Date(now);
  due.setHours(h, m, 0, 0);
  return now.getTime() - due.getTime();
}
export const scheduleMissedToday = (s: Schedule, now: Date) => lateness(s, now) >= 2 * 3600_000;
export function scheduleDue(s: Schedule, now: Date): boolean {
  const late = lateness(s, now);
  return late >= 0 && late < 2 * 3600_000;
}

/** 下一次什么时候跑：已经到点等着跑的就是今天这次；停用、没写提示、时间不对时没有 */
export function nextRun(s: Schedule, now: Date): Date | null {
  if (!s.on || !s.v?.trim() || !/^\d{1,2}:\d{2}$/.test(s.at || "")) return null;
  const [h, m] = s.at.split(":").map(Number);
  for (let d = 0; d <= 7; d++) {
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, h, m);
    if (s.days === "weekdays" && (t.getDay() === 0 || t.getDay() === 6)) continue;
    if (d === 0 && !(t > now || scheduleDue(s, now))) continue;
    if (d === 0 && s.last === dayKey(now)) continue;
    return t;
  }
  return null;
}
