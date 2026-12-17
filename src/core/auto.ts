// 内置核心自己要按时做的几件事（用官方核心时由官方窗口做）：把闲置的对话移到这台电脑、核对两边都有的对话、
// 每日备份、定时任务。只在主窗口跑一份；弹出窗口和预览里没有。
import { control, readParentPrefs, transport, writeParentPrefs } from "../bridge";
import { listLocal, reconcile } from "../cloud/convs";
import { isOnline } from "../cloud/files";
import { draftBucketOf, useDrafts } from "../drafts";
import { getAttentionPrefs } from "../attention";
import { cloudOn, useC2 } from "../store";
import { backup } from "./local-backup";
import { serverText } from "../cloud/settings";
import { dayKey, scheduleDue, type Schedule, type ScheduleRun } from "./schedule";
import { isOtherAgent } from "../cloud/agents";

const st = () => useC2.getState();
/** 当前对话的输入框里有没写完的东西（分桶见 Composer.tsx 的 draftScope） */
const typing = () => {
  const s = st(), d = draftBucketOf(`${s.prefs.active || ""}::${s.current || "__new__"}`)(useDrafts.getState());
  return !!(d.text.trim() || d.imgs.length || d.atts.length);
};

// ---- 移到这台电脑 ----
/** 没移成的，这次连着的时候不再试；重新上线再来 */
const failed = new Set<string>();
export async function moveTick() {
  const s = st(), p = readParentPrefs() || {}, minutes = Number(s.usage?.move_min) || 0;
  if (!minutes || p.autoMove === false || !isOnline() || s.convMove || !cloudOn(s) || !s.prefs.me) return;
  const before = Date.now() / 1000 - minutes * 60, pinned: string[] = p.pinned || [];
  // 其他助手的对话只能在云端（cloud/agents.ts），服务器不让搬
  const next = s.sessions.filter((c) => !c.local && !c.project_id && !c.running && !isOtherAgent(c) && c.updated_at < before && !pinned.includes(c.id) && !failed.has(c.id)
    && !((c.id === s.current || c.id === s.splitSession) && (typing() || s.handoff))).sort((a, b) => a.updated_at - b.updated_at)[0];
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
      if (st().convMove?.id !== c.id) await reconcile(me, c.id).then(() => { done++; }, (e) => console.warn("[core] 核对本机对话", e));
    }
    if (done) { await st().reloadLocal(); control({ t: "chat_list" }).catch(() => {}); }
  } finally { checking = false; }
}

// ---- 定时任务 ----
export const schedules = (): Schedule[] => readParentPrefs()?.schedules || [];
const scheduleListeners = new Set<() => void>();
/** 定时任务的设置改了（包括跑完记结果）：设置页用来重读 */
export const onSchedules = (fn: () => void) => { scheduleListeners.add(fn); return () => { scheduleListeners.delete(fn); }; };
let writes: Promise<unknown> = Promise.resolve();
/** 改定时任务，一条一条写：每次都读上一次写完的设置，不会拿旧的盖掉新的 */
export const editSchedules = (edit: (all: Schedule[]) => Schedule[]) =>
  (writes = writes.catch(() => {}).then(async () => {
    await writeParentPrefs({ schedules: edit(schedules()) });
    for (const fn of scheduleListeners) fn();
  }));

/** 改最近一次运行的记录；中间又跑了新的一次就不动 */
const patchRun = (id: string, at: number, patch: Partial<ScheduleRun>) =>
  editSchedules((all) => all.map((x) => (x.id === id && x.run?.at === at ? { ...x, run: { ...x.run, ...patch } } : x)));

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
    const end = v.kind === "error" ? (v.text === "stopped by the user" ? { state: "stopped" as const } : { state: "error" as const, note: serverText(String(v.text || "执行出错")).slice(0, 120) })
      : v.kind === "status" && v.text === "idle" && w.ran ? { state: "done" as const } : null;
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
  const at = Date.now();
  try {
    // 先记下今天跑过再发：中途退出也不会再跑一次
    await editSchedules((all) => all.map((x) => (x.id === task.id ? { ...x, last: dayKey(new Date(at)), run: { at, state: "sent" } } : x)));
    st().newChat();
    if (task.folder) st().setPick({ folder: task.folder });
    const account = st().prefs.active;
    await st().send(task.v, [], null, undefined, (session) => {
      if (getAttentionPrefs().notifyEnabled && !document.hasFocus()) transport.invoke("notify", {
        title: "Urd", body: `定时任务“${task.n}”已开始`, sound: false, target: { kind: "focusSession", account, session },
      }).catch(() => {});
      watching.set(session, { id: task.id, at, ran: false });
      void patchRun(task.id, at, { session });
    });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    st().localNote(`定时任务“${task.n}”没有发出：${why}`, "err");
    await patchRun(task.id, at, { state: "failed", note: why }).catch(() => {});
  } finally { starting = false; }
}
function scheduleTick() {
  const s = st();
  if (!isOnline() || s.status !== "online" || s.rewind || s.convMove || s.sessions.some((c) => c.running) || typing()) return;
  const now = new Date(), task = schedules().find((x) => scheduleDue(x, now));
  if (task) void runSchedule(task);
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
    else { clearTimeout(timer); timer = undefined; there = null; failed.clear(); }
  });
  setInterval(() => void moveTick(), 2 * 60_000);
  setInterval(() => void backup(), 30 * 60_000);
  setInterval(scheduleTick, 30_000);
}
