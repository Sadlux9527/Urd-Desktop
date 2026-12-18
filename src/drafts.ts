// 跨组件挂载的会话草稿存储（首页 Composer、对话 Composer、分屏 SplitPane 共享同一份按 scope 分桶的响应式存储）。
// 异步附件提取与异步发送清理直接写入 store，不会因组件卸载或发送期间继续输入而丢失或覆盖新草稿。
// 文字和引用卡片存进 localStorage，退出、崩溃后还在；图片和文件附件不存，只记个数，重开时提示重新加。
import { create } from "zustand";
import type { Att } from "./attach/extract";
import { isQuote, type SentAttachment } from "./attach/format";
import { dropUpload, useUploads } from "./cloud/upload";
import { isPopout } from "./popout-link";

export interface DraftImg {
  media_type: string;
  data: string;
  url: string;
  /** 太大，缩小过才附上的 */
  small?: boolean;
}

/** 发出去的图变回输入框里的缩略图 */
export const asDraftImg = (i: { media_type: string; data: string }): DraftImg => ({
  ...i,
  url: `data:${i.media_type};base64,${i.data}`,
});

export interface DraftBucket {
  text: string;
  imgs: DraftImg[];
  atts: Att[];
  carried: SentAttachment[];
  /** 上次退出时草稿里有、但没存下来的附件个数，提示重新加 */
  lost?: number;
}

export const EMPTY_DRAFT: DraftBucket = Object.freeze({
  text: "",
  imgs: [],
  atts: [],
  carried: [],
}) as DraftBucket;

interface DraftStore {
  buckets: Record<string, DraftBucket>;
  patch(scope: string, fn: (b: DraftBucket) => DraftBucket): void;
  setText(scope: string, u: string | ((prev: string) => string)): void;
  setImgs(scope: string, u: DraftImg[] | ((prev: DraftImg[]) => DraftImg[])): void;
  setAtts(scope: string, u: Att[] | ((prev: Att[]) => Att[])): void;
  setCarried(scope: string, u: SentAttachment[] | ((prev: SentAttachment[]) => SentAttachment[])): void;
  /** 发送完成后只清掉当时发出去的那份文字与附件；等待期间用户新打的字或新拖的附件原样保留。 */
  clearSent(
    scope: string,
    sent: { text: string; imgs?: DraftImg[]; attIds?: string[]; carried?: SentAttachment[] },
  ): void;
  /** 「有几个附件没留下」的提示点掉 */
  dismissLost(scope: string): void;
  /** 对话删了：各账号下这个对话的草稿都不要了 */
  forgetSession(id: string): void;
}

const getBucket = (buckets: Record<string, DraftBucket>, scope: string): DraftBucket =>
  buckets[scope] ?? { text: "", imgs: [], atts: [], carried: [] };

// ---- 存盘 ----
const KEY = "c2desk-drafts";
/** 最多留最近改过的这么多份 */
const MAX_SAVED = 50;
interface Saved {
  text: string;
  quotes: SentAttachment[];
  lost: number;
  at: number;
}

function readSaved(): Record<string, Saved> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
/** 每个 scope 最后改动的时间，超过 MAX_SAVED 份时丢最旧的 */
const touched: Record<string, number> = {};

/** 启动时从磁盘读回来的草稿 */
export function savedDrafts(): Record<string, DraftBucket> {
  const out: Record<string, DraftBucket> = {};
  for (const [scope, d] of Object.entries(readSaved())) {
    if (typeof d?.text !== "string") continue;
    touched[scope] = Number(d.at) || 0;
    out[scope] = {
      text: d.text,
      imgs: [],
      atts: [],
      carried: Array.isArray(d.quotes) ? d.quotes : [],
      ...(d.lost > 0 ? { lost: d.lost } : {}),
    };
  }
  return out;
}

export const useDrafts = create<DraftStore>((set) => ({
  buckets: savedDrafts(),
  patch(scope, fn) {
    set((s) => ({
      buckets: { ...s.buckets, [scope]: fn(getBucket(s.buckets, scope)) },
    }));
  },
  setText(scope, u) {
    set((s) => {
      const cur = getBucket(s.buckets, scope);
      const text = typeof u === "function" ? u(cur.text) : u;
      if (text === cur.text) return s;
      return { buckets: { ...s.buckets, [scope]: { ...cur, text } } };
    });
  },
  setImgs(scope, u) {
    set((s) => {
      const cur = getBucket(s.buckets, scope);
      const imgs = typeof u === "function" ? u(cur.imgs) : u;
      return { buckets: { ...s.buckets, [scope]: { ...cur, imgs } } };
    });
  },
  setAtts(scope, u) {
    set((s) => {
      const cur = getBucket(s.buckets, scope);
      const atts = typeof u === "function" ? u(cur.atts) : u;
      return { buckets: { ...s.buckets, [scope]: { ...cur, atts } } };
    });
  },
  setCarried(scope, u) {
    set((s) => {
      const cur = getBucket(s.buckets, scope);
      const carried = typeof u === "function" ? u(cur.carried) : u;
      return { buckets: { ...s.buckets, [scope]: { ...cur, carried } } };
    });
  },
  clearSent(scope, sent) {
    set((s) => {
      const cur = s.buckets[scope];
      if (!cur) return s;
      // 发出去了，「有几个附件没留下」的提示也不用了
      const sentImgs = sent.imgs?.length ? new Set(sent.imgs) : null;
      const sentAttIds = sent.attIds?.length ? new Set(sent.attIds) : null;
      const sentCarried = sent.carried?.length ? new Set(sent.carried) : null;
      const next: DraftBucket = {
        // 只有当前原始正文仍然完全等于发送时的草稿快照才清空；等待期间新增的任何字符（含换行/空格）都保留
        text: cur.text === sent.text ? "" : cur.text,
        imgs: sentImgs ? cur.imgs.filter((x) => !sentImgs.has(x)) : cur.imgs,
        atts: sentAttIds ? cur.atts.filter((x) => !sentAttIds.has(x.id)) : cur.atts,
        carried: sentCarried ? cur.carried.filter((x) => !sentCarried.has(x)) : cur.carried,
      };
      return { buckets: { ...s.buckets, [scope]: next } };
    });
  },
  dismissLost(scope) {
    set((s) => {
      const cur = s.buckets[scope];
      if (!cur?.lost) return s;
      const { lost: _, ...rest } = cur;
      return { buckets: { ...s.buckets, [scope]: rest } };
    });
  },
  forgetSession(id) {
    const suffix = `::${id}`;
    for (const u of useUploads.getState().list) {
      if (!u.panel && u.scope.endsWith(suffix)) dropUpload(u.id);
    }
    set((s) => {
      const gone = Object.keys(s.buckets).filter((k) => k.endsWith(suffix));
      if (!gone.length) return s;
      const buckets = { ...s.buckets };
      for (const k of gone) {
        delete buckets[k];
        delete touched[k];
      }
      return { buckets };
    });
  },
}));

let timer: ReturnType<typeof setTimeout> | null = null;
let uploadCounts = new Map<string, number>();
/** 马上写盘，返回文字是否都存下了。弹出窗口的草稿由主窗口保存。 */
export function flushDrafts(): boolean {
  if (isPopout) return true;
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  const { buckets } = useDrafts.getState();
  const keep: [string, Saved][] = [];
  for (const scope of new Set([...Object.keys(buckets), ...uploadCounts.keys()])) {
    const b = buckets[scope] ?? EMPTY_DRAFT;
    const quotes = b.carried.filter(isQuote);
    const lost =
      b.imgs.length + b.atts.length + b.carried.length - quotes.length + (b.lost ?? 0) + (uploadCounts.get(scope) ?? 0);
    if (!b.text.trim() && !quotes.length && !lost) continue;
    keep.push([scope, { text: b.text, quotes, lost, at: touched[scope] ?? Date.now() }]);
  }
  keep.sort((a, b) => b[1].at - a[1].at);
  const saved = Object.fromEntries(keep.slice(0, MAX_SAVED));
  try {
    if (keep.length) localStorage.setItem(KEY, JSON.stringify(saved));
    else localStorage.removeItem(KEY);
  } catch {
    if (!keep.length) return true;
    for (const d of Object.values(saved)) {
      d.lost += d.quotes.length;
      d.quotes = [];
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(saved));
    } catch {
      const previous = readSaved();
      return keep.every(([scope, d]) => !d.text.trim() || previous[scope]?.text === d.text);
    }
  }
  return keep.slice(MAX_SAVED).every(([, d]) => !d.text.trim());
}

if (!isPopout) {
  useDrafts.subscribe((s, prev) => {
    if (s.buckets === prev.buckets) return;
    const now = Date.now();
    for (const k in s.buckets) if (s.buckets[k] !== prev.buckets[k]) touched[k] = now;
    timer ??= setTimeout(flushDrafts, 500);
  });
  useUploads.subscribe((s, prev) => {
    // 上传进度不影响草稿，只在加减附件时更新计数。
    if (s.list.length === prev.list.length) return;
    const next = new Map<string, number>();
    for (const u of s.list) if (!u.panel) next.set(u.scope, (next.get(u.scope) ?? 0) + 1);
    const now = Date.now();
    for (const scope of new Set([...uploadCounts.keys(), ...next.keys()])) {
      if (uploadCounts.get(scope) === next.get(scope)) continue;
      touched[scope] = now;
      timer ??= setTimeout(flushDrafts, 500);
    }
    uploadCounts = next;
  });
  addEventListener("pagehide", () => {
    if (timer !== null) flushDrafts();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && timer !== null) flushDrafts();
  });
}

export const draftBucketOf = (scope: string) => (s: DraftStore) => s.buckets[scope] ?? EMPTY_DRAFT;
