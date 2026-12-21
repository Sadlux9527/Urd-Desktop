// 会话与时间线的协调入口，各功能共用一个 Zustand store。
import { accountUiDefaults, bindAccount } from "./store/account";
import { createWorkspaceActions } from "./store/workspace";
import { bindActivity, noteToolCall } from "./store/activity";
import { createSessionList } from "./store/session-list";
import { createExports } from "./store/exports";
import { create } from "zustand";
import { bindLocalPaths } from "./localpath";
import { control, isCoreMode, isEmbedded, readParentPrefs, readParentUsage, transport } from "./bridge";
import { Timeline, emptyStats, type ChatEvent, type Item } from "./timeline";
import { reportAttention, reportQuota } from "./attention";
import { quotaAlerts } from "./cloud/resets";
import { splitMessage } from "./attach/format";
import {
  bootMark,
  clearOlderHistory,
  olderForHead,
  olderForPage,
  peekHistoryHead,
  readPage,
  readSessionsCache,
  rebaseOlder,
  rememberOlder,
  samePage,
  savePage,
  type HistoryPage,
} from "./history-cache";
import { clearReadingPositions } from "./chat-scroll";
import { inboxCardId, noteInboxCard, retainPendingCards, useInboxCards } from "./inbox-cards";
import { json } from "./cloud/steps";
import { localEventsPage } from "./cloud/convs";
import type { CloudRecord } from "./cloud/panel";
import { setUploadNote, useUploads } from "./cloud/upload";
import { cloudShell } from "./cloud/shell";
import { keepClaudeModels } from "./cloud/claude-models";
import { onSettingsError, onSettingsMsg, serverText, watchClipboardCode } from "./cloud/settings";
import {
  agentAlertRows,
  agentErr,
  agentForNew,
  agentName,
  agentPick,
  agentsOn,
  askAgentPick,
  canPick,
  fetchAgents,
  isOtherAgent,
  mentionOf,
  onAgents,
  pickNewAgent,
  resetNewAgent,
  useAgents,
  withMention,
} from "./cloud/agents";
import {
  CTX_ADVICE_AT,
  HANDOFF_PROMPT,
  checkIdleAdvice,
  ctxAdvice,
  dropHandoff,
  handoffReady,
  keepSummary,
  noteIdleSession,
  onHandoffEvent,
  onHandoffHistory,
  takePick,
  takeSummary,
  touchIdleSession,
  wantPick,
  watchHandoff,
  withIntro,
} from "./cloud/handoff";
import { asDraftImg, draftBucketOf, useDrafts } from "./drafts";
import { IMAGE_LIMIT } from "./attach/extract";
import {
  hasNewOpening,
  isRefusal,
  onCreated,
  onHistoryUsers,
  onIdle,
  opensWith,
  onLanded,
  onRefused,
  rememberReturnNote,
  restoreUnacked,
  sendAcked,
  sendRewind,
  sendScope,
  takeBack,
  useOutbox,
  watchUnacked,
  whereOf,
  type SentFrom,
  type Unacked,
  type Waiting,
} from "./cloud/send";
import { displayTitle, isPictureTitle, listTitle, titleFromItems } from "./title";
import { isHandedTask } from "./cloud/subtasks";
import { folderDisplayName } from "./sidebar/tree";
import { useUiPrefs } from "./ui-prefs";
import type { Session, MascotMood, C2State, Consent } from "./store/types";
import { folderOf, cloudOn, convCloud, sessionInCloud } from "./store/selectors";
import { save, saved } from "./store/local-cache";
import { createPanelSlice } from "./store/panel";
import { createCloudFilesSlice } from "./store/cloud-files";
import { createUpdateSlice } from "./store/updates";
import { createSettingsSlice } from "./store/settings";
import { saveFailed, settleDraft } from "./edit-drafts";
import { consumePrivateReply, consumeServiceReply } from "./store/service-events";
import { bindConnection, REWIND_MOVED, rewindLost } from "./store/connection";
import { noteFirstToken } from "./store/wait-timing";
import { createStreamBatch } from "./store/stream-batch";
import { createHistoryRequests } from "./store/history-requests";
import type { CreatedEvent, HistoryReply, LiveEvent, StatusEvent } from "./store/chat-messages";
import { desktopText } from "./desktop-text";
import { answerBashHint, hintAccount } from "./windows-bash-hint";

export type {
  SettingsTab,
  ExportFormat,
  SearchTab,
  Session,
  CloudState,
  Consent,
  MascotMood,
  Account,
  Snippet,
  ConsentMode,
  Prefs,
  Rewind,
  ShellRun,
  SwitchJob,
  UpdateNotice,
  CloudDownload,
  Delta,
  UpdateSummary,
  UpdateJob,
  UpdateView,
  CtlJob,
} from "./store/types";
export * from "./store/panel-tabs";
export * from "./store/selectors";
export { WAIT_OVERTIME_MS, MOVE_TO_MODEL, overtimeMargin } from "./store/wait-timing";

let rewindModP: Promise<typeof import("./rewind")> | null = null;
const loadRewind = () => (rewindModP ??= import("./rewind"));
/** 服务器拒绝了长期指令的保存：草稿不再等回执 */
const instSaveRefused = (s: C2State) => {
  if (s.instSaving) saveFailed(`${s.prefs.active}::inst`);
};

const { invoke, on, start } = transport;

let tl: Timeline | null = null;
type PendingSessionNote = { text: string; tone?: "err" | "warn"; handoff?: boolean };
const pendingSessionNotes = new Map<string, PendingSessionNote[]>();
let cachedNotesApplied: { session: string; notes: PendingSessionNote[] } | null = null;
function flushSessionNotes(sid: string) {
  if (!tl || tl.session !== sid) return;
  const queued = pendingSessionNotes.get(sid);
  if (!queued?.length) return;
  pendingSessionNotes.delete(sid);
  for (const n of queued) tl.note(n.text, n.tone, n.handoff);
}
let splitTl: Timeline | null = null;
let splitOldestId: number | undefined;
let splitHead: HistoryPage | null = null;
let splitOlder: HistoryPage | undefined;
let splitPending: Extract<Item, { k: "user" }>[] = [];
let splitPendingId = 0;
let wantNew = false;
const deskCreations: {
  text: string;
  pictureOnly: boolean;
  onCreated?: (session: string) => void;
  onRefused?: (why: string) => void;
}[] = [];
let echoText: string | null = null;
/** 新对话用的助手：created 到时列表里还没有这个对话，「正在启动 …」按发出时选的写 */
let echoAgent = "claude";
let pendingSendSnap: { folder: string; snapId: string } | null = null;
// null 表示本轮未保存快照，结束时不把这一轮的改动记到上一轮。
const turnSnapshots = new Map<string, string | null>();
const SEND_SNAPSHOT_WAIT_MS = 5000;
let oldestId: number | undefined;
let latestHistory: { events: ChatEvent[]; more: boolean } | null = null;
/** 先用本机缓存画出来的那一页（服务器回包到了就清掉）；以及这次打开是什么时候点的，记耗时用 */
let cacheShown: { session: string; events: ChatEvent[] } | null = null;
let openedAt = 0;
let bootMarks = 0;
const mark = (label: string) => {
  if (bootMarks++ < 40) bootMark(label);
};
let flashTimer = 0;
let rewinding = false; // 正在等重来出来的新对话：它的第一条不是对话开头
let rewindSeq = 0;
let shellSeq = 0;
let draftSeq = 0;
let desktopActingTimer = 0;

export const useC2 = create<C2State>((set, get, api) => {
  const sync = (extra?: Partial<C2State>) => {
    if (tl && tl.session === get().current) {
      set({
        items: tl.items,
        todos: tl.todos,
        context: tl.context,
        compactedFrom: tl.compactedFrom,
        stats: tl.stats,
        ...extra,
      });
    } else if (extra) {
      set(extra);
    }
  };
  const syncSplit = (extra?: Partial<C2State>) => {
    if (splitTl && splitTl.session === get().splitSession) {
      set({ splitItems: splitPending.length ? splitTl.items.concat(splitPending) : splitTl.items, ...extra });
    }
  };
  /** 只发了图片的对话，服务器的标题就一个 🖼：跑完或打开时按内容改个名 */
  const namePictureChat = () => {
    const c = get().sessions.find((x) => x.id === tl?.session);
    if (!tl || !c || c.local || c.running || !isPictureTitle(c.title)) return;
    const title = titleFromItems(tl.items);
    if (title) get().rename(c.id, title);
  };
  const removeSplitEcho = (text: string, at?: number) => {
    const i = splitPending.findIndex((item) => item.text === text && (!at || at >= item.at - 60));
    if (i >= 0) splitPending.splice(i, 1);
  };
  const flash = (m: MascotMood, ms = 2600) => {
    clearTimeout(flashTimer);
    set({ flash: m });
    flashTimer = window.setTimeout(() => set({ flash: null }), ms);
  };
  const touch = (kind: string) => set({ lastActivity: Date.now(), lastKind: kind });

  const stream = createStreamBatch({
    timeline: () => (tl && tl.session === get().current ? tl : null),
    sync: (kind, at) => sync(kind ? { lastActivity: at || Date.now(), lastKind: kind } : undefined),
    trackActivity: true,
  });
  const splitStream = createStreamBatch({
    timeline: () => (splitTl && splitTl.session === get().splitSession ? splitTl : null),
    sync: () => syncSplit(),
  });
  const { flush: flushStream, reset: resetStream } = stream;
  const { flush: flushSplitStream, reset: resetSplitStream } = splitStream;

  const appendActivity = bindActivity(set, get);

  /** 没连上，但正在重连：消息先留着，连上自动发 */
  /** 这个对话用的助手叫什么：Claude、ChatGPT、Gemini（通知、/btw 的背景里用） */
  const whoOf = (session: string | null | undefined) =>
    agentName(get().sessions.find((c) => c.id === session)?.agent || "claude");
  const reconnecting = () => ["offline", "connecting", "error"].includes(get().status);
  /** 发消息都走这里。Cloud 的服务器会回确认，没确认的重连后重发；desk 照旧。 */
  const chatSend = (
    msg: any,
    typed: string,
    from: SentFrom,
    onCreated?: (session: string) => void,
    onRefused?: (why: string) => void,
  ) => {
    const s = get();
    if (!cloudOn(s)) {
      const entry = { text: msg.text, pictureOnly: !msg.text?.trim() && !!msg.images?.length, onCreated, onRefused };
      if (!msg.session) deskCreations.push(entry);
      return control({ t: "chat_send", ...msg }).catch((e) => {
        const index = deskCreations.indexOf(entry);
        if (index >= 0) deskCreations.splice(index, 1);
        throw e;
      });
    }
    const page = msg.session ? peekHistoryHead(msg.session, s.prefs.active) : null;
    const head = page ? (page.events.at(-1)?.id ?? 0) : undefined;
    // 其他助手的对话接着发：Claude 的模型和强度只给 Claude，这里换成那个助手自己的（照官方 3e596fc）
    const conv = msg.session ? s.sessions.find((c) => c.id === msg.session) : null;
    if (isOtherAgent(conv))
      msg = { ...msg, model: agentPick("model", conv!.agent!), effort: agentPick("effort", conv!.agent!) };
    return sendAcked(
      { t: "chat_send", ...msg, place: msg.session ? null : (msg.place ?? s.newPlace), ask: s.prefs.askFirst },
      typed,
      s.prefs.active,
      from,
      {
        hold: reconnecting(),
        isActive: () => get().prefs.active === s.prefs.active,
        head,
        onCreated,
        onRefused,
      },
    );
  };
  /** 往已有对话里发一句纯文字（分屏、@ 另一个对话、交接摘要）：用开始发送时主区选的模型和强度，不带图、不开计划模式 */
  const plainText = (s: C2State, session: string, text: string) => ({
    session,
    text,
    model: s.model || null,
    effort: s.effort || null,
    images: [],
    plan: false,
  });
  if (isCoreMode) on("core-outbox", (entries) => restoreUnacked(entries as Unacked[]));
  const clearSendEcho = (u: Waiting) => {
    const session = whereOf(u);
    if ((!session || u.rewind) && echoText === u.msg.text) {
      wantNew = false;
      echoText = null;
      rewinding = false;
      pendingSendSnap = null;
    }
    if (u.msg.text === HANDOFF_PROMPT && session === get().handoff) {
      dropHandoff();
      set({ handoff: null });
    }
  };
  const returnLine = (u: Waiting, why: string) =>
    `${why || "有一条消息没有发出"}${u.msg.images?.length ? "（图片要重新添加）" : ""}，请再发一次：\n${u.typed}`;
  /** 没办成的消息把字和图还给人：还停在原处就放回输入框，不然写成提示。why 空着表示原因已经显示过了。 */
  const giveBack = (u: Waiting, why: string) => {
    if (u.background) {
      u.onRefused?.(why);
      return;
    }
    const s = get(),
      session = whereOf(u);
    if (u.account !== s.prefs.active) return; // 另一个账号写的，不放到这边
    clearSendEcho(u);
    const images: { media_type: string; data: string }[] = u.msg.images || [];
    const line = returnLine(u, why);
    if (u.from === "split" && s.splitSession === session && splitTl) {
      noteSplitReturn(u, line);
      return;
    }
    if (u.from === "main" && session === s.current && (u.typed || images.length)) {
      // 分叉：只把提示条放回去，字和图照普通草稿还（框里有新字时只写成提示、不覆盖）
      if (u.rewind?.fork && !s.rewind) {
        set({
          rewind: { ...u.rewind, text: "", seq: ++rewindSeq },
          draftInsert: { text: u.typed, images, seq: ++draftSeq, lost: why },
        });
        return;
      }
      // 重来的字由 rewind 那一路放进输入框；图接在框里已有的图后面（发出后又贴的新图不能盖掉），放不下的写成要重新添加
      if (u.rewind && !s.rewind) {
        set({ rewind: { ...u.rewind, text: u.typed, seq: ++rewindSeq } });
        let dropped = 0;
        if (images.length)
          useDrafts.getState().setImgs(`${u.account}::${session}`, (prev) => {
            const all = [...prev, ...images.map(asDraftImg)];
            dropped = Math.max(0, all.length - IMAGE_LIMIT);
            return all.slice(0, IMAGE_LIMIT);
          });
        const lost = dropped ? `（${dropped} 张图放不下，要重新添加）` : "";
        if (why || lost) s.localNote(`${why || "有一条消息没有发出"}，文字已放回输入框。${lost}`, "err");
        return;
      }
      set({ draftInsert: { text: u.typed, images, seq: ++draftSeq, lost: why } });
      return;
    }
    if (!session && s.current) {
      s.localNote(`新对话：${line}`, "err");
      return;
    }
    s.localNoteFor(session, line, "err");
  };
  /** 没发成的那条写进分屏：先把攒着的字画上，从分屏发的再撤掉它的回显气泡 */
  const noteSplitReturn = (u: Waiting, line: string) => {
    if (!splitTl) return;
    flushSplitStream();
    if (u.from === "split") removeSplitEcho(u.typed);
    splitTl.note(line, "err");
    syncSplit();
  };
  const showReturnNotes = (timeline: Timeline, account: string) => {
    for (const line of useOutbox.getState().returnNotes[sendScope(account, timeline.session)] || [])
      timeline.note(line, "err");
  };
  const sweepExpired = watchUnacked(
    () => get().prefs.active,
    (u) => {
      if (u.background) {
        u.onRefused?.(u.held ? "未能连接服务器" : "未收到服务器确认，不确定是否送达");
        return;
      }
      clearSendEcho(u);
      const session = whereOf(u),
        scope = sendScope(u.account, session);
      const draft = draftBucketOf(scope)(useDrafts.getState());
      const images: { media_type: string; data: string }[] = u.msg.images || [];
      const why = u.rewind
        ? rewindLost(u.rewind.fork)
        : u.held
          ? "有一条消息几分钟都没送达服务器"
          : "有一条消息没收到服务器确认，不确定是否送达";
      const s = get();
      const canRestore =
        u.from !== "other" &&
        (u.typed || images.length) &&
        !draft.text.trim() &&
        !draft.imgs.length &&
        !draft.atts.length &&
        !draft.carried.length &&
        (!u.rewind || (u.from === "main" && session === s.current && !s.rewind));
      if (canRestore) {
        // 直接占住原会话的草稿桶，同一轮到期的下一条就不会盖掉它。
        useDrafts.getState().patch(scope, (b) => ({ ...b, text: u.typed, imgs: images.map(asDraftImg) }));
        if (u.rewind) set({ rewind: { ...u.rewind, text: u.rewind.fork ? "" : u.typed, seq: ++rewindSeq } });
      }
      const retry = u.held ? "请再发一次" : "重发前请先检查对话";
      const line = canRestore
        ? `${why}，消息已放回输入框，${retry}。`
        : `${why}${images.length ? "（图片要重新添加）" : ""}，${retry}：\n${u.typed}`;
      rememberReturnNote(scope, line);
      if (session && s.current === session && tl) {
        flushStream();
        tl.note(line, "err");
        sync();
      }
      if (session && s.splitSession === session && splitTl) noteSplitReturn(u, line);
    },
  );
  api.subscribe((s, prev) => {
    if (s.prefs?.active && s.prefs.active !== prev?.prefs?.active) sweepExpired();
  });

  // ---- C2 Cloud：保存在这台电脑上的对话 ----
  // 列表合在 sessions 里（local: true）；历史、导出、摘要都读本机文件，再照服务器的格式交给 onChat，后面的路一样。
  const sessionList = createSessionList(set, get, api.subscribe, {
    mark,
    loadHistory: (id) => loadHistory(id),
    queueNote(id, text) {
      const notes = pendingSessionNotes.get(id) || [];
      notes.push({ text });
      pendingSessionNotes.set(id, notes);
    },
  });
  const { account, isLocal, loadLocal } = sessionList;
  const localPage = async (id: string, before: number | undefined, isCurrent: () => boolean) => {
    const page = await localEventsPage(account(), id, before);
    if (!isCurrent()) return;
    onChat({ t: "history", session: id, before, ...page }, true);
  };
  /** 往对话里发东西之前：只在本机的先送回云端。失败时已经在那个对话里写明原因，再抛出来让发送停下。 */
  const ensureOnServer = async (id: string | null | undefined) => {
    if (id && isLocal(id) && !(await get().sendConvBack(id))) throw new Error("对话没能送回云端");
  };

  const history = createHistoryRequests(() => [tl, splitTl]);
  const clearHistoryRequest = history.clear;
  const loadHistory = (id: string, before?: number, automatic = false) => {
    if (!automatic) cancelExportForHistory(id);
    const s = get();
    const main = id === s.current && (!before || before === oldestId) ? tl : null;
    const split = id === s.splitSession && (!before || before === splitOldestId) ? splitTl : null;
    const local = isLocal(id);
    const stillMain = () => main && tl === main && get().current === id && history.owns(main, request);
    const stillSplit = () => split && splitTl === split && get().splitSession === id && history.owns(split, request);
    const failed = (detail: string) => {
      const why = `对话没有加载出来：${detail}`;
      if (main && stillMain()) {
        if (before != null) history.olderFailed(main);
        clearHistoryRequest(main);
        if (before == null && !main.items.some((it) => it.k !== "note")) sync({ loading: false, historyError: why });
        else {
          main.note(why, "err");
          sync({ loading: false });
        }
      }
      if (split && stillSplit()) {
        if (before != null) history.olderFailed(split);
        clearHistoryRequest(split);
        if (before == null && !split.items.some((it) => it.k !== "note"))
          syncSplit({ splitLoading: false, splitHistoryError: why });
        else {
          split.note(why, "err");
          syncSplit({ splitLoading: false });
        }
      }
    };
    const request = history.start([main, split], before, local, failed);
    if (main || split)
      set({
        ...(main ? { loading: true, historyError: "" } : {}),
        ...(split ? { splitLoading: true, splitHistoryError: "" } : {}),
      });
    const source = local
      ? localPage(id, before, () => !!(stillMain() || stillSplit()))
      : control({ t: "chat_history", session: id, before: before ?? null });
    source.catch((e) => failed(e?.message || String(e)));
  };
  /** 主区、分屏往前翻一页。自动翻页不在没进展的游标上重试，也不抢同一对话正在读的导出或摘要；手动翻页照旧取消它们 */
  const loadOlderOf = (id: string, timeline: Timeline | null, before: number, automatic: boolean) => {
    if (automatic && (!timeline || !history.mayAuto(timeline, before) || chatExports.hasHistoryJob(id))) return false;
    loadHistory(id, before, automatic);
    return true;
  };

  let resetChatExports = () => {};
  let cancelExportForHistory = (_id: string) => {};
  const accountState = bindAccount(set, get, {
    cacheAfterLogin: sessionList.cacheAfterLogin,
    loadLocal,
    resetSessionState() {
      turnSnapshots.clear();
      pendingSessionNotes.clear();
      oldestId = undefined;
      clearOlderHistory();
      clearReadingPositions();
      deskCreations.length = 0;
      sessionList.reset();
      resetConnectionQuota();
      resetChatExports();
    },
  });
  const { loadPrefsFromC2 } = accountState;
  const resetConnectionQuota = bindConnection(set, get, {
    mark,
    isLocal,
    loadHistory,
    cancelHistory: () => history.cancelRemote("连接断开了"),
    loadPrefsFromC2,
    giveBack,
    account,
    loadLocal,
    cancelExports: () => resetChatExports(),
  });
  const updates = createUpdateSlice(set, get);
  // 刷新后补读原版记着的最近一次额度，不然左下角额度要等 C2 下一次推送才出来
  if (isEmbedded)
    setTimeout(() => {
      const u = readParentUsage();
      if (u && typeof u === "object" && !get().usage) set({ usage: u });
    }, 0);
  // C2 Cloud：等登录时回到窗口，剪贴板里的登录代码直接交上去（cloud/settings.ts）
  watchClipboardCode(() => get().accountInfo);
  // C2 Cloud：Claude 登录还剩不到 10 天，一天提醒一次（原版 app.js:280 也提醒，但写在它藏起来的页面里）
  const loginReminder = (a: any) => {
    if (!a.logged_in || !a.login_expires_at) return;
    const left = Math.floor((a.login_expires_at * 1000 - Date.now()) / 86400000);
    if (left > 10) return;
    const day = new Date().toDateString();
    try {
      if (localStorage.getItem("c2uiLoginNoteDay") === day) return;
      localStorage.setItem("c2uiLoginNoteDay", day);
    } catch {
      /* */
    }
    get().localNote(
      left < 0
        ? "Claude 登录已经失效，到 设置 → 云端与登录 重新登录。"
        : `Claude 登录还有 ${left} 天失效，失效后无法对话。到 设置 → 云端与登录 重新登录。`,
      "warn",
    );
  };
  on("c2ly-policy", (p: any) => {
    if (p && typeof p === "object" && "network" in p) set({ adminNet: p.network !== false });
  });
  const showConsent = (c: Consent) => {
    set((s) => ({ consents: [...s.consents.filter((ask) => ask.id !== c.id), c] }));
    const desktop = c.tool.startsWith("desktop_");
    const summary = desktop ? desktopText(c.summary) : c.summary;
    reportAttention(
      "permission",
      `${desktop ? "操作鼠标键盘" : c.tool || "工具"}：${String(summary || "等待确认").slice(0, 90)}`,
      "需要你批准",
      { kind: "openInbox", account: get().prefs.active, consent: c.id },
    );
  };
  const clearDesktopActing = () => {
    window.clearTimeout(desktopActingTimer);
    desktopActingTimer = 0;
    set({ desktopActing: null });
  };
  const replyToConsent = async (c: Consent, allow: boolean, mode?: "remember" | "auto", minutes?: number) => {
    const { consentReplies, rememberedConsentCommands } = get();
    if (consentReplies.has(c.id)) return;
    set({ consentReplies: new Set(consentReplies).add(c.id) });
    let delivered: boolean;
    try {
      delivered = await invoke<boolean>("consent_reply", { id: c.id, allow, ...(minutes ? { minutes } : {}) });
    } catch {
      if (get().rememberedConsentCommands !== rememberedConsentCommands) return;
      const replies = new Set(get().consentReplies);
      replies.delete(c.id);
      set({ consentReplies: replies });
      if (mode === "auto") showConsent(c);
      else get().localNote("权限选择发送失败，请重试。", "err");
      return;
    }
    // forgetAccount replaces the set, so a reply from the old account cannot change the new one.
    if (get().rememberedConsentCommands !== rememberedConsentCommands) return;
    if (mode === "auto") {
      if (delivered === true) set({ autoAllowedConsent: c.summary });
      return;
    }
    if (delivered === true && mode === "remember") rememberedConsentCommands.add(c.summary);
    set((s) => ({ consents: s.consents.filter((ask) => ask.id !== c.id) }));
    if (delivered === false) get().localNote("这条权限请求已结束。", "warn");
  };
  on("c2ly-consent", (q: any) => {
    if (!q || !q.id) return;
    const c = { id: String(q.id), tool: q.tool, summary: q.summary, at: Date.now() };
    const { consentReplies, rememberedConsentCommands } = get();
    if (consentReplies.has(c.id)) return;
    if (c.tool === "exec" && rememberedConsentCommands.has(c.summary)) void replyToConsent(c, true, "auto");
    else showConsent(c);
  });
  on("c2ly-desktop", (event: any) => {
    if (!event || typeof event.what !== "string") return;
    window.clearTimeout(desktopActingTimer);
    const acting = { what: event.what, at: Date.now() };
    set({ desktopActing: acting });
    desktopActingTimer = window.setTimeout(() => {
      if (get().desktopActing === acting) set({ desktopActing: null });
    }, 20_000);
  });
  on("c2ly-activity", (a: any) => {
    if (!a || typeof a !== "object" || !a.tool) return;
    appendActivity({
      ...a,
      at: Number(a.at) || Date.now(),
      conv: a.session || a.conv || undefined,
    });
  });
  const chatExports = createExports(set, get, isLocal, account, (event) => onChat(event));
  resetChatExports = chatExports.reset;
  cancelExportForHistory = chatExports.cancelForHistory;
  const noticeTarget = (session?: string) => {
    const account = get().prefs.active;
    return session ? { kind: "focusSession" as const, session, account } : { kind: "openInbox" as const, account };
  };
  /** 系统通知的标题：哪个项目的哪个对话。认不出是哪个对话时用 fallback */
  const noticeTitle = (session: string | undefined, fallback: string) => {
    const target = session ? get().sessions.find((c) => c.id === session) : undefined;
    if (!target) return fallback;
    // 和侧栏一样：共享项目用项目名；云端对话的目录在容器里，不当项目名
    const project = target.project_id
      ? target.project || ""
      : target.folder && !sessionInCloud(get(), target)
        ? folderDisplayName(target.folder, useUiPrefs.getState().folderAlias)
        : "";
    return [project, listTitle(target.title)].filter(Boolean).join(" · ");
  };
  /**
   * 服务器、本机归档翻页和导出交来的报文都走这里。顺序：先拦下带密钥的私密回包，再分历史、实时事件和其他回包。
   * 历史和事件里，发件箱、交接的对账都排在画到主区、分屏之前。
   */
  const onChat = (v: any, fromLocalPage = false) => {
    if (!v || typeof v !== "object") return;
    if (consumePrivateReply(v, get().localNote)) return;
    if (v.t === "history") {
      onHistory(v as HistoryReply, fromLocalPage);
      return;
    }
    if (v.t === "event") {
      onLiveEvent(v as LiveEvent);
      return;
    }
    onReply(v);
  };

  /** 列表、设置、账号、兑换、搜索、完整记录这些不属于某条时间线的回包 */
  const onReply = (v: any) => {
    const s = get();
    if (v.t === "sessions") {
      sessionList.receiveList(v.sessions || []);
      return;
    }
    if (v.t === "settings") {
      set({ ccValues: v.values || {}, ccSaving: false });
      return;
    }
    if (v.t === "instructions") {
      const text = String(v.text ?? "");
      settleDraft(`${s.prefs.active}::inst`, text);
      const hinted = answerBashHint(hintAccount(s.prefs.active), text, (next) =>
        control({ t: "instructions_set", text: next }),
      );
      set((st) => ({
        instructions: hinted ?? text,
        instNotice: st.instSaving ? "已保存" : "",
        instSaving: false,
      }));
      return;
    }
    if (onSettingsMsg(v)) return;
    if (v.t === "account") {
      set({ accountInfo: v.state || null });
      keepClaudeModels(v.state?.claude_models);
      if (v.state?.cloud) loginReminder(v.state);
      return;
    }
    if (v.t === "cloud") {
      set({ cloudState: v.state || {} });
      return;
    }
    if (v.t === "agents") {
      onAgents(v.state, { isNew: () => !get().current });
      // 其他助手的额度快用完：只要有数就查，不必打开它的对话（官方只在画它的额度时查）
      const me = String(get().usage?.me || get().prefs.me || "");
      for (const a of agentAlertRows(useAgents.getState().state))
        for (const body of quotaAlerts(me, a.who, a.rows)) reportQuota(body, get().prefs.active);
      return;
    }
    if (v.t === "card") {
      const when = v.expires_at ? new Date(v.expires_at * 1000).toLocaleString() : "";
      set({
        cardNotice: {
          ok: !!v.ok,
          text: v.ok
            ? when
              ? `续期成功，有效期至 ${when}`
              : serverText(String(v.message || "兑换成功"))
            : serverText(String(v.message || "兑换失败")),
        },
      });
      return;
    }
    if (v.t === "chat_search_hits") {
      if (v.q !== s.filter) return;
      const hits: Record<string, string> = {};
      for (const h of v.hits || []) hits[h.session] = h.snippet;
      sessionList.showHits(v.q, "server", hits);
      return;
    }
    chatExports.consumeTranscript(v);
  };

  /** 一页历史：首页先对账交接和发件箱，再看是不是导出、摘要要的页，剩下的画到开着这个对话的分屏和主区 */
  const onHistory = (v: HistoryReply, fromLocalPage: boolean) => {
    const s = get();
    if (!v.before) {
      onHandoffHistory(v.session, v.events || []);
      onHistoryUsers(s.prefs.active, v.session, v.events || []);
    }
    // Local archive pages and full exports have independent IPC replies.
    if (!fromLocalPage && chatExports.consumeHistory(v)) return;
    const page = { events: v.events || [], more: !!v.more };
    if (v.session === s.splitSession && splitTl && (!v.before || v.before === splitOldestId)) {
      showSplitPage(splitTl, v, page);
      if (v.session !== s.current) return;
    }
    if (v.session !== s.current || !tl || (v.before && v.before !== oldestId)) return;
    showMainPage(tl, v, page);
  };

  const showSplitPage = (target: Timeline, v: HistoryReply, page: HistoryPage) => {
    const s = get(),
      evs = page.events;
    const running = !!s.sessions.find((c) => c.id === s.splitSession)?.running;
    if (v.before) {
      flushSplitStream();
      target.loadPage(evs, true, running, page.more);
      if (splitHead) splitOlder = { events: splitOlder ? evs.concat(splitOlder.events) : evs, more: page.more };
    } else {
      resetSplitStream();
      splitOlder = olderForPage(page, splitHead && splitOlder ? { ...splitOlder, head: splitHead } : undefined);
      splitHead = page;
      target.loadPage(evs, false, running, page.more);
      if (splitOlder?.events.length) target.loadPage(splitOlder.events, true, running, splitOlder.more);
      showReturnNotes(target, s.prefs.active);
      if (!running) target.expireCards();
      for (const e of evs) if (e.kind === "user") removeSplitEcho(e.text, e.at);
    }
    if (v.before) history.olderArrived(target, v.before, evs[0]?.id);
    splitOldestId = splitOlder?.events[0]?.id ?? (v.before && !evs.length ? splitOldestId : evs[0]?.id);
    const hasMore = splitOlder?.more ?? page.more;
    syncSplit({
      splitHasMore: hasMore,
      ...(history.finish(target, v.before ?? undefined, splitOldestId, hasMore)
        ? { splitLoading: false, splitHistoryError: "" }
        : {}),
    });
  };

  const showMainPage = (target: Timeline, v: HistoryReply, page: HistoryPage) => {
    const s = get(),
      evs = page.events;
    const cur = s.sessions.find((c) => c.id === s.current);
    const owner = s.prefs.active;
    const retained = v.before ? undefined : rebaseOlder(v.session, owner, page);
    let same = false;
    if (!v.before) {
      latestHistory = page;
      savePage(v.session, evs, page.more, owner);
      // 缓存先画的那一页和服务器的一样（对话没在跑、没新内容）：不重画，省得整列闪一下
      same = !!cacheShown && cacheShown.session === v.session && !cur?.running && samePage(cacheShown.events, evs);
      if (cachedNotesApplied && cachedNotesApplied.session === v.session) {
        if (same) {
          const shownNotes = new Set(cachedNotesApplied.notes);
          const remaining = (pendingSessionNotes.get(v.session) || []).filter((note) => !shownNotes.has(note));
          if (remaining.length) pendingSessionNotes.set(v.session, remaining);
          else pendingSessionNotes.delete(v.session);
        }
        cachedNotesApplied = null;
      }
      if (openedAt)
        mark(
          `历史回来 ${evs.length} 条，点开后 ${Math.round(performance.now() - openedAt)}ms${cacheShown?.session === v.session ? (same ? "（缓存已先画，一致）" : "（缓存已先画，有变化，重画）") : ""}`,
        );
      openedAt = 0;
      cacheShown = null;
    }
    if (!same) {
      if (!v.before) resetStream();
      else flushStream();
      target.loadPage(evs, !!v.before, !!cur?.running, page.more);
      if (retained?.events.length) target.loadPage(retained.events, true, !!cur?.running, retained.more);
      if (!v.before) showReturnNotes(target, owner);
    }
    if (v.before) {
      if (latestHistory) rememberOlder(v.session, owner, latestHistory, page);
      history.olderArrived(target, v.before, evs[0]?.id);
    }
    oldestId = retained?.events[0]?.id ?? (v.before && !evs.length ? oldestId : evs[0]?.id);
    if (!v.before && !cur?.running) target.expireCards();
    if (!v.before) {
      flushSessionNotes(v.session);
      const lastAt = evs.length ? evs[evs.length - 1].at || 0 : 0;
      noteIdleSession(v.session, lastAt);
      const idleMsg = checkIdleAdvice(
        v.session,
        target.context,
        !!cur?.running,
        cloudOn(get()),
        get().handoff === v.session,
      );
      if (idleMsg) target.note(idleMsg, "warn", true);
    }
    const hasMore = retained?.more ?? page.more;
    sync({
      hasMore,
      ...(history.finish(target, v.before ?? undefined, oldestId, hasMore) ? { loading: false, historyError: "" } : {}),
    });
    if (!v.before) namePictureChat();
  };

  /**
   * 实时事件。顺序：账号求助的回执、服务回包（文件、终端、撤销……）先交出去；
   * 再更新交接、发件箱核销（用户消息落地、回合结束）；然后是新对话、运行状态、提醒；最后画到分屏和主区。
   */
  const onLiveEvent = (v: LiveEvent) => {
    const s = get();
    const kind = v.kind;
    // 原版 app.js:1916：管理员已收到通知；没有会话的错误说明没发成，按钮恢复可点。
    if (kind === "account_ask_ok") {
      set({ acctAsk: "sent" });
      return;
    }
    if (kind === "error" && !v.session && s.acctAsk === "busy") set({ acctAsk: "" });
    if (consumeServiceReply(kind, v.text)) return;
    if (v.session) onHandoffEvent(v.session, kind, String(v.text ?? ""));
    if (kind === "user") onLanded(s.prefs.active, v.session!, String(v.text ?? ""));
    if (kind === "status" && v.text === "idle") onIdle(s.prefs.active, v.session!);
    if (kind === "error" && chatExports.consumeError(v.session!, v.text as string)) return;
    if (kind === "created") {
      onNewSession(v as CreatedEvent);
      return;
    }
    if (kind === "status") {
      onStatus(v as StatusEvent);
      return;
    }
    if (kind === "plan" && v.text === "off") {
      set({ planBy: { ...s.planBy, [v.session!]: false } });
      return;
    }
    noteWaiting(v, s);
    if (kind === "queued") {
      if (!v.session || v.session === s.current) {
        flushStream();
        tl?.note(
          /restarting for an update/.test(String(v.text))
            ? "服务器正在更新，你的消息已经存下，更新完会自动开始。"
            : "服务器繁忙，你的消息正在排队，请稍等…",
        );
        sync({ lastActivity: Date.now(), lastKind: "queued" });
      }
      return;
    }
    if (kind === "error" && !v.session) {
      onAccountError(String(v.text ?? ""));
      return;
    }
    if (kind === "error") {
      const back = onRefused(s.prefs.active, v.session!, String(v.text ?? ""));
      if (back) queueMicrotask(() => giveBack(back, "")); // 先让下面把原因写进对话
    }
    if (v.session === s.splitSession && splitTl) {
      showInSplit(splitTl, v, s);
      if (v.session !== s.current) return;
    }
    if (v.session !== s.current || !tl) {
      if (kind === "error" && v.text !== "stopped by the user") {
        flash("error");
        reportAttention(
          "error",
          serverText(String(v.text || "执行出错")).slice(0, 90),
          noticeTitle(v.session, "任务出错"),
          noticeTarget(v.session),
        );
      }
      return;
    }
    showInMain(tl, v, s);
  };

  /** 服务器开好了新对话：新建、重来、分叉发出去的那一条落在这里，主区换到它 */
  const onNewSession = (v: CreatedEvent) => {
    const s = get();
    // 别的对话用 ask_agent 交出的任务也是新对话；text 是服务器拿第一条消息起的标题，交来的任务有固定开头。
    // 不是这边发的：不能认领发件箱里正在等的新对话，主区也不跳过去，刷一下列表就好
    // echoText 要等回显才清，只在还等着 created（wantNew）时拿来比
    const title = String(v.text ?? "");
    const titleOf = (id: string) => s.sessions.find((c) => c.id === id)?.title;
    const exact = deskCreations.findIndex((x) => !!title.trim() && x.text === title);
    const deskIndex =
      exact >= 0
        ? exact
        : deskCreations.findIndex((x) => opensWith(x.text, title) || (x.pictureOnly && isPictureTitle(title)));
    if (
      isHandedTask(title) &&
      deskIndex < 0 &&
      !(wantNew && opensWith(echoText, title)) &&
      !hasNewOpening(s.prefs.active, title, titleOf)
    ) {
      control({ t: "chat_list" }).catch(() => {});
      return;
    }
    const opened = onCreated(s.prefs.active, v.session, title, titleOf);
    const index = deskIndex >= 0 ? deskIndex : deskCreations.findIndex((x) => !x.onRefused);
    const desk = !opened && index >= 0 && deskCreations.splice(index, 1)[0];
    if (desk) desk.onCreated?.(v.session);
    if (opened?.background || (desk && desk.onRefused)) {
      control({ t: "chat_list" }).catch(() => {});
      return;
    }
    if (wantNew && opened) {
      echoText = opened.msg.text;
      echoAgent = opened.msg.agent || "claude";
    } // 断线时连着写了几条新对话：对上是哪一条
    if (wantNew || rewinding || !s.current) {
      const sentHere = wantNew;
      wantNew = false;
      resetStream();
      clearHistoryRequest(tl);
      tl = new Timeline(v.session, rewinding ? undefined : null);
      latestHistory = null;
      rewinding = false;
      if (echoText != null) {
        tl.apply("user", echoText);
        // 分叉出来的对话只画得出刚发的这句，说清楚前面的在哪
        const from = opened?.rewind?.fork ? opened.rewind.session : null;
        if (from)
          tl.note(
            `从「${listTitle(s.sessions.find((c) => c.id === from)?.title)}」分出来的，前面的内容在原对话里。`,
            undefined,
            undefined,
            from,
          );
        tl.note(`正在启动 ${agentName(echoAgent)}…`, "starting");
      }
      oldestId = undefined;
      openedAt = 0;
      cacheShown = null;
      cachedNotesApplied = null;
      set((st) => ({
        current: v.session,
        hasMore: false,
        loading: false,
        historyError: "",
        panelFile: null,
        panelTurn: null,
        // 在原对话里又点的分叉、重来属于原对话：跟着切过来会把新对话里打的字发成原对话的分叉（字留在原对话的草稿里）
        rewind: st.rewind && st.rewind.session !== v.session ? null : st.rewind,
        planBy: { ...st.planBy, [v.session]: st.planBy[""] || false, "": false },
        items: tl!.items,
        todos: tl!.todos,
        context: tl!.context,
        compactedFrom: tl!.compactedFrom,
        stats: tl!.stats,
      }));
      const bound = sentHere ? pendingSendSnap : null;
      pendingSendSnap = null;
      if (sentHere) turnSnapshots.set(v.session, bound?.snapId ?? null);
      if (bound)
        void loadRewind()
          .then((rw) => rw.bindSnapshotById(bound.folder, bound.snapId, v.session))
          .catch(() => {});
      else if (!sentHere) {
        const dir = folderOf(get());
        if (dir)
          void loadRewind()
            .then((rw) => rw.bindPendingSnapshot(dir, v.session))
            .catch(() => {});
      }
    }
    control({ t: "chat_list" }).catch(() => {});
  };

  /** 回合开始、结束：列表上的运行状态、未读、完成通知，结束时收尾两栏和这一轮的文件快照 */
  const onStatus = (v: StatusEvent) => {
    const s = get();
    const target = s.sessions.find((c) => c.id === v.session);
    const was = target?.running;
    const nextRunning = v.text === "running";
    const patch: Partial<C2State> = {
      sessions: s.sessions.map((c) => (c.id === v.session ? { ...c, running: nextRunning } : c)),
    };
    if (!nextRunning && v.session) {
      Object.assign(patch, sessionList.liveWaiting(v.session, false, patch.sessions));
      if (was && v.session !== s.current && v.session !== s.splitSession) {
        patch.unreadSessions = { ...s.unreadSessions, [v.session]: true };
      }
    }
    set(patch);
    if (!was || v.text !== "idle") return;
    flash("happy");
    // 别的对话交来的任务做完不弹通知：交任务的对话已经拿到报告，一次交十个就弹十次
    if (!isHandedTask(target?.title))
      reportAttention(
        "finished",
        `「${displayTitle(target?.title, "对话")}」已完成`,
        `${whoOf(v.session)} 已完成`,
        noticeTarget(v.session),
      );
    if (v.session === s.current) {
      flushStream();
      tl?.expireCards();
      sync();
      namePictureChat();
    }
    // ChatGPT、Gemini 做完一轮：问一下它的额度用到哪了（服务器去问助手，照官方 setWorking）
    if (v.session === s.current && isOtherAgent(target)) fetchAgents();
    if (v.session === s.splitSession) {
      flushSplitStream();
      splitTl?.expireCards();
      syncSplit();
    }
    const dir = target?.folder || (v.session === s.current ? folderOf(get()) : "");
    const snapId = turnSnapshots.get(v.session);
    turnSnapshots.delete(v.session);
    if (snapId !== null && dir) {
      set((st) => ({ turnSaving: { ...st.turnSaving, [v.session]: true } }));
      void loadRewind()
        .then((rw) => rw.markTurnEnd(dir, v.session, snapId))
        .catch(() => {})
        .finally(() =>
          set((st) => ({ turnSaving: { ...st.turnSaving, [v.session]: false }, turnRev: st.turnRev + 1 })),
        );
    }
  };

  /** 提问、计划、权限把对话标成等你处理并发通知；开始出字就解除 */
  const noteWaiting = (v: LiveEvent, s: C2State) => {
    const { kind } = v;
    if (v.session && (kind === "question" || kind === "approve" || (kind === "plan" && v.text !== "off"))) {
      set(sessionList.liveWaiting(v.session, kind));
      if (v.session !== s.current && v.session !== s.splitSession) noteInboxCard(v.session, kind, v.text);
    }
    if (kind === "answer" && v.session) {
      const id = json(v.text).id;
      if (id != null && inboxCardId(v.session) === String(id)) set(sessionList.liveWaiting(v.session, false));
    }
    if (kind === "question") {
      reportAttention(
        "question",
        `${whoOf(v.session)} 向你提出了一个问题`,
        noticeTitle(v.session, "等你回答"),
        noticeTarget(v.session),
      );
    }
    if (kind === "plan" && v.text !== "off") {
      reportAttention(
        "plan",
        `${whoOf(v.session)} 提交了执行计划，等你审批`,
        noticeTitle(v.session, "计划待审批"),
        noticeTarget(v.session),
      );
    }
    if (kind === "approve") {
      reportAttention(
        "permission",
        `${whoOf(v.session)} 想执行一个操作，等你允许`,
        noticeTitle(v.session, "需要你批准"),
        noticeTarget(v.session),
      );
    }
    if (kind === "tool_call" && v.session) noteToolCall(v.session, String(v.text ?? ""));
    if (
      (kind === "delta" || kind === "text" || kind === "thinking_delta" || kind === "tool_call") &&
      v.session &&
      s.awaitingSessions[v.session]
    ) {
      set(sessionList.liveWaiting(v.session, false));
    }
  };

  /** 不属于哪个对话的出错：其他助手登录、设置页、服务器拒收新对话 */
  const onAccountError = (text: string) => {
    const s = get();
    const background = onRefused(s.prefs.active, "", text, true);
    if (background) {
      giveBack(background, serverText(text));
      return;
    }
    if (deskCreations.length && isRefusal(text)) {
      // 拒收不带消息 id 或标题，按发送顺序取最早一条，不能让后台跳过前台认领错误。
      const desk = deskCreations.shift();
      if (desk?.onRefused) {
        desk.onRefused(serverText(text));
        return;
      }
    }
    if (agentErr(text)) return; // 等其他助手登录或退出时的出错算那一次的
    // C2 Cloud 设置页的出错（登录、记忆、插件、容器）：开着「云端与登录」或「插件」页就显示在页里
    const r = onSettingsError(text, s.accountInfo, s.settingsTab === "cloud" || s.settingsTab === "plugins");
    if (r.clearLink && s.accountInfo) set({ accountInfo: { ...s.accountInfo, login_url: null } });
    const back = !r.handled && onRefused(s.prefs.active, "", text);
    if (!r.handled) set({ error: serverText(text) });
    if (back) giveBack(back, "");
    // 服务器拒绝了保存：不会再有 settings / instructions 回包，把控件放开（原版 app.js:3134）
    instSaveRefused(s);
    if (s.ccSaving || s.instSaving) set({ ccSaving: false, instSaving: false });
  };

  const showInSplit = (target: Timeline, v: LiveEvent, s: C2State) => {
    const { kind } = v;
    if (kind === "delta" || kind === "thinking_delta") {
      splitStream.enqueue(kind, v.text);
    } else if (kind === "agent_text") {
      splitStream.flushText();
      target.apply(kind, v.text);
      splitStream.queueAgentSync();
    } else {
      flushSplitStream();
      target.removeStarting();
      if (kind === "user") removeSplitEcho(String(v.text ?? ""));
      const was = target.context;
      target.apply(kind, v.text);
      if (v.session !== s.current) adviseContext(target, was);
      syncSplit();
    }
  };

  const showInMain = (target: Timeline, v: LiveEvent, s: C2State) => {
    const { kind } = v;
    const prevKind = stream.lastKind || s.lastKind;
    const prevAt = stream.lastAt || s.lastActivity;
    noteFirstToken(v.session!, prevKind, prevAt, kind);
    if (kind === "delta" || kind === "thinking_delta") {
      stream.enqueue(kind, v.text);
      return;
    }
    if (kind === "agent_text") {
      stream.flushText();
      target.removeStarting();
      target.apply(kind, v.text);
      stream.queueAgentSync();
      return;
    }
    flushStream();
    target.removeStarting();
    if (kind === "user" && echoText != null && v.text === echoText) {
      echoText = null;
      sync({ lastActivity: Date.now(), lastKind: "user" });
      return;
    }
    if (kind === "user") echoText = null;
    if (kind === "error" && v.text !== "stopped by the user") {
      flash("error");
      reportAttention(
        "error",
        serverText(String(v.text || "执行出错")).slice(0, 90),
        noticeTitle(v.session, "任务出错"),
        noticeTarget(v.session),
      );
    }
    if (kind === "compaction") flash("compacting", 3000);
    const was = target.context;
    target.apply(kind, v.text);
    if (kind === "user" || kind === "text" || kind === "stats") touchIdleSession(v.session!);
    adviseContext(target, was);
    sync({ lastActivity: Date.now(), lastKind: kind });
  };
  /** 停在长对话里超过 1 小时未动，每 5 分钟检查一次，提前提醒带摘要开新对话。 */
  setInterval(() => {
    const st = get();
    if (!tl || !st.current || tl.session !== st.current) return;
    const running = !!st.sessions.find((c) => c.id === st.current)?.running;
    const msg = checkIdleAdvice(st.current, tl.context, running, cloudOn(st), st.handoff === st.current);
    if (msg) {
      tl.note(msg, "warn", true);
      sync();
    }
  }, 5 * 60_000);
  /** C2 Cloud：上下文第一次越过 130k 时提醒一次，带「带摘要开新对话」（照原版）。正在写交接摘要时不说。 */
  const adviseContext = (t: Timeline, was: number) => {
    if (was < CTX_ADVICE_AT && t.context >= CTX_ADVICE_AT && cloudOn(get()) && get().handoff !== t.session)
      t.note(ctxAdvice(t.context), "warn", true);
  };

  // ---- C2 Cloud：接力 ----
  /**
   * 带着摘要开新对话：文件夹、运行位置、助手跟原对话一样，摘要放进输入框由用户看过再发。
   * 原对话的助手已经不是登录状态时用 Claude。从「换个助手接着做」来的，再打开助手按钮让用户选。
   */
  const carryOver = (session: string, summary: string) => {
    const s = get(),
      from = s.sessions.find((c) => c.id === session);
    if (from?.on_computer) s.setPick(from.folder ? { folder: from.folder } : { folder: "", noFolder: true });
    s.newChat();
    const other = isOtherAgent(from) && canPick(from!.agent!) ? from!.agent! : "";
    if (other) pickNewAgent(other);
    if (from) set({ newPlace: from.on_computer ? "computer" : "cloud" });
    set({ draftInsert: { text: withIntro(summary), seq: ++draftSeq, note: handoffReady(agentsOn()) } });
    if (takePick(session) && agentsOn()) askAgentPick();
  };
  const endHandoff = ({ session, summary }: { session: string; summary: string | null }) => {
    if (get().handoff === session) set({ handoff: null });
    if (!summary) {
      takePick(session);
      get().localNoteFor(session, "没有写出交接摘要，没有开新对话。", "warn");
      return;
    }
    // 还停在原对话、输入框也空着才直接换过去；不然留着，用户点了再开
    const typing = !!document.querySelector<HTMLTextAreaElement>(".composer-wrap textarea")?.value.trim();
    if (get().current === session && !typing) {
      carryOver(session, summary);
      return;
    }
    keepSummary(session, summary);
    get().localNoteFor(session, "交接摘要写好了。", undefined, true);
  };
  on("c2ly-chat", onChat);
  start();

  // 首屏同步补读当前账号缓存的会话列表：冷启 / Cmd+R 第 1 帧就能画出侧栏和首页热力图，不必空等远端 chat_list
  const bootSessions: Session[] = (() => {
    try {
      const liveActive = isEmbedded ? readParentPrefs()?.active : undefined;
      const storedActive = liveActive || JSON.parse(localStorage.getItem("c2ly-prefs") || "{}")?.active;
      return (storedActive ? readSessionsCache<Session>(String(storedActive)) : null) || [];
    } catch {
      return [];
    }
  })();

  return {
    ...accountUiDefaults({ sessions: bootSessions, unreadSessions: saved.unread }),
    conn: "connecting",
    status: "",
    current: null,
    items: [],
    todos: [],
    context: 0,
    compactedFrom: null,
    stats: emptyStats(),
    hasMore: false,
    historyError: "",
    prefsLoaded: false,
    prefs: {
      folders: [],
      lastFolder: "",
      model: "",
      effort: "",
      name: "",
      accounts: [],
      active: "",
      snippets: [],
      editor: "vscode",
      consent: "skip",
      denyAsk: false,
      writesInFolder: false,
      net: true,
      hooks: false,
      keepRunning: false,
      mcp: [],
      askFirst: false,
      filesPlace: "",
      exportWork: false,
      desktop: true,
      me: "",
    },
    model: "",
    effort: "",
    folder: "",
    noFolder: saved.noFolder === true,
    newPlace: "computer",
    filter: "",
    flash: null,
    lastActivity: Date.now(),
    lastKind: "",
    desktopActing: null,
    error: "",
    switchJob: null,
    ...updates,
    rewind: null,
    shell: [],
    activities: [],
    turnSaving: {},
    turnRev: 0,
    ...createPanelSlice(set, get, appendActivity),
    async startHandoff(id, opts) {
      const s = get(),
        session = id || s.current;
      if (!session) {
        set({ error: "先打开一个对话。" });
        return;
      }
      if (opts?.pick) wantPick(session);
      const ready = takeSummary(session);
      if (ready) {
        carryOver(session, ready);
        return;
      }
      if (s.handoff) {
        s.localNoteFor(
          session,
          s.handoff === session ? "正在写交接摘要，写好后会带进新对话。" : "正在给另一个对话写交接摘要，等它写完再试。",
          "warn",
        );
        return;
      }
      if (s.sessions.find((c) => c.id === session)?.running) {
        s.localNoteFor(session, "这个对话还在运行，等它停下再试。", "warn");
        return;
      }
      if (!opts?.pick) takePick(session); // 上次想换助手但没写成，这次是普通的接力
      set({ handoff: session });
      try {
        await ensureOnServer(session);
      } catch {
        set({ handoff: null });
        return;
      } // 原因已经写在那个对话里
      if (get().handoff !== session) return; // 等的时候切了账号
      get().localNoteFor(session, "正在写交接摘要，写好后会带进新对话。");
      watchHandoff(session, endHandoff);
      try {
        await chatSend({ ...plainText(s, session, HANDOFF_PROMPT), folder: null }, "/handoff", "other");
      } catch (e: any) {
        dropHandoff();
        set({ handoff: null });
        get().localNoteFor(session, `交接摘要没有开始写：${e?.message || e}`, "err");
      }
    },
    btwOpen: false,
    btwReturnSession: null,
    crossOpen: null,
    splitSession: null,
    splitRatio: Number(saved.splitRatio) || 0.5,
    splitItems: [],
    splitHasMore: false,
    splitLoading: false,
    splitHistoryError: "",
    ...createSettingsSlice(set, get),
    searchOpen: false,
    searchTab: "all",
    shortcutsOpen: false,
    exporting: false,
    ...createCloudFilesSlice(set, get),

    async cancelResume(session, itemId) {
      try {
        await control({ t: "chat_stop", session });
        tl?.cancelResume(itemId);
        sync();
        splitTl?.cancelResume(itemId);
        syncSplit();
      } catch (e: any) {
        get().localNoteFor(session, `没能取消：${e?.message || e}`, "err");
      }
    },
    markUnread(id) {
      set((s) => ({ unreadSessions: { ...s.unreadSessions, [id]: true } }));
    },
    async continueTask(session) {
      const s = get();
      if (session === s.splitSession && session !== s.current) {
        await s.sendSplit("继续");
        return;
      }
      return s.send("继续", [], session);
    },

    openSearch(tab = "all") {
      set({ searchOpen: true, searchTab: tab });
    },
    closeSearch() {
      set({ searchOpen: false });
    },
    setShortcutsOpen(on) {
      set({ shortcutsOpen: on });
    },
    ...chatExports.actions,
    ...createWorkspaceActions(set, get),

    open(id) {
      if (id === get().current && tl) return;
      cachedNotesApplied = null;
      resetStream();
      clearHistoryRequest(tl);
      tl = new Timeline(id);
      oldestId = undefined;
      latestHistory = null;
      echoText = null;
      wantNew = false;
      rewinding = false;
      openedAt = performance.now();
      cacheShown = null;
      const t0 = openedAt;
      const accountId = get().prefs.active;
      const memHit = peekHistoryHead(id, accountId);
      const retained = memHit && olderForHead(id, accountId, memHit);
      const running = !!get().sessions.find((c) => c.id === id)?.running;
      if (memHit) {
        // 内存命中（已打开过或侧栏按下已预取）：同步直接画出，0ms 无空白帧
        latestHistory = memHit;
        tl.loadPage(memHit.events, false, running, memHit.more);
        if (retained?.events.length) tl.loadPage(retained.events, true, running, retained.more);
        if (!running) tl.expireCards();
        oldestId = retained?.events[0]?.id ?? memHit.events[0]?.id;
        cacheShown = { session: id, events: memHit.events };
      }
      showReturnNotes(tl, accountId);
      const queued = pendingSessionNotes.get(id);
      if (queued?.length) {
        for (const n of queued) tl.note(n.text, n.tone, n.handoff);
        if (memHit) cachedNotesApplied = { session: id, notes: queued.slice() };
      }
      set((st) => {
        const unreadSessions = st.unreadSessions[id]
          ? (() => {
              const { [id]: _d, ...r } = st.unreadSessions;
              return r;
            })()
          : st.unreadSessions;
        return {
          current: id,
          unreadSessions,
          items: tl!.items,
          todos: tl!.todos,
          context: tl!.context,
          compactedFrom: tl!.compactedFrom,
          stats: tl!.stats,
          hasMore: retained?.more ?? memHit?.more ?? false,
          rewind: null,
          panelFile: null,
          panelTurn: null,
          lastKind: "",
        };
      });
      loadHistory(id);
      if (memHit) {
        mark(`内存缓存瞬画 ${memHit.events.length} 条，0ms`);
        return;
      }
      void readPage(id, accountId).then((page) => {
        // 服务器已经回了、或者已经切走了，就不用缓存
        if (
          !page ||
          !tl ||
          tl.session !== id ||
          get().current !== id ||
          get().prefs.active !== accountId ||
          openedAt !== t0
        )
          return;
        const stillRunning = !!get().sessions.find((c) => c.id === id)?.running;
        latestHistory = page;
        tl.loadPage(page.events, false, stillRunning, page.more);
        showReturnNotes(tl, accountId);
        if (!stillRunning) tl.expireCards();
        if (page.events.length) oldestId = page.events[0].id;
        cacheShown = { session: id, events: page.events };
        sync({ hasMore: page.more });
        mark(`缓存先画 ${page.events.length} 条，点开后 ${Math.round(performance.now() - t0)}ms`);
      });
    },
    newChat() {
      resetStream();
      clearHistoryRequest(tl);
      tl = null;
      latestHistory = null;
      wantNew = false;
      echoText = null;
      rewinding = false;
      noteIdleSession(null, 0);
      set({
        current: null,
        items: [],
        todos: [],
        context: 0,
        compactedFrom: null,
        stats: emptyStats(),
        hasMore: false,
        loading: false,
        historyError: "",
        rewind: null,
        panelFile: null,
        panelTurn: null,
        newPlace: "computer",
      });
      resetNewAgent();
    },
    async sendBackground(text, folder, onSession, onRefused) {
      const s = get(),
        dir = folder || s.folder || null;
      const snap = dir
        ? await loadRewind()
            .then((rw) =>
              rw.takeSnapshot(dir, {
                session: null,
                label: text.slice(0, 60),
                turnMark: null,
                kind: "turn",
                backgroundPrune: true,
                maxWaitMs: SEND_SNAPSHOT_WAIT_MS,
              }),
            )
            .catch(() => null)
        : null;
      if (get().prefs.active !== s.prefs.active) throw new Error("准备发送时切换了账号");
      await chatSend(
        {
          session: null,
          text,
          images: [],
          folder: dir,
          place: "computer",
          plan: false,
          model: s.model || null,
          effort: s.effort || null,
        },
        text,
        "other",
        (session) => {
          turnSnapshots.set(session, snap?.id ?? null);
          if (dir && snap)
            void loadRewind()
              .then((rw) => rw.bindSnapshotById(dir, snap.id, session))
              .catch(() => {});
          onSession(session);
        },
        onRefused,
      );
    },
    async send(typed, images, expectedSession, directRewind, onSession) {
      const s = get();
      const cur = s.current;
      if (expectedSession !== undefined && cur !== expectedSession) {
        get().localNoteFor(expectedSession, "发送准备期间切换了对话，已取消本次发送以免发错对话", "warn");
        throw new Error("session changed");
      }
      const rw = directRewind ? { ...directRewind, text: typed } : s.rewind;
      if (isLocal(rw ? rw.session : cur)) {
        await ensureOnServer(rw ? rw.session : cur);
        if (get().current !== cur) {
          get().localNoteFor(cur, "对话已送回云端；期间切换了对话，这条消息没有发出", "warn");
          throw new Error("session changed");
        }
      }
      const createsNewSession = !cur || !!rw;
      const snapDir = folderOf(s);
      let takenSnap: { folder: string; snapId: string } | null = null;
      if (snapDir) {
        try {
          const rwMod = await loadRewind();
          // 新会话和 chat_rewind 都会创建新分支会话：先暂不绑定到旧会话 cur，等 created 拿到新 sessionId 后精确绑定
          const snap = await rwMod.takeSnapshot(snapDir, {
            session: createsNewSession ? null : cur,
            label: typed.slice(0, 60),
            turnMark: rw ? rw.at : cur ? tl?.lastMark : null,
            closes:
              (!createsNewSession && cur && s.sessions.find((c) => c.id === cur)?.running && turnSnapshots.get(cur)) ||
              undefined,
            kind: "turn",
            backgroundPrune: true,
            maxWaitMs: SEND_SNAPSHOT_WAIT_MS,
          });
          takenSnap = { folder: snapDir, snapId: snap.id };
          set((st) => ({ turnRev: st.turnRev + 1 }));
          // 跳过了哪些文件不在这里提示，回退确认框里会列出来
        } catch (e: any) {
          const msg = e?.message || String(e);
          if (msg !== "原生通道不可用" && !/不适合作为快照工作区/.test(msg)) {
            get().localNoteFor(cur, `本轮未拍下文件快照（${msg}），消息将继续发送`, "warn");
          }
        }
        // 等待快照期间可能切换会话、账号或工作区。
        const current = get();
        if (current.current !== cur || current.prefs.active !== s.prefs.active || folderOf(current) !== snapDir) {
          get().localNoteFor(cur, "发送准备期间对话、账号或工作区发生变化，已取消发送", "warn");
          throw new Error("send target changed");
        }
      }
      if (!directRewind && get().rewind !== s.rewind) {
        get().localNoteFor(cur, REWIND_MOVED, "warn");
        throw new Error("rewind changed");
      }
      // ! 跑过的命令和输出放在前面（格式同 Claude Code 和原版 cli.js）
      const done = directRewind ? [] : s.shell.filter((r) => !r.running);
      // 没跑起来的（云端服务器拒绝、没回应）不告诉 Claude，发出后一起清掉
      const notes = done
        .filter((r) => !r.never)
        .map(
          (r) =>
            `<bash-input>${r.command}</bash-input>\n<bash-stdout>${r.out}</bash-stdout>` +
            (r.code ? `\n<bash-exit-code>${r.code}</bash-exit-code>` : ""),
        )
        .join("\n\n");
      // 输入框把「@名字 」放在了最前面：! 命令的输出也要排在它后面，服务器只认消息开头的 @
      const named = notes ? mentionOf(typed) : null;
      const text = named ? withMention(named.id, notes + "\n\n" + named.rest) : notes ? notes + "\n\n" + typed : typed;
      // 新对话选了其他助手：带上 agent 和那个助手自己的模型、强度（只在这里加，回退、定时任务、分屏都不走这条）
      // 按现在的选择算（拍快照时用户可能刚换了助手或运行位置），和 chatSend 读的运行位置一致
      const agent = !cur && !rw ? agentForNew(cloudOn(get())) : null;
      if (createsNewSession) {
        wantNew = true;
        echoText = text;
        echoAgent = agent || "claude";
        pendingSendSnap = takenSnap;
      }
      const snapshotSession = createsNewSession ? null : cur;
      const previousSnap = snapshotSession ? turnSnapshots.get(snapshotSession) : undefined;
      if (snapshotSession) turnSnapshots.set(snapshotSession, takenSnap?.snapId ?? null);
      try {
        touch("send"); // 等待行从这一刻算「轮到模型」
        if (rw) {
          rewinding = true;
          set((st) => ({ planBy: { ...st.planBy, "": !!st.planBy[cur || ""] } })); // 新对话沿用计划模式
          await sendRewind(
            {
              t: "chat_rewind",
              session: rw.session,
              at: rw.at || undefined,
              text,
              model: s.model || null,
              effort: s.effort || null,
              images,
              plan: !!s.planBy[cur || ""],
            },
            typed,
            s.prefs.active,
            rw,
            directRewind ? "other" : "main",
            onSession,
          );
          if (!directRewind && get().rewind === rw) set({ rewind: null });
        } else {
          await chatSend(
            {
              session: cur,
              text,
              images,
              folder: !cur ? s.folder || null : null,
              plan: !!s.planBy[cur || ""],
              ...(agent
                ? { agent, model: agentPick("model", agent), effort: agentPick("effort", agent) }
                : { model: s.model || null, effort: s.effort || null }),
            },
            typed,
            "main",
            createsNewSession ? onSession : undefined,
          );
          if (cur) onSession?.(cur);
        }
        if (done.length) set((st) => ({ shell: st.shell.filter((r) => !done.includes(r)) }));
      } catch (e) {
        wantNew = false;
        echoText = null;
        rewinding = false;
        pendingSendSnap = null;
        if (snapshotSession) {
          if (previousSnap === undefined) turnSnapshots.delete(snapshotSession);
          else turnSnapshots.set(snapshotSession, previousSnap);
        }
        get().localNoteFor(cur, `没有发出：${e instanceof Error ? e.message : String(e)}`, "err");
        throw e;
      }
    },
    stop() {
      const c = get().current;
      if (c && c === get().handoff) {
        dropHandoff();
        set({ handoff: null });
        get().localNote("已停下，没有开新对话。");
      } // 只写了一半的摘要不带走
      if (c) control({ t: "chat_stop", session: c }).catch(() => {});
    },
    loadOlder(automatic = false) {
      const { current, loading, hasMore } = get();
      const before = oldestId;
      if (!current || loading || !before || (automatic && !hasMore)) return false;
      return loadOlderOf(current, tl, before, automatic);
    },
    reloadHistory(split = false) {
      const s = get();
      const id = split ? s.splitSession : s.current;
      if (id && (split ? s.splitHistoryError : s.historyError)) loadHistory(id);
    },
    async answer(session, qid, answer) {
      const account = get().prefs.active;
      await control({ t: "chat_answer", session, id: qid, answer });
      const id = inboxCardId(session);
      if (account !== get().prefs.active || (id != null && id !== qid)) return;
      set(sessionList.liveWaiting(session, false));
    },
    consentReply(id, allow, remember, minutes) {
      const c = get().consents.find((ask) => ask.id === id);
      if (c) void replyToConsent(c, allow, allow && remember && c.tool === "exec" ? "remember" : undefined, minutes);
    },
    clearDesktopActing,
    async stopDesktopActing() {
      const closed = await get().setLocalPref("desktop", false);
      if (!closed || get().prefs.desktop) return;
      get().localNote("已收回鼠标和键盘：设置 → 通用与权限 里的「让 Claude 使用鼠标和键盘」已关闭。");
    },
    togglePlan() {
      const k = get().current || "";
      set((s) => ({ planBy: { ...s.planBy, [k]: !s.planBy[k] } }));
    },
    ...sessionList.actions,
    ...accountState.actions,

    startRewind(session, at, text, atMs = Date.now()) {
      set({ rewind: { session, at, text, atMs, seq: ++rewindSeq } });
    },
    startFork(session, at) {
      set({ rewind: { session, at, text: "", atMs: Date.now(), seq: ++rewindSeq, fork: true } });
    },
    cancelRewind() {
      set({ rewind: null });
    },
    async runShell(command) {
      if (convCloud(get())) {
        // 云端对话：在容器的工作文件夹里跑，最长 2 分钟；只发一次
        const id = ++shellSeq,
          conv = get().current || "";
        set((s) => ({
          shell: [...s.shell, { id, command, folder: "", cloud: true, running: true, code: null, out: "" }],
        }));
        const a = await cloudShell(command);
        if (!get().shell.some((x) => x.id === id)) return;
        const never = !!a.error;
        const out = never
          ? String(a.error)
          : (String(a.out || "") + (a.timed_out ? "\n（超过 2 分钟，已停止）" : "")).replace(/\s+$/, "");
        const code = never ? null : (a.code ?? -1);
        set((s) => ({ shell: s.shell.map((x) => (x.id === id ? { ...x, running: false, code, out, never } : x)) }));
        if (!never) {
          if (conv) {
            const rec: CloudRecord = {
              cloud: true,
              conv,
              id: `bang${id}`,
              at: Date.now(),
              ok: true,
              tool: "exec",
              command: "! " + command,
              stdout: out,
              bad: code !== 0,
              cut: true,
            };
            set((s) => ({ cloudBangs: [...s.cloudBangs, rec].slice(-200) }));
          }
          useUploads.setState((s) => ({ landed: s.landed + 1 })); // 命令可能改了文件：文件面板重读
        }
        return;
      }
      const folder = folderOf(get());
      if (!folder) {
        get().localNote("先选一个项目文件夹，命令会在那里运行。", "warn");
        return;
      }
      const id = ++shellSeq;
      set((s) => ({ shell: [...s.shell, { id, command, folder, running: true, code: null, out: "" }] }));
      let r: { code: number | null; out: string };
      try {
        r = await invoke<{ code: number | null; out: string }>("run_shell", { root: folder, command }, 10 * 60 * 1000);
      } catch (e: any) {
        r = { code: null, out: e.message || String(e) };
      }
      const out = String(r?.out || "").replace(/\s+$/, "");
      set((s) => ({
        shell: s.shell.map((x) => (x.id === id ? { ...x, running: false, code: r.code ?? -1, out } : x)),
      }));
    },
    dropShell(id) {
      set((s) => ({ shell: s.shell.filter((x) => x.id !== id) }));
    },

    setBtwOpen(on) {
      set({ btwOpen: on });
    },
    async startBtw(question) {
      const q = question.trim();
      if (!q) return;
      const st = get();
      const origSession = st.current;
      const origFolder = folderOf(st);
      const origTitle = displayTitle(st.sessions.find((c) => c.id === origSession)?.title, "当前对话");
      // 提取当前对话最近几轮用户与回答摘要，限制在 6000 字符内
      const snippets: string[] = [];
      for (const it of st.items) {
        if (it.k === "user") {
          // 附件正文不进摘要，只写文件名和范围，免得一份大附件挤掉别的轮次
          const sp = splitMessage(it.text);
          snippets.push(
            `【你】${sp.attachments.map((a) => `［附件 ${a.name}，${a.range}］\n`).join("")}${sp.uploads.map((p) => `［传到云端的文件 ${p}］\n`).join("")}${sp.rest}`,
          );
        } else if (it.k === "ai") snippets.push(`【${whoOf(origSession)}】${it.text.slice(0, 1200)}`);
      }
      const digest = snippets.join("\n\n").slice(-6000);
      const payload = digest
        ? `（这是一次临时旁路提问 /btw，背景来自对话「${origTitle}」，请简洁直接回答，不要改动项目文件。）\n\n<conversation-context>\n${digest}\n</conversation-context>\n\n问题：${q}`
        : `（临时旁路提问 /btw，请简洁直接回答，不要改动项目文件。）\n\n${q}`;
      // 本机对话没有文件夹就照样不带，不借新对话选着的那个
      if (origFolder) st.setPick({ folder: origFolder });
      else if (st.sessions.find((c) => c.id === origSession)?.on_computer) st.setPick({ folder: "", noFolder: true });
      st.newChat();
      set({ btwOpen: false, btwReturnSession: origSession });
      await get().send(payload, []);
    },
    finishBtw() {
      const st = get();
      const tempId = st.current;
      const back = st.btwReturnSession;
      set({ btwReturnSession: null });
      if (tempId) st.archive(tempId, true);
      if (back) st.open(back);
      else st.newChat();
    },
    setCrossOpen(mode) {
      set({ crossOpen: mode });
    },
    async sendToSession(sessionId, text) {
      const t = text.trim();
      if (!sessionId || !t) return;
      const s = get();
      await ensureOnServer(sessionId);
      await chatSend(plainText(s, sessionId, t), t, "other");
      const target = listTitle(s.sessions.find((c) => c.id === sessionId)?.title, sessionId);
      get().localNote(`已向对话「${target}」发送消息`);
    },
    takeBackSend(id) {
      const u = takeBack(id, get().prefs.active);
      if (!u) return;
      if (!u.msg.session && echoText === u.msg.text) {
        wantNew = false;
        echoText = null;
        pendingSendSnap = null;
      }
      set({ draftInsert: { text: u.typed, images: u.msg.images, seq: ++draftSeq } });
    },
    openSplit(sessionId) {
      const st = get();
      let id = sessionId;
      if (!id) {
        const other = st.sessions
          .filter((c) => !c.archived && c.id !== st.current)
          .sort((a, b) => b.updated_at - a.updated_at)[0];
        id = other?.id || st.current || undefined;
      }
      if (!id) {
        get().localNote("先有至少一个对话才能开启分屏", "warn");
        return;
      }
      resetSplitStream();
      clearHistoryRequest(splitTl);
      splitTl = new Timeline(id);
      showReturnNotes(splitTl, st.prefs.active);
      splitOldestId = undefined;
      splitHead = null;
      splitOlder = undefined;
      splitPending = [];
      set((s) => {
        const unreadSessions = s.unreadSessions[id!]
          ? (() => {
              const { [id!]: _d, ...r } = s.unreadSessions;
              return r;
            })()
          : s.unreadSessions;
        return {
          splitSession: id,
          unreadSessions,
          splitItems: splitTl!.items,
          splitHasMore: false,
          splitLoading: true,
        };
      });
      loadHistory(id);
    },
    closeSplit() {
      resetSplitStream();
      clearHistoryRequest(splitTl);
      splitTl = null;
      splitOldestId = undefined;
      splitHead = null;
      splitOlder = undefined;
      splitPending = [];
      set({ splitSession: null, splitItems: [], splitHasMore: false, splitLoading: false, splitHistoryError: "" });
    },
    swapSplit() {
      const st = get();
      if (!st.splitSession || !st.current || st.splitSession === st.current) return;
      const a = st.current;
      const b = st.splitSession;
      st.open(b);
      st.openSplit(a);
    },
    setSplitRatio(ratio) {
      const r = Math.max(0.3, Math.min(0.7, ratio));
      save({ splitRatio: r });
      set({ splitRatio: r });
    },
    loadOlderSplit(automatic = false) {
      const st = get();
      if (!st.splitSession || st.splitLoading || !st.splitHasMore || splitOldestId === undefined) return false;
      return loadOlderOf(st.splitSession, splitTl, splitOldestId, automatic);
    },
    async sendSplit(typed) {
      const st = get();
      const sid = st.splitSession;
      const text = typed.trim();
      if (!sid || !text || !splitTl) return false;
      const target = splitTl;
      try {
        await ensureOnServer(sid);
      } catch {
        return false;
      }
      const stillHere = () =>
        get().splitSession === sid && splitTl === target && get().prefs.active === st.prefs.active;
      if (!stillHere()) return false;
      flushSplitStream();
      const pending = { k: "user" as const, id: --splitPendingId, text, at: Date.now() / 1000, fresh: true };
      splitPending.push(pending);
      syncSplit();
      try {
        await chatSend(plainText(st, sid, text), text, "split");
        return true;
      } catch (e: any) {
        if (stillHere()) {
          splitPending = splitPending.filter((item) => item !== pending);
          target.note(`发送失败：${e?.message || e}`, "err");
          syncSplit();
        }
        return false;
      }
    },
    stopSplit() {
      const sid = get().splitSession;
      if (sid && sid === get().handoff) {
        dropHandoff();
        set({ handoff: null });
        get().localNoteFor(sid, "已停下，没有开新对话。");
      }
      if (sid) control({ t: "chat_stop", session: sid }).catch(() => {});
    },
    insertDraft(text, opts) {
      set({ draftInsert: { text, seq: ++draftSeq, ...opts } });
    },
    localNote(text, tone) {
      if (tl && tl.session === get().current) {
        flushStream();
        tl.note(text, tone);
        sync();
      } else set({ error: text });
    },
    localNoteFor(session, text, tone, handoff) {
      if (!session) {
        // 新对话（尚无 session id）发起的提示：仅当前仍停在新对话时展示，绝不串投到已打开的其他会话
        if (get().current === null) set({ error: text });
        return;
      }
      if (tl && tl.session === session && get().current === session) {
        flushStream();
        tl.note(text, tone, handoff);
        sync();
        return;
      }
      if (splitTl && get().splitSession === session) {
        flushSplitStream();
        splitTl.note(text, tone, handoff);
        syncSplit();
        return;
      }
      let q = pendingSessionNotes.get(session);
      if (!q) pendingSessionNotes.set(session, (q = []));
      q.push({ text, tone, handoff });
      if (q.length > 20) q.shift();
    },
  };
});

bindLocalPaths(useC2.getState, () => folderOf(useC2.getState()));

// 未读的蓝点重启后还在
useC2.subscribe((s, was) => {
  if (s.unreadSessions !== was.unreadSessions) save({ unread: s.unreadSessions });
});

useC2.subscribe((s, was) => {
  if (was.status === "online" && s.status !== "online") {
    for (const entry of deskCreations.splice(0)) entry.onRefused?.("连接断开了");
  }
});

// 作答、恢复输出、删除对话和切账号都解除等待；主区或分屏打开后由时间线接管。
useC2.subscribe((s, was) => {
  // 断线期间可能换了问题，重连后的等待类型不能证明仍是同一张卡。
  if ((was.conn === "ready" && s.conn !== "ready") || (was.status === "online" && s.status !== "online")) {
    useInboxCards.setState(useInboxCards.getInitialState());
    return;
  }
  if (s.awaitingSessions === was.awaitingSessions && s.current === was.current && s.splitSession === was.splitSession)
    return;
  const cards = useInboxCards.getState().pendingCards;
  const pendingCards = retainPendingCards(cards, s.awaitingSessions, s.current, s.splitSession);
  if (pendingCards !== cards) useInboxCards.setState({ pendingCards });
});

setUploadNote((name, error) => useC2.getState().localNote(`${name}：${error}`, "err"));
