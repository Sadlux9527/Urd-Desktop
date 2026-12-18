// 对话首页历史的本机缓存：点开对话时先用上次拿到的那一页画出来，服务器的回包到了再对一遍。
// 历史要走 C2 → 服务器来回一趟，冷启动后第一次打开一个对话常要等一会儿，这段时间对话区是空的。
// 内存里一份（切回来直接用），IndexedDB 一份（重启 C2 后也有）。只存首页（最新的一页），最多 40 个对话。
import type { ChatEvent } from "./timeline";

export interface CachedPage {
  session: string;
  events: ChatEvent[];
  more: boolean;
  at: number;
}

const DB_NAME = "c2-refresh-history";
const STORE = "pages";
const MAX_SESSIONS = 40;
/** 单页太大（长工具输出）就不落盘，只留内存：免得 IndexedDB 越存越大。 */
const MAX_PAGE_CHARS = 3_000_000;
const SESSIONS_KEY = "c2-refresh-sessions-v1";

const mem = new Map<string, CachedPage>();
const inflight = new Map<string, Promise<CachedPage | null>>();
const pageKey = (session: string, account: string) => (account ? JSON.stringify([account, session]) : session);
export type HistoryPage = Pick<CachedPage, "events" | "more">;
// 翻过的页不落盘。保留那次的首页，供首页前移时衔接，也不受首页缓存淘汰影响。
const olderHistory = new Map<string, HistoryPage & { head: HistoryPage }>();

export function clearOlderHistory() {
  olderHistory.clear();
}

export function peekHistoryHead(session: string, account: string): HistoryPage | null {
  return peekPage(session, account) ?? olderHistory.get(pageKey(session, account))?.head ?? null;
}

export function olderForHead(session: string, account: string, head: HistoryPage): HistoryPage | undefined {
  return olderForPage(head, olderHistory.get(pageKey(session, account)));
}

export function olderForPage(
  head: HistoryPage,
  saved: (HistoryPage & { head: HistoryPage }) | undefined,
): HistoryPage | undefined {
  const first = head.events[0]?.id;
  if (!saved || !head.more || !first) return;
  if (first === saved.head.events[0]?.id) return saved;
  const inOlder = saved.events.findIndex((e) => e.id === first);
  if (inOlder >= 0) return { events: saved.events.slice(0, inOlder), more: saved.more };
  const inHead = saved.head.events.findIndex((e) => e.id === first);
  if (inHead > 0) return { events: saved.events.concat(saved.head.events.slice(0, inHead)), more: saved.more };
  if (saved.head.events.at(-1)?.id === first - 1)
    return { events: saved.events.concat(saved.head.events), more: saved.more };
}

export function rememberOlder(session: string, account: string, head: HistoryPage, page: HistoryPage) {
  const previous = olderForHead(session, account, head);
  olderHistory.set(pageKey(session, account), {
    head,
    events: previous ? page.events.concat(previous.events) : page.events,
    more: page.more,
  });
}

export function rebaseOlder(session: string, account: string, head: HistoryPage): HistoryPage | undefined {
  const key = pageKey(session, account),
    older = olderForHead(session, account, head);
  if (head.more && older) olderHistory.set(key, { ...older, head });
  else olderHistory.delete(key);
  return older;
}
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE))
          db.createObjectStore(STORE, { keyPath: "session" }).createIndex("at", "at");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/** 启动空闲后预热 IndexedDB 连接，避免第一次点击对话时多等 ~20ms 开库时间。 */
export function warmHistoryDb() {
  void openDb();
}

/** 同步读内存缓存（已打开过或悬停/按下预取过时直接命中，0ms 无白屏闪烁）。 */
export function peekPage(session: string, account = ""): CachedPage | null {
  return mem.get(pageKey(session, account)) ?? null;
}

/** 先查内存，没有再读盘（并发调用合并成一次读盘）。读不到就是 null，不报错。 */
export async function readPage(session: string, account = ""): Promise<CachedPage | null> {
  const key = pageKey(session, account);
  const hit = mem.get(key);
  if (hit) return hit;
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      const db = await openDb();
      if (!db) return null;
      return new Promise<CachedPage | null>((resolve) => {
        try {
          const req = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
          req.onsuccess = () => {
            const v = req.result as CachedPage | undefined;
            if (inflight.get(key) === p && v && Array.isArray(v.events)) {
              const page = { ...v, session };
              mem.set(key, page);
              if (mem.size > MAX_SESSIONS) mem.delete(mem.keys().next().value!);
              resolve(page);
            } else resolve(null);
          };
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    })().finally(() => {
      if (inflight.get(key) === p) inflight.delete(key);
    });
    inflight.set(key, p);
  }
  return p;
}

/** 侧栏按下（pointerdown）时提前把该会话首页从 IndexedDB 拉进内存，等 click 触发时已 0ms 命中。 */
export function prefetchPage(session: string, account = "") {
  const key = pageKey(session, account);
  if (!session || mem.has(key) || inflight.has(key)) return;
  void readPage(session, account);
}

/** 会话列表按账号缓存到 localStorage：冷启 / Cmd+R 后立刻画出侧栏与首页热力图，不必空等 0.5–1.3s 远端 chat_list。 */
export function saveSessionsCache<T extends { id: string; running?: boolean }>(active: string, sessions: T[]) {
  if (!active || !sessions.length) return;
  try {
    // 缓存里不存 running=true，避免启动时误显进行中动画
    const slim = sessions.slice(0, 300).map((s) => (s.running ? { ...s, running: false } : s));
    localStorage.setItem(SESSIONS_KEY, JSON.stringify({ active, at: Date.now(), sessions: slim }));
  } catch {
    /* 存储满则忽略 */
  }
}

export function readSessionsCache<T>(active?: string): T[] | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSIONS_KEY) || "null");
    if (!raw || !Array.isArray(raw.sessions) || !raw.sessions.length) return null;
    if (active && raw.active !== active) return null;
    return raw.sessions as T[];
  } catch {
    return null;
  }
}

/** 服务器回来的首页存一份。写盘在后台做，失败就算了。 */
export function savePage(session: string, events: ChatEvent[], more: boolean, account = "") {
  const key = pageKey(session, account);
  inflight.delete(key);
  const page: CachedPage = { session, events, more, at: Date.now() };
  mem.delete(key); // 重新放到最后：先丢的是最久没打开的，不是最早放进来的
  mem.set(key, page);
  if (mem.size > MAX_SESSIONS) mem.delete(mem.keys().next().value!);
  let size = 0;
  for (const e of events) {
    size += (e.text?.length || 0) + 40;
    if (size > MAX_PAGE_CHARS) return;
  }
  void openDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(STORE, "readwrite");
      const st = tx.objectStore(STORE);
      st.put({ ...page, session: key });
      // 超过上限把最久没打开的删掉
      const keys: string[] = [];
      const cur = st.index("at").openKeyCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) {
          keys.push(String(c.primaryKey));
          c.continue();
          return;
        }
        for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SESSIONS))) st.delete(k);
      };
    } catch {
      /* 写不了就不缓存 */
    }
  });
}

export function dropPage(session: string, account = "") {
  const key = pageKey(session, account);
  olderHistory.delete(key);
  mem.delete(key);
  inflight.delete(key);
  void openDb().then((db) => {
    try {
      db?.transaction(STORE, "readwrite").objectStore(STORE).delete(key);
    } catch {
      /* */
    }
  });
}

/** 缓存的这一页和服务器回来的是不是同一份：条数、首尾 id 都一样就当一样，不再重画。 */
export function samePage(a: ChatEvent[], b: ChatEvent[]): boolean {
  if (a.length !== b.length || !a.length) return false;
  const last = a.length - 1;
  return a[0].id === b[0].id && a[last].id === b[last].id && a[last].text === b[last].text;
}

/** 启动计时：写进 c2ui.log，看冷启动每一段花了多久。时间从顶层页面开始加载算起。 */
export function bootMark(label: string) {
  try {
    let origin = performance.timeOrigin;
    try {
      origin = (window.parent as Window).performance.timeOrigin;
    } catch {
      /* 不是同源父页面 */
    }
    const ms = Math.round(performance.timeOrigin + performance.now() - origin);
    const w = window as unknown as {
      webkit?: { messageHandlers?: Record<string, { postMessage(b: unknown): void } | undefined> };
    };
    w.webkit?.messageHandlers?.c2uiLog?.postMessage(`[t] +${ms}ms ${label}`);
  } catch {
    /* 不在 C2 里 */
  }
}
