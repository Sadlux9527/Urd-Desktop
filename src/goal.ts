// /goal：Claude Code 自带的命令（设一个完成条件，每轮结束由小模型判断，没满足就自动接着干）。
// 真正的循环和评估都在服务器上的 Claude Code 里跑，这里只做三件事：
//   1. 把 /goal 原样发过去；
//   2. 本地记一份「哪个对话设了什么目标、什么时候设的」，在输入框上方显示 ◎ 条；
//   3. 限制一个并发：账号同一时间只能跑一个对话（2026-11-30 实测，另一个对话发出去会被静默丢掉），
//      所以有别的对话在跑时不让设目标，同一时间也只保留一个目标。
import { create } from "zustand";
import { useC2 } from "./store";
import { accountWorkSignal } from "./cloud/files";
import { listTitle } from "./title";

export const GOAL_MAX = 4000; // 官方文档：条件最多 4000 字
const KEY = "c2-refresh-goal";
const CLEAR = new Set(["clear", "stop", "off", "reset", "none", "cancel"]);

export interface Goal {
  session: string;
  cond: string;
  since: number;
}

type G = { goal: Goal | null; set(g: Goal | null): void };
const load = (): Goal | null => {
  try {
    const g = JSON.parse(localStorage.getItem(KEY) || "null");
    return g?.session && g.session !== "__new__" ? g : null;
  } catch {
    return null;
  }
};
export const useGoal = create<G>((set) => ({
  goal: load(),
  set(g) {
    try {
      if (g) localStorage.setItem(KEY, JSON.stringify(g));
      else localStorage.removeItem(KEY);
    } catch {
      /* 存不下就只留在内存里 */
    }
    set({ goal: g });
  },
}));

// 对话被删掉就把目标一起去掉
useC2.subscribe((s, prev) => {
  const g = useGoal.getState().goal;
  if (!g) return;
  if (s.sessions.length && prev.sessions.some((c) => c.id === g.session) && !s.sessions.some((c) => c.id === g.session))
    useGoal.getState().set(null);
});

export const fmtSince = (ms: number) => {
  const m = Math.floor(ms / 60_000);
  return m < 1 ? "不到 1 分钟" : m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
};

/** 处理一条以 /goal 开头的输入。返回 false 表示没发出去（已经在对话里说明原因）。 */
export async function runGoal(arg: string): Promise<boolean> {
  const c2 = useC2.getState();
  const cur = c2.current;
  // 记录里的对话不在当前列表里（客户端没开时被删了，或是另一个账号的）就当没有目标，不拿它挡新目标；
  // 记录先留着，设新目标时自然盖掉，切回那个账号 ◎ 条还在
  const saved = useGoal.getState().goal;
  const g = saved && (saved.session === cur || c2.sessions.some((c) => c.id === saved.session)) ? saved : null;
  const cond = arg.trim();
  const titleOf = (id: string) => listTitle(c2.sessions.find((c) => c.id === id)?.title, "另一个对话");

  // /goal clear（及别名）：清本地记录，并让 Claude Code 也清掉
  if (CLEAR.has(cond.toLowerCase())) {
    if (g && g.session === cur) useGoal.getState().set(null);
    if (!cur) {
      c2.localNote("这个新对话还没有目标。");
      return false;
    }
    await c2.send("/goal clear", []);
    return true;
  }

  // /goal：看状态。新对话里没什么可看的，在已有对话里交给 Claude Code 回答
  if (!cond) {
    if (!cur) {
      c2.localNote(
        g
          ? `目标在对话「${titleOf(g.session)}」里：${g.cond}`
          : "现在没有目标。用法：/goal <完成条件>，/goal clear 取消。",
      );
      return false;
    }
    await c2.send("/goal", []);
    return true;
  }

  // /goal <条件>：设目标
  if (cond.length > GOAL_MAX) {
    c2.localNote(`条件太长：${cond.length} 字，最多 ${GOAL_MAX} 字。`, "warn");
    return false;
  }
  const busy = c2.sessions.find((c) => c.running && c.id !== cur);
  if (busy) {
    c2.localNote(
      `对话「${listTitle(busy.title, busy.id)}」正在运行。账号同一时间只能跑一个对话，等它结束或停掉后再设目标。`,
      "warn",
    );
    return false;
  }
  if (g && g.session !== cur) {
    c2.localNote(
      `对话「${titleOf(g.session)}」里还有一个目标，同一时间只跑一个。先到那个对话里发 /goal clear，或点输入框上方 ◎ 条里的「清除」。`,
      "warn",
    );
    return false;
  }
  const account = accountWorkSignal(),
    since = Date.now();
  let sent = false,
    destination: string | undefined;
  const apply = () => {
    if (sent && destination && !account.aborted) useGoal.getState().set({ session: destination, cond, since });
  };
  await c2.send("/goal " + cond, [], cur, undefined, (session) => {
    destination = session;
    apply();
  });
  sent = true;
  apply();
  return true;
}

/** ◎ 条上的「清除」：不管目标在哪个对话里，都发 /goal clear 过去。 */
export async function clearGoal() {
  const g = useGoal.getState().goal;
  if (!g) return;
  const c2 = useC2.getState();
  const busy = c2.sessions.find((c) => c.running && c.id !== g.session);
  if (busy) {
    c2.localNote(
      `对话「${listTitle(busy.title, busy.id)}」正在运行，现在发不出 /goal clear（同一时间只能跑一个对话），等它结束再清。`,
      "warn",
    );
    return;
  }
  useGoal.getState().set(null);
  if (g.session === c2.current) await c2.send("/goal clear", []);
  else await c2.sendToSession(g.session, "/goal clear");
}
