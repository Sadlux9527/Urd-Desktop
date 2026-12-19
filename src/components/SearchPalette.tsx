// Cmd+K 全局搜索面板（照 DSH search.css：顶部浮卡、无边框输入、分类滑块、键盘导航、全文检索）。
// 一条结果一行：图标、标题、灰色的项目名，右边是时间；只有全文命中才在下面多一行摘录。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode, isShell } from "../bridge";
import { customCommands, type Custom } from "../cli";
import { fuzzy } from "../fuzzy";
import { baseName, hasDesktop, keys } from "../paths";
import { SETTINGS_INDEX } from "../settings-index";
import { cloudOn, folderOf, useC2, type SearchTab } from "../store";
import { useUiPrefs } from "../ui-prefs";
import {
  CloseIcon,
  FolderIcon,
  FolderPlusIcon,
  MessageIcon,
  NoteIcon,
  PackageIcon,
  SearchIcon,
  SettingsIcon,
  TerminalIcon,
  ZapIcon,
} from "./icons";
import { Segments } from "./ui";
import { useModalLayer } from "../modal-layer";
import { listTitle } from "../title";
import { agentName, isOtherAgent } from "../cloud/agents";

interface PaletteItem {
  id: string;
  group: string;
  icon: ReactNode;
  title: string;
  /** 跟在标题后面的灰字：项目名、路径、说明 */
  meta?: string;
  /** 右边的时间或状态，不带底色 */
  hint?: string;
  /** 全文命中的摘录，单独一行 */
  excerpt?: string;
  kbd?: string;
  run: () => void;
}

/** 摘录里的命中词包一层 <mark>，不分大小写；显示的字还是摘录原样 */
function markHits(text: string, kw: string): ReactNode {
  if (!kw) return text;
  const parts = text.split(new RegExp(`(${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "giu"));
  return parts.length < 2
    ? text
    : parts.map((p, i) =>
        i % 2 ? (
          <mark key={i} className="spal-hit">
            {p}
          </mark>
        ) : (
          p
        ),
      );
}

const relTime = (sec: number) => {
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - sec));
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
};

const TABS: { value: SearchTab; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "sessions", label: "对话" },
  { value: "folders", label: "文件夹" },
  { value: "skills", label: "技能" },
  { value: "actions", label: "快捷操作" },
];

export function SearchPalette({ onFullTextHit }: { onFullTextHit?: (query: string) => void } = {}) {
  const s = useC2(
    useShallow((st) => ({
      open: st.searchOpen,
      tab: st.searchTab,
      sessions: st.sessions,
      hits: st.hits,
      hitsFor: st.hitsFor,
      searching: st.searching,
      folders: st.prefs.folders,
      snippets: st.prefs.snippets,
      where: folderOf(st),
      current: st.current,
      cloud: cloudOn(st),
    })),
  );
  const viewMode = useUiPrefs((u) => u.viewMode);
  const toggleViewMode = useUiPrefs.getState().toggleViewMode;
  const {
    closeSearch,
    openSearch,
    open,
    newChat,
    search,
    setPick,
    insertDraft,
    openSettings,
    togglePanel,
    setShortcutsOpen,
    exportChat,
    createWorktree,
  } = useC2.getState();

  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const [cmds, setCmds] = useState<Custom[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // 打开另一个对话、对话内查找、新对话会自己接管焦点：这几样关掉搜索时不把焦点还回去
  const { skipRestore } = useModalLayer(dialogRef, {
    open: s.open,
    onEscape: closeSearch,
    initialFocus: ".spal-input",
  });

  useEffect(() => {
    if (!s.open) return;
    setQ("");
    setIdx(0);
    search("");
    if (s.where) {
      customCommands(s.where)
        .then(setCmds)
        .catch(() => setCmds([]));
    } else {
      setCmds([]);
    }
  }, [s.open, s.where, search]);

  useEffect(() => {
    if (!s.open) return;
    search(q);
    setIdx(0);
  }, [q, s.open, search]);

  const items = useMemo<PaletteItem[]>(() => {
    const kw = q.trim().toLowerCase();
    const match = (a: string, b = "") => !kw || a.toLowerCase().includes(kw) || b.toLowerCase().includes(kw);
    const out: PaletteItem[] = [];

    if (s.tab === "all" || s.tab === "sessions") {
      const sorted = [...s.sessions].sort(
        (a, b) => Number(!!b.running) - Number(!!a.running) || b.updated_at - a.updated_at,
      );
      for (const c of sorted) {
        const title = listTitle(c.title);
        // 上一个词的命中，等新的来了再换
        const hit = s.hitsFor === kw ? s.hits[c.id] : "";
        if (
          !kw ||
          title.toLowerCase().includes(kw) ||
          (c.title || "").toLowerCase().includes(kw) ||
          hit ||
          (c.folder || "").toLowerCase().includes(kw)
        ) {
          out.push({
            id: `sess:${c.id}`,
            group: "对话",
            icon: <MessageIcon />,
            title,
            meta:
              [isOtherAgent(c) && agentName(c.agent!), c.folder && baseName(c.folder)].filter(Boolean).join(" · ") ||
              undefined,
            hint: c.running ? "运行中" : c.archived ? "已归档" : relTime(c.updated_at),
            excerpt: hit || undefined,
            run: () => {
              if (c.id !== s.current || hit) skipRestore();
              closeSearch();
              open(c.id);
              if (hit) onFullTextHit?.(q.trim());
            },
          });
        }
      }
    }

    if (s.tab === "all" || s.tab === "folders") {
      for (const f of fuzzy(kw, s.folders, baseName, (x) => x)) {
        out.push({
          id: `dir:${f}`,
          group: "项目文件夹",
          icon: <FolderIcon />,
          title: baseName(f),
          meta: f,
          hint: f === s.where ? "当前" : undefined,
          run: () => {
            // 已经在首页时输入框不会重挂，没人接管焦点，照常还回去
            if (s.current) skipRestore();
            closeSearch();
            setPick({ folder: f });
            newChat();
          },
        });
      }
      if (s.where && match("新建 Git Worktree", "worktree")) {
        out.push({
          id: "act:wt",
          group: "项目文件夹",
          icon: <FolderPlusIcon />,
          title: `为 ${baseName(s.where)} 新建 Git Worktree`,
          meta: "在独立分支工作树里开启新对话",
          run: () => {
            closeSearch();
            createWorktree(s.where);
          },
        });
      }
    }

    if (s.tab === "all" || s.tab === "skills") {
      for (const c of fuzzy(
        kw.replace(/^\//, ""),
        cmds,
        (x) => x.name,
        (x) => x.desc,
      )) {
        out.push({
          id: `cmd:${c.kind}:${c.name}`,
          group: "技能与项目命令",
          icon: c.kind === "skill" ? <PackageIcon /> : <TerminalIcon />,
          title: "/" + c.name,
          meta: c.desc || undefined,
          hint: c.kind === "skill" ? "技能" : "命令",
          run: () => {
            closeSearch();
            insertDraft(`/${c.name} `);
          },
        });
      }
      for (const sn of fuzzy(
        kw.replace(/^;/, ""),
        s.snippets,
        (x) => x.n,
        (x) => x.v,
      )) {
        out.push({
          id: `snip:${sn.n}`,
          group: "技能与项目命令",
          icon: <NoteIcon />,
          title: `;${sn.n}`,
          meta: sn.v.replace(/\s+/g, " ").slice(0, 80),
          hint: "片段",
          run: () => {
            closeSearch();
            insertDraft(sn.v);
          },
        });
      }
    }

    if ((s.tab === "all" || s.tab === "actions") && kw) {
      const visibleSettings = SETTINGS_INDEX.filter(
        (it) =>
          (!it.cloudOnly || s.cloud) &&
          (!it.coreOnly || isCoreMode) &&
          (!it.shellOnly || isShell) &&
          (!it.desktopOnly || hasDesktop()),
      );
      for (const it of fuzzy(
        kw,
        visibleSettings,
        (x) => x.title,
        (x) => `${x.aliases.join(" ")} ${x.tabLabel}`,
      )) {
        out.push({
          id: `set:${it.tab}:${it.title}`,
          group: "设置",
          icon: <SettingsIcon />,
          title: it.title,
          meta: it.tabLabel,
          run: () => {
            closeSearch();
            openSettings(it.tab, it.page ? undefined : { title: it.title, sub: it.sub, fallback: it.fallback });
          },
        });
      }
    }

    if (s.tab === "all" || s.tab === "actions") {
      const actions: PaletteItem[] = [
        {
          id: "a:new",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: "开始新对话",
          kbd: "⌘N",
          run: () => {
            if (s.current) skipRestore();
            closeSearch();
            newChat();
          },
        },
        {
          id: "a:view",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: viewMode === "chat" ? "切换到「轨迹」详细视图" : "切换到「对话」精简视图",
          kbd: "⌃O",
          run: () => {
            closeSearch();
            toggleViewMode();
          },
        },
        {
          id: "a:panel",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: "打开 / 收起右侧工作区面板",
          kbd: "⌘J",
          run: () => {
            closeSearch();
            togglePanel();
          },
        },
        {
          id: "a:settings",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: "打开设置中心",
          kbd: "⌘,",
          run: () => {
            closeSearch();
            openSettings("general");
          },
        },
        {
          id: "a:appear",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: "外观、配色与字体设置",
          run: () => {
            closeSearch();
            openSettings("appearance");
          },
        },
        {
          id: "a:mcp",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: "管理 MCP 扩展 (/mcp)",
          run: () => {
            closeSearch();
            openSettings("mcp");
          },
        },
        {
          id: "a:memory",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: "编辑长期指令 CLAUDE.md (/memory)",
          run: () => {
            closeSearch();
            openSettings("instructions");
          },
        },
        {
          id: "a:cost",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: "查看账号与用量 (/cost)",
          run: () => {
            closeSearch();
            openSettings("account");
          },
        },
        {
          id: "a:keys",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: "查看全部键盘快捷键",
          kbd: "⌘/",
          run: () => {
            closeSearch();
            setShortcutsOpen(true);
          },
        },
      ];
      if (s.current) {
        actions.push({
          id: "a:exp",
          group: "快捷操作",
          icon: <ZapIcon />,
          title: "导出当前对话为 Markdown",
          run: () => {
            closeSearch();
            exportChat("md");
          },
        });
      }
      out.push(
        ...fuzzy(
          kw,
          actions,
          (a) => a.title,
          (a) => a.kbd || "",
        ),
      );
    }

    return out.slice(0, 60);
  }, [
    q,
    s.tab,
    s.sessions,
    s.hits,
    s.hitsFor,
    s.folders,
    s.where,
    s.snippets,
    s.current,
    s.cloud,
    viewMode,
    cmds,
    closeSearch,
    open,
    onFullTextHit,
    newChat,
    setPick,
    insertDraft,
    openSettings,
    togglePanel,
    toggleViewMode,
    setShortcutsOpen,
    exportChat,
    createWorktree,
    skipRestore,
  ]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${idx}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [idx]);

  if (!s.open) return null;

  const safeIdx = items.length ? Math.min(idx, items.length - 1) : 0;

  return (
    <div
      className="spal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeSearch();
      }}
    >
      {/* 点过分类以后焦点不在输入框里，Esc 也要管用；tabIndex 让 WebKit 点按钮时焦点落在这里 */}
      <div ref={dialogRef} className="spal-dialog" role="dialog" aria-modal="true" aria-label="全局搜索" tabIndex={-1}>
        <div className="spal-head">
          <SearchIcon className="spal-icon" />
          <input
            ref={inputRef}
            className="spal-input"
            value={q}
            placeholder="搜索"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Tab") {
                e.preventDefault();
                const i = TABS.findIndex((t) => t.value === s.tab);
                openSearch(TABS[(i + (e.shiftKey ? -1 : 1) + TABS.length) % TABS.length].value);
                setIdx(0);
              } else if (e.key === "ArrowDown" && items.length) {
                e.preventDefault();
                setIdx((safeIdx + 1) % items.length);
              } else if (e.key === "ArrowUp" && items.length) {
                e.preventDefault();
                setIdx((safeIdx - 1 + items.length) % items.length);
              } else if (e.key === "Enter" && items[safeIdx]) {
                e.preventDefault();
                items[safeIdx].run();
              }
            }}
          />
          <button type="button" className="spal-close" onClick={closeSearch} aria-label="关闭搜索">
            <CloseIcon />
          </button>
        </div>

        <div className="spal-filters">
          <Segments<SearchTab>
            small
            label="搜索分类"
            value={s.tab}
            onChange={(t) => {
              openSearch(t);
              setIdx(0);
            }}
            options={TABS}
          />
        </div>

        <div className="spal-list" ref={listRef} role="listbox">
          {!items.length ? (
            <div className="spal-empty">
              {s.searching && (s.tab === "all" || s.tab === "sessions") ? "正在搜索对话内容…" : "没有匹配结果"}
            </div>
          ) : (
            items.map((it, i) => {
              const showHead = i === 0 || items[i - 1].group !== it.group;
              return (
                <div key={it.id}>
                  {showHead && <div className="spal-group">{it.group}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={i === safeIdx}
                    data-idx={i}
                    className={"spal-row" + (i === safeIdx ? " cur" : "")}
                    onMouseEnter={() => setIdx(i)}
                    onClick={it.run}
                  >
                    <span className="spal-row-icon" aria-hidden>
                      {it.icon}
                    </span>
                    <span className="spal-row-copy">
                      <span className="spal-row-line">
                        <span className="spal-row-title">{it.title}</span>
                        {it.meta && <span className="spal-row-meta">{it.meta}</span>}
                      </span>
                      {it.excerpt && <span className="spal-row-sub">{markHits(it.excerpt, s.hitsFor)}</span>}
                    </span>
                    {it.hint && <span className="spal-hint">{it.hint}</span>}
                    {it.kbd && <kbd className="spal-kbd">{keys(it.kbd)}</kbd>}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="spal-foot">
          <span>↑↓ 选择</span>
          <span>Tab 换分类</span>
          <span>↵ 打开</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}
