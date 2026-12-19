// 右侧面板：改动（diff / 撤销 / 行内评论）、文件（目录树 / 高亮查看 / 编辑保存 / 右键菜单）、输出（命令记录 + 命令框）、预览（本机应用 iframe）、任务（子任务与后台命令）、详情（DSH 会话面板卡片）。
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { usePresence } from "../motion";
import { useShallow } from "zustand/react/shallow";
import { transport } from "../bridge";
import { PANEL_TABS, cloudOn, convCloud, folderOf, useC2, type PanelTab } from "../store";
import { cloudFiles } from "../store/selectors";
import { crawl, forgetFiles, matchFiles } from "../cli";
import { openDefault } from "../localpath";
import {
  AgentIcon,
  Caret,
  CheckIcon,
  ChevronLeftIcon,
  CloseIcon,
  DiffIcon,
  ExternalIcon,
  FileKindIcon,
  FilesIcon,
  FolderOpenIcon,
  FolderTreeIcon,
  GlobeIcon,
  InfoIcon,
  NoteIcon,
  OutputIcon,
  PackageIcon,
  PlusIcon,
  RefreshIcon,
  TerminalIcon,
  type Icon,
} from "./icons";
import { CloudChangesTab, CloudFilesTab, CloudOutputTab, useCloudRecords } from "./CloudPanel";
import { isChangeRecord, type ActivityRecord } from "../activity";
import { contextScale, dur, timeRows, tokenRows } from "../ctx-stats";
import { draftRels } from "../file-save";
import * as native from "../native";
import { atPath, FILE_MANAGER, IS_WIN, baseName, keys } from "../paths";
import { PANEL_TITLES, POPPABLE, closeSelf, dock, popOut, popoutSupported, usePopouts } from "../popout";
import { ChangesTab, clock } from "./ChangesTab";
import { EDITOR_NAME, FileView } from "./FileView";
import { SelectionBar } from "./SelectionBar";
import { panelPick, quoteToComposer } from "../quote";
import { PopItem, Popover, Segments, ask, menuKeys } from "./ui";

const ArtifactsTab = lazy(() => import("./ArtifactView").then((m) => ({ default: m.ArtifactsTab })));
const TerminalTab = lazy(() => import("./Terminal").then((m) => ({ default: m.TerminalTab })));
const CloudTerminalTab = lazy(() => import("./CloudTerminal").then((m) => ({ default: m.CloudTerminalTab })));
const PreviewTab = lazy(() => import("./Preview").then((m) => ({ default: m.PreviewTab })));

const tk = (n: number) =>
  n >= 1_000_000
    ? (n / 1_000_000).toFixed(2).replace(/\.?0+$/, "") + "M"
    : n >= 1000
      ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k"
      : String(n);
const usd = (n: number) => (n <= 0 ? "$0" : n < 0.01 ? "<$0.01" : "$" + n.toFixed(2));

// ---- 文件树；打开的文件在 FileView.tsx ----
function FilesTab({ root, touched, head }: { root: string; touched: Set<string>; head?: React.ReactNode }) {
  const viewing = useC2((s) => s.panelFile);
  const editor = useC2((s) => s.prefs.editor || "vscode");
  const { openPanelFile, openInEditor, revealInFinder, insertDraft } = useC2.getState();

  const [openDirs, setOpenDirs] = useState<Set<string>>(() => new Set([""]));
  const [entries, setEntries] = useState<Record<string, [string, boolean][]>>({});
  const [dirErr, setDirErr] = useState<Record<string, string>>({});
  const [ctxMenu, setCtxMenu] = useState<{ rel: string; isDir: boolean; x: number; y: number; open: boolean } | null>(
    null,
  );
  /** 面板窄时，看文件的同时从左边拉出来的目录树开着没有（宽的时候目录树一直在左边，用不上它） */
  const [drawer, setDrawer] = useState(false);
  const findRef = useRef<HTMLInputElement>(null),
    treeBtnRef = useRef<HTMLButtonElement>(null);
  const currentFile = useRef<HTMLButtonElement>(null);
  const backToTree = () => {
    const row = currentFile.current;
    flushSync(() => useC2.getState().closePanelFile());
    (row ?? findRef.current)?.focus();
  };
  useEffect(() => {
    if (!viewing) setDrawer(false);
  }, [viewing]);

  const loadDir = useCallback(
    async (rel: string) => {
      if (!root) return;
      try {
        const list = await transport.invoke<[string, boolean][]>("list_dir", { root, rel });
        setEntries((m) => ({ ...m, [rel]: Array.isArray(list) ? list : [] }));
        setDirErr((m) => {
          if (!m[rel]) return m;
          const n = { ...m };
          delete n[rel];
          return n;
        });
      } catch (e: any) {
        setDirErr((m) => ({ ...m, [rel]: e?.message || String(e) }));
      }
    },
    [root],
  );

  useEffect(() => {
    setOpenDirs(new Set([""]));
    setEntries({});
    setDirErr({});
    if (root) loadDir("");
  }, [root, loadDir]);

  // 按名字找：在整个项目里找，不只是展开的这几层
  const [find, setFind] = useState("");
  const [found, setFound] = useState<string[] | null>(null);
  useEffect(() => {
    setFind("");
  }, [root]);
  useEffect(() => {
    const q = find.trim();
    if (!root || !q) {
      setFound(null);
      return;
    }
    let dead = false;
    void crawl(root).then((all) => {
      if (!dead) setFound(matchFiles(all, q, 200));
    });
    return () => {
      dead = true;
    };
  }, [root, find]);

  const toggleDir = (rel: string) => {
    setOpenDirs((prev) => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel);
      else {
        next.add(rel);
        if (!entries[rel]) loadDir(rel);
      }
      return next;
    });
  };

  if (!root)
    return (
      <div className="p-files">
        {head && <div className="p-toolbar">{head}</div>}
        <div className="p-empty">当前对话没有关联项目文件夹。</div>
      </div>
    );

  /** 在目录树里点了文件：换过去，拉出来的那层收起 */
  const pick = (rel: string) => {
    setDrawer(false);
    void openPanelFile(rel);
  };
  const closeDrawer = () => {
    setDrawer(false);
    treeBtnRef.current?.focus({ preventScroll: true });
  };

  const drafts = draftRels(root);
  const renderDir = (rel: string, depth: number): React.ReactNode => {
    if (dirErr[rel])
      return (
        <div key={`err-${rel}`} className="p-err" style={{ paddingLeft: 12 + depth * 14 }}>
          {dirErr[rel]}
        </div>
      );
    const list = entries[rel];
    if (!list)
      return (
        <div key={`ld-${rel}`} className="p-muted" style={{ paddingLeft: 12 + depth * 14 }}>
          加载中…
        </div>
      );
    if (!list.length && depth === 0) return <div className="p-empty">文件夹为空。</div>;
    return list.map(([name, isDir]) => {
      const full = rel ? `${rel}/${name}` : name;
      const expanded = isDir && openDirs.has(full);
      const isCurrent = !isDir && full === viewing;
      const isTouched = touched.has(full);
      // 文件夹收着时也要看得出里面有没保存的修改
      const hasDraft = isDir ? !expanded && [...drafts].some((d) => d.startsWith(full + "/")) : drafts.has(full);
      return (
        <div key={full}>
          <button
            type="button"
            ref={isCurrent ? currentFile : undefined}
            className={"p-trow" + (isDir ? " is-dir" : "") + (isTouched ? " is-touched" : "")}
            aria-expanded={isDir ? expanded : undefined}
            style={{ paddingLeft: 8 + depth * 14 }}
            title={full}
            aria-current={isCurrent ? "true" : undefined}
            onClick={() => (isDir ? toggleDir(full) : pick(full))}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtxMenu({ rel: full, isDir, x: e.clientX, y: e.clientY, open: true });
            }}
          >
            <span className="p-caret">{isDir && <Caret open={expanded} />}</span>
            <FileKindIcon name={name} dir={isDir} />
            <span className="p-tname">{name}</span>
            {hasDraft && (
              <span className="p-draft-tag" title="有没保存的修改">
                未保存
              </span>
            )}
            {isTouched && <i className="p-dot" title="本次有改动" />}
          </button>
          {expanded && renderDir(full, depth + 1)}
        </div>
      );
    });
  };

  // 目录树一直挂着（展开到哪、找文件的字都留着）；看文件时文件在右边。宽窄由 CSS 容器查询决定，见 styles.css「.p-files-split」
  // 返回列表也要用 is-open 立即解除 visibility: hidden，否则抽屉过渡结束前文件行接不到焦点。
  return (
    <div className={"p-files-split" + (viewing ? " is-viewing" : "") + (!viewing || drawer ? " is-open" : "")}>
      {/* tabIndex：拉出来时在里面点空白处焦点也留在这一层，Esc 才收得起来（WebKit 点按钮不给焦点） */}
      <section
        className="p-files"
        id="p-files-side"
        aria-label="文件列表"
        tabIndex={viewing ? -1 : undefined}
        onKeyDown={(e) => {
          if (e.key === "Escape" && drawer) {
            e.preventDefault();
            e.stopPropagation();
            closeDrawer();
          }
        }}
      >
        <div className="p-toolbar">
          {head}
          <input
            ref={findRef}
            type="search"
            className="p-find"
            value={find}
            placeholder="按文件名找"
            aria-label="按文件名找"
            spellCheck={false}
            onFocus={() => {
              if (!find) forgetFiles(root);
            }}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && find) {
                e.preventDefault();
                e.stopPropagation();
                setFind("");
              }
            }}
          />
          <button
            type="button"
            className="ghost icon"
            onClick={() => {
              for (const d of openDirs) loadDir(d);
            }}
            title="刷新目录"
            aria-label="刷新目录"
          >
            <RefreshIcon size={14} />
          </button>
          <button
            type="button"
            className="ghost icon"
            onClick={() => void revealInFinder("")}
            title={`在 ${FILE_MANAGER} 中显示`}
            aria-label={`在 ${FILE_MANAGER} 中显示`}
          >
            <FolderOpenIcon size={14} />
          </button>
        </div>
        <div className="p-where" title={root}>
          {root}
        </div>
        <div className="p-tree">
          {!find.trim() ? (
            renderDir("", 0)
          ) : !found ? (
            <div className="p-muted p-where">正在找…</div>
          ) : !found.length ? (
            <div className="p-empty">没有名字带「{find.trim()}」的文件。</div>
          ) : (
            found.map((p) => {
              const name = baseName(p);
              return (
                <button
                  type="button"
                  key={p}
                  className={"p-trow" + (touched.has(p) ? " is-touched" : "")}
                  style={{ paddingLeft: 8 }}
                  title={p}
                  aria-current={p === viewing ? "true" : undefined}
                  onClick={() => pick(p)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCtxMenu({ rel: p, isDir: false, x: e.clientX, y: e.clientY, open: true });
                  }}
                >
                  <FileKindIcon name={name} />
                  <span className="p-tname">{name}</span>
                  <span className="p-tdir">{p.slice(0, -name.length - 1)}</span>
                </button>
              );
            })
          )}
        </div>
        <Popover
          open={!!ctxMenu?.open}
          onClose={() => setCtxMenu((m) => m && { ...m, open: false })}
          at={ctxMenu ? { x: ctxMenu.x, y: ctxMenu.y } : undefined}
          label="文件操作"
        >
          {ctxMenu && (
            <div role="menu" className="pop-body" onKeyDown={menuKeys}>
              {!ctxMenu.isDir && editor !== "system" && (
                <PopItem
                  onClick={() => {
                    openInEditor(ctxMenu.rel, 1);
                    setCtxMenu(null);
                  }}
                >
                  用 {EDITOR_NAME[editor] || editor} 打开
                </PopItem>
              )}
              {!ctxMenu.isDir && (
                <PopItem
                  onClick={() => {
                    void openDefault(ctxMenu.rel);
                    setCtxMenu(null);
                  }}
                >
                  用默认应用打开
                </PopItem>
              )}
              <PopItem
                onClick={() => {
                  revealInFinder(ctxMenu.rel);
                  setCtxMenu(null);
                }}
              >
                在 {FILE_MANAGER} 中显示
              </PopItem>
              <PopItem
                onClick={() => {
                  navigator.clipboard.writeText(ctxMenu.rel).catch(() => {});
                  setCtxMenu(null);
                }}
              >
                复制相对路径
              </PopItem>
              <PopItem
                onClick={() => {
                  insertDraft(`${atPath(root, ctxMenu.rel)} `);
                  setCtxMenu(null);
                }}
              >
                加到输入框（@路径）
              </PopItem>
            </div>
          )}
        </Popover>
      </section>
      {viewing && (
        <>
          <div className="p-files-scrim" onClick={closeDrawer} />
          <FileView
            key={`${root}\n${viewing}`}
            root={root}
            rel={viewing}
            onBack={backToTree}
            lead={
              <button
                ref={treeBtnRef}
                type="button"
                className="p-btn icon fv-tree-btn"
                title="打开文件列表"
                aria-label="打开文件列表"
                aria-controls="p-files-side"
                aria-expanded={drawer}
                onClick={() => {
                  flushSync(() => setDrawer(true));
                  findRef.current?.focus({ preventScroll: true });
                }}
              >
                <FolderTreeIcon size={14} />
              </button>
            }
          />
        </>
      )}
    </div>
  );
}

// ---- 命令输出与底部命令框 ----
function OutputTab({ items, root }: { items: ActivityRecord[]; root: string }) {
  const { runPanelShell } = useC2.getState();
  const [cmd, setCmd] = useState("");
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<Record<string, boolean>>({});

  const runNow = async () => {
    const c = cmd.trim();
    if (!c || busy) return;
    setBusy(true);
    setCmd("");
    try {
      await runPanelShell(c);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-output">
      <div className="p-stack p-output-list">
        {!items.length ? (
          <div className="p-empty">还没运行过命令，可以在下面输入一条。</div>
        ) : (
          items.map((a, idx) => {
            const isOpen = opened[a.id] ?? idx === 0;
            let badge: React.ReactNode = "",
              cls = "good";
            if (!a.ok) {
              badge = "失败";
              cls = "bad";
            } else if (a.timed_out) {
              badge = "超时";
              cls = "bad";
            } else if (a.tool === "exec" && a.job != null) {
              badge = `后台 #${a.job}`;
              cls = "run";
            } else if (a.running) {
              badge = "运行中";
              cls = "run";
            } else {
              badge = (
                <>
                  {a.code === 0 ? <CheckIcon size={12} /> : <CloseIcon size={12} />} {a.code}
                </>
              );
              cls = a.code === 0 ? "good" : "bad";
            }
            const label =
              (a.tool === "job_output" ? `[#${a.job}] ` : a.tool === "local_shell" ? "$ " : "") + (a.command || a.tool);

            return (
              <div key={a.id} className={"p-card" + (!a.ok ? " is-err" : "")}>
                <button
                  type="button"
                  className="p-card-head"
                  aria-expanded={isOpen}
                  onClick={() => setOpened((m) => ({ ...m, [a.id]: !isOpen }))}
                >
                  <span className="p-caret">
                    <Caret open={isOpen} />
                  </span>
                  <code className="p-cmd" title={a.command || ""}>
                    {label}
                  </code>
                  <span className={"p-badge " + cls}>{badge}</span>
                  <span className="p-time">{clock(a.at)}</span>
                </button>
                {isOpen && (
                  <div className="p-card-body">
                    {!a.ok ? (
                      <div className="p-err">{a.error || "执行失败"}</div>
                    ) : (
                      <pre className="p-out-pre">
                        {a.stdout || ""}
                        {a.stderr && <span className="stderr">{a.stderr}</span>}
                        {!a.stdout && !a.stderr && <span className="p-muted">（没有输出）</span>}
                        {a.truncated && <div className="p-diff-fold">⋯ 输出过长已截断 ⋯</div>}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
      <div className="p-cmdbar">
        <input
          type="text"
          value={cmd}
          disabled={!root || busy}
          placeholder={root ? `在 ${baseName(root)} 中运行命令…` : "先选一个项目文件夹"}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              runNow();
            }
          }}
        />
        <button type="button" className="p-btn primary" disabled={!root || busy || !cmd.trim()} onClick={runNow}>
          {busy ? "运行中…" : "运行"}
        </button>
      </div>
    </div>
  );
}

// ---- 会话详情（照 DSH session-panel 卡片堆叠） ----
const gitBranchCache = new Map<string, string>();

function DetailsTab({ root, changes }: { root: string; changes: ActivityRecord[] }) {
  const { current, sessions, stats, context, compactedFrom, cc } = useC2(
    useShallow((s) => ({
      current: s.current,
      sessions: s.sessions,
      stats: s.stats,
      context: s.context,
      compactedFrom: s.compactedFrom,
      cc: s.ccValues,
    })),
  );
  const { openPanelFile } = useC2.getState();
  const [branch, setBranch] = useState(() => (root ? gitBranchCache.get(root) || "" : ""));
  const [foldStats, setFoldStats] = useState(true);
  const [foldUsage, setFoldUsage] = useState(true);

  useEffect(() => {
    if (!root) {
      setBranch("");
      return;
    }
    // 先显示上次的，读到新的再换
    setBranch(gitBranchCache.get(root) ?? "");
    let dead = false;
    native
      .runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, timeoutMs: 6000 })
      .then((r) => {
        const b = r.code === 0 ? r.stdout.trim() : "";
        gitBranchCache.set(root, b);
        if (!dead) setBranch(b);
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [root]);

  const curSession = sessions.find((c) => c.id === current);
  const ctxVal = context || stats.context;
  const scale = contextScale(ctxVal, cc);

  const totalIn = stats.input + stats.cacheRead + stats.cacheWrite;
  const cacheHit = totalIn > 0 ? Math.round((stats.cacheRead / totalIn) * 100) + "%" : "—";
  const outputs = useMemo(() => {
    const map = new Map<string, { path: string; count: number; undone: boolean }>();
    for (const a of changes) {
      if (!a.ok || !a.path) continue;
      const prev = map.get(a.path);
      if (prev) {
        prev.count++;
        prev.undone = prev.undone && !!a.undone;
      } else map.set(a.path, { path: a.path, count: 1, undone: !!a.undone });
    }
    return [...map.values()];
  }, [changes]);

  return (
    <div className="p-details">
      {/* 环境 */}
      <section className="sp-sec">
        <div className="sp-head">
          <h2>环境</h2>
        </div>
        <div className="sp-rows">
          <div className="sp-row">
            <span className="sp-k">设备</span>
            <span className="sp-v">{curSession?.device || "本机"}</span>
          </div>
          <div className="sp-row">
            <span className="sp-k">项目</span>
            <span className="sp-v" title={root}>
              {root ? baseName(root) : "未选择"}
            </span>
          </div>
          {branch && (
            <div className="sp-row">
              <span className="sp-k">分支</span>
              <span className="sp-v mono">{branch}</span>
            </div>
          )}
        </div>
      </section>

      {/* 上下文 */}
      <section className="sp-sec">
        <div className="sp-head">
          <h2>上下文</h2>
          {compactedFrom !== null ? (
            <span className="sp-reading">已压缩</span>
          ) : (
            ctxVal > 0 && <span className="sp-reading">已用 {scale.pct}%</span>
          )}
        </div>
        {compactedFrom !== null ? (
          <div className="sp-ctx">
            <div className="sp-row">
              <span className="sp-k">压缩前</span>
              <span className="sp-v mono">{tk(compactedFrom)}</span>
            </div>
            <div className="sp-row">
              <span className="sp-k">压缩后</span>
              <span className="sp-v">这一轮结束后更新</span>
            </div>
          </div>
        ) : ctxVal > 0 ? (
          <div className="sp-ctx">
            <div className="sp-bar">
              <i style={{ width: `${scale.pct}%`, background: scale.color }} />
            </div>
            <div className="sp-row">
              <span className="sp-k">当前占用</span>
              <span className="sp-v mono">
                {tk(ctxVal)} / {tk(scale.limit)}
              </span>
            </div>
            <div className="sp-row" title={scale.note}>
              <span className="sp-k">{scale.leftLabel}</span>
              <span className="sp-v mono">{tk(scale.left)}</span>
            </div>
          </div>
        ) : (
          <div className="sp-note">暂无上下文数据</div>
        )}
      </section>

      {/* 会话统计（默认折叠） */}
      <section className="sp-sec">
        <button type="button" className="sp-head clickable" onClick={() => setFoldStats(!foldStats)}>
          <h2>
            对话统计{" "}
            <span className="sp-chev">
              <Caret open={!foldStats} />
            </span>
          </h2>
          {foldStats && (
            <span className="sp-reading">
              {stats.turns} 回合 · {stats.steps} 步
            </span>
          )}
        </button>
        {!foldStats && (
          <div className="sp-rows">
            <div className="sp-row">
              <span className="sp-k">回合</span>
              <span className="sp-v mono">{stats.turns}</span>
            </div>
            <div className="sp-row">
              <span className="sp-k">工具步骤</span>
              <span className="sp-v mono">{stats.steps}</span>
            </div>
            <div className="sp-row">
              <span className="sp-k">子任务</span>
              <span className="sp-v mono">{stats.agents}</span>
            </div>
            <div className="sp-row">
              <span className="sp-k">请求数</span>
              <span className="sp-v mono">{stats.requests}</span>
            </div>
            <div className="sp-row">
              <span className="sp-k">累计用时</span>
              <span className="sp-v mono">{stats.ms ? dur(stats.ms) : "—"}</span>
            </div>
            {timeRows(stats, current).map((r) => (
              <div key={r.k} className="sp-row" title={r.tip}>
                <span className="sp-k">{r.k}</span>
                <span className="sp-v mono">{r.v}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Token 用量（默认折叠） */}
      <section className="sp-sec">
        <button type="button" className="sp-head clickable" onClick={() => setFoldUsage(!foldUsage)}>
          <h2>
            Token 用量{" "}
            <span className="sp-chev">
              <Caret open={!foldUsage} />
            </span>
          </h2>
          {foldUsage && (
            <span className="sp-reading">
              {usd(stats.costUsd)} · 命中 {cacheHit}
            </span>
          )}
        </button>
        {!foldUsage && (
          <div className="sp-rows">
            {tokenRows(stats).map((r) => (
              <div key={r.k} className="sp-row" title={r.tip}>
                <span className="sp-k">{r.k}</span>
                <span className="sp-v mono">{r.v}</span>
              </div>
            ))}
            <div className="sp-row">
              <span className="sp-k">费用</span>
              <span className="sp-v mono">{usd(stats.costUsd)}</span>
            </div>
          </div>
        )}
      </section>

      {/* 产出 */}
      <section className="sp-sec">
        <div className="sp-head">
          <h2>改过的文件</h2>
          {outputs.length > 0 && <span className="sp-reading">{outputs.length} 个文件</span>}
        </div>
        {outputs.length ? (
          <div className="sp-rows">
            {outputs.map((o) => (
              <button
                key={o.path}
                type="button"
                className={"sp-file" + (o.undone ? " is-undone" : "")}
                onClick={() => openPanelFile(o.path)}
                title={o.path}
              >
                <span className="p-tname">{o.path}</span>
                <span className="sp-v mono">{o.undone ? "已撤销" : `${o.count} 次`}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="sp-note">这次还没改过文件</div>
        )}
      </section>
    </div>
  );
}

// ---- 后台任务窗格（能力 D：汇总当前对话子任务 + 后台命令作业） ----
function TasksTab({ outputs }: { outputs: ActivityRecord[] }) {
  const items = useC2((s) => s.items);

  const agents = useMemo(() => {
    const out: { id: string; desc: string; running: boolean; err: boolean; logCount: number; lastText: string }[] = [];
    for (const it of items) {
      if (it.k !== "steps") continue;
      for (const st of it.steps) {
        if (st.k === "agent") {
          const last = st.log[st.log.length - 1]?.text || "";
          out.push({
            id: st.id,
            desc: st.desc || "子任务",
            running: !!st.running,
            err: !!st.err,
            logCount: st.log.length,
            lastText: last.slice(0, 140),
          });
        }
      }
    }
    return out.reverse();
  }, [items]);

  const bgJobs = useMemo(() => outputs.filter((a) => a.job != null || a.running), [outputs]);

  if (!agents.length && !bgJobs.length) {
    return <div className="p-empty">没有子任务或后台命令。</div>;
  }

  return (
    <div className="p-stack">
      {agents.length > 0 && (
        <section className="sp-sec">
          <div className="sp-head">
            <h2>子任务</h2>
            <span className="sp-reading">
              {agents.filter((a) => a.running).length} 运行中 / {agents.length}
            </span>
          </div>
          <div className="sp-rows">
            {agents.map((a) => (
              <div key={a.id} className="p-task-row">
                <div className="p-task-top">
                  <span className="p-task-title">{a.desc}</span>
                  <span className={"p-badge " + (a.running ? "run" : a.err ? "bad" : "good")}>
                    {a.running ? "运行中" : a.err ? "出错" : "完成"}
                  </span>
                </div>
                {a.lastText && <div className="p-task-sub">{a.lastText}</div>}
              </div>
            ))}
          </div>
        </section>
      )}
      {bgJobs.length > 0 && (
        <section className="sp-sec">
          <div className="sp-head">
            <h2>后台命令</h2>
            <span className="sp-reading">{bgJobs.length} 条</span>
          </div>
          <div className="sp-rows">
            {bgJobs.map((j) => (
              <div key={j.id} className="p-task-row">
                <div className="p-task-top">
                  <code className="p-cmd">
                    {j.job != null ? `#${j.job} ` : ""}
                    {j.command || j.tool}
                  </code>
                  <span className={"p-badge " + (j.running ? "run" : j.ok ? "good" : "bad")}>
                    {j.running ? "运行中" : j.ok ? "已结束" : "失败"}
                  </span>
                </div>
                {(j.stdout || j.stderr) && <pre className="p-out-pre">{(j.stdout || j.stderr || "").slice(-400)}</pre>}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ---- 面板数据（侧栏和弹出窗口共用） ----
function countLiveAgents(items: ReturnType<typeof useC2.getState>["items"]): number {
  let n = 0;
  for (const it of items) {
    if (it.k !== "steps" || it.closed) continue;
    for (const st of it.steps) if (st.k === "agent" && st.running) n++;
  }
  return n;
}

function usePanelData() {
  // 只取运行中子任务数（标量）而不是整条 items：流式输出逐字更新时不会连带重绘右侧面板
  const s = useC2(
    useShallow((st) => ({
      activities: st.activities,
      liveAgents: countLiveAgents(st.items),
      root: folderOf(st),
      cloud: convCloud(st) && !!st.current,
      /** 终端：还没开始的新对话选了云端，也开云端的 */
      cloudTerm: convCloud(st),
    })),
  );
  const cloudRecs = useCloudRecords(s.cloud);
  const here = useMemo(() => {
    if (!s.root) return [];
    return s.activities.filter((a) => !a.root || a.root === s.root);
  }, [s.activities, s.root]);

  const changes = useMemo(() => here.filter(isChangeRecord).reverse(), [here]);
  const outputs = useMemo(() => here.filter((a) => !isChangeRecord(a)).reverse(), [here]);
  const touched = useMemo(
    () => new Set(changes.filter((a) => a.ok && !a.undone && a.path).map((a) => a.path!)),
    [changes],
  );
  const liveTasks = useMemo(
    () => outputs.reduce((n, a) => n + (a.running ? 1 : 0), 0) + s.liveAgents,
    [outputs, s.liveAgents],
  );
  return { root: s.root, changes, outputs, touched, liveTasks, cloud: s.cloud, cloudTerm: s.cloudTerm, cloudRecs };
}

/** 文件页：开了云端就多一个「本机 | 云端」开关（记在 prefs.filesPlace，没动过时跟着当前对话）。 */
function FilesPage({ d }: { d: ReturnType<typeof usePanelData> }) {
  const on = useC2(cloudOn);
  const inCloud = useC2(cloudFiles);
  if (!on) return <FilesTab root={d.root} touched={d.touched} />;
  const head = (
    <Segments<"pc" | "cloud">
      small
      label="看哪里的文件"
      value={inCloud ? "cloud" : "pc"}
      onChange={(v) => void useC2.getState().setLocalPref("filesPlace", v)}
      options={[
        { value: "pc", label: "本机" },
        { value: "cloud", label: "云端" },
      ]}
    />
  );
  return inCloud ? <CloudFilesTab head={head} /> : <FilesTab root={d.root} touched={d.touched} head={head} />;
}

function TabBody({ tab, d }: { tab: PanelTab; d: ReturnType<typeof usePanelData> }) {
  switch (tab) {
    case "changes":
      return d.cloud ? <CloudChangesTab all={d.cloudRecs} /> : <ChangesTab items={d.changes} root={d.root} />;
    case "files":
      return <FilesPage d={d} />;
    case "output":
      return d.cloud ? <CloudOutputTab all={d.cloudRecs} /> : <OutputTab items={d.outputs} root={d.root} />;
    case "terminal":
      return (
        <Suspense fallback={<div className="p-empty">加载终端…</div>}>
          {d.cloudTerm ? <CloudTerminalTab /> : <TerminalTab root={d.root} />}
        </Suspense>
      );
    // 侧栏里的预览不走这里（RightPanel 里常驻），这里只有弹出窗口用
    case "preview":
      return (
        <Suspense fallback={<div className="p-empty">加载预览…</div>}>
          <PreviewTab root={d.root} outputs={d.outputs} popout />
        </Suspense>
      );
    case "artifacts":
      return (
        <Suspense fallback={<div className="p-empty">加载成品…</div>}>
          <ArtifactsTab />
        </Suspense>
      );
    case "tasks":
      return <TasksTab outputs={d.outputs} />;
    case "details":
      return <DetailsTab root={d.root} changes={d.changes} />;
  }
}

/** 弹出窗口里的整页：只放一个面板，标题条上有「收回到侧栏」。数据全部来自主窗口推送（popout.ts）。 */
export function PopoutPanel({ tab }: { tab: PanelTab }) {
  const d = usePanelData();
  useEffect(() => {
    document.title = `Urd Desktop · ${PANEL_TITLES[tab]}`;
    const onKey = (e: KeyboardEvent) => {
      // Windows 上是 Ctrl+W；终端里的 Ctrl+W 归 shell（删一个词）
      const mod = IS_WIN ? e.ctrlKey && !e.metaKey && tab !== "terminal" : e.metaKey && !e.ctrlKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        void closeSelf();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [tab]);
  return (
    <div className="popout-page">
      <header className="popout-head">
        <strong>{PANEL_TITLES[tab]}</strong>
        <span className="p-muted popout-root" title={d.root}>
          {d.root ? baseName(d.root) : "没有项目文件夹"}
        </span>
        <span className="grow" />
        <button
          type="button"
          className="p-btn"
          onClick={() => void closeSelf()}
          title={keys("关掉这个窗口，面板回到主窗口右侧（Cmd+W）")}
        >
          收回到侧栏
        </button>
      </header>
      <div className="rpanel-body popout-body">
        <TabBody tab={tab} d={d} />
      </div>
    </div>
  );
}

// ---- 标签条 ----
const TAB_ICON: Record<PanelTab, Icon> = {
  changes: DiffIcon,
  files: FilesIcon,
  output: OutputIcon,
  terminal: TerminalIcon,
  preview: GlobeIcon,
  artifacts: PackageIcon,
  tasks: AgentIcon,
  details: InfoIcon,
};
const TAB_DESC: Record<PanelTab, string> = {
  changes: "Claude 改过的文件，能看差别和撤销",
  files: "项目文件夹里的文件",
  output: "Claude 跑过的命令",
  terminal: "在项目文件夹里开终端",
  preview: "打开本机的网页应用",
  artifacts: "Claude 做好的页面和图",
  tasks: "子任务和后台命令",
  details: "用量、用时和改过的文件",
};
const count = (n: number) => (n > 0 ? <em className="p-tab-n">{n > 99 ? "99+" : n}</em> : null);

/** 开着的标签，右边「+」里是没开的。放不下时横着滚，选中的总在看得见的地方。 */
function PanelTabs({
  cur,
  tabs,
  fresh,
}: {
  cur: PanelTab | null;
  tabs: PanelTab[];
  fresh: Partial<Record<PanelTab, number>>;
}) {
  const { setPanelTab, closePanelTab } = useC2.getState();
  const box = useRef<HTMLDivElement>(null),
    more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const rest = PANEL_TABS.filter((t) => !tabs.includes(t));
  const focusCur = () =>
    requestAnimationFrame(() =>
      (box.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? more.current)?.focus(),
    );
  useEffect(() => {
    box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [cur, tabs]);
  const onKey = (e: React.KeyboardEvent) => {
    const i = tabs.indexOf(cur!),
      n = tabs.length;
    const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      setPanelTab(tabs[to]);
      focusCur();
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      closePanelTab(cur!);
      focusCur();
    }
  };
  return (
    <div className="ptabs">
      <div ref={box} className="term-tabs" role="tablist" aria-label="面板标签">
        {tabs.map((t) => (
          <div key={t} className="term-chip" role="presentation" data-on={t === cur || undefined}>
            <button
              type="button"
              role="tab"
              aria-selected={t === cur}
              tabIndex={t === cur ? 0 : -1}
              className="term-chip-main"
              onClick={() => setPanelTab(t)}
              onKeyDown={onKey}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button === 1) closePanelTab(t);
              }}
            >
              <span className="term-chip-label">{PANEL_TITLES[t]}</span>
              {count(fresh[t] ?? 0)}
            </button>
            <button
              type="button"
              tabIndex={-1}
              className="term-chip-x"
              aria-label={`关闭${PANEL_TITLES[t]}`}
              title="关闭"
              onClick={() => closePanelTab(t)}
            >
              <CloseIcon size={12} />
            </button>
          </div>
        ))}
      </div>
      {rest.length > 0 && (
        <>
          <button
            ref={more}
            type="button"
            className="ghost icon term-add"
            title="打开其他标签"
            aria-label="打开其他标签"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <PlusIcon size={14} />
            {count(rest.reduce((n, t) => n + (fresh[t] ?? 0), 0))}
          </button>
          <Popover open={open} onClose={() => setOpen(false)} anchor={more} side="below-left" label="打开其他标签">
            <div role="menu" className="pop-body" onKeyDown={menuKeys}>
              {rest.map((t) => {
                const I = TAB_ICON[t];
                return (
                  <PopItem
                    key={t}
                    icon={<I />}
                    title={TAB_DESC[t]}
                    onClick={() => {
                      setOpen(false);
                      setPanelTab(t);
                    }}
                  >
                    {PANEL_TITLES[t]}
                    {count(fresh[t] ?? 0)}
                  </PopItem>
                );
              })}
            </div>
          </Popover>
        </>
      )}
    </div>
  );
}

/** 标签全关掉以后 */
function PanelStart() {
  return (
    <div className="p-start">
      {(["files", "terminal", "preview", "artifacts"] as const).map((t) => {
        const I = TAB_ICON[t];
        return (
          <button key={t} type="button" onClick={() => useC2.getState().setPanelTab(t)}>
            <I />
            <b>{PANEL_TITLES[t]}</b>
            <span>{TAB_DESC[t]}</span>
          </button>
        );
      })}
    </div>
  );
}

// ---- 右侧面板主组件 ----
export function RightPanel() {
  const open = useC2((st) => st.panelOpen);
  const presence = usePresence(open, "--side-exit", 180);
  if (!presence.mounted) return null;
  return <RightPanelInner open={open} anim={presence.anim} closing={presence.closing} />;
}

function RightPanelInner({ open, anim, closing }: { open: boolean; anim: boolean; closing: boolean }) {
  const s = useC2(
    useShallow((st) => ({
      tab: st.panelTabs.includes(st.panelTab) ? st.panelTab : null,
      tabs: st.panelTabs,
      width: st.panelWidth,
      unseen: st.unseen,
    })),
  );
  const { setPanel, setPanelWidth } = useC2.getState();
  const drag = useRef<[number, number] | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const d = usePanelData();
  // 都按从新到旧：cloudRecs 是从旧到新，outputs 已经倒过来了；预览页只取前 4 个地址
  const previewOutputs = useMemo(() => [...[...d.cloudRecs].reverse(), ...d.outputs], [d.cloudRecs, d.outputs]);
  const popped = usePopouts();
  const [canPop, setCanPop] = useState(false);
  useEffect(() => {
    void popoutSupported().then(setCanPop);
  }, []);
  // 预览第一次打开以后就一直挂着，切到别的标签只是隐藏：iframe 一卸载页面状态就没了。
  // 关掉「预览」标签或者收起整个侧栏才会卸载（里面开着的页面和地址记着，再打开时重新加载）。
  const [pvSeen, setPvSeen] = useState(false);
  const pvOpen = s.tabs.includes("preview");
  useEffect(() => {
    if (open && s.tab === "preview") setPvSeen(true);
  }, [open, s.tab]);

  const away = s.tab && popped[s.tab] != null;

  return (
    <aside
      className="rpanel"
      style={{ width: s.width, "--rp-w": `${s.width}px` } as React.CSSProperties}
      aria-label="工作区侧栏"
      data-anim={anim || undefined}
      data-closing={closing || undefined}
      inert={closing || undefined}
    >
      <div
        className="pgrip"
        onMouseDown={(e) => {
          e.preventDefault();
          drag.current = [e.clientX, s.width];
          const move = (ev: MouseEvent) => {
            if (!drag.current) return;
            setPanelWidth(drag.current[1] + (drag.current[0] - ev.clientX));
          };
          const up = () => {
            drag.current = null;
            removeEventListener("mousemove", move);
            removeEventListener("mouseup", up);
          };
          addEventListener("mousemove", move);
          addEventListener("mouseup", up);
        }}
      />
      <header className="rpanel-head">
        <PanelTabs cur={s.tab} tabs={s.tabs} fresh={{ ...s.unseen, tasks: d.liveTasks }} />
        <span className="rpanel-acts">
          {canPop && s.tab && POPPABLE.has(s.tab) && !away && !(d.cloudTerm && s.tab === "terminal") && (
            <button
              type="button"
              className="ghost icon"
              onClick={() => void popOut(s.tab!)}
              title={`把「${PANEL_TITLES[s.tab]}」弹出成独立窗口`}
              aria-label={`弹出${PANEL_TITLES[s.tab]}`}
            >
              <ExternalIcon size={14} />
            </button>
          )}
          <button
            type="button"
            className="ghost icon"
            onClick={() => setPanel(false)}
            title={keys("收起侧栏（Cmd+J）")}
            aria-label="收起侧栏"
          >
            <CloseIcon />
          </button>
        </span>
      </header>
      <SelectionBar host={body} pick={panelPick} onQuote={quoteToComposer} />
      <div className="rpanel-body" ref={body}>
        {!s.tab ? (
          <PanelStart />
        ) : away ? (
          <div className="p-empty">
            「{PANEL_TITLES[s.tab]}」已在独立窗口中打开。
            <br />
            <button type="button" className="p-btn popout-dock" onClick={() => dock(s.tab!)}>
              收回到侧栏
            </button>
          </div>
        ) : s.tab !== "preview" ? (
          <TabBody tab={s.tab} d={d} />
        ) : null}
        {((pvSeen && pvOpen) || s.tab === "preview") && popped.preview == null && (
          <Suspense fallback={s.tab === "preview" ? <div className="p-empty">加载预览…</div> : null}>
            <PreviewTab root={d.root} outputs={previewOutputs} shown={open && s.tab === "preview"} />
          </Suspense>
        )}
      </div>
    </aside>
  );
}
