import { Component, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { applyTheme, loadTheme } from "./theme";
import { announce } from "./native";
import { isPopout, popoutTab } from "./popout-link";
import { noticeLastCrash, reportError, watchErrors } from "./error-report";
import "katex/dist/katex.min.css";
import "./tokens.css";
import "./styles/palette-urd.css";
import "./styles.css";
import "./styles/sidebar.css";

class BootErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[boot]", error, info.componentStack);
    reportError("render", `${error.stack || error.message}\n${info.componentStack || ""}`);
  }
  render() {
    if (!this.state.error) return this.props.children;
    const detail = `${this.state.error.stack || this.state.error.message}\n\nUA: ${navigator.userAgent}`;
    return (
      <div
        style={{
          padding: "48px 32px",
          fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif",
          color: "#1c1917",
          lineHeight: 1.6,
          maxWidth: 720,
          margin: "0 auto",
        }}
      >
        <h2 style={{ margin: "0 0 12px", fontSize: 18 }}>Urd 界面渲染出错</h2>
        <pre
          style={{
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            background: "#f5f5f4",
            padding: 12,
            borderRadius: 8,
            fontSize: 12,
            overflow: "auto",
          }}
        >
          {detail}
        </pre>
        <button
          type="button"
          onClick={() => location.reload()}
          style={{
            marginTop: 12,
            padding: "6px 14px",
            borderRadius: 6,
            border: "1px solid #d6d3d1",
            background: "#fff",
            cursor: "pointer",
          }}
        >
          重新加载
        </button>
      </div>
    );
  }
}

// 在 Claude.app（shell/）的原生窗口里：顶部 28pt 是标题栏（红绿灯 + 拖动条），内容往下让
if (navigator.userAgent.includes("C2Refresh")) document.documentElement.classList.add("shell");

watchErrors();
applyTheme(loadTheme(), false, false);
const root = createRoot(document.getElementById("root")!);

const artifactId = window.parent === window && new URLSearchParams(location.search).get("artifact");
if (window.parent === window && new URLSearchParams(location.search).get("quick-entry") === "1") {
  void import("./components/QuickEntry").then(({ QuickEntry }) => {
    root.render(
      <BootErrorBoundary>
        <QuickEntry />
      </BootErrorBoundary>,
    );
  });
} else if (artifactId) {
  void import("./components/StandaloneArtifact").then(({ StandaloneArtifact }) => {
    root.render(
      <BootErrorBoundary>
        <StandaloneArtifact id={artifactId} />
      </BootErrorBoundary>,
    );
  });
} else if (isPopout) {
  // 弹出窗口（原生子窗口）：只渲染一个面板，store 是主窗口的镜像，不直接碰 __TAURI__
  document.documentElement.classList.add("popout");
  void Promise.all([import("./popout"), import("./components/Panel"), import("./components/ui")]).then(
    ([pop, panel, ui]) => {
      pop.startChildMirror();
      const tab = (pop.POPPABLE.has(popoutTab as never) ? popoutTab : "files") as Parameters<
        typeof panel.PopoutPanel
      >[0]["tab"];
      root.render(
        <BootErrorBoundary>
          <panel.PopoutPanel tab={tab} />
          <ui.DialogHost />
        </BootErrorBoundary>,
      );
    },
  );
} else {
  void startMain();
}

async function startMain() {
  // store 模块加载时就会启动传输和定时器，不能从独立成品入口静态导入。
  const [
    { default: App },
    { watchAppUpdate },
    { isShell },
    { startAuto },
    { initCore, ownsCore },
    { billingOnline },
    { cloudOn, useC2 },
    { bootMark, warmHistoryDb },
  ] = await Promise.all([
    import("./App"),
    import("./app-update"),
    import("./bridge"),
    import("./core/auto"),
    import("./core/conn"),
    import("./cloud/billing"),
    import("./store"),
    import("./history-cache"),
  ]);
  // 订阅和工单只由主窗口查询；连上且认出 Cloud 账号后问一次，离线或换账号后可再问。
  let billed = false;
  const refreshBilling = (s: ReturnType<typeof useC2.getState>) => {
    const on = s.conn === "ready" && s.status === "online" && cloudOn(s);
    if (on === billed) return;
    billed = on;
    if (on) billingOnline();
  };
  useC2.subscribe(refreshBilling);
  refreshBilling(useC2.getState());
  root.render(
    <BootErrorBoundary>
      <App />
    </BootErrorBoundary>,
  );
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      bootMark("新界面首帧");
      warmHistoryDb();
    }),
  );
  void announce();
  void noticeLastCrash();
  void import("./winchrome").then((m) => m.initWinChrome());
  void import("./popout").then((m) => m.restorePopouts());
  void import("./terminal").then((m) => m.initTerminals());
  void import("./preview-bus").then((m) => m.startPreviewBus());
  void import("./selfcheck").then((m) => m.startSelfCheckWatcher());
  void import("./mcpb").then((m) => m.cleanStaging());
  // 内置核心：同意隐私条款之后才联网，查更新也等到那时
  if (ownsCore) {
    startAuto();
    void initCore(watchAppUpdate);
  } else if (isShell) watchAppUpdate();
}
