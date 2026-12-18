// 内置核心自己要按时做的几件事（用官方核心时由官方窗口做）：把闲置的对话移到这台电脑、核对两边都有的对话、
// 每日备份、定时任务。只在主窗口跑一份；弹出窗口和预览里没有。
import { control, readParentPrefs, transport, writeParentPrefs } from "../bridge";
import { listLocal, reconcile } from "../cloud/convs";
import { keepRecent } from "../cloud/local";
import { isOnline } from "../cloud/files";
import { getAttentionPrefs, reportAttention } from "../attention";
import { cloudOn, useC2 } from "../store";
import { backup } from "./local-backup";
import { serverText } from "../cloud/settings";
import {
  dayKey,
  pushScheduleRun,
  runHistory,
  scheduleDue,
  scheduleMissedToday,
  skipReason,
  type Schedule,
  type ScheduleRun,
} from "./schedule";
import { isOtherAgent } from "../cloud/agents";

const st = () => useC2.getState();

// ---- 移到这台电脑 ----
/** 没移成的，这次连着的时候不再试；重新上线再来 */
const failed = new Set<string>();
export async function moveTick() {
  const s = st(),
    p = readParentPrefs() || {},
    minutes = Number(s.usage?.move_min) || 0;
  if (!minutes || p.autoMove === false || !isOnline() || s.convMove || !cloudOn(s) || !s.prefs.me) return;
  const before = Date.now() / 1000 - minutes * 60,
    pinned: string[] = p.pinned || [];
  // 最近用过的几个（按侧栏的全部对话算，本机的也算一个）留在云端：隔几小时、几天回来接着聊的不用整份来回搬
  const recent = new Set(
    [...s.sessions]
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, keepRecent())
      .map((c) => c.id),
  );
  // 其他助手的对话只能在云端（cloud/agents.ts），服务器不让搬
  // 开着的、分屏里的也不移：人还在看，移走了再发消息就要整份传回来
  const next = s.sessions
    .filter(
      (c) =>
        !recent.has(c.id) &&
        c.id !== s.current &&
        c.id !== s.splitSession &&
        !c.local &&
        !c.project_id &&
        !c.running &&
        !isOtherAgent(c) &&
        c.updated_at < before &&
        !pinned.includes(c.id) &&
        !failed.has(c.id),
    )
    .sort((a, b) => a.updated_at - b.updated_at)[0];
  if (!next) return;
  // 确认已送到服务器时，下一份列表还在途中。磁盘上已经有完整包就留给对账。
  const local = await listLocal(s.prefs.me);
  if (local.some((c) => c.id === next.id) || st().prefs.me !== s.prefs.me || st().convMove) return;
  if (await s.moveConvHere(next.id, true)) setTimeout(moveTick, 2000);
  else failed.add(next.id);
}

let checking = false;
/** 本机和服务器都有的：问服务器留哪份 */
async function reconcileAll(there: Set<string>) {
  const me = st().usage?.me || st().prefs.me;
  if (checking || !me || !isOnline()) return;
  checking = true;
  try {
    const both = (await listLocal(me)).filter((c) => there.has(c.id));
    let done = 0;
    for (const c of both) {
      if ((st().usage?.me || st().prefs.me) !== me) return;
      if (st().convMove?.id !== c.id)
        await reconcile(me, c.id).then(
          () => {
            done++;
          },
          (e) => console.warn("[core] 核对本机对话", e),
        );
    }
    if (done) {
      await st().reloadLocal();
      control({ t: "chat_list" }).catch(() => {});
    }
  } finally {
    checking = false;
  }
}

// ---- 定时任务 ----
const emptySchedules: Schedule[] = [];
export const schedules = (): Schedule[] => readParentPrefs()?.schedules || emptySchedules;
const scheduleListeners = new Set<() => void>();
/** 定时任务的设置改了（包括跑完记结果）：设置页用来重读 */
export const onSchedules = (fn: () => void) => {
  scheduleListeners.add(fn);
  return () => {
    scheduleListeners.delete(fn);
  };
};
let writes: Promise<unknown> = Promise.resolve();
/** 改定时任务，一条一条写：每次都读上一次写完的设置，不会拿旧的盖掉新的 */
export const editSchedules = (edit: (all: Schedule[]) => Schedule[]) =>
  (writes = writes
    .catch(() => {})
    .then(async () => {
      await writeParentPrefs({ schedules: edit(schedules()) });
      for (const fn of scheduleListeners) fn();
    }));

/** 迟到的结果只更新对应那次，不能覆盖最新一次。 */
const patchRun = (id: string, at: number, patch: Partial<ScheduleRun>) =>
  editSchedules((all) =>
    all.map((x) => {
      if (x.id !== id) return x;
      const runs = runHistory(x).map((r) => (r.at === at ? { ...r, ...patch } : r));
      return { ...x, runs, run: runs[0] };
    }),
  );

/** 定时任务开的对话：等它这一轮结束，记下结果。Urd 关了就不等了，记录停在「发出了」 */
const watching = new Map<string, { id: string; at: number; ran: boolean }>();
let listening = false;
function watchRuns() {
  if (listening) return;
  listening = true;
  transport.on("c2ly-chat", (v: any) => {
    const w = v?.t === "event" && watching.get(v.session);
    if (!w) return;
    if (v.kind === "status" && v.text === "running") w.ran = true;
    const end =
      v.kind === "error"
        ? v.text === "stopped by the user"
          ? { state: "stopped" as const }
          : { state: "error" as const, note: serverText(String(v.text || "执行出错")).slice(0, 120) }
        : v.kind === "status" && v.text === "idle" && w.ran
          ? { state: "done" as const }
          : null;
    if (!end) return;
    watching.delete(v.session);
    void patchRun(w.id, w.at, end);
  });
}

let starting = false;
export async function runSchedule(task: Schedule) {
  if (starting) return;
  starting = true;
  watchRuns();
  const at = Date.now(),
    day = dayKey(new Date(at)),
    account = st().prefs.active;
  const fail = async (why: string) => {
    await patchRun(task.id, at, { state: "failed", note: why }).catch(() => {});
    reportAttention("error", why, `定时任务“${task.n}”没发出去`, { kind: "openInbox", account });
  };
  try {
    // 先记下今天跑过再发：中途退出也不会再跑一次
    await editSchedules((all) =>
      all.map((x) =>
        x.id !== task.id
          ? x
          : pushScheduleRun(x, {
              at,
              day,
              account,
              state: "sent",
              delayedBy: x.run?.state === "deferred" && x.run.day === day ? x.run.note : undefined,
            }),
      ),
    );
    if (account !== st().prefs.active) throw new Error("准备发送时切换了账号");
    await st().sendBackground(
      task.v,
      task.folder,
      (session) => {
        if (getAttentionPrefs().notifyEnabled && !document.hasFocus())
          transport
            .invoke("notify", {
              title: "Urd",
              body: `定时任务“${task.n}”已开始`,
              sound: false,
              target: { kind: "focusSession", account, session },
            })
            .catch(() => {});
        watching.set(session, { id: task.id, at, ran: false });
        void patchRun(task.id, at, { session });
      },
      fail,
    );
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    await fail(why);
  } finally {
    starting = false;
  }
}
export async function scheduleTick() {
  const s = st(),
    now = new Date(),
    day = dayKey(now),
    account = s.prefs.active;
  const reason =
    !isOnline() || s.status !== "online"
      ? "离线"
      : s.rewind
        ? "正在重来"
        : s.convMove
          ? "正在搬对话"
          : s.sessions.some((c) => c.running)
            ? "有对话在跑"
            : "";
  const update = (x: Schedule): Schedule => {
    const prior = x.run?.state === "deferred" && x.run.day === day ? x.run.note : undefined;
    if (scheduleMissedToday(x, now))
      return pushScheduleRun(x, {
        at: +now,
        day,
        account,
        state: "skipped",
        note: skipReason(prior),
      });
    if (reason && reason !== prior && scheduleDue(x, now))
      return pushScheduleRun(x, {
        at: +now,
        day,
        account,
        state: "deferred",
        note: reason,
      });
    return x;
  };
  if (schedules().some((x) => update(x) !== x)) {
    const skipped: Schedule[] = [];
    await editSchedules((all) =>
      all.map((x) => {
        const next = update(x);
        if (next !== x && next.run?.state === "skipped") skipped.push(next);
        return next;
      }),
    );
    for (const x of skipped)
      reportAttention("error", x.run!.note!, `定时任务“${x.n}”已跳过`, { kind: "openInbox", account });
  }
  if (!reason) {
    const task = schedules().find((x) => scheduleDue(x, now));
    if (task) await runSchedule(task);
  }
}

export function startAuto() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let there: Set<string> | null = null;
  const queueCheck = () => {
    if (!there || timer) return;
    timer = setTimeout(async () => {
      timer = undefined;
      const list = there;
      if (!list || !isOnline() || !(st().usage?.me || st().prefs.me)) return;
      await reconcileAll(list);
      if (there === list) await moveTick();
    }, 4000);
  };
  transport.on("c2ly-chat", (v: any) => {
    if (v?.t !== "sessions") return;
    there = new Set((v.sessions || []).map((c: { id: string }) => c.id));
    queueCheck();
  });
  transport.on("c2ly-usage", queueCheck);
  transport.on("c2ly-status", (raw) => {
    if (String(raw).startsWith("online")) setTimeout(() => void backup(), 3000);
    else {
      clearTimeout(timer);
      timer = undefined;
      there = null;
      failed.clear();
    }
  });
  setInterval(() => void moveTick(), 2 * 60_000);
  setInterval(() => void backup(), 30 * 60_000);
  setInterval(scheduleTick, 30_000);
}
