import { create } from "zustand";
import { sendScope, useOutbox, whereOf, type Waiting } from "./cloud/send";
import { isHandedTask } from "./cloud/subtasks";
import { schedules } from "./core/auto";
import { runFailed, type Schedule, type ScheduleRun } from "./core/schedule";
import { useProject } from "./project/store";
import { latestReportsForInbox, selfCheckSnapshot, type SelfCheckReport } from "./selfcheck";
import { useC2 } from "./store";
import type { C2State, Consent, Session } from "./store/types";
import { displayTitle } from "./title";

export { retainPendingCards } from "./inbox-cards";

type Source = Pick<
  C2State,
  "sessions" | "current" | "splitSession" | "consents" | "awaitingSessions" | "unreadSessions"
> & { account: string };
export function inboxSource(s: C2State): Source {
  const { sessions, current, splitSession, consents, awaitingSessions, unreadSessions } = s;
  return { account: s.prefs.active, sessions, current, splitSession, consents, awaitingSessions, unreadSessions };
}

export type Blocking = { key: string; session: string | null } & (
  | { kind: "consent"; consent: Consent }
  | { kind: "waiting"; chat: Session }
  | { kind: "held"; entry: Waiting; title: string }
  | { kind: "returned"; scope: string; lines: string[]; title: string }
  | { kind: "check"; report: SelfCheckReport }
  | { kind: "schedule"; name: string; run: ScheduleRun }
);

const newest = (a: Session, b: Session) => b.updated_at - a.updated_at;
export function deriveInboxItems(
  s: Source,
  outbox: ReturnType<typeof useOutbox.getState>,
  reports: Record<string, SelfCheckReport>,
  dismissed = new Set<string>(),
  tasks: Schedule[] = [],
) {
  const chats = new Map(s.sessions.map((c) => [c.id, c]));
  const title = (id: string | null) => (id ? displayTitle(chats.get(id)?.title, "对话") : "新对话");
  const blocking: Blocking[] = s.consents.map((consent) => ({
    kind: "consent",
    key: `consent:${consent.id}`,
    session: null,
    consent,
  }));
  for (const chat of s.sessions.filter((c) => !c.archived && s.awaitingSessions[c.id]).sort(newest)) {
    blocking.push({ kind: "waiting", key: `waiting:${chat.id}`, session: chat.id, chat });
  }
  for (const entry of outbox.list) {
    if (!entry.held || entry.background || entry.account !== s.account) continue;
    const session = whereOf(entry);
    blocking.push({ kind: "held", key: `held:${entry.id}`, session, entry, title: title(session) });
  }
  const prefix = `${s.account}::`;
  for (const [scope, lines] of Object.entries(outbox.returnNotes)) {
    if (!scope.startsWith(prefix) || !lines.length) continue;
    const session = scope === sendScope(s.account, null) ? null : scope.slice(prefix.length);
    blocking.push({ kind: "returned", key: `returned:${scope}`, session, lines, scope, title: title(session) });
  }
  for (const report of latestReportsForInbox(reports)) {
    if (report.ok || report.account !== s.account || dismissed.has(report.id)) continue;
    const session = report.session && chats.has(report.session) ? report.session : null;
    blocking.push({ kind: "check", key: `check:${report.id}`, session, report });
  }
  for (const { id, n, run } of tasks) {
    if (!run || !runFailed(run) || (run.account && run.account !== s.account)) continue;
    const key = `schedule:${id}:${run.at}`;
    if (!dismissed.has(key))
      blocking.push({
        kind: "schedule",
        key,
        name: n,
        run,
        session: run.session && chats.has(run.session) ? run.session : null,
      });
  }
  const skip = new Set([s.current, s.splitSession, ...blocking.map((x) => x.session)]);
  const unread = s.sessions
    .filter((c) => !c.archived && s.unreadSessions[c.id] && !skip.has(c.id) && !isHandedTask(c.title))
    .sort(newest);
  return { blocking, unread };
}

export const useInbox = create(() => ({
  open: false,
  dismissed: new Set<string>(),
  focus: "",
  focusSeq: 0,
  last: "",
}));

export function closeChatOverlays() {
  const s = useC2.getState();
  s.closeSettings();
  s.closeSearch();
  s.setShortcutsOpen(false);
  s.setBtwOpen(false);
  s.setCrossOpen(null);
  useProject.getState().closePage();
  if (useInbox.getState().open) useInbox.setState({ open: false, focus: "" });
}

export function focusInbox(key = "") {
  closeChatOverlays();
  useInbox.setState((s) => ({ open: true, focus: key, focusSeq: s.focusSeq + 1, last: key }));
}

export function toggleInbox() {
  if (!useInbox.getState().open) closeChatOverlays();
  useInbox.setState((s) => ({ open: !s.open, focus: "" }));
}

export function openInboxChat(session: string | null, last = "") {
  useInbox.setState({ open: false, focus: "", last });
  closeChatOverlays();
  const s = useC2.getState();
  if (session) s.open(session);
  else if (s.current) s.newChat();
}

function currentBlocking() {
  return deriveInboxItems(
    inboxSource(useC2.getState()),
    useOutbox.getState(),
    selfCheckSnapshot().reports,
    useInbox.getState().dismissed,
    schedules(),
  ).blocking;
}
export const getBlockingCount = () => currentBlocking().length;

export function jumpToNextBlocking() {
  const items = currentBlocking();
  if (!items.length) return;
  const { last } = useInbox.getState();
  const at = items.findIndex((x) => x.key === last);
  const start = at < 0 ? items.findIndex((x) => x.session && x.session === useC2.getState().current) : at;
  const next = items[(start + 1) % items.length];
  if (next.session) openInboxChat(next.session, next.key);
  else focusInbox(next.key);
}
