// 发出去的消息要等服务器确认（accepted）。连接断了自己不知道时，写进去的就丢了，所以没确认的留着：
// 3 秒没确认先查一下连接，重连后再发一次（服务器按 id 去重），3 分钟还没到就把文字还给人。
// 规则照原版 app.js 的 unacked / resendUnacked。只有 Cloud 的服务器会回确认，desk 不走这里。
// 比原版多三样：正在重连时先留着、连上再发；确认之后一直留到那条消息真的出现（服务器收下以后还可能不办，见 REFUSED）；
// 1 秒还没出现就显示在输入框上方（components/Outbox.tsx），不然输入框清空了、对话里又没有，看着像没发出去。
import { create } from "zustand";
import { transport, isCoreMode } from "../bridge";
import { isPictureTitle } from "../title";
import { isOnline, newId } from "./files";

const GIVE_UP = 3 * 60_000;
const SHOW_AFTER = 1000;
/** 从哪里发的：主输入框、分屏右侧、别处（@ 另一个对话之类）。没送到时文字还到哪里。 */
export type SentFrom = "main" | "split" | "other";
export interface Unacked {
  msg: any;
  typed: string;
  at: number;
  account: string;
  from: SentFrom;
  sent?: boolean;
  background?: boolean;
  after?: number;
  skip?: number;
  /** 「从这里重来」：没有 id 也没有确认，不能自动重发，断了线就还给人 */
  rewind?: { session: string; at: string | null; text: string; atMs: number; fork?: boolean };
}
export interface Waiting extends Unacked {
  onRefused?: (why: string) => void;
  id: string;
  /** 写的时候没连上，还没发出去过 */
  held?: boolean;
  sending?: boolean;
  /** 服务器确认收到了，那条消息还没出现 */
  accepted?: boolean;
  /** 等久了，显示出来 */
  shown?: boolean;
}
/** 按发出的先后排 */
export const useOutbox = create<{ list: Waiting[]; returnNotes: Record<string, string[]> }>(() => ({
  list: [],
  returnNotes: {},
}));
export const sendScope = (account: string, session: string | null) => `${account}::${session || "__new__"}`;
export function rememberReturnNote(scope: string, line: string) {
  useOutbox.setState(({ returnNotes }) => ({
    returnNotes: { ...returnNotes, [scope]: [...(returnNotes[scope] || []), line] },
  }));
}
const all = () => useOutbox.getState().list;
const find = (id: string) => all().find((u) => u.id === id);
const patch = (id: string, p: Partial<Waiting>) =>
  useOutbox.setState({ list: all().map((u) => (u.id === id ? { ...u, ...p } : u)) });
const drop = (u: Waiting) => {
  useOutbox.setState({ list: all().filter((x) => x.id !== u.id) });
  return u;
};
const creationListeners = new WeakMap<object, (session: string) => void>();
const historyHeads = new Map<string, number>();
const liveUsers = new Map<string, Map<string, number>>();
const forget = (id: string) => {
  if (isCoreMode) void transport.invoke("core_forget_send", { id }).catch(() => {});
};

/** 写的时候停在哪个对话里；新对话是 null */
export const whereOf = (u: Unacked): string | null => u.rewind?.session ?? u.msg.session ?? null;
const startsNew = (u: Unacked) => !!u.rewind || !u.msg.session;
/** 带图的消息传得慢：按 50 KB/s 多给些时间。没传完就查连接的话，核心会把好好的连接当成断了。 */
const extra = (u: Unacked) =>
  (u.msg.images || []).reduce((n: number, i: { data?: string }) => n + (i.data?.length || 0), 0) / 50;
const expired = (u: Unacked) => Date.now() - u.at >= GIVE_UP + extra(u);

/** head：发的时候已经拉到的历史末尾；这个对话的历史一页都还没到就是 undefined，之后到的旧历史分不清先后，不拿来核销 */
function sendCursor(account: string, session: string | null, text: string, head?: number) {
  const scope = sendScope(account, session),
    seen = historyHeads.get(scope);
  const after = head === undefined && seen === undefined ? undefined : Math.max(head ?? 0, seen ?? 0);
  return { after, skip: liveUsers.get(scope)?.get(text) || 0 };
}

function watch(u: Waiting) {
  setTimeout(() => {
    if (find(u.id)) patch(u.id, { shown: true });
  }, SHOW_AFTER);
  setTimeout(
    () => {
      const x = find(u.id);
      if (x && !x.accepted && !x.held) transport.invoke("probe_link").catch(() => {});
    },
    3000 + extra(u),
  );
}

export function dismissReturnNote(scope: string) {
  const { returnNotes } = useOutbox.getState();
  if (returnNotes[scope]) {
    const notes = { ...returnNotes };
    delete notes[scope];
    useOutbox.setState({ returnNotes: notes });
  }
}

function onSent(u: Waiting) {
  if (!u.background) dismissReturnNote(sendScope(u.account, whereOf(u)));
  watch(u);
}

const sendTracked = (entry: Unacked, hold: boolean) =>
  isCoreMode
    ? transport.invoke<boolean>("core_send_tracked", { entry, hold })
    : transport.invoke("control", { msg: entry.msg }).then(
        () => true,
        (e) => {
          if (hold && /not connected|尚未连接/i.test(String(e?.message || e))) return false;
          throw e;
        },
      );

interface SendOptions {
  hold: boolean;
  isActive: () => boolean;
  head?: number;
  onCreated?: (session: string) => void;
  onRefused?: (why: string) => void;
}

/** hold：正在重连，连不上时留着等连上再发，不报错 */
export async function sendAcked(
  msg: any,
  typed: string,
  account: string,
  from: SentFrom,
  { hold, isActive, onCreated, onRefused, head }: SendOptions,
) {
  const id = newId("m");
  msg = { ...msg, id };
  if (onCreated) creationListeners.set(msg, onCreated);
  const at = Date.now();
  const entry: Unacked = { msg, typed, at, account, from, ...sendCursor(account, msg.session, msg.text, head) };
  if (onRefused) entry.background = true;
  const u: Waiting = { ...entry, id, sending: true, onRefused };
  useOutbox.setState({ list: [...all(), u] });
  try {
    const sent = await sendTracked(entry, hold);
    if (sent === false) {
      patch(id, { sent: false, held: true, sending: false, shown: true });
      const pending = find(id);
      if (pending && isActive() && isOnline()) resend(pending); // 刚好在这一下连上了
    } else {
      patch(id, { sent: true, sending: false });
      onSent(u);
    }
  } catch (e) {
    drop(u);
    throw e;
  }
}
export async function sendRewind(
  msg: any,
  typed: string,
  account: string,
  rewind: NonNullable<Unacked["rewind"]>,
  from: "main" | "other",
  onCreated?: (session: string) => void,
) {
  if (onCreated) creationListeners.set(msg, onCreated);
  const u: Waiting = { msg, typed, at: Date.now(), account, from, rewind, id: newId("r") };
  useOutbox.setState({ list: [...all(), u] });
  try {
    await transport.invoke("control", { msg });
  } catch (e) {
    drop(u);
    throw e;
  }
  onSent(u);
}
export function restoreUnacked(entries: Unacked[]) {
  useOutbox.setState({
    list: entries.map((e) => ({ ...e, id: e.msg.id, shown: true, held: e.sent === false })).sort((a, b) => a.at - b.at),
  });
}
export const onAccepted = (id: string) => patch(id, { accepted: true });

function landed(u: Waiting) {
  if (!u.rewind && !u.accepted) forget(u.id);
  return drop(u);
}

const pendingUsers = (account: string, session: string) =>
  all().filter((u) => u.account === account && !u.held && !startsNew(u) && u.msg.session === session);

function recognizeUser(mine: Waiting[], match?: Waiting) {
  const skips = new Map(mine.filter((u) => u.id !== match?.id).map((u) => [u.id, (u.skip || 0) + 1]));
  if (skips.size) {
    useOutbox.setState({ list: all().map((u) => (skips.has(u.id) ? { ...u, skip: skips.get(u.id) } : u)) });
    if (isCoreMode)
      void transport.invoke("core_update_send_skips", { skips: Object.fromEntries(skips) }).catch(() => {});
  }
  if (match) landed(match);
}

/** 那条消息出现在对话里了。 */
export function onLanded(account: string, session: string, text: string) {
  const scope = sendScope(account, session);
  const users = liveUsers.get(scope) || new Map<string, number>();
  users.set(text, (users.get(text) || 0) + 1);
  liveUsers.set(scope, users);
  const mine = pendingUsers(account, session).filter((u) => u.msg.text === text);
  recognizeUser(mine, mine.find((u) => u.accepted) || mine[0]);
}
/** created 的 text 是服务器拿第一条消息起的标题（截短过）：这条消息是不是以它开头 */
export function opensWith(text: string | null | undefined, title: string) {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const t = flat(title);
  return !!t && text != null && flat(text).startsWith(t);
}
type TitleOf = (session: string) => string | undefined;
function matchesOpening(u: Waiting, title: string, titleOf: TitleOf) {
  return (
    opensWith(u.msg.text, title) ||
    (!!u.rewind && opensWith(titleOf(u.rewind.session), title)) ||
    (isPictureTitle(title) && !u.msg.text?.trim() && !!u.msg.images?.length)
  );
}
/** 发件箱里有没有开新对话、以这个标题开头的消息（分辨 created 是不是这边发的）。
 *  重来、分叉第 2 轮起第一条还是原对话的，新分支的标题可能照旧：原对话的标题也算 */
export function hasNewOpening(account: string, title: string, titleOf: TitleOf) {
  return all().some((u) => u.account === account && startsNew(u) && !u.held && matchesOpening(u, title, titleOf));
}
/** 新对话建好了。返回它是哪条消息开的 */
export function onCreated(account: string, session: string, title: string, titleOf: TitleOf): Waiting | undefined {
  const mine = all().filter((u) => u.account === account && startsNew(u) && !u.held);
  const matches = mine.filter((x) => matchesOpening(x, title, titleOf));
  const exact = matches.filter((x) => x.msg.text === title);
  // 标题为空或被改写时，后台任务不能靠确认顺序抢走前台对话。
  const candidates = exact.length ? exact : matches.length ? matches : mine.filter((x) => !x.background);
  const u = candidates.find((x) => x.accepted) || candidates[0];
  if (!u) return;
  const cb = creationListeners.get(u.msg);
  creationListeners.delete(u.msg);
  landed(u);
  cb?.(session);
  return u;
}
/** 重连、打开对话时拿到的历史里已经有那条了 */
export function onHistoryUsers(
  account: string,
  session: string,
  events: { kind: string; text?: string; id?: number }[],
) {
  const scope = sendScope(account, session);
  const prev = historyHeads.get(scope);
  const head = events.reduce((max, { id }) => Math.max(max, id || 0), prev ?? 0);
  if (head === prev) return;
  historyHeads.set(scope, head);
  liveUsers.delete(scope);

  const waiting = pendingUsers(account, session);
  if (!waiting.length) return;
  // 服务器收下的那条更可能就是历史里新出现的这条，和实时到达时一样先认它
  const pending = [...waiting.filter((u) => u.accepted), ...waiting.filter((u) => !u.accepted)];
  const users = events
    .flatMap(({ kind, id, text }) => (kind === "user" && id ? [{ id, text }] : []))
    .sort((a, b) => a.id - b.id);
  const claimed = new Set<number>();
  for (const { id } of pending) {
    const u = find(id)!;
    if (u.after === undefined) continue;
    // 旧记录也占 skip，但重叠页不能再认一次。
    const record = users.filter((r) => r.text === u.msg.text && r.id > u.after!)[u.skip || 0];
    if (!record || record.id <= (prev ?? 0) || claimed.has(record.id)) continue;
    claimed.add(record.id);
    recognizeUser(
      pendingUsers(account, session).filter(
        (x) => x.msg.text === u.msg.text && x.after !== undefined && x.after < record.id,
      ),
      u,
    );
  }
}
/** 一轮结束：服务器收下的都办完了 */
export function onIdle(account: string, session: string) {
  for (const u of all()) if (u.account === account && u.accepted && u.msg.session === session) drop(u);
}

// 服务器收下以后又说不办的原话（官方仓 docs/limits-errors.md「对话」）。别的错误是这一轮里出的，消息已经在对话里了。
const REFUSED =
  /^(the message is too long|at most \d+ images|images must be|an image is larger|unknown model|\d+ conversations are already working|the model or effort can change|this conversation is working on another|no such conversation|this device has used its|the service is locked|paused:|the server is busy|too many messages are waiting|no Claude Code sign-in|the administrator has paused|[A-Z][\w ()-]*? is not (?:offered on this server|signed in)|this is only available in a conversation with Claude)/;
export const isRefusal = (text: string) => REFUSED.test(text);
/** 服务器不办这条：返回它，把字还给人。后台任务先于设置页认领自己的错误。 */
export function onRefused(account: string, session: string, text: string, backgroundOnly = false): Waiting | undefined {
  if (!isRefusal(text)) return;
  const u = all().find(
    (x) => x.account === account && (x.accepted || x.rewind) && (session ? whereOf(x) === session : startsNew(x)),
  );
  if (backgroundOnly && !u?.background) return;
  return u && drop(u);
}

/** 不等了，拿回来改。只给还没发出去过的用 */
export function takeBack(id: string, account: string): Waiting | undefined {
  const u = find(id);
  if (!u?.held || u.sending || u.account !== account) return;
  forget(id);
  return drop(u);
}
/** 断线时还没等到新对话的「从这里重来」：不知道送到没有，也不能重发 */
export const lostRewinds = (account: string): Waiting[] =>
  all()
    .filter((u) => u.account === account && u.rewind)
    .map(drop);

function resend(u: Waiting) {
  const { id, msg, typed, at, account, from } = u;
  const cursor = u.held ? sendCursor(account, msg.session, msg.text, u.after) : { after: u.after, skip: u.skip };
  patch(id, { ...cursor, held: false, sending: true });
  // 已经入队过的记录 Rust 还在等确认，不要用重发重新建立已确认的记录。
  const sent =
    u.sent === false
      ? sendTracked({ msg, typed, at, account, from, background: u.background, ...cursor }, true)
      : transport.invoke("control", { msg }).then(() => true);
  void sent.then(
    (queued) => {
      patch(id, { sending: false, held: queued === false && u.held, sent: queued || u.sent });
      if (queued !== false) onSent(u);
    },
    () => {
      // IPC 报错不一定代表没入队；不能再把这条当作从未发过。
      patch(id, { sending: false });
      watch(u);
    },
  );
}
/** 重连后再发一次。哪个账号写的，只在那个账号里重发。 */
export function resendUnacked(account: string, refreshing: ReadonlySet<string> = new Set()) {
  const pending = all().filter((u) => u.account === account && !u.accepted && !u.rewind && !u.sending && !expired(u));
  if (isCoreMode) {
    for (const session of new Set(pending.map((u) => u.msg.session).filter(Boolean))) {
      if (!refreshing.has(session))
        void transport.invoke("control", { msg: { t: "chat_history", session } }).catch(() => {});
    }
  }
  // ChatRecord.id is a transcript cursor. Only accepted carries the send ID.
  pending.forEach(resend);
}
export function watchUnacked(activeAccount: () => string, giveUp: (u: Waiting) => void) {
  const sweep = () => {
    const account = activeAccount();
    for (const u of all()) {
      if (!expired(u)) continue;
      // 收到了但一直没出现（事件漏了）：只把提示收起来，再发就重复了
      if (u.accepted) {
        if (Date.now() - u.at > 10 * 60_000) drop(u);
        continue;
      }
      if (u.account !== account || u.sending) continue;
      drop(u);
      if (!u.rewind) forget(u.id);
      giveUp(u);
    }
  };
  setInterval(sweep, 5000);
  return sweep;
}
