// 顶栏（DSH 第 3 批 + 能力 D：可点改名的会话标题、更多菜单含导出/归档/删除、PR/CI 状态、对话/轨迹分段切换、轮次导航开关、工作区开关）。
// 12-02 照 DSH 截图整理右上角：只留「对话 / 轨迹」、⋯ 视图菜单（轮次导航、导航位置、分屏）、工作区图标三样；
// 会话操作挪到标题旁的下拉箭头，和 DSH 一样。
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isEmbedded, transport } from "../bridge";
import { fetchPrInfo, usePrInfo } from "../devflow";
import { baseName, keys } from "../paths";
import { useC2 } from "../store";
import { useUiPrefs, type ViewMode } from "../ui-prefs";
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  DotIcon,
  FolderIcon,
  LaptopIcon,
  MoreIcon,
  PendingIcon,
  RefreshIcon,
} from "./icons";
import { PopItem, Popover, ask, menuKeys, tell } from "./ui";
import { MoveItem, ShareItem, askRemove } from "./Cloud";
import { listTitle } from "../title";
import { isHandedTask } from "../cloud/subtasks";
import { InboxButton } from "./Inbox";
import { isPopout } from "../popout-link";
import { agentFixedTip, agentName, agentsOn, isOtherAgent, useAgents } from "../cloud/agents";

const VIEW_TABS: { value: ViewMode; label: string; title: string }[] = [
  { value: "chat", label: "对话", title: "精简阅读视图（Ctrl+O）" },
  { value: "trace", label: "轨迹", title: "展开全部思考与工具轨迹（Ctrl+O）" },
];

// DSH view-tabs：文字标签 + 强调色下划线。下划线锚在选中的标签上，两条边分前沿、后沿两条曲线滑过去（280ms）。
// 只有两个标签，所以去「轨迹」就是往右、回「对话」就是往左，Ctrl+O 切换也对。
function ViewTabs({ value, onChange }: { value: ViewMode; onChange: (v: ViewMode) => void }) {
  return (
    <div
      className="view-tabs"
      role="tablist"
      aria-label="显示模式（Ctrl+O 切换）"
      data-dir={value === "trace" ? "r" : "l"}
    >
      {VIEW_TABS.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          className="view-tab"
          aria-selected={value === o.value}
          title={o.title}
          onClick={() => value !== o.value && onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function PrBadge({ folder }: { folder: string }) {
  const pr = usePrInfo(folder);
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const currentFolder = () => {
    const state = useC2.getState();
    return state.sessions.find((session) => session.id === state.current)?.folder;
  };
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let dead = false;
    let timer = 0;
    const schedule = (hasPr: boolean) => {
      clearTimeout(timer);
      // 没有 PR（或非 GitHub 仓库）时放宽到 5 分钟再查；有 PR 时 60 秒刷新；窗口隐藏时暂停轮询
      timer = window.setTimeout(
        () => {
          if (dead) return;
          if (document.hidden) {
            schedule(hasPr);
            return;
          }
          load(true);
        },
        hasPr ? 60_000 : 300_000,
      );
    };
    const load = (force = false) => {
      fetchPrInfo(folder, force).then((info) => {
        if (dead) return;
        schedule(!!info);
      });
    };
    load(false);
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [folder]);

  if (!pr) return null;

  const icon =
    pr.summary === "pass" ? (
      <CheckIcon size={12} />
    ) : pr.summary === "fail" ? (
      <CloseIcon size={12} />
    ) : pr.summary === "pending" ? (
      <PendingIcon size={12} />
    ) : (
      <DotIcon size={8} />
    );
  const tone = pr.summary === "pass" ? " ok" : pr.summary === "fail" ? " bad" : pr.summary === "pending" ? " warn" : "";

  const openExternal = () => {
    if (!pr.url) return;
    if (isEmbedded) transport.invoke("open_url", { url: pr.url }).catch(() => {});
    else window.open(pr.url, "_blank", "noopener,noreferrer");
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"pr-chip" + tone + (open ? " open" : "")}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`PR #${pr.number}：${pr.title}`}
        onClick={() => setOpen(!open)}
      >
        <span>PR #{pr.number}</span>
        <i aria-hidden="true">{icon}</i>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        side="below-left"
        className="pr-pop"
        label="PR 与 CI 状态"
      >
        <div className="pr-pop-body">
          <div className="pr-pop-head">
            <b>
              #{pr.number} {pr.title}
            </b>
            <span className={"pr-state " + pr.state.toLowerCase()}>{pr.state}</span>
          </div>
          {pr.checks.length > 0 ? (
            <div className="pr-checks">
              {pr.checks.slice(0, 8).map((c, i) => {
                const ok = /SUCCESS|NEUTRAL|SKIPPED/.test(c.conclusion);
                const bad = /FAIL|ERROR|TIMED_OUT|CANCELLED/.test(c.conclusion);
                return (
                  <div key={i} className="pr-check-row">
                    <span className={"pr-dot " + (bad ? "bad" : ok ? "ok" : "warn")} />
                    <span className="pr-check-name">{c.name}</span>
                    <span className="pr-check-st">{c.conclusion || c.status || "进行中"}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-muted">当前没有 CI 检查项</div>
          )}
          <div className="pr-pop-acts">
            <button
              type="button"
              className="p-btn"
              disabled={refreshing}
              onClick={async () => {
                setRefreshing(true);
                try {
                  await fetchPrInfo(folder, true);
                } finally {
                  if (currentFolder() === folder) setRefreshing(false);
                }
              }}
            >
              {refreshing ? (
                "刷新中…"
              ) : (
                <>
                  <RefreshIcon size={12} /> 刷新
                </>
              )}
            </button>
            {pr.url && (
              <button
                type="button"
                className="p-btn"
                onClick={() => {
                  setOpen(false);
                  openExternal();
                }}
              >
                浏览器打开
              </button>
            )}
            {pr.summary === "fail" && (
              <button
                type="button"
                className="p-btn primary"
                onClick={() => {
                  setOpen(false);
                  useC2
                    .getState()
                    .send(`请用 gh pr checks 查看 PR #${pr.number} 失败的 CI 检查日志，定位原因并修复后提交。`, [])
                    .catch(() => {});
                }}
              >
                让 Claude 修 CI
              </button>
            )}
            {pr.state === "OPEN" && (
              <button
                type="button"
                className="p-btn"
                onClick={async () => {
                  setOpen(false);
                  if (
                    (await ask({
                      title: `让 Claude 合并 PR #${pr.number}？`,
                      body: `会向 Claude 发送指令检查状态并通过 gh pr merge 合并「${pr.title}」。`,
                      ok: "确认发送",
                    })) &&
                    currentFolder() === folder
                  ) {
                    useC2
                      .getState()
                      .send(`请确认 PR #${pr.number} 状态正常后用 gh pr merge 合并它。`, [])
                      .catch(() => {});
                  }
                }}
              >
                合并 PR
              </button>
            )}
          </div>
        </div>
      </Popover>
    </>
  );
}

export function Header({ sideHidden, onToggleSide }: { sideHidden: boolean; onToggleSide: () => void }) {
  const s = useC2(
    useShallow((st) => ({
      current: st.current,
      session: st.sessions.find((c) => c.id === st.current),
      panelOpen: st.panelOpen,
      unseen: st.unseen.changes + st.unseen.output,
      exporting: st.exporting,
      splitOpen: !!st.splitSession,
    })),
  );
  const others = useAgents((st) => agentsOn(st.state));
  const ui = useUiPrefs(
    useShallow((u) => ({
      viewMode: u.viewMode,
      showTurnNav: u.showTurnNav,
      turnNavPosition: u.turnNavPosition,
    })),
  );
  const { setViewMode, setShowTurnNav, setTurnNavPosition } = useUiPrefs.getState();
  const { rename, archive, remove, exportChat, togglePanel, openSplit, closeSplit, startHandoff } = useC2.getState();

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const viewBtn = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleBtn = useRef<HTMLButtonElement>(null);
  const focusTitle = useRef(false);

  useEffect(() => {
    setEditing(false);
    setMenuOpen(false);
    setViewOpen(false);
  }, [s.current]);
  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (focusTitle.current) {
      focusTitle.current = false;
      titleBtn.current?.focus();
    }
  }, [editing]);

  const title = listTitle(s.session?.title);
  const folder = s.session?.folder;

  const startRename = () => {
    if (!s.current || s.session?.project_id || s.session?.local) return;
    setDraft(s.session?.title || "");
    setEditing(true);
  };

  const commitRename = () => {
    setEditing(false);
    const next = draft.trim();
    if (s.current && next && next !== s.session?.title) rename(s.current, next);
  };

  const doRemove = async () => {
    setMenuOpen(false);
    if (!s.session) return;
    if (s.session.running) return tell({ title: "这个对话正在运行", body: "先停止再删除。" });
    if (await askRemove(s.session)) remove(s.session.id);
  };

  return (
    <header className="top" data-chat={s.current ? "" : undefined}>
      <button
        type="button"
        className="ghost icon top-side-toggle"
        onClick={onToggleSide}
        title={sideHidden ? "展开侧栏" : "收起侧栏"}
        aria-label={sideHidden ? "展开侧栏" : "收起侧栏"}
        aria-expanded={!sideHidden}
      >
        <svg
          viewBox="0 0 16 16"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2" y="2.5" width="12" height="11" rx="2" />
          <path className="pane-line" d="M5.75 2.5v11" />
        </svg>
      </button>

      {s.current ? (
        <div className="top-title-cluster">
          {editing ? (
            <input
              ref={inputRef}
              className="top-title-input"
              value={draft}
              aria-label="对话标题"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  focusTitle.current = true;
                  commitRename();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  focusTitle.current = true;
                  setEditing(false);
                }
              }}
            />
          ) : (
            <button
              ref={titleBtn}
              type="button"
              className="top-title-btn"
              title={
                (isHandedTask(s.session?.title) ? `${s.session!.title}…\n` : "") +
                (s.session?.project_id || s.session?.local ? title : "点击重命名对话")
              }
              onClick={startRename}
            >
              <span className="title">{title}</span>
            </button>
          )}
          <button
            ref={moreBtn}
            type="button"
            className={"ghost icon top-more" + (menuOpen ? " is-open" : "")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="对话操作（重命名、导出、归档、删除）"
            aria-label="对话操作"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <ChevronDownIcon size={14} />
          </button>
          <Popover
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            anchor={moreBtn}
            side="below-left"
            label="对话操作"
          >
            <div role="menu" className="pop-body" onKeyDown={menuKeys}>
              {!s.session?.project_id && !s.session?.local && (
                <PopItem
                  onClick={() => {
                    setMenuOpen(false);
                    startRename();
                  }}
                >
                  重命名对话
                </PopItem>
              )}
              {s.session && others && (
                <PopItem
                  desc="先写交接摘要，再开新对话选助手"
                  onClick={() => {
                    setMenuOpen(false);
                    void startHandoff(s.session!.id, { pick: true });
                  }}
                >
                  换个助手接着做
                </PopItem>
              )}
              <div className="pop-label">导出对话{s.exporting ? "（正在导出…）" : ""}</div>
              <PopItem
                disabled={s.exporting}
                desc="适合阅读与归档的 .md 文件"
                onClick={() => {
                  setMenuOpen(false);
                  exportChat("md");
                }}
              >
                导出 Markdown (.md)
              </PopItem>
              <PopItem
                disabled={s.exporting}
                desc="自带样式的独立网页文件"
                onClick={() => {
                  setMenuOpen(false);
                  exportChat("html");
                }}
              >
                导出 HTML (.html)
              </PopItem>
              {/* 完整记录和原始 JSONL 走 chat_transcript，是 Claude Code 自己的记录，其他助手没有 */}
              {!s.session?.local && !isOtherAgent(s.session) && (
                <PopItem
                  disabled={s.exporting}
                  desc="含思考与完整工具输入输出"
                  onClick={() => {
                    setMenuOpen(false);
                    exportChat("full");
                  }}
                >
                  导出完整记录 (.md)
                </PopItem>
              )}
              {!s.session?.local && !isOtherAgent(s.session) && (
                <PopItem
                  disabled={s.exporting}
                  desc="Claude Code 原始记录"
                  onClick={() => {
                    setMenuOpen(false);
                    exportChat("raw");
                  }}
                >
                  导出原始 JSONL
                </PopItem>
              )}
              <PopItem
                disabled={s.exporting}
                onClick={() => {
                  setMenuOpen(false);
                  exportChat("copy");
                }}
              >
                复制 Markdown
              </PopItem>
              {s.session && (
                <PopItem
                  onClick={() => {
                    setMenuOpen(false);
                    void navigator.clipboard.writeText(s.session!.id).catch(() => {});
                  }}
                >
                  复制对话 ID
                </PopItem>
              )}
              {!s.session?.project_id && (
                <>
                  <div className="pop-sep" role="separator" />
                  {!s.session?.local && (
                    <PopItem
                      onClick={() => {
                        setMenuOpen(false);
                        if (s.session) archive(s.session.id, !s.session.archived);
                      }}
                    >
                      {s.session?.archived ? "移出归档" : "归档对话"}
                    </PopItem>
                  )}
                  {s.session && <ShareItem c={s.session} onDone={() => setMenuOpen(false)} />}
                  {s.session && <MoveItem c={s.session} onDone={() => setMenuOpen(false)} />}
                  <PopItem danger onClick={doRemove}>
                    删除对话…
                  </PopItem>
                </>
              )}
            </div>
          </Popover>
          {isOtherAgent(s.session) && (
            <span className="meta agent-tag" title={agentFixedTip(s.session!.agent!)}>
              {agentName(s.session!.agent!)}
            </span>
          )}
          {s.session?.local && (
            <span className="meta folder-tag" title="保存在这台电脑上，发消息时会自动送回云端">
              <LaptopIcon size={12} />
              本机
            </span>
          )}
          {folder && (
            <span className="meta folder-tag" title={folder}>
              <FolderIcon size={12} />
              {baseName(folder)}
            </span>
          )}
          {folder && <PrBadge key={folder} folder={folder} />}
        </div>
      ) : null}

      <span className="grow" />

      <div className="top-utils" role="toolbar" aria-label="视图">
        {!isPopout && <InboxButton />}
        {s.current && <ViewTabs value={ui.viewMode} onChange={setViewMode} />}
        <button
          ref={viewBtn}
          type="button"
          className={"ghost icon top-view-btn" + (viewOpen ? " is-open" : "")}
          aria-haspopup="menu"
          aria-expanded={viewOpen}
          title="视图：轮次导航、分屏"
          aria-label="视图选项"
          onClick={() => setViewOpen(!viewOpen)}
        >
          <MoreIcon />
        </button>
        <Popover
          open={viewOpen}
          onClose={() => setViewOpen(false)}
          anchor={viewBtn}
          side="below-right"
          label="视图选项"
        >
          <div role="menu" className="pop-body" onKeyDown={menuKeys}>
            <PopItem
              tick={s.splitOpen}
              desc={keys("左右两栏同时看两个对话 · ⌘\\")}
              onClick={() => {
                setViewOpen(false);
                if (s.splitOpen) closeSplit();
                else openSplit();
              }}
            >
              分屏
            </PopItem>
            <PopItem
              tick={ui.showTurnNav}
              desc={keys("对话边上的轮次刻度 · ⌥↑/↓")}
              onClick={() => setShowTurnNav(!ui.showTurnNav)}
            >
              轮次导航
            </PopItem>
            {ui.showTurnNav && (
              <>
                <div className="pop-label">导航位置</div>
                {(
                  [
                    ["left-top", "左上角"],
                    ["left-center", "左侧居中"],
                    ["right-center", "右侧居中"],
                  ] as const
                ).map(([p, label]) => (
                  <PopItem key={p} tick={ui.turnNavPosition === p} onClick={() => setTurnNavPosition(p)}>
                    {label}
                  </PopItem>
                ))}
              </>
            )}
          </div>
        </Popover>
        <button
          type="button"
          className={"ghost icon rpanel-toggle" + (s.panelOpen ? " on" : "")}
          onClick={togglePanel}
          title={keys(s.panelOpen ? "收起工作区（Cmd+J）" : "打开工作区：改动 / 文件 / 输出 / 详情（Cmd+J）")}
          aria-label="工作区"
          aria-pressed={s.panelOpen}
        >
          <svg
            viewBox="0 0 16 16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <path className="pane-line" d="M10.25 2.5v11" />
          </svg>
          {!s.panelOpen && s.unseen > 0 && <em className="rpanel-badge">{s.unseen > 99 ? "99+" : s.unseen}</em>}
        </button>
      </div>
    </header>
  );
}
