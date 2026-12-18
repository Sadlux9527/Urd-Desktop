// 侧栏（照 DSH：顶部快捷入口、工作区视图下拉 + 日期切换铃铛 + 分组/排序/筛选菜单 + 添加工作区、按工作区/工作区树/单列表/按日期展示、跨平台指针拖拽排序、行尾相对时间与状态点）。
// 树/排序纯逻辑在 src/sidebar/tree.ts，底栏在 SidebarFooter.tsx，窄轨在 SidebarRail.tsx，UI 偏好在 src/ui-prefs.ts。
import {
  ArchiveIcon,
  CalendarIcon,
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  EyeOffIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  FolderTreeIcon,
  HistoryIcon,
  KeyboardIcon,
  ListIcon,
  ManualSortIcon,
  MessageIcon,
  MessagePlusIcon,
  MoreIcon,
  PencilIcon,
  PlusIcon,
  ProjectIcon,
  RestoreIcon,
  SearchIcon,
  SlidersIcon,
  StarIcon,
  TrashIcon,
  ZapIcon,
} from "./icons";
import { UrdLogo, UrdMark } from "./Brand";
import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { prefetchPage } from "../history-cache";
import { isCoreMode } from "../bridge";
import { useProject } from "../project/store";
import { cloudOn, folderOf, useC2, type Session } from "../store";
import { useUiPrefs, type SidebarFilter } from "../ui-prefs";
import { useTheme } from "../theme";
import { Popover, PopItem, ask, askText, menuKeys, pageZoom, tell } from "./ui";
import { MoveItem, ShareItem, askRemove } from "./Cloud";
import { SidebarFooter } from "./SidebarFooter";
import { copyLocalPath, revealLocal } from "../localpath";
import { FILE_MANAGER, folderLabels, baseName as lastName, keys } from "../paths";
import {
  CLOUD_GROUP,
  UNBOUND_GROUP,
  applyOrder,
  buildWorkspaceTree,
  dateGroupOf,
  folderAliasOf,
  folderBaseName,
  folderDisplayName,
  normKey,
  relTime,
  reorderList,
  type TreeNode,
  type WsGroup,
} from "../sidebar/tree";
import { useSidebarDrag } from "../sidebar/drag";
import { listTitle } from "../title";
import { isHandedTask } from "../cloud/subtasks";
import { agentName, isOtherAgent } from "../cloud/agents";

export { SidebarRail } from "./SidebarRail";

/** 每组先显示几条，多的收在「显示更多」里 */
const GROUP_PREVIEW = 5;

const VIEW_LABELS: Record<SidebarFilter, string> = {
  active: "工作区",
  archived: "已归档",
  all: "全部",
};

type ConvStatus = "awaiting" | "running" | "unread" | null;

export function Sidebar({
  width,
  onResize,
  closing = false,
  anim = false,
  peek = false,
  onPeekEnter,
  onPeekLeave,
}: {
  width: number;
  onResize: (w: number) => void;
  /** 正在收起：留在 DOM 里播退场，不可交互 */
  closing?: boolean;
  /** 用户开关过（首屏挂载不播入场） */
  anim?: boolean;
  /** 收起后悬停左缘浮出的预览侧栏（从顶栏下方 46px 开始，不遮挡顶栏展开按钮） */
  peek?: boolean;
  onPeekEnter?: () => void;
  onPeekLeave?: () => void;
}) {
  const { sessions, current, splitSession, folders, unreadSessions, awaitingSessions, consents, moving } = useC2(
    useShallow((s) => ({
      sessions: s.sessions,
      current: s.current,
      splitSession: s.splitSession,
      folders: s.prefs.folders,
      unreadSessions: s.unreadSessions,
      awaitingSessions: s.awaitingSessions,
      consents: s.consents.length,
      moving: s.convMove?.auto ? undefined : s.convMove?.id, // 自己移的在后台做，不转圈
    })),
  );
  const cloud = useC2(cloudOn);
  const curFolder = useC2(folderOf);
  const {
    open,
    newChat,
    rename,
    archive,
    remove,
    pickWorkspace,
    addAllowedFolder,
    removeAllowedFolder,
    openSearch,
    setShortcutsOpen,
  } = useC2.getState();

  const {
    sidebarGroup,
    sidebarDateView,
    sidebarSort,
    sidebarFilter,
    sidebarDensity,
    sidebarStatusSide,
    entries,
    runningStyle,
    alias,
    foldedGroups,
    wsOrder,
    convOrder,
  } = useUiPrefs(
    useShallow((s) => ({
      sidebarGroup: s.sidebarGroup,
      sidebarDateView: s.sidebarDateView,
      sidebarSort: s.sidebarSort,
      sidebarFilter: s.sidebarFilter,
      sidebarDensity: s.sidebarDensity,
      sidebarStatusSide: s.sidebarStatusSide,
      entries: s.sidebarEntries,
      runningStyle: s.runningStyle,
      alias: s.folderAlias,
      foldedGroups: s.foldedGroups,
      wsOrder: s.wsOrder,
      convOrder: s.convOrder,
    })),
  );
  const {
    setSidebarGroup,
    setSidebarDateView,
    setSidebarSort,
    setSidebarFilter,
    toggleSidebarEntry,
    setFolderAlias,
    toggleFoldedGroup,
    setWsOrder,
    setConvOrder,
  } = useUiPrefs.getState();

  const brandTheme = useTheme();

  const [menu, setMenu] = useState<{ c: Session; x: number; y: number; open: boolean } | null>(null);
  const [pmenu, setPmenu] = useState<{ g: string; path: string; x: number; y: number; open: boolean } | null>(null);
  const [navMenu, setNavMenu] = useState<{ x: number; y: number; open: boolean } | null>(null);
  const [viewOpen, setViewOpen] = useState(false);
  const [optsOpen, setOptsOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  // 跨午夜时 dayKey 变化，自动触发日期分组重算
  const dayKey = new Date(nowMs).toDateString();

  const viewBtn = useRef<HTMLButtonElement>(null);
  const optsBtn = useRef<HTMLButtonElement>(null);

  const folded = useMemo(() => new Set(foldedGroups), [foldedGroups]);
  const isFoldedKey = (key: string, legacyName?: string) => folded.has(key) || (!!legacyName && folded.has(legacyName));

  const toggleExpand = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const isCloudSession = (c: Session) => cloud && !c.on_computer && !c.local;

  const {
    runningList,
    flatList,
    dateGroups,
    wsGroups,
    treeSpecialTop,
    treeNodes,
    treeSpecialBottom,
    projects,
    wsNameByFolder,
    arcCount,
  } = useMemo(() => {
    const day0 = new Date();
    day0.setHours(0, 0, 0, 0);
    const t0 = day0.getTime() / 1000;
    const arcCount = sessions.filter((c) => c.archived).length;
    const visible = sessions.filter((c) => {
      if (sidebarFilter === "active") return !c.archived;
      if (sidebarFilter === "archived") return !!c.archived;
      return true;
    });

    const regularRecent = visible.filter((c) => !c.project_id).sort((a, b) => b.updated_at - a.updated_at);
    const regular = sidebarSort === "manual" ? applyOrder(regularRecent, (c) => c.id, convOrder) : regularRecent;
    const runningList = sidebarFilter !== "archived" ? regular.filter((c) => c.running) : [];
    const rest = sidebarFilter !== "archived" ? regular.filter((c) => !c.running) : regular;

    const dateGroups = new Map<string, Session[]>();
    for (const c of rest) {
      const g = dateGroupOf(c.updated_at, t0);
      if (!dateGroups.has(g)) dateGroups.set(g, []);
      dateGroups.get(g)!.push(c);
    }

    const pathMap = new Map<string, { raw: string; list: Session[]; latest: number }>();
    const cloudSessions: Session[] = [];
    const unboundSessions: Session[] = [];

    for (const c of rest) {
      if (cloud && !c.on_computer && !c.local) {
        cloudSessions.push(c);
        continue;
      }
      if (!c.folder) {
        unboundSessions.push(c);
        continue;
      }
      const k = normKey(c.folder);
      let entry = pathMap.get(k);
      if (!entry) {
        entry = { raw: c.folder, list: [], latest: c.updated_at };
        pathMap.set(k, entry);
      }
      entry.list.push(c);
      if (c.updated_at > entry.latest) entry.latest = c.updated_at;
    }

    if (sidebarFilter !== "archived") {
      for (const f of folders) {
        if (!f) continue;
        const k = normKey(f);
        if (!pathMap.has(k)) pathMap.set(k, { raw: f, list: [], latest: 0 });
      }
    }

    const allRawPaths = [...pathMap.values()].map((v) => v.raw);
    const disambig = new Map(folderLabels(allRawPaths).map((l) => [normKey(l.path), l]));
    const wsNameByFolder = new Map<string, string>();

    const pathGroups: WsGroup[] = [];
    for (const [k, v] of pathMap) {
      const d = disambig.get(k);
      const custom = folderAliasOf(v.raw, alias);
      const name = custom || d?.name || folderBaseName(v.raw);
      wsNameByFolder.set(k, name);
      pathGroups.push({
        key: k,
        path: v.raw,
        name,
        hint: custom ? undefined : d?.hint || undefined,
        list: v.list,
        latest: v.latest,
      });
    }

    const sortedPathsRecent = pathGroups.slice().sort((a, b) => {
      if (a.latest && b.latest) return b.latest - a.latest;
      if (a.latest) return -1;
      if (b.latest) return 1;
      return 0;
    });

    const specialTop: WsGroup[] = [];
    if (cloudSessions.length) {
      specialTop.push({
        key: CLOUD_GROUP,
        name: "云端",
        list: cloudSessions,
        latest: Math.max(...cloudSessions.map((c) => c.updated_at)),
      });
    }
    const specialBottom: WsGroup[] = [];
    if (unboundSessions.length) {
      specialBottom.push({
        key: UNBOUND_GROUP,
        name: "未关联文件夹",
        list: unboundSessions,
        latest: Math.max(...unboundSessions.map((c) => c.updated_at)),
      });
    }

    const baseWs = [...specialTop, ...sortedPathsRecent, ...specialBottom];
    const wsGroups = sidebarSort === "manual" ? applyOrder(baseWs, (g) => g.key, wsOrder) : baseWs;

    const treePathGroups =
      sidebarSort === "manual" ? applyOrder(sortedPathsRecent, (g) => g.key, wsOrder) : sortedPathsRecent;
    const treeNodes = buildWorkspaceTree(treePathGroups);

    const projects = new Map<string, Session[]>();
    for (const c of visible.filter((c) => c.project_id)) {
      const k = c.project || c.project_id!;
      if (!projects.has(k)) projects.set(k, []);
      projects.get(k)!.push(c);
    }

    return {
      runningList,
      flatList: rest,
      dateGroups,
      wsGroups,
      treeSpecialTop: specialTop,
      treeNodes,
      treeSpecialBottom: specialBottom,
      projects,
      wsNameByFolder,
      arcCount,
    };
  }, [sessions, folders, sidebarFilter, sidebarSort, cloud, alias, wsOrder, convOrder, dayKey]);

  /** 组头的「+」：底栏文件夹切到这个项目，开一个空白新对话 */
  const newChatIn = async (folder: string) => {
    // 已经从列表移除的工作区：先加回来。内核只认列表里的文件夹，不加回来新对话里的本机工具用不了它
    if (!folders.some((f) => normKey(f) === normKey(folder))) await addAllowedFolder(folder, true);
    useC2.getState().setPick({ folder });
    newChat();
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".input-box textarea")?.focus());
  };

  const closePmenu = () => setPmenu((m) => m && { ...m, open: false });
  const inFolder = (path: string) => {
    const nk = normKey(path);
    return sessions.filter((c) => !c.project_id && c.folder && normKey(c.folder) === nk);
  };
  const renameProject = async (path: string, shown: string) => {
    closePmenu();
    const n = (await askText({ title: "重命名项目", value: shown, ok: "保存" }))?.trim();
    if (n === undefined) return;
    setFolderAlias(path, !n || n === folderBaseName(path) ? null : n);
  };
  // 内核只认列表里的文件夹：移除以后，下面的对话不能再在这台电脑上读写它。还有没归档的对话就先说清楚
  const unlistProject = async (path: string, shown: string) => {
    closePmenu();
    const live = inFolder(path).filter((c) => !c.archived).length;
    if (
      live &&
      !(await ask({
        title: `从工作区列表移除「${shown}」？`,
        body: `里面的 ${live} 个对话还会留在侧栏，但 Claude 不能再读写这个文件夹；加回工作区列表就恢复。\n${path} 里的文件不会动。`,
        ok: "移除",
      }))
    )
      return;
    void removeAllowedFolder(path);
  };
  const archiveProject = (path: string, on: boolean) => {
    closePmenu();
    for (const c of inFolder(path)) if (!c.local && !!c.archived !== on) archive(c.id, on);
  };
  const deleteProject = async (path: string, shown: string) => {
    closePmenu();
    const all = inFolder(path);
    const busy = all.filter((c) => c.running);
    const doomed = all.filter((c) => !c.running);
    if (!doomed.length)
      return tell({
        title: "没有可删的对话",
        body: busy.length ? "这个项目里的对话都在运行，先停止再删。" : "这个工作区里还没有对话。",
      });
    const ok = await ask({
      title: `删除工作区「${shown}」的对话？`,
      body:
        `会删掉这个项目的 ${doomed.length} 个对话（含已归档的${doomed.some((c) => c.local) ? `和 ${doomed.filter((c) => c.local).length} 个只保存在这台电脑上的` : ""}），聊天记录无法恢复。` +
        (busy.length ? `${busy.length} 个正在运行的会留下。` : "") +
        `文件夹 ${path} 和里面的文件不动。`,
      ok: "删除",
      danger: true,
    });
    if (!ok) return;
    for (const c of doomed) remove(c.id);
    if (!busy.length) setFolderAlias(path, null);
  };

  const closeMenu = () => setMenu((m) => m && { ...m, open: false });
  const doRename = async (c: Session) => {
    closeMenu();
    const n = (await askText({ title: "重命名对话", value: c.title || "", ok: "保存" }))?.trim();
    if (n && n !== c.title) rename(c.id, n);
  };
  const doRemove = async (c: Session) => {
    closeMenu();
    if (c.running) return tell({ title: "这个对话正在运行", body: "先停止再删除。" });
    if (await askRemove(c)) remove(c.id);
  };

  const manual = sidebarSort === "manual";
  const allWsKeys = useMemo(() => wsGroups.map((g) => g.key), [wsGroups]);
  const allConvIds = useMemo(() => flatList.map((c) => c.id), [flatList]);

  const dropWs = (from: string, to: string, after: boolean) => {
    const base = [...new Set([...wsOrder, ...allWsKeys])];
    const visibleBase = base.filter((k) => allWsKeys.includes(k));
    const reordered = reorderList(visibleBase, from, to, after);
    let index = 0;
    setWsOrder(base.map((key) => (allWsKeys.includes(key) ? reordered[index++] : key)));
  };
  const dropConv = (from: string, to: string, after: boolean) => {
    const base = [...new Set([...convOrder, ...allConvIds])];
    const visibleBase = base.filter((id) => allConvIds.includes(id));
    const reordered = reorderList(visibleBase, from, to, after);
    let index = 0;
    setConvOrder(base.map((id) => (allConvIds.includes(id) ? reordered[index++] : id)));
  };

  const {
    dragState,
    startDrag: startPointerDrag,
    isClickSuppressed,
  } = useSidebarDrag({
    manual,
    onDropWs: dropWs,
    onDropConv: dropConv,
  });

  const statusOf = (c: Session): ConvStatus => {
    if (awaitingSessions[c.id] || (consents > 0 && c.running && c.id === current)) return "awaiting";
    if (c.running) return "running";
    if (unreadSessions[c.id] && c.id !== current) return "unread"; // 正开着的标了未读，离开以后才显示
    return null;
  };
  const mergeStatus = (a: ConvStatus, b: ConvStatus): ConvStatus => {
    const rank = (x: ConvStatus) => (x === "awaiting" ? 3 : x === "running" ? 2 : x === "unread" ? 1 : 0);
    return rank(a) >= rank(b) ? a : b;
  };
  const renderStatus = (st: ConvStatus) => {
    if (st === "awaiting") return <span className="st-dot st-await" aria-label="等待确认" title="等待你的确认或回答" />;
    if (st === "running") {
      if (runningStyle === "breathe") return <span className="run" aria-label="运行中" />;
      if (runningStyle === "ring") return <span className="run-ring" aria-label="运行中" />;
      return null;
    }
    if (st === "unread") return <span className="st-dot st-unread" aria-label="未读" title="未读" />;
    return null;
  };

  const row = (c: Session, opts?: { showWsChip?: boolean; draggable?: boolean }) => {
    const isCur = c.id === current;
    const isMenuOn = !!menu?.open && menu.c.id === c.id;
    const st = statusOf(c);
    const shimmerTitle = st === "running" && runningStyle === "shimmer" && !isCur;
    const wsChip = opts?.showWsChip
      ? isCloudSession(c)
        ? "云端"
        : c.folder
          ? wsNameByFolder.get(normKey(c.folder)) || folderDisplayName(c.folder, alias)
          : ""
      : "";
    const timeLabel = !wsChip ? relTime(c.updated_at, nowMs) : "";
    const canDrag = !!opts?.draggable && manual && !c.project_id;
    const isDropOver = dragState?.kind === "conv" && dragState.over === c.id && dragState.from !== c.id;
    const isDraggingSelf = dragState?.kind === "conv" && dragState.from === c.id;
    const statusMark = renderStatus(st);
    const meta = [
      c.local && "保存在这台电脑上",
      c.folder && lastName(c.folder),
      new Date(c.updated_at * 1000).toLocaleString(),
    ]
      .filter(Boolean)
      .join(" · ");
    const fullTitle = listTitle(c.title);
    const tip = isHandedTask(c.title) ? `${fullTitle}\n${c.title}…` : fullTitle; // 交来的任务：悬停时看得到原来那句

    return (
      <div
        key={c.id}
        role="button"
        tabIndex={0}
        aria-current={isCur || undefined}
        data-menu={isMenuOn || undefined}
        data-drag-conv={canDrag ? c.id : undefined}
        data-dragging={isDraggingSelf || undefined}
        data-drop={isDropOver ? (dragState.after ? "after" : "before") : undefined}
        className={
          "conv" +
          (isCur ? " cur" : "") +
          (c.archived ? " is-arc" : "") +
          (shimmerTitle ? " is-shimmer" : "") +
          (canDrag ? " is-drag" : "")
        }
        onPointerDown={(e) => {
          prefetchPage(c.id, useC2.getState().prefs.active);
          if (canDrag) startPointerDrag("conv", c.id, e);
        }}
        onClick={() => {
          if (isClickSuppressed()) return;
          open(c.id);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open(c.id);
          }
        }}
        onContextMenu={(e) => {
          if (c.project_id) return;
          e.preventDefault();
          setMenu({ c, x: e.clientX, y: e.clientY, open: true });
        }}
        title={meta ? `${tip}\n${meta}` : tip}
      >
        {sidebarStatusSide === "left" && statusMark && <span className="conv-lead">{statusMark}</span>}
        <span className="t">{fullTitle}</span>
        {isOtherAgent(c) && <span className="conv-agent">{agentName(c.agent!)}</span>}
        <span className="conv-tail">
          {moving === c.id ? <span className="run-ring" aria-label="正在搬运" /> : null}
          {sidebarStatusSide === "right" && statusMark}
          {wsChip ? (
            <span className="conv-ws">{wsChip}</span>
          ) : (
            timeLabel && <span className="conv-time">{timeLabel}</span>
          )}
        </span>
        {!c.project_id && (
          <span className="conv-acts" onClick={(e) => e.stopPropagation()}>
            {c.archived && !c.local && (
              <button
                type="button"
                className="conv-act"
                title="取消归档"
                aria-label="取消归档"
                onClick={() => archive(c.id, false)}
              >
                <RestoreIcon size={14} />
              </button>
            )}
            {c.archived && (
              <button
                type="button"
                className="conv-act is-danger"
                title="删除对话"
                aria-label="删除对话"
                onClick={() => void doRemove(c)}
              >
                <TrashIcon size={14} />
              </button>
            )}
            <button
              type="button"
              className="conv-act"
              aria-label="更多"
              title="更多操作"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setMenu({ c, x: r.left, y: r.bottom + 2, open: true });
              }}
            >
              <MoreIcon size={14} />
            </button>
          </span>
        )}
      </div>
    );
  };

  const keepShown = (c: Session) =>
    c.id === current || c.id === splitSession || !!unreadSessions[c.id] || !!awaitingSessions[c.id];
  /** 别的对话交来的任务收进组末的「子任务」行；正在跑、等你处理、正开着、分屏开着的留在外面。
   *  做完没读的也收：主会话已经拿到报告，一次交十个，做完不该又撑开十行 */
  const tucked = (c: Session) =>
    isHandedTask(c.title) && !c.running && c.id !== current && c.id !== splitSession && statusOf(c) !== "awaiting";
  const groupBody = (
    key: string,
    list: Session[],
    opts?: { showWsChip?: boolean; draggable?: boolean },
    preview = true,
  ) => {
    const sub = list.filter(tucked);
    const main = sub.length ? list.filter((c) => !sub.includes(c)) : list;
    const subKey = key + ":sub";
    const openSub = expanded.has(subKey);
    const unread = sub.filter((c) => unreadSessions[c.id]).length;
    return (
      <>
        {preview ? limited(key, main, opts) : main.map((c) => row(c, opts))}
        {sub.length > 0 && (
          <button
            type="button"
            className="conv-more conv-sub"
            aria-expanded={openSub}
            onClick={() => toggleExpand(subKey)}
            title="其他对话交给 ChatGPT、Gemini 的任务"
          >
            <ChevronDownIcon size={12} className="conv-sub-chev" />
            <span>子任务（{sub.length}）</span>
            {unread > 0 && (
              <span className="conv-sub-unread" aria-label={`${unread} 个未读`}>
                {unread}
              </span>
            )}
          </button>
        )}
        {openSub && sub.map((c) => row(c, { ...opts, draggable: false }))}
      </>
    );
  };
  const limited = (key: string, list: Session[], opts?: { showWsChip?: boolean; draggable?: boolean }) => {
    const extra = list.length - GROUP_PREVIEW;
    if (extra <= 1) return list.map((c) => row(c, opts));
    const openAll = expanded.has(key);
    const collapsed = list.filter((c, i) => i < GROUP_PREVIEW || keepShown(c));
    const hiddenN = list.length - collapsed.length;
    if (hiddenN <= 0) return list.map((c) => row(c, opts));
    const shown = openAll ? list : collapsed;
    return (
      <>
        {shown.map((c) => row(c, opts))}
        <button type="button" className="conv-more" aria-expanded={openAll} onClick={() => toggleExpand(key)}>
          {openAll ? "收起" : `显示更多（${hiddenN}）`}
        </button>
      </>
    );
  };

  const collectTreeInfo = (nodes: TreeNode[]): { cur: Session | null; st: ConvStatus } => {
    let cur: Session | null = null;
    let st: ConvStatus = null;
    for (const n of nodes) {
      if (n.kind === "ws") {
        for (const c of n.ws.list) {
          if (c.id === current) cur = c;
          st = mergeStatus(st, statusOf(c));
        }
        if (n.children.length) {
          const sub = collectTreeInfo(n.children);
          if (sub.cur) cur = sub.cur;
          st = mergeStatus(st, sub.st);
        }
      } else {
        const sub = collectTreeInfo(n.children);
        if (sub.cur) cur = sub.cur;
        st = mergeStatus(st, sub.st);
      }
    }
    return { cur, st };
  };

  const renderWsGroup = (ws: WsGroup, depth = 0, children?: TreeNode[]) => {
    const isFolded = isFoldedKey(ws.key, ws.name);
    const shown = isFolded ? ws.list.filter((c) => c.id === current) : ws.list;
    const menuOn = !!pmenu?.open && pmenu.g === ws.key;
    const hasChildren = !!children?.length;
    const canDrag = manual && depth === 0;
    const isDropOver = dragState?.kind === "ws" && dragState.over === ws.key && dragState.from !== ws.key;
    const isDraggingSelf = dragState?.kind === "ws" && dragState.from === ws.key;
    const subInfo = isFolded && hasChildren ? collectTreeInfo(children!) : { cur: null, st: null as ConvStatus };
    const wsFoldStatus = isFolded
      ? ws.list.reduce<ConvStatus>((acc, c) => mergeStatus(acc, statusOf(c)), subInfo.st)
      : null;
    const foldedHasCur = isFolded && (shown.length > 0 || !!subInfo.cur);

    return (
      <section
        key={ws.key}
        className="grp-folder"
        style={depth > 0 ? ({ "--ws-indent": `${depth * 12}px` } as React.CSSProperties) : undefined}
        data-folded={isFolded || undefined}
        data-has-cur={foldedHasCur || undefined}
        data-drag-ws={canDrag ? ws.key : undefined}
        data-dragging={isDraggingSelf || undefined}
        data-drop={isDropOver ? (dragState.after ? "after" : "before") : undefined}
      >
        <div
          className={"day day-folder" + (canDrag ? " is-drag" : "")}
          data-menu={menuOn || undefined}
          onPointerDown={canDrag ? (e) => startPointerDrag("ws", ws.key, e) : undefined}
        >
          <button
            type="button"
            className="day-toggle"
            aria-expanded={ws.list.length > 0 || hasChildren ? !isFolded : undefined}
            onClick={() => {
              if (isClickSuppressed()) return;
              if (ws.list.length === 0 && !hasChildren && ws.path) newChatIn(ws.path);
              else toggleFoldedGroup(ws.key, ws.name);
            }}
            title={ws.list.length === 0 && !hasChildren && ws.path ? `${ws.path}（点击新建对话）` : ws.path || ws.name}
          >
            <span className="day-name">{ws.name}</span>
            {ws.hint && <span className="day-hint">{ws.hint}</span>}
            {(ws.list.length > 0 || hasChildren) && <ChevronDownIcon size={12} className="day-chev" />}
            {isFolded && ws.list.length > 0 && <span className="day-count">{ws.list.length}</span>}
            {wsFoldStatus && <span className="day-status">{renderStatus(wsFoldStatus)}</span>}
          </button>
          {ws.path && (
            <div className="day-acts">
              <button
                type="button"
                className="day-act day-icon"
                aria-haspopup="menu"
                aria-expanded={menuOn}
                title="项目操作"
                aria-label={`${ws.name} 的项目操作`}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setPmenu(menuOn ? null : { g: ws.key, path: ws.path!, x: r.left, y: r.bottom + 4, open: true });
                }}
              >
                <MoreIcon size={14} />
              </button>
              <button
                type="button"
                className="day-act day-icon"
                onClick={() => newChatIn(ws.path!)}
                title={`在「${ws.name}」里新建对话`}
                aria-label={`在 ${ws.name} 里新建对话`}
              >
                <MessagePlusIcon size={15} />
              </button>
            </div>
          )}
        </div>
        {ws.list.length > 0 &&
          (isFolded
            ? shown.map((c) => row(c, { draggable: true }))
            : groupBody("f:" + ws.key, ws.list, { draggable: true }))}
        {isFolded &&
          subInfo.cur &&
          !shown.some((c) => c.id === subInfo.cur!.id) &&
          row(subInfo.cur, { showWsChip: true })}
        {!isFolded && hasChildren && children!.map(renderTreeNode)}
      </section>
    );
  };

  const renderTreeNode = (node: TreeNode): React.ReactNode => {
    if (node.kind === "ws") return renderWsGroup(node.ws, node.depth, node.children);
    const isFolded = isFoldedKey(node.key);
    const subInfo = isFolded ? collectTreeInfo(node.children) : { cur: null, st: null as ConvStatus };
    return (
      <section
        key={node.key}
        className="grp-folder grp-tree-dir"
        style={node.depth > 0 ? ({ "--ws-indent": `${node.depth * 12}px` } as React.CSSProperties) : undefined}
        data-folded={isFolded || undefined}
        data-has-cur={!!subInfo.cur || undefined}
      >
        <div className="day day-folder day-tree-dir">
          <button
            type="button"
            className="day-toggle"
            aria-expanded={!isFolded}
            onClick={() => toggleFoldedGroup(node.key)}
            title={subInfo.cur ? `${node.name}（包含当前对话）` : node.name}
          >
            <FolderIcon className="tree-dir-ico" />
            <span className="day-name">{node.name}</span>
            <ChevronDownIcon size={12} className="day-chev" />
            {subInfo.st && <span className="day-status">{renderStatus(subInfo.st)}</span>}
          </button>
        </div>
        {isFolded && subInfo.cur && row(subInfo.cur, { showWsChip: true })}
        {!isFolded && node.children.map(renderTreeNode)}
      </section>
    );
  };

  const hasContent =
    runningList.length > 0 ||
    projects.size > 0 ||
    (sidebarDateView
      ? dateGroups.size > 0
      : sidebarGroup === "flat"
        ? flatList.length > 0
        : sidebarGroup === "tree"
          ? treeSpecialTop.length + treeNodes.length + treeSpecialBottom.length > 0
          : wsGroups.length > 0);

  const brandMode = brandTheme.brandMode || "default";
  const brandName = (brandMode === "custom" && brandTheme.brandName) || "Urd";

  return (
    <aside
      className={"side" + (peek ? " is-peek" : "")}
      style={{ width, "--side-w": `${width}px` } as React.CSSProperties}
      data-density={sidebarDensity}
      data-status-side={sidebarStatusSide}
      data-anim={anim || undefined}
      data-closing={closing || undefined}
      inert={closing || undefined}
      onPointerEnter={peek ? onPeekEnter : undefined}
      onPointerLeave={peek ? onPeekLeave : undefined}
    >
      <div
        className="side-top"
        onContextMenu={(e) => {
          e.preventDefault();
          setNavMenu({ x: e.clientX, y: e.clientY, open: true });
        }}
      >
        {brandMode !== "hidden" && (
          <div className="brand" aria-label={brandName}>
            {brandMode === "custom" ? (
              <>
                {brandTheme.brandIcon ? (
                  <img className="brand-custom-img" src={brandTheme.brandIcon} alt="" />
                ) : (
                  <UrdMark />
                )}
                <span className="brand-custom-name">{brandName}</span>
              </>
            ) : (
              <UrdLogo />
            )}
          </div>
        )}
        <button type="button" className="newchat" onClick={newChat} title={keys("新对话（Cmd+N）")}>
          <span className="nav-ic plus">
            <PlusIcon />
          </span>
          <span className="nav-label">新对话</span>
          <kbd className="nav-kbd">{keys("⌘N")}</kbd>
        </button>

        {entries.search && (
          <button
            type="button"
            className="side-nav"
            onClick={() => openSearch("all")}
            title={keys("全局搜索对话、文件夹与技能（Cmd+K）")}
          >
            <span className="nav-ic">
              <SearchIcon className="ni ni-search" />
            </span>
            <span className="nav-label">搜索</span>
            <kbd className="nav-kbd">{keys("⌘K")}</kbd>
          </button>
        )}

        {entries.skills && (
          <button
            type="button"
            className="side-nav"
            onClick={() => openSearch("skills")}
            title="浏览命令、技能与常用片段"
          >
            <span className="nav-ic">
              <ZapIcon className="ni ni-bolt" />
            </span>
            <span className="nav-label">技能与命令</span>
          </button>
        )}

        {entries.shortcuts && (
          <button
            type="button"
            className="side-nav"
            onClick={() => setShortcutsOpen(true)}
            title={keys("查看全部键盘快捷键（Cmd+/）")}
          >
            <span className="nav-ic">
              <KeyboardIcon className="ni ni-keys" />
            </span>
            <span className="nav-label">快捷键</span>
            <kbd className="nav-kbd">{keys("⌘/")}</kbd>
          </button>
        )}

        {entries.project && curFolder && (
          <button
            type="button"
            className="side-nav"
            onClick={() => useProject.getState().openPage(curFolder)}
            title={`「${folderBaseName(curFolder)}」的固定资料、约定、记住的决定和设计规范`}
          >
            <span className="nav-ic">
              <ProjectIcon className="ni ni-folder" />
            </span>
            <span className="nav-label">项目资料</span>
          </button>
        )}

        {isCoreMode && entries.schedules && (
          <button
            type="button"
            className="side-nav"
            onClick={() => useC2.getState().openSettings("schedules")}
            title="到点自动发一条消息"
          >
            <span className="nav-ic">
              <ClockIcon className="ni ni-keys" />
            </span>
            <span className="nav-label">定时任务</span>
          </button>
        )}
      </div>

      {/* DSH 工作区标题行：左「工作区 ∨」，右「铃铛 / 筛选滑块 / 添加工作区」 */}
      <div className="side-sec-head">
        <button
          ref={viewBtn}
          type="button"
          className="ws-view-btn"
          aria-haspopup="menu"
          aria-expanded={viewOpen}
          data-open={viewOpen || undefined}
          onClick={() => setViewOpen(!viewOpen)}
          title="切换工作区、已归档或全部对话视图"
        >
          <span>{VIEW_LABELS[sidebarFilter]}</span>
          <ChevronDownIcon size={12} className="ws-view-caret" />
        </button>

        <div className="side-sec-acts">
          <button
            type="button"
            className={"side-sec-btn" + (sidebarDateView ? " is-date" : "")}
            aria-pressed={sidebarDateView}
            aria-label={sidebarDateView ? "按工作区分组" : "按日期排列"}
            title={sidebarDateView ? "切换回工作区视图" : "按日期排列"}
            onClick={() => setSidebarDateView(!sidebarDateView)}
          >
            <CalendarIcon />
          </button>

          <button
            ref={optsBtn}
            type="button"
            className={"side-sec-btn" + (optsOpen ? " on" : "")}
            aria-haspopup="menu"
            aria-expanded={optsOpen}
            aria-label="分组、排序与筛选"
            title="分组、排序与筛选"
            onClick={() => setOptsOpen(!optsOpen)}
          >
            <SlidersIcon />
          </button>

          <button
            type="button"
            className="side-sec-btn"
            aria-label="添加工作区"
            title="添加工作区…"
            onClick={() => void pickWorkspace()}
          >
            <FolderPlusIcon />
          </button>
        </div>

        <Popover
          open={viewOpen}
          onClose={() => setViewOpen(false)}
          anchor={viewBtn}
          side="below-left"
          className="ws-view-pop"
          label="对话视图"
        >
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            {(
              [
                ["active", "工作区"],
                ["archived", arcCount ? `已归档（${arcCount}）` : "已归档"],
                ["all", "全部"],
              ] as [SidebarFilter, string][]
            ).map(([id, label]) => (
              <PopItem
                key={id}
                tick={sidebarFilter === id}
                onClick={() => {
                  setSidebarFilter(id);
                  setViewOpen(false);
                }}
              >
                {label}
              </PopItem>
            ))}
          </div>
        </Popover>

        <Popover
          open={optsOpen}
          onClose={() => setOptsOpen(false)}
          anchor={optsBtn}
          side="below-right"
          className="side-opts-pop"
          label="分组、排序与筛选"
        >
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            <div className="pop-label">分组方式</div>
            <PopItem
              tick={!sidebarDateView && sidebarGroup === "workspace"}
              icon={<FolderIcon size={16} />}
              onClick={() => setSidebarGroup("workspace")}
            >
              按工作区
            </PopItem>
            <PopItem
              tick={!sidebarDateView && sidebarGroup === "tree"}
              icon={<FolderTreeIcon />}
              onClick={() => setSidebarGroup("tree")}
            >
              按工作区树
            </PopItem>
            <PopItem
              tick={!sidebarDateView && sidebarGroup === "flat"}
              icon={<ListIcon />}
              onClick={() => setSidebarGroup("flat")}
            >
              单列表
            </PopItem>

            <div className="pop-sep" role="separator" />
            <div className="pop-label">排序方式</div>
            <PopItem tick={sidebarSort === "manual"} icon={<ManualSortIcon />} onClick={() => setSidebarSort("manual")}>
              手动排序
            </PopItem>
            <PopItem tick={sidebarSort === "recent"} icon={<HistoryIcon />} onClick={() => setSidebarSort("recent")}>
              最近更新
            </PopItem>

            <div className="pop-sep" role="separator" />
            <div className="pop-label">筛选对话</div>
            <PopItem tick={sidebarFilter === "active"} icon={<EyeOffIcon />} onClick={() => setSidebarFilter("active")}>
              隐藏已归档
            </PopItem>
            <PopItem tick={sidebarFilter === "all"} icon={<MessageIcon />} onClick={() => setSidebarFilter("all")}>
              全部对话（显示已归档）
            </PopItem>
            <PopItem
              tick={sidebarFilter === "archived"}
              icon={<ArchiveIcon />}
              onClick={() => setSidebarFilter("archived")}
            >
              仅显示已归档
            </PopItem>
          </div>
        </Popover>
      </div>

      <div className="convs" data-date-view={sidebarDateView || undefined}>
        {runningList.length > 0 && (
          <section className="active-shelf">
            <div className="day">运行中 · {runningList.length}</div>
            {runningList.map((c) => row(c, { showWsChip: true }))}
          </section>
        )}

        {sidebarDateView ? (
          [...dateGroups].map(([g, list]) => (
            <section key={g} className="grp-date">
              <div className="day">{g}</div>
              {groupBody("d:" + g, list, { showWsChip: true })}
            </section>
          ))
        ) : sidebarGroup === "flat" ? (
          <section className="grp-flat">{groupBody("flat", flatList, { draggable: true }, false)}</section>
        ) : sidebarGroup === "tree" ? (
          <>
            {treeSpecialTop.map((ws) => renderWsGroup(ws, 0))}
            {treeNodes.map(renderTreeNode)}
            {treeSpecialBottom.map((ws) => renderWsGroup(ws, 0))}
          </>
        ) : (
          wsGroups.map((ws) => renderWsGroup(ws, 0))
        )}

        {!hasContent && <div className="hint">{sidebarFilter === "archived" ? "没有已归档的对话" : "还没有对话"}</div>}

        {[...projects].map(([p, list]) => (
          <section key={p} className="grp-date">
            <div className="day">
              <StarIcon size={12} /> {p}
            </div>
            {groupBody("p:" + p, list)}
          </section>
        ))}
      </div>

      <SidebarFooter />

      <Popover
        open={!!navMenu?.open}
        onClose={() => setNavMenu((m) => m && { ...m, open: false })}
        at={navMenu ? { x: navMenu.x, y: navMenu.y } : undefined}
        label="编辑侧栏入口"
      >
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">编辑侧栏入口</div>
          <PopItem tick={entries.search} onClick={() => toggleSidebarEntry("search")}>
            {keys("搜索（⌘K）")}
          </PopItem>
          <PopItem tick={entries.skills} onClick={() => toggleSidebarEntry("skills")}>
            技能与命令
          </PopItem>
          <PopItem tick={entries.shortcuts} onClick={() => toggleSidebarEntry("shortcuts")}>
            {keys("快捷键总表（⌘/）")}
          </PopItem>
          <PopItem tick={entries.project} onClick={() => toggleSidebarEntry("project")}>
            项目资料
          </PopItem>
        </div>
      </Popover>

      <Popover
        open={!!menu?.open}
        onClose={closeMenu}
        at={menu ? { x: menu.x, y: menu.y } : undefined}
        label="对话菜单"
      >
        {menu && (
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            <PopItem
              onClick={() => {
                useC2.getState().openSplit(menu.c.id);
                closeMenu();
              }}
            >
              在分屏右侧打开
            </PopItem>
            {!menu.c.local && <PopItem onClick={() => doRename(menu.c)}>重命名…</PopItem>}
            {!menu.c.local && (
              <PopItem
                onClick={() => {
                  archive(menu.c.id, !menu.c.archived);
                  closeMenu();
                }}
              >
                {menu.c.archived ? "移出归档" : "归档"}
              </PopItem>
            )}
            <PopItem
              onClick={() => {
                useC2.getState().markUnread(menu.c.id);
                closeMenu();
              }}
            >
              标为未读
            </PopItem>
            <PopItem
              onClick={() => {
                void navigator.clipboard.writeText(menu.c.id).catch(() => {});
                closeMenu();
              }}
            >
              复制对话 ID
            </PopItem>
            <ShareItem c={menu.c} onDone={closeMenu} />
            <MoveItem c={menu.c} onDone={closeMenu} />
            <div className="pop-sep" role="separator" />
            <PopItem danger onClick={() => doRemove(menu.c)}>
              删除…
            </PopItem>
          </div>
        )}
      </Popover>
      <Popover
        open={!!pmenu?.open}
        onClose={closePmenu}
        at={pmenu ? { x: pmenu.x, y: pmenu.y } : undefined}
        label="项目菜单"
      >
        {pmenu &&
          (() => {
            const { path } = pmenu;
            const shown = folderDisplayName(path, alias);
            const all = inFolder(path);
            const live = all.filter((c) => !c.archived).length;
            const inList = folders.some((f) => normKey(f) === normKey(path));
            return (
              <div role="menu" className="pop-body" onKeyDown={menuKeys}>
                <PopItem
                  icon={<ProjectIcon />}
                  onClick={() => {
                    closePmenu();
                    useProject.getState().openPage(path);
                  }}
                >
                  项目资料
                </PopItem>
                <PopItem icon={<PencilIcon />} onClick={() => renameProject(path, shown)}>
                  重命名
                </PopItem>
                <PopItem
                  icon={<FolderOpenIcon />}
                  onClick={() => {
                    closePmenu();
                    void revealLocal(path);
                  }}
                >
                  在 {FILE_MANAGER} 中显示
                </PopItem>
                <PopItem
                  icon={<CopyIcon />}
                  desc={path}
                  onClick={() => {
                    closePmenu();
                    copyLocalPath(path);
                  }}
                >
                  复制路径
                </PopItem>
                <div className="pop-sep" role="separator" />
                {inList ? (
                  <PopItem icon={<CloseIcon />} onClick={() => unlistProject(path, shown)}>
                    从工作区列表移除
                  </PopItem>
                ) : (
                  <PopItem
                    icon={<FolderPlusIcon />}
                    onClick={() => {
                      closePmenu();
                      void addAllowedFolder(path, true);
                    }}
                  >
                    加回工作区列表
                  </PopItem>
                )}
                {all.length > 0 && (
                  <>
                    {live > 0 ? (
                      <PopItem icon={<ArchiveIcon />} onClick={() => archiveProject(path, true)}>
                        归档全部对话（{live}）
                      </PopItem>
                    ) : (
                      <PopItem icon={<RestoreIcon />} onClick={() => archiveProject(path, false)}>
                        全部移出归档
                      </PopItem>
                    )}
                    <div className="pop-sep" role="separator" />
                    <PopItem danger icon={<TrashIcon />} onClick={() => deleteProject(path, shown)}>
                      删除工作区对话
                    </PopItem>
                  </>
                )}
              </div>
            );
          })()}
      </Popover>
      {!peek && <Grip onResize={onResize} />}
    </aside>
  );
}

function Grip({ onResize }: { onResize: (w: number) => void }) {
  const start = useRef<[number, number] | null>(null);
  return (
    <div
      className="grip"
      onMouseDown={(e) => {
        e.preventDefault();
        // 窄窗口里样式会把侧栏压窄（max-width）：从看得到的宽度拖起，也不拖过那个上限
        const side = e.currentTarget.parentElement!,
          cap = parseFloat(getComputedStyle(side).maxWidth) || 440;
        const zoom = pageZoom();
        start.current = [e.clientX, side.getBoundingClientRect().width / zoom];
        const move = (ev: MouseEvent) => {
          if (start.current)
            onResize(Math.max(200, Math.min(440, cap, start.current[1] + (ev.clientX - start.current[0]) / zoom)));
        };
        const up = () => {
          start.current = null;
          removeEventListener("mousemove", move);
          removeEventListener("mouseup", up);
        };
        addEventListener("mousemove", move);
        addEventListener("mouseup", up);
      }}
    />
  );
}
