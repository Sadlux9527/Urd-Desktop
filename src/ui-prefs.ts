// 纯界面偏好与侧栏本地状态（从 store.ts 和组件局部 state 拆出，单一响应式数据源，正常侧栏 / 悬停预览 / 设置页实时同步）。
import { create } from "zustand";
import { normKey } from "./sidebar/tree";

export type ViewMode = "chat" | "trace";
export type DiffLayout = "auto" | "unified" | "split";
export type SidebarGroup = "workspace" | "tree" | "flat";
export type SidebarSort = "recent" | "manual";
export type SidebarFilter = "active" | "archived" | "all";
export type SidebarDensity = "relaxed" | "compact";
export type SidebarStatusSide = "right" | "left";
export type SidebarCollapsedMode = "rail" | "hidden";
export type SidebarEntryId = "search" | "skills" | "shortcuts" | "project" | "schedules";
export type RunningStyle = "breathe" | "shimmer" | "ring";
export type MessageEnter = "flight" | "grow";
export type TurnNavPosition = "left-top" | "left-center" | "right-center";
export type ComposerGap = "compact" | "theme" | "roomy";
export type ChatWidth = "narrow" | "default" | "wide" | "full";
export type ThinkMode = "progressive" | "continuous" | "collapsed";

const LS_MAIN = "c2-refresh";
const LS_ENTRIES = "c2-refresh-side-entries";
const LS_ALIAS = "c2-refresh-folder-alias";
const LS_FOLD = "c2-refresh-side-folded";
const LS_WS_ORDER = "c2-refresh-ws-order";
const LS_CONV_ORDER = "c2-refresh-conv-order";
const LS_THINK = "c2-refresh-think-mode";

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 存不下就留在内存 */
  }
}

/** 与 store.ts 共用 c2-refresh 键，增量写入字段不覆盖另一侧的键 */
function saveMain(patch: Record<string, unknown>) {
  const cur = readJson<Record<string, unknown>>(LS_MAIN, {});
  writeJson(LS_MAIN, { ...cur, ...patch });
}

const initMain = readJson<Record<string, unknown>>(LS_MAIN, {});

function initEntries(): Record<SidebarEntryId, boolean> {
  const raw = readJson<Record<string, unknown>>(LS_ENTRIES, {});
  return {
    search: raw.search !== false,
    skills: raw.skills !== false,
    shortcuts: raw.shortcuts === true,
    project: raw.project !== false,
    schedules: raw.schedules !== false,
  };
}

function initGroup(): SidebarGroup {
  const g = initMain.sidebarGroup;
  return g === "tree" || g === "flat" || g === "workspace" ? g : "workspace";
}

function initDateView(): boolean {
  if (typeof initMain.sidebarDateView === "boolean") return initMain.sidebarDateView;
  return initMain.sidebarGroup === "date";
}

function initThink(): ThinkMode {
  try {
    const v = localStorage.getItem(LS_THINK);
    if (v === "progressive" || v === "continuous" || v === "collapsed") return v;
  } catch {
    /* */
  }
  return "progressive";
}

function readStrList(key: string): string[] {
  const v = readJson<unknown>(key, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export interface UiPrefsState {
  // 对话视图与导航
  viewMode: ViewMode;
  showTurnNav: boolean;
  keepAwake: boolean;
  turnNavPosition: TurnNavPosition;
  runningStyle: RunningStyle;
  chatReveal: boolean;
  chatAnchor: boolean;
  messageEnter: MessageEnter;
  composerGap: ComposerGap;
  chatWidth: ChatWidth;
  composerMarkdown: boolean;
  composerMdFolded: boolean;
  diffWrap: boolean;
  diffLayout: DiffLayout;
  thinkMode: ThinkMode;

  // 侧栏视图与形态
  sidebarGroup: SidebarGroup;
  sidebarDateView: boolean;
  sidebarSort: SidebarSort;
  sidebarFilter: SidebarFilter;
  sidebarDensity: SidebarDensity;
  sidebarStatusSide: SidebarStatusSide;
  sidebarCollapsedMode: SidebarCollapsedMode;
  sidebarPeek: boolean;
  sidebarEntries: Record<SidebarEntryId, boolean>;

  // 侧栏工作区本地组织（跨正常侧栏与悬停预览侧栏共享）
  folderAlias: Record<string, string>;
  foldedGroups: string[];
  wsOrder: string[];
  convOrder: string[];

  // 动作
  setViewMode(m: ViewMode): void;
  toggleViewMode(): void;
  setShowTurnNav(on: boolean): void;
  setKeepAwake(on: boolean): void;
  setTurnNavPosition(p: TurnNavPosition): void;
  setRunningStyle(r: RunningStyle): void;
  setChatReveal(on: boolean): void;
  setChatAnchor(on: boolean): void;
  setMessageEnter(m: MessageEnter): void;
  setComposerGap(g: ComposerGap): void;
  setChatWidth(w: ChatWidth): void;
  setComposerMarkdown(on: boolean): void;
  setComposerMdFolded(on: boolean): void;
  setDiffWrap(on: boolean): void;
  setDiffLayout(layout: DiffLayout): void;
  setThinkMode(m: ThinkMode): void;

  setSidebarGroup(g: SidebarGroup): void;
  setSidebarDateView(on: boolean): void;
  setSidebarSort(s: SidebarSort): void;
  setSidebarFilter(f: SidebarFilter): void;
  setSidebarDensity(d: SidebarDensity): void;
  setSidebarStatusSide(side: SidebarStatusSide): void;
  setSidebarCollapsedMode(m: SidebarCollapsedMode): void;
  setSidebarPeek(on: boolean): void;
  toggleSidebarEntry(id: SidebarEntryId): void;

  setFolderAlias(path: string, name: string | null): void;
  toggleFoldedGroup(key: string, legacyName?: string): void;
  setWsOrder(order: string[]): void;
  setConvOrder(order: string[]): void;
}

export const useUiPrefs = create<UiPrefsState>((set, get) => ({
  viewMode: initMain.viewMode === "trace" ? "trace" : "chat",
  showTurnNav: initMain.showTurnNav !== false,
  keepAwake: initMain.keepAwake !== false,
  turnNavPosition:
    initMain.turnNavPosition === "left-center" || initMain.turnNavPosition === "right-center"
      ? initMain.turnNavPosition
      : "left-top",
  runningStyle:
    initMain.runningStyle === "shimmer" || initMain.runningStyle === "ring" ? initMain.runningStyle : "breathe",
  chatReveal: initMain.chatReveal !== false,
  chatAnchor: initMain.chatAnchor !== false,
  messageEnter: initMain.messageEnter === "grow" ? "grow" : "flight",
  composerGap: initMain.composerGap === "compact" || initMain.composerGap === "roomy" ? initMain.composerGap : "theme",
  chatWidth:
    initMain.chatWidth === "narrow" || initMain.chatWidth === "wide" || initMain.chatWidth === "full"
      ? initMain.chatWidth
      : "default",
  composerMarkdown: initMain.composerMarkdown !== false,
  composerMdFolded: !!initMain.composerMdFolded,
  diffWrap: !!initMain.diffWrap,
  diffLayout: initMain.diffLayout === "split" || initMain.diffLayout === "unified" ? initMain.diffLayout : "auto",
  thinkMode: initThink(),

  sidebarGroup: initGroup(),
  sidebarDateView: initDateView(),
  sidebarSort: initMain.sidebarSort === "manual" ? "manual" : "recent",
  sidebarFilter:
    initMain.sidebarFilter === "archived" || initMain.sidebarFilter === "all" ? initMain.sidebarFilter : "active",
  sidebarDensity: initMain.sidebarDensity === "compact" ? "compact" : "relaxed",
  sidebarStatusSide: initMain.sidebarStatusSide === "left" ? "left" : "right",
  sidebarCollapsedMode: initMain.sidebarCollapsedMode === "hidden" ? "hidden" : "rail",
  sidebarPeek: !!initMain.sidebarPeek,
  sidebarEntries: initEntries(),

  folderAlias: readJson<Record<string, string>>(LS_ALIAS, {}),
  foldedGroups: readStrList(LS_FOLD),
  wsOrder: readStrList(LS_WS_ORDER),
  convOrder: readStrList(LS_CONV_ORDER),

  setViewMode(m) {
    saveMain({ viewMode: m });
    set({ viewMode: m });
  },
  toggleViewMode() {
    const next: ViewMode = get().viewMode === "chat" ? "trace" : "chat";
    saveMain({ viewMode: next });
    set({ viewMode: next });
  },
  setShowTurnNav(on) {
    saveMain({ showTurnNav: on });
    set({ showTurnNav: on });
  },
  setKeepAwake(on) {
    saveMain({ keepAwake: on });
    set({ keepAwake: on });
  },
  setTurnNavPosition(p) {
    saveMain({ turnNavPosition: p });
    set({ turnNavPosition: p });
  },
  setRunningStyle(r) {
    saveMain({ runningStyle: r });
    set({ runningStyle: r });
  },
  setChatReveal(on) {
    saveMain({ chatReveal: on });
    set({ chatReveal: on });
  },
  setChatAnchor(on) {
    saveMain({ chatAnchor: on });
    set({ chatAnchor: on });
  },
  setMessageEnter(m) {
    saveMain({ messageEnter: m });
    set({ messageEnter: m });
  },
  setComposerGap(g) {
    saveMain({ composerGap: g });
    set({ composerGap: g });
  },
  setChatWidth(w) {
    saveMain({ chatWidth: w });
    set({ chatWidth: w });
  },
  setComposerMarkdown(on) {
    saveMain({ composerMarkdown: on });
    set({ composerMarkdown: on });
  },
  setComposerMdFolded(on) {
    saveMain({ composerMdFolded: on });
    set({ composerMdFolded: on });
  },
  setDiffWrap(on) {
    saveMain({ diffWrap: on });
    set({ diffWrap: on });
  },
  setDiffLayout(diffLayout) {
    saveMain({ diffLayout });
    set({ diffLayout });
  },
  setThinkMode(m) {
    try {
      localStorage.setItem(LS_THINK, m);
    } catch {
      /* */
    }
    set({ thinkMode: m });
  },

  setSidebarGroup(g) {
    saveMain({ sidebarGroup: g, sidebarDateView: false });
    set({ sidebarGroup: g, sidebarDateView: false });
  },
  setSidebarDateView(on) {
    saveMain({ sidebarDateView: on });
    set({ sidebarDateView: on });
  },
  setSidebarSort(s) {
    saveMain({ sidebarSort: s });
    set({ sidebarSort: s });
  },
  setSidebarFilter(f) {
    saveMain({ sidebarFilter: f });
    set({ sidebarFilter: f });
  },
  setSidebarDensity(d) {
    saveMain({ sidebarDensity: d });
    set({ sidebarDensity: d });
  },
  setSidebarStatusSide(side) {
    saveMain({ sidebarStatusSide: side });
    set({ sidebarStatusSide: side });
  },
  setSidebarCollapsedMode(m) {
    saveMain({ sidebarCollapsedMode: m });
    set({ sidebarCollapsedMode: m });
  },
  setSidebarPeek(on) {
    saveMain({ sidebarPeek: on });
    set({ sidebarPeek: on });
  },
  toggleSidebarEntry(id) {
    const next = { ...get().sidebarEntries, [id]: !get().sidebarEntries[id] };
    writeJson(LS_ENTRIES, next);
    set({ sidebarEntries: next });
  },

  setFolderAlias(path, name) {
    // 同一个文件夹换个写法（末尾的 /、Windows 的 \）存过的也换掉
    const next = Object.fromEntries(Object.entries(get().folderAlias).filter(([p]) => normKey(p) !== normKey(path)));
    if (name) next[path] = name;
    writeJson(LS_ALIAS, next);
    set({ folderAlias: next });
  },
  toggleFoldedGroup(key, legacyName) {
    const cur = new Set(get().foldedGroups);
    if (cur.has(key) || (legacyName && cur.has(legacyName))) {
      cur.delete(key);
      if (legacyName) cur.delete(legacyName);
    } else {
      cur.add(key);
    }
    const list = [...cur];
    writeJson(LS_FOLD, list);
    set({ foldedGroups: list });
  },
  setWsOrder(order) {
    writeJson(LS_WS_ORDER, order);
    set({ wsOrder: order });
  },
  setConvOrder(order) {
    writeJson(LS_CONV_ORDER, order);
    set({ convOrder: order });
  },
}));
