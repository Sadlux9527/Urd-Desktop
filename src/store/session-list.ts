import { control, isEmbedded } from "../bridge";
import { dropPage, saveSessionsCache } from "../history-cache";
import { listLocal, moveHere, removeLocal, searchLocal, sendBack, type LocalConv } from "../cloud/convs";
import { isOnline } from "../cloud/files";
import { dropHandoff, takeSummary } from "../cloud/handoff";
import { useDrafts } from "../drafts";
import { forgetReviewSession } from "../review-comments";
import { forgetDraftSession } from "../edit-drafts";
import type { Session, C2State, SetC2, GetC2 } from "./types";
import { cloudOn } from "./selectors";
import type { StoreApi } from "zustand";

type SessionActions = Pick<
  C2State,
  "rename" | "archive" | "remove" | "reloadLocal" | "moveConvHere" | "sendConvBack" | "search"
>;

interface SessionHooks {
  loadHistory(id: string): void;
  mark(label: string): void;
  queueNote(id: string, text: string): void;
}

/** 全文搜索发出去以后，等服务器回包最多这么久 */
const SEARCH_REPLY_MS = 10_000;

export function createSessionList(
  set: SetC2,
  get: GetC2,
  subscribe: StoreApi<C2State>["subscribe"],
  { loadHistory, mark, queueNote }: SessionHooks,
) {
  const backJobs = new Map<string, Promise<boolean>>();
  const recentWaiting = new Map<string, string>();
  let searchTimer = 0;
  let replyTimer = 0;
  let sessionsFromServer = false;
  let accountVersion = 0;
  let localList: LocalConv[] = [];
  // 搜索：服务器和本机各回各的，同一个词的合在一起
  let found = { q: "", server: {} as Record<string, string>, local: {} as Record<string, string> };
  // 全文搜索在等什么：wait 是打完字到发出去之间那一小会儿，之后服务器和本机各回各的
  let pending = { q: "", wait: false, server: false, local: false };
  const online = () => get().conn === "ready" && get().status === "online";
  const settle = (part?: "server" | "local") => {
    if (part) pending[part] = false;
    if (!pending.server) clearTimeout(replyTimer);
    const searching = pending.wait || pending.server || pending.local;
    if (get().searching !== searching) set({ searching });
  };
  const showHits = (q: string, part: "server" | "local", map: Record<string, string>) => {
    if (q !== get().filter) return;
    if (found.q !== q) found = { q, server: {}, local: {} };
    found[part] = map;
    set({ hits: { ...found.local, ...found.server }, hitsFor: q });
    // 还没发出去就到的，是上一次搜同一个词的回包，这一次的照样要发、要等
    if (pending.q === q && !pending.wait) settle(part);
  };
  // 断线后服务器不会再回这一次了
  subscribe((_st, was) => {
    if (!online()) {
      if (pending.server) settle("server");
      if (was?.status === "online" && was.conn === "ready") recentWaiting.clear();
    }
  });
  const onServer = (list: Session[]) => list.filter((c) => !c.local);
  const account = () => String(get().usage?.me || get().prefs.me || "");
  const isLocal = (id: string | null | undefined) => !!id && !!get().sessions.find((c) => c.id === id)?.local;
  /** 服务器的列表 + 本机的。两边都有时听服务器的；服务器的列表还没来（只有缓存）时听本机的。 */
  const setLists = (server: Session[], awaitingSessions = get().awaitingSessions) => {
    const was = new Set(
      get()
        .sessions.filter((c) => c.local)
        .map((c) => c.id),
    );
    const mine = new Set(localList.map((c) => c.id));
    const base = sessionsFromServer ? server : server.filter((c) => !mine.has(c.id));
    const there = new Set(base.map((c) => c.id));
    set({ sessions: base.concat(localList.filter((c) => !there.has(c.id))), awaitingSessions });
    // 开着的对话换了地方（两边的事件编号不同）：重新加载，往前翻才接得上
    const st = get();
    for (const id of new Set([st.current, st.splitSession])) {
      if (id && was.has(id) !== isLocal(id) && st.sessions.some((c) => c.id === id)) loadHistory(id);
    }
  };
  const loadLocal = async () => {
    const me = account(),
      version = accountVersion;
    const list = await listLocal(me);
    if (accountVersion !== version || account() !== me) return; // 等的时候切了账号
    if (!list.length && !localList.length) return;
    localList = list;
    setLists(onServer(get().sessions));
  };

  function forgetSessions(ids: Set<string>) {
    if (!ids.size) return;
    const { current, splitSession, handoff } = get();
    if (current && ids.has(current)) get().newChat();
    if (splitSession && ids.has(splitSession)) get().closeSplit();
    for (const id of ids) {
      recentWaiting.delete(id);
      takeSummary(id);
      dropPage(id, get().prefs.active);
    }
    if (handoff && ids.has(handoff)) dropHandoff();
    set((st) => ({
      sessions: st.sessions.map((c) => (ids.has(c.id) && c.waiting ? { ...c, waiting: undefined } : c)),
      awaitingSessions: Object.fromEntries(Object.entries(st.awaitingSessions).filter(([id]) => !ids.has(id))),
      unreadSessions: Object.fromEntries(Object.entries(st.unreadSessions).filter(([id]) => !ids.has(id))),
      handoff: handoff && ids.has(handoff) ? null : st.handoff,
    }));
  }

  function liveWaiting(id: string, waiting: string | false, sessions = get().sessions): Partial<C2State> {
    if (waiting) recentWaiting.set(id, waiting);
    else recentWaiting.delete(id);
    const was = get().awaitingSessions;
    if (!!was[id] === !!waiting && sessions.find((c) => c.id === id)?.waiting === (waiting || undefined)) return {};
    const awaitingSessions = { ...was };
    if (waiting) awaitingSessions[id] = true;
    else delete awaitingSessions[id];
    return {
      awaitingSessions,
      sessions: sessions.map((c) => (c.id === id ? { ...c, waiting: waiting || undefined } : c)),
    };
  }

  function receiveList(list: Session[]) {
    const s = get();
    if (!sessionsFromServer) {
      sessionsFromServer = true;
      mark(`会话列表 ${list.length} 个`);
    }
    if (s.prefs.active) saveSessionsCache(s.prefs.active, list);
    set((st) => ({ status: st.status || (isEmbedded ? "online" : st.status) }));
    // 服务器少了对话：可能是移到这台电脑了（原版自动移的，或者另一个窗口），看一眼本机
    const now = new Map(list.map((c) => [c.id, c]));
    const gone = s.sessions.filter((c) => !c.local && !now.has(c.id) && !localList.some((l) => l.id === c.id));
    const archived = list.filter((c) => c.archived).map((c) => c.id);
    const version = accountVersion;
    let awaitingSessions = s.awaitingSessions;
    if (recentWaiting.size) list = list.slice();
    for (const [index, c] of list.entries()) {
      // 列表可能比刚到的问题更早生成，先让实时事件赢一次。
      const recent = recentWaiting.get(c.id);
      recentWaiting.delete(c.id);
      const marked = !!awaitingSessions[c.id],
        waiting = !c.archived && (!!c.waiting || (!!recent && marked));
      if (recent && marked && !c.archived && c.waiting !== recent) list[index] = { ...c, waiting: recent };
      if (waiting === marked) continue;
      if (awaitingSessions === s.awaitingSessions) awaitingSessions = { ...awaitingSessions };
      if (waiting) awaitingSessions[c.id] = true;
      else delete awaitingSessions[c.id];
    }
    setLists(list, awaitingSessions);
    const clean = () => {
      if (version !== accountVersion) return;
      const known = new Map(get().sessions.map((c) => [c.id, c]));
      forgetSessions(
        new Set([
          ...archived.filter((id) => known.get(id)?.archived),
          ...gone.filter((c) => !known.has(c.id)).map((c) => c.id),
        ]),
      );
    };
    if (gone.length && cloudOn(get())) void loadLocal().then(clean);
    else clean();
  }

  function cacheAfterLogin(active: string) {
    const sessions = get().sessions;
    if (sessionsFromServer && active && sessions.length) saveSessionsCache(active, onServer(sessions));
  }

  function reset() {
    clearTimeout(searchTimer);
    clearTimeout(replyTimer);
    pending = { q: "", wait: false, server: false, local: false };
    backJobs.clear();
    recentWaiting.clear();
    found = { q: "", server: {}, local: {} };
    localList = [];
    sessionsFromServer = false;
    accountVersion++;
  }

  const actions: SessionActions = {
    rename(id, title) {
      control({ t: "chat_rename", session: id, title }).catch(() => {});
    },
    archive(id, archived) {
      control({ t: "chat_archive", session: id, archived }).catch(() => {});
      if (archived) forgetSessions(new Set([id]));
    },
    remove(id) {
      forgetSessions(new Set([id]));
      const forgetDraft = () => {
        useDrafts.getState().forgetSession(id);
        forgetReviewSession(id);
        forgetDraftSession(id);
      };
      if (isLocal(id)) {
        removeLocal(account(), id)
          .then(forgetDraft)
          .catch((e) => get().localNote(`没有删掉：${e?.message || e}`, "err"))
          .then(loadLocal);
        return;
      }
      control({ t: "chat_delete", session: id })
        .then(forgetDraft)
        .catch(() => {});
    },
    reloadLocal: loadLocal,
    async moveConvHere(id, auto = false) {
      const me = account(),
        version = accountVersion;
      const busy = get().convMove;
      if (busy) {
        if (!auto) get().localNote("正在搬另一个对话，等它搬完再移。", "warn");
        return false;
      }
      if (!me || !isOnline()) {
        if (!auto) get().localNote("没有连上服务器，先等连接恢复。", "warn");
        return false;
      }
      set({ convMove: { id, to: "here", auto } });
      try {
        await moveHere(me, id, loadLocal, (done, size) => set({ convMove: { id, to: "here", done, size, auto } }));
        if (version !== accountVersion) return false;
        // 开着的话会从本机重新加载一遍，提示排在加载完之后。自己移的不说：打开时末尾本来就写着「保存在这台电脑上」
        if (!auto) queueNote(id, "这个对话已移到这台电脑，服务器上已清除。");
        setLists(onServer(get().sessions).filter((c) => c.id !== id));
        return true;
      } catch (e: any) {
        if (!auto && version === accountVersion)
          get().localNoteFor(id, `没有移走，对话仍在服务器上：${e?.message || e}`, "err");
        return false;
      } finally {
        if (version === accountVersion) {
          set({ convMove: null });
          void loadLocal();
          control({ t: "chat_list" }).catch(() => {});
        }
      }
    },
    sendConvBack(id) {
      // 同一个对话同时要送两次（点了菜单又发消息）：等同一趟
      const going = backJobs.get(id);
      if (going) return going;
      const version = accountVersion;
      const job = (async () => {
        const fail = (why: string) => {
          if (version === accountVersion) get().localNoteFor(id, `没能送回云端，对话仍在这台电脑上：${why}`, "err");
          return false;
        };
        // 后台在搬别的对话：排在它后面，不叫人再发一次
        while (version === accountVersion && get().convMove)
          await new Promise<void>((ok) => {
            const off = subscribe((st) => {
              if (!st.convMove) {
                off();
                ok();
              }
            });
          });
        if (version !== accountVersion) return false;
        if (!isOnline()) return fail("没有连上服务器");
        set({ convMove: { id, to: "back" } });
        try {
          await sendBack(account(), id, (done, size) => set({ convMove: { id, to: "back", done, size } }));
        } catch (e: any) {
          return fail(e?.message || String(e));
        } finally {
          if (version === accountVersion) set({ convMove: null });
        }
        if (version !== accountVersion) return false;
        localList = localList.filter((c) => c.id !== id);
        const st = get();
        set({
          sessions: st.sessions.map((c) => {
            if (c.id !== id || !c.local) return c;
            const { local: _l, size: _s, ...rest } = c;
            return rest;
          }),
        });
        for (const open of new Set([st.current, st.splitSession])) if (open === id) loadHistory(id);
        control({ t: "chat_list" }).catch(() => {});
        return true;
      })().finally(() => {
        if (backJobs.get(id) === job) backJobs.delete(id);
      });
      backJobs.set(id, job);
      return job;
    },
    search(q) {
      const filter = q.trim().toLowerCase();
      clearTimeout(searchTimer);
      clearTimeout(replyTimer);
      // 没连上、本机也没有存对话时没处可搜，不显示「正在搜索」
      pending = {
        q: filter,
        wait: filter.length >= 2 && (online() || localList.length > 0),
        server: false,
        local: false,
      };
      set({ filter, searching: pending.wait, ...(filter.length < 2 ? { hits: {} } : {}) });
      if (filter.length < 2) return;
      const version = accountVersion;
      searchTimer = window.setTimeout(() => {
        const sent = (pending = { q: filter, wait: false, server: online(), local: localList.length > 0 });
        const done = (part: "server" | "local") => {
          if (pending === sent) settle(part);
        };
        if (sent.server) {
          control({ t: "chat_search", q: filter }).catch(() => done("server"));
          // 发出去了不等于会回：到时间还没回就不等了，已有的结果留着
          replyTimer = window.setTimeout(() => done("server"), SEARCH_REPLY_MS);
        }
        // 本机的对话在本机搜（断线时也行），两边的结果合在一起
        if (sent.local)
          void searchLocal(account(), filter)
            .then(
              (map) => {
                if (version === accountVersion) showHits(filter, "local", map);
              },
              () => {},
            )
            .finally(() => {
              if (version === accountVersion) done("local");
            });
        settle();
      }, 250);
    },
  };
  return { actions, receiveList, liveWaiting, reset, cacheAfterLogin, isLocal, account, loadLocal, showHits };
}
