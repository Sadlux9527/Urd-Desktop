import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { usePresence } from "./motion";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode, isEmbedded, isShell, transport } from "./bridge";
import { sessionInCloud, useC2 } from "./store";
import { forwardPreview, portErrorText, portFromUrl, watchCloudPortRestore } from "./cloud/ports";
import { useUiPrefs } from "./ui-prefs";
import { useProject } from "./project/store";
import { Sidebar, SidebarRail } from "./components/Sidebar";
import { Header } from "./components/Header";
import { HomeView } from "./components/Home";
import { Chat } from "./components/Chat";
import { Composer } from "./components/Composer";
import { Consents } from "./components/Consent";
import { UpdateBar } from "./components/Update";
import { AppUpdateBar } from "./components/AppUpdate";
import { ConnBar } from "./components/ConnBar";
import { CoreDialogs } from "./components/CoreDialogs";
import { ownsCore } from "./core/conn";
import { watchMainExit } from "./exit-guard";
import { watchKeepAwake } from "./keepawake";
import { watchOpenIntents } from "./open-intent";
import { watchTrayBadge } from "./tray-badge";
import { jumpToNextBlocking, toggleInbox } from "./inbox";
import { isPopout } from "./popout-link";
import { DialogHost, hasOpenPopovers, subscribePopovers } from "./components/ui";
import { AgentLoginDialog } from "./components/AgentLogin";
import { setFallbackFocus, takeoverOnTop } from "./modal-layer";
import type { FindRequest } from "./chat-find";

// 重型面板、设置页、分屏、搜索与弹窗按需拆包：首屏不解析未打开的功能代码
const SplitPane = lazy(() => import("./components/SplitPane").then((m) => ({ default: m.SplitPane })));
const RightPanel = lazy(() => import("./components/Panel").then((m) => ({ default: m.RightPanel })));
const SettingsModal = lazy(() => import("./components/Settings").then((m) => ({ default: m.SettingsModal })));
const SearchPalette = lazy(() => import("./components/SearchPalette").then((m) => ({ default: m.SearchPalette })));
const ShortcutsModal = lazy(() => import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal })));
const BtwModal = lazy(() => import("./components/DevFlowModals").then((m) => ({ default: m.BtwModal })));
const BtwReturnBar = lazy(() => import("./components/DevFlowModals").then((m) => ({ default: m.BtwReturnBar })));
const CrossSessionModal = lazy(() =>
  import("./components/DevFlowModals").then((m) => ({ default: m.CrossSessionModal })),
);
const ProjectPage = lazy(() => import("./components/ProjectPage").then((m) => ({ default: m.ProjectPage })));
const DecisionDialog = lazy(() => import("./components/ProjectPage").then((m) => ({ default: m.DecisionDialog })));

const inTerminal = (t: EventTarget | null) => t instanceof Element && !!t.closest(".xterm");
type Pane = "primary" | "secondary";
type PaneFind = { pane: Pane; account: string; session: string; request: FindRequest };
const paneOf = (target: EventTarget | null): Pane | undefined =>
  target instanceof Element
    ? target.closest(".secondary-pane")
      ? "secondary"
      : target.closest(".primary-pane")
        ? "primary"
        : undefined
    : undefined;

export default function App() {
  useEffect(() => (isShell ? watchMainExit() : undefined), []);
  useEffect(() => (isShell ? watchKeepAwake() : undefined), []);
  useEffect(() => (isShell ? watchOpenIntents() : undefined), []);
  useEffect(() => (isShell ? watchTrayBadge(isPopout) : undefined), []);
  useEffect(() => (ownsCore ? watchCloudPortRestore() : undefined), []);
  const s = useC2(
    useShallow((s) => ({
      current: s.current,
      account: s.prefs.active,
      error: s.error,
      splitSession: s.splitSession,
      splitRatio: s.splitRatio,
      panelOpen: s.panelOpen,
      settingsOpen: !!s.settingsTab,
      searchOpen: s.searchOpen,
      shortcutsOpen: s.shortcutsOpen,
      btwOpen: s.btwOpen,
      btwReturn: !!s.btwReturnSession,
      crossOpen: !!s.crossOpen,
    })),
  );
  const ui = useUiPrefs(
    useShallow((u) => ({
      sidebarCollapsedMode: u.sidebarCollapsedMode,
      sidebarPeek: u.sidebarPeek,
      composerGap: u.composerGap,
      chatWidth: u.chatWidth,
    })),
  );
  const projPageOpen = useProject((p) => !!p.page);
  const projDraftOpen = useProject((p) => !!p.draft);
  const [panelLoaded, setPanelLoaded] = useState(s.panelOpen);
  useEffect(() => {
    if (s.panelOpen && !panelLoaded) setPanelLoaded(true);
  }, [s.panelOpen, panelLoaded]);
  const [side, setSide] = useState(() => Number(localStorage.getItem("c2-refresh-side")) || 268);
  const [hidden, setHidden] = useState(false);
  const [peeking, setPeeking] = useState(false);
  const peekTimer = useRef(0);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const PEEK_KEEP_SEL = ".side.is-peek, .side-rail, .side-peek-zone, .pop";
  const openPeek = () => {
    if (!hidden || !ui.sidebarPeek) return;
    clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => setPeeking(true), 120);
  };
  const closePeek = () => {
    clearTimeout(peekTimer.current);
    // 有弹层打开时暂缓收起悬停预览侧栏；弹层关闭后立刻按当前指针位置重新判定
    if (hasOpenPopovers()) return;
    peekTimer.current = window.setTimeout(() => {
      if (!hasOpenPopovers()) setPeeking(false);
    }, 180);
  };
  useEffect(() => {
    if (!hidden || !ui.sidebarPeek) setPeeking(false);
  }, [hidden, ui.sidebarPeek]);
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  // 悬停预览展开时：持续记录指针位置，并在弹层关闭（如侧栏外单击 / Esc）后立即复判是否应收起，不必等下一次 pointermove
  useEffect(() => {
    if (!peeking) return;
    const checkTarget = (el: Element | null) => {
      if (hasOpenPopovers()) {
        clearTimeout(peekTimer.current);
        return;
      }
      if (el?.closest(PEEK_KEEP_SEL)) {
        clearTimeout(peekTimer.current);
        return;
      }
      clearTimeout(peekTimer.current);
      peekTimer.current = window.setTimeout(() => {
        if (!hasOpenPopovers()) setPeeking(false);
      }, 180);
    };
    const onPointer = (e: PointerEvent) => {
      lastPointer.current = { x: e.clientX, y: e.clientY };
      checkTarget(e.target as Element | null);
    };
    const offPop = subscribePopovers(() => {
      if (hasOpenPopovers()) {
        clearTimeout(peekTimer.current);
        return;
      }
      const p = lastPointer.current;
      const el = p ? document.elementFromPoint(p.x, p.y) : null;
      checkTarget(el);
    });
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { passive: true, capture: true });
    return () => {
      offPop();
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, [peeking]);
  const sidePresence = usePresence(!hidden, "--side-exit", 180);
  const stageRef = useRef<HTMLDivElement>(null);
  const focusedPane = useRef<Pane>("primary");
  // 弹窗关掉时原来的焦点已经没了：给刚才在用的那一侧的输入框（弹出窗里没有就不动）
  useEffect(() => {
    const primary = ".primary-pane .composer-wrap textarea";
    setFallbackFocus(
      () =>
        (focusedPane.current === "secondary" &&
          document.querySelector<HTMLElement>(".secondary-pane .input-box textarea")) ||
        document.querySelector<HTMLElement>(primary),
    );
    return () => setFallbackFocus(() => null);
  }, []);
  const [find, setFind] = useState<PaneFind | null>(null);
  const findFocus = useRef(0);
  const closeFind = useCallback(() => setFind(null), []);
  const openFind = useCallback((pane: Pane, query?: string) => {
    const st = useC2.getState();
    const session = pane === "secondary" ? st.splitSession : st.current;
    if (!session) return false;
    const account = st.prefs.active,
      focus = ++findFocus.current;
    setFind((prev) => ({
      pane,
      account,
      session,
      request: {
        focus,
        seed:
          query !== undefined
            ? { id: focus, query }
            : prev?.pane === pane && prev.session === session && prev.account === account
              ? prev.request.seed
              : undefined,
      },
    }));
    return true;
  }, []);
  const findFullTextHit = useCallback((query: string) => openFind("primary", query), [openFind]);
  if (find && (find.account !== s.account || find.session !== (find.pane === "primary" ? s.current : s.splitSession)))
    setFind(null);
  const rememberPane = (e: React.FocusEvent | React.PointerEvent) => {
    const pane = paneOf(e.target);
    if (pane) focusedPane.current = pane;
  };
  const resize = (w: number) => {
    setSide(w);
    localStorage.setItem("c2-refresh-side", String(w));
  };

  // 支持浏览器新开窗口 URL 参数 ?session=<id> 直接打开对应对话
  useEffect(() => {
    const sid = new URLSearchParams(location.search).get("session");
    if (sid) useC2.getState().open(sid);
  }, []);

  // 全局快捷键：Cmd+F 对话查找、Cmd+K 搜索、Cmd+N 新对话、Cmd+J 右侧面板、Cmd+, 设置、Cmd+/ 快捷键表、Ctrl+O 对话/轨迹、Ctrl+Tab 切对话
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      // 终端里 Ctrl/Alt 组合键都归 shell（Ctrl+K、Ctrl+O、Ctrl+J …），只有 Cmd 开头的还是全局快捷键
      if (!ev.metaKey && inTerminal(ev.target)) return;
      const meta = ev.metaKey || ev.ctrlKey;
      const k = ev.key.toLowerCase();
      // 确认框一类在最上层：别在它背后打开看不见的界面、换对话（设置、搜索在最上层时照旧，自己的快捷键还要能关掉自己）
      if (meta && k !== "f" && takeoverOnTop()) return;
      if (!isPopout && meta && !ev.altKey) {
        const toggle = !ev.shiftKey && k === "i";
        const jump = ev.shiftKey && (ev.code === "Period" || k === "." || k === ">");
        if (toggle || jump) {
          ev.preventDefault();
          if (toggle) toggleInbox();
          else jumpToNextBlocking();
          return;
        }
      }

      // Ctrl+O 切换对话 / 轨迹视图（macOS 独立 Ctrl 键）
      if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && k === "o") {
        ev.preventDefault();
        useUiPrefs.getState().toggleViewMode();
        return;
      }
      // Ctrl+Tab / Ctrl+Shift+Tab 在最近活跃对话间切换
      if (ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key === "Tab") {
        ev.preventDefault();
        const st = useC2.getState();
        const list = st.sessions.filter((c) => !c.archived).sort((a, b) => b.updated_at - a.updated_at);
        if (!list.length) return;
        const i = list.findIndex((c) => c.id === st.current);
        const dir = ev.shiftKey ? -1 : 1;
        const next = list[(i < 0 ? 0 : i + dir + list.length) % list.length];
        if (next) st.open(next.id);
        return;
      }

      if (!meta || ev.shiftKey || ev.altKey) return;
      if (k === "f") {
        const target = ev.target;
        // 弹窗开着时焦点不一定在弹窗里，看页面上有没有，不看焦点在哪
        if (
          ev.defaultPrevented ||
          inTerminal(target) ||
          (target instanceof Element && target.closest(".p-edit-area")) ||
          document.querySelector('dialog[open], [aria-modal="true"]')
        )
          return;
        const st = useC2.getState();
        const side = paneOf(target) ?? focusedPane.current;
        if (openFind(st.splitSession && (side === "secondary" || !st.current) ? "secondary" : "primary"))
          ev.preventDefault();
      } else if (k === "k") {
        ev.preventDefault();
        const st = useC2.getState();
        if (st.searchOpen) st.closeSearch();
        else st.openSearch("all");
      } else if (k === "n") {
        ev.preventDefault();
        useC2.getState().newChat();
      } else if (k === "j") {
        ev.preventDefault();
        useC2.getState().togglePanel();
      } else if (k === ",") {
        ev.preventDefault();
        const st = useC2.getState();
        if (st.settingsTab) st.closeSettings();
        else st.openSettings("general");
      } else if (k === "/") {
        ev.preventDefault();
        const st = useC2.getState();
        st.setShortcutsOpen(!st.shortcutsOpen);
      } else if (k === ";") {
        ev.preventDefault();
        const st = useC2.getState();
        st.setBtwOpen(!st.btwOpen);
      } else if (k === "\\") {
        ev.preventDefault();
        const st = useC2.getState();
        if (st.splitSession) st.closeSplit();
        else st.openSplit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openFind]);

  // 内嵌在 C2.app 里时，外部链接通过 C2 原生 open_url 在系统浏览器打开
  useEffect(() => {
    if (!isEmbedded) return;
    const onClick = (ev: MouseEvent) => {
      const a = ev.target instanceof Element ? ev.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!a) return;
      const href = a.getAttribute("href") || "";
      if (/^https?:\/\//i.test(href)) {
        ev.preventDefault();
        const port = isCoreMode ? portFromUrl(href) : undefined;
        if (port != null) {
          const state = useC2.getState();
          const sessionId = a.closest(".split-chat") ? state.splitSession : a.closest(".chat") ? state.current : null;
          const session = state.sessions.find((s) => s.id === sessionId);
          if (session && sessionInCloud(state, session)) {
            void forwardPreview(port, href)
              .then((opened) => {
                if (!opened) return;
                const { setPanelTab, setPanel } = useC2.getState();
                setPanelTab("preview");
                setPanel(true);
              })
              .catch((error) => useC2.setState({ error: portErrorText(error) }));
            return;
          }
        }
        transport.invoke("open_url", { url: href }).catch(() => {});
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return (
    <div
      className="app"
      data-side={hidden ? (ui.sidebarCollapsedMode === "rail" ? "rail" : "hidden") : undefined}
      data-composer-gap={ui.composerGap}
      data-chat-width={ui.chatWidth}
    >
      {sidePresence.mounted && (
        <Sidebar width={side} onResize={resize} closing={sidePresence.closing} anim={sidePresence.anim} />
      )}
      {hidden && !sidePresence.mounted && ui.sidebarCollapsedMode === "rail" && (
        <SidebarRail onExpand={() => setHidden(false)} onPeekEnter={openPeek} onPeekLeave={closePeek} />
      )}
      {hidden && !sidePresence.mounted && ui.sidebarCollapsedMode === "hidden" && ui.sidebarPeek && (
        <div className="side-peek-zone" onPointerEnter={openPeek} onPointerLeave={closePeek} aria-hidden="true" />
      )}
      {hidden && ui.sidebarPeek && peeking && (
        <Sidebar
          width={side}
          onResize={resize}
          peek
          onPeekEnter={() => clearTimeout(peekTimer.current)}
          onPeekLeave={closePeek}
        />
      )}
      <main className="main">
        <Header sideHidden={hidden} onToggleSide={() => setHidden(!hidden)} />
        <ConnBar />
        <UpdateBar />
        <AppUpdateBar />
        {s.btwReturn && (
          <Suspense fallback={null}>
            <BtwReturnBar />
          </Suspense>
        )}
        {s.error && (
          <div className="connbar err" onClick={() => useC2.setState({ error: "" })}>
            {s.error}（点击关闭）
          </div>
        )}
        <div
          className={"split-stage" + (s.splitSession ? " is-split" : "")}
          ref={stageRef}
          onFocusCapture={rememberPane}
          onPointerDownCapture={rememberPane}
        >
          <div className="primary-pane" style={s.splitSession ? { flex: s.splitRatio } : undefined}>
            {s.current ? (
              <>
                <Chat findRequest={find?.pane === "primary" ? find.request : undefined} closeFind={closeFind} />
                <div className="dock">
                  <Consents />
                  <Composer />
                </div>
              </>
            ) : (
              <HomeView />
            )}
          </div>
          {s.splitSession && (
            <>
              <div
                className="split-grip"
                title="拖动调整左右分屏宽度"
                onMouseDown={(e) => {
                  e.preventDefault();
                  const stage = stageRef.current;
                  if (!stage) return;
                  const rect = stage.getBoundingClientRect();
                  const move = (ev: MouseEvent) => {
                    if (rect.width <= 0) return;
                    useC2.getState().setSplitRatio((ev.clientX - rect.left) / rect.width);
                  };
                  const up = () => {
                    removeEventListener("mousemove", move);
                    removeEventListener("mouseup", up);
                  };
                  addEventListener("mousemove", move);
                  addEventListener("mouseup", up);
                }}
              />
              <div className="secondary-pane" style={{ flex: 1 - s.splitRatio }}>
                <Suspense fallback={null}>
                  <SplitPane
                    findRequest={find?.pane === "secondary" ? find.request : undefined}
                    closeFind={closeFind}
                  />
                </Suspense>
              </div>
            </>
          )}
        </div>
      </main>
      {panelLoaded && (
        <Suspense fallback={null}>
          <RightPanel />
        </Suspense>
      )}
      {s.settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal />
        </Suspense>
      )}
      {s.searchOpen && (
        <Suspense fallback={null}>
          <SearchPalette onFullTextHit={findFullTextHit} />
        </Suspense>
      )}
      {s.shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsModal />
        </Suspense>
      )}
      {s.btwOpen && (
        <Suspense fallback={null}>
          <BtwModal />
        </Suspense>
      )}
      {s.crossOpen && (
        <Suspense fallback={null}>
          <CrossSessionModal />
        </Suspense>
      )}
      {projPageOpen && (
        <Suspense fallback={null}>
          <ProjectPage />
        </Suspense>
      )}
      {projDraftOpen && (
        <Suspense fallback={null}>
          <DecisionDialog />
        </Suspense>
      )}
      <AgentLoginDialog />
      <DialogHost />
      {ownsCore && <CoreDialogs />}
    </div>
  );
}
