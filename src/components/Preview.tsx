// 右侧面板「预览」：本机开发服务器的多标签预览。数据见 ../preview.ts（标签）和 ../devserver.ts（开发服务器）。
// - 同一项目的所有标签的 iframe 都挂着，只是隐藏，切标签不重新加载；侧栏切到别的标签时整个预览也只是隐藏（RightPanel 里处理）。
// - 只开本机和局域网地址；输入外部网址时交给系统浏览器。
// - 弹出的预览窗口里不启动、不停止开发服务器（PTY 的输出只推给主窗口）。
import { useEffect, useMemo, useRef, useState } from "react";
import { hostNative, isCoreMode, transport } from "../bridge";
import { extractLocalUrls, isSafeLocalUrl } from "../devflow";
import type { ActivityRecord } from "../activity";
import {
  cloudPreviewFolder,
  findCloudPorts,
  forgetPort,
  forwardPreview,
  portAddress,
  portErrorText,
  portFromUrl,
  type ForwardedPort,
} from "../cloud/ports";
import { useConn } from "../core/conn";
import { baseName } from "../paths";
import { convCloud, folderOf, useC2 } from "../store";
import {
  activeTab,
  classifyUrl,
  closePreview,
  navigatePreview,
  openPreview,
  previewSnapshot,
  reloadPreview,
  selectPreview,
  tabLabel,
  usePreview,
  type PvTab,
} from "../preview";
import {
  forgetServer,
  initDevServers,
  loadLaunch,
  startServer,
  stopServer,
  useDevServers,
  type DevServer,
  type LaunchCfg,
  type LaunchInfo,
} from "../devserver";
import { selectTerminal } from "../terminal";
import * as native from "../native";
import {
  addPickedCard,
  getPreviewFrame,
  onPreviewFrameLoad,
  pickAt,
  pickScopeKey,
  registerPreviewFrame,
  resetPreviewBridge,
  sendPickClear,
  sendPickHover,
  setPickHoverListener,
  type HoverInfo,
} from "../pick";
import {
  formatFailurePrompt,
  latestReportForSession,
  loadChecks,
  runSelfCheck,
  setSelfCheckEnabled,
  useSelfCheck,
  type CheckDef,
} from "../selfcheck";
import { CheckIcon, CloseIcon, ExternalIcon, PlusIcon, RefreshIcon } from "./icons";
import { ask } from "./ui";
import { composing, hasLayers, ownsEscape } from "../modal-layer";

type Notice =
  | { k: "busy"; cfg: LaunchCfg; text: string; port: number }
  | { k: "info"; text: string }
  | { k: "ext"; text: string; url: string }
  | { k: "err"; text: string };

const DOT: Record<DevServer["state"], string> = {
  running: "live",
  starting: "starting",
  failed: "failed",
  stopped: "exited",
};

function openExternal(url: string) {
  if (hostNative) transport.invoke("open_url", { url }).catch(() => {});
  else window.open(url, "_blank", "noopener,noreferrer");
}

// 预览里的本机页面跳外链（点链接、表单、window.open、JS 改 location、302）都交给系统浏览器。
// computer use 常用 JS 点按钮，所以不再区分是不是用户点的。只防刷屏：同一地址 5 秒内只开一次，
// 10 秒内最多自动开 3 个，超出的只给提示和按钮。
const EXT_SAME_MS = 5_000,
  EXT_WINDOW_MS = 10_000,
  EXT_MAX = 3;
const extRecent: { url: string; at: number }[] = [];
function autoOpenExternal(url: string): "opened" | "dup" | "limited" {
  const now = Date.now();
  while (extRecent.length && now - extRecent[0].at > EXT_WINDOW_MS) extRecent.shift();
  if (extRecent.some((x) => x.url === url && now - x.at < EXT_SAME_MS)) return "dup";
  if (extRecent.length >= EXT_MAX) return "limited";
  extRecent.push({ url, at: now });
  openExternal(url);
  return "opened";
}

function Frame({ t, on }: { t: PvTab; on: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    registerPreviewFrame(t.id, ref.current, t.src);
    return () => registerPreviewFrame(t.id, null);
  }, [t.id, t.rev, t.src]);
  return (
    <iframe
      ref={ref}
      key={`${t.id}#${t.rev}`}
      className="p-preview-frame"
      src={t.src}
      title={`预览：${tabLabel(t)}`}
      hidden={!on}
      data-preview-tab={t.id}
      onLoad={() => onPreviewFrameLoad(t.id, t.src)}
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups"
    />
  );
}

export function PreviewTab({
  root,
  outputs,
  shown = true,
  popout = false,
}: {
  root: string;
  outputs: ActivityRecord[];
  shown?: boolean;
  popout?: boolean;
}) {
  const folder = root || "";
  const proj = baseName(folder || "");
  const pv = usePreview();
  const account = useC2((s) => s.prefs.active);
  const cloudFolder = cloudPreviewFolder(account);
  const tabs = useMemo(
    () => pv.tabs.filter((t) => t.folder === folder || t.folder === cloudFolder),
    [pv.tabs, folder, cloudFolder],
  );
  const cur = tabs.find((t) => t.id === pv.active[folder]) ?? activeTab(cloudFolder) ?? activeTab(folder);
  const online = useC2((s) => s.status === "online");
  const official = useConn((s) => s.official);
  const canForward = isCoreMode && !popout;
  const [portForm, setPortForm] = useState(false);
  const [portInput, setPortInput] = useState("");
  const [ports, setPorts] = useState<ForwardedPort[]>([]);
  const [portRevision, setPortRevision] = useState(0);
  const [forwarding, setForwarding] = useState(false);
  const inCloud = useC2(convCloud) && canForward;
  const running = useC2((s) => !!s.sessions.find((c) => c.id === s.current)?.running);
  // 云端在跑的网页服务。found 是 null：还没查出结果
  const [web, setWeb] = useState<{ account: string; found: number[] } | null>(null);
  const webPorts = inCloud && web?.account === account ? web.found : null;
  const webRef = useRef(webPorts);
  webRef.current = webPorts;
  const [webScan, setWebScan] = useState(0);
  const unavailable = official
    ? "官方 C2 Cloud 正在连接，Urd 尚未连接服务器。"
    : "尚未连接服务器，连接后可转发云端端口。";

  const allServers = useDevServers();
  const servers = allServers.filter((s) => s.folder === folder);
  const sc = useSelfCheck();
  const current = useC2((s) => s.current);
  const scOn = !!folder && !!sc.enabled[folder];
  const scBusy = !!folder && !!sc.running[folder];
  const active = sc.active[folder];
  const scMine = active?.account === account && active.session === current;
  const scReport = folder && latestReportForSession(sc, account, current, folder);
  const [checks, setChecks] = useState<CheckDef[]>([]);
  const [scOpen, setScOpen] = useState(false);
  const [launch, setLaunch] = useState<LaunchInfo>({ configs: [], error: "" });
  const [input, setInput] = useState(cur?.url || "");
  const [adding, setAdding] = useState(false);
  // 提示按发起时的文件夹记：A 的提示只在 A 显示，切走再切回来还在
  const [notices, setNotices] = useState<Record<string, Notice>>({});
  const notice = notices[folder] ?? null;
  const setNotice = (n: Notice | null, at = folder) =>
    setNotices((all) => {
      const next = { ...all };
      if (n) next[at] = n;
      else delete next[at];
      return next;
    });
  const [busyStart, setBusyStart] = useState("");
  const [picking, setPicking] = useState(false);
  const [pickBusy, setPickBusy] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<HoverInfo | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const hoverRaf = useRef(0);

  useEffect(() => {
    if (!popout) void initDevServers();
  }, [popout]);

  useEffect(() => {
    if (!shown || !canForward) return;
    let visible = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const result = await transport.invoke<ForwardedPort[]>("port_list");
        if (visible) setPorts(result ?? []);
      } catch {
        // 下一次可见时或定期刷新时再取列表。
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 2000);
    return () => {
      visible = false;
      clearInterval(timer);
    };
  }, [canForward, shown, portRevision, account, online]);

  // 打开预览、对话里每跑完一步、一轮结束时查一次；后台启动的服务要过几秒才开始监听，所以隔 5 秒再查一次。不定时轮询
  useEffect(() => {
    if (!shown || !inCloud || !online) return;
    const scan = async () => {
      const found = await findCloudPorts(webRef.current ?? []);
      if (found && useC2.getState().prefs.active === account) setWeb({ account, found });
    };
    const timers = [200, 5000].map((ms) => setTimeout(() => void scan(), ms));
    return () => timers.forEach(clearTimeout);
  }, [shown, inCloud, online, account, outputs, running, webScan]);
  useEffect(() => {
    if (portForm && webPorts?.length) setPortInput((v) => v || String(webPorts[0]));
  }, [portForm, web]);

  const openPort = async (port: number, target?: string) => {
    setNotice(null);
    setForwarding(true);
    try {
      if (await forwardPreview(port, target)) {
        setAdding(false);
        setPortForm(false);
        setPortRevision((n) => n + 1);
      }
    } catch (error) {
      setNotice({ k: "err", text: portErrorText(error) });
    } finally {
      setForwarding(false);
    }
  };

  const stopPort = async ({ local, remote }: ForwardedPort) => {
    try {
      await transport.invoke("port_stop", { local });
      forgetPort(account, remote);
      for (const tab of previewSnapshot().tabs) {
        if (tab.folder === cloudFolder && tab.cloudPort === remote) closePreview(tab.id);
      }
      setPorts((old) => old.filter((row) => row.local !== local));
      setPortRevision((n) => n + 1);
    } catch (error) {
      setNotice({ k: "err", text: portErrorText(error) });
    }
  };

  // 监听原生导航拦截事件：页面内点外链 / 表单 / 302 跳外部网址时已在 WebKit 层取消，这里提示并按需用系统浏览器打开
  useEffect(() => {
    if (!shown) return;
    return native.on("preview.blockedNav", (ev) => {
      if (!ev.url) return;
      // 发起跳转的是预览里的本机页面（旧版补丁没有 frame 字段，只认用户点的）
      const fromPreview = typeof ev.frame === "string" ? !!ev.frame && isSafeLocalUrl(`${ev.frame}/`) : ev.user;
      const r = fromPreview ? autoOpenExternal(ev.url) : "limited";
      if (r === "dup") return;
      if (r === "opened") {
        setNotice({ k: "info", text: `${ev.url} 不是本机地址，已交给系统浏览器打开。` });
        return;
      }
      setNotice({
        k: "ext",
        url: ev.url,
        text: fromPreview ? `页面连续跳外部地址，${ev.url} 没有自动打开。` : `已拦截跳转到外部地址 ${ev.url}。`,
      });
    });
  }, [shown, folder]);

  // 退出点选或切标签时清掉页面里的高亮框
  useEffect(() => {
    if (!picking || !cur || adding || !shown) {
      setHoverInfo(null);
      if (cur) sendPickClear(cur.id);
      return;
    }
    setPickHoverListener(cur.id, setHoverInfo);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || composing(e) || ownsEscape(e) || hasLayers()) return;
      e.preventDefault();
      setPicking(false);
    };
    addEventListener("keydown", onKey);
    return () => {
      setPickHoverListener(cur.id, null);
      sendPickClear(cur.id);
      removeEventListener("keydown", onKey);
      if (hoverRaf.current) {
        cancelAnimationFrame(hoverRaf.current);
        hoverRaf.current = 0;
      }
    };
  }, [picking, cur?.id, adding, shown]);

  // 每次切到预览都重读一次启动配置和自检命令：用户可能刚写了 .claude/launch.json
  useEffect(() => {
    if (!shown) return;
    let gone = false;
    void loadLaunch(folder)
      .then((l) => {
        if (!gone) setLaunch(l);
      })
      .catch(() => {});
    void loadChecks(folder)
      .then((c) => {
        if (!gone) setChecks(c);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [folder, shown]);

  useEffect(() => {
    if (!adding) setInput(cur?.url || "");
  }, [cur?.id, cur?.url, adding]);
  useEffect(() => {
    setAdding(false);
    setPicking(false);
  }, [folder]);

  const detected = useMemo(() => {
    const out: { url: string; port?: number }[] = [];
    const seen = new Set(tabs.map((t) => t.cloudPort ?? new URL(t.url).origin));
    for (const a of outputs) {
      for (const u of extractLocalUrls(`${a.stdout || ""}\n${a.stderr || ""}`)) {
        const port = "cloud" in a && a.cloud === true ? portFromUrl(u) : undefined;
        if (!URL.canParse(u)) continue;
        const key = port ?? new URL(u).origin;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ url: u, port });
        }
      }
    }
    return out.slice(0, 4);
  }, [outputs, tabs]);

  // 查到在跑的端口和命令输出里的地址是同一个：只出一个按钮，地址用输出里的（带路径）
  const live = (webPorts ?? [])
    .filter((p) => !tabs.some((t) => t.cloudPort === p))
    .map((port) => ({ port, url: detected.find((d) => d.port === port)?.url ?? `http://localhost:${port}` }));
  const mentioned = detected.filter((d) => d.port == null || !webPorts?.includes(d.port));
  const chips = (list: { url: string; port?: number }[]) =>
    list.map(({ url, port }) => (
      <button
        key={port ?? url}
        type="button"
        className="p-btn"
        disabled={port != null && (!online || forwarding)}
        onClick={() => (port == null ? openPreview(folder, url) : void openPort(port, url))}
      >
        {url.replace(/^https?:\/\//, "")}
      </button>
    ));

  const go = (raw: string) => {
    const c = classifyUrl(raw);
    if ("bad" in c) {
      setNotice({ k: "err", text: "这不是能打开的网址。预览只开 http / https 的本机或局域网地址。" });
      return;
    }
    if ("external" in c) {
      openExternal(c.external);
      setNotice({ k: "info", text: `${c.external} 不是本机地址，已经交给系统浏览器打开。预览只开本机和局域网地址。` });
      setAdding(false);
      setInput(cur?.url || "");
      return;
    }
    setNotice(null);
    if (adding || !cur) openPreview(folder, c.local, { reuse: false });
    else navigatePreview(cur.id, c.local);
    setAdding(false);
  };

  const start = async (cfg: LaunchCfg, force = false, target = folder) => {
    setBusyStart(cfg.command);
    setNotice(null, target);
    try {
      const r = await startServer(target, cfg, force);
      if ("busy" in r) setNotice({ k: "busy", cfg, text: r.message, port: r.busy.port }, target);
      else if ("error" in r) setNotice({ k: "err", text: `没有启动：${r.error}` }, target);
    } finally {
      setBusyStart("");
    }
  };

  const showLog = (s: DevServer) => {
    selectTerminal(s.folder, s.term);
    useC2.getState().setPanelTab("terminal");
  };

  const stop = async (s: DevServer) => {
    if (
      !(await ask({
        title: `停止「${s.name}」？`,
        body: "会往它的终端里发 Ctrl+C。终端标签留着，日志还能看。",
        ok: "停止",
        danger: true,
      }))
    )
      return;
    stopServer(s.id);
  };

  const newTab = () => {
    setAdding(true);
    setInput("");
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const runningCmds = new Set(
    servers.filter((s) => s.state === "starting" || s.state === "running").map((s) => s.command),
  );
  const idle = launch.configs.filter((c) => !runningCmds.has(c.command));

  return (
    <div className="p-preview" hidden={!shown}>
      {(tabs.length > 0 || adding) && (
        <div className="term-bar">
          <div className="term-tabs" role="tablist" aria-label="预览">
            {tabs.map((t) => {
              const on = !adding && t.id === cur?.id;
              const label = tabLabel(t);
              const hostPart = (() => {
                try {
                  return new URL(t.url).host;
                } catch {
                  return "";
                }
              })();
              const subMeta =
                t.cloudPort == null ? [t.title.trim() ? hostPart : "", proj].filter(Boolean).join(" · ") : "";
              return (
                <div key={t.id} className="term-chip" data-on={on || undefined}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={on}
                    className="term-chip-main"
                    title={proj && t.cloudPort == null ? `${proj} · ${t.url}` : t.url}
                    onClick={() => {
                      setAdding(false);
                      selectPreview(folder, t.id);
                      if (t.cloudPort != null) selectPreview(t.folder, t.id);
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) closePreview(t.id);
                    }}
                  >
                    <span className="term-chip-label">{label}</span>
                    {subMeta && <span className="pv-chip-proj">{subMeta}</span>}
                  </button>
                  <button
                    type="button"
                    className="term-chip-x"
                    aria-label={`关闭 ${label}`}
                    title="关闭"
                    onClick={() => closePreview(t.id)}
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>
              );
            })}
            {adding && (
              <div className="term-chip" data-on>
                <span className="term-chip-main">
                  <span className="term-chip-label">新标签</span>
                </span>
                <button
                  type="button"
                  className="term-chip-x"
                  aria-label="取消新标签"
                  title="取消"
                  onClick={() => setAdding(false)}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            className="ghost icon term-add"
            title="新预览标签"
            aria-label="新预览标签"
            onClick={newTab}
          >
            <PlusIcon size={14} />
          </button>
        </div>
      )}

      <div className="p-preview-bar">
        <input
          ref={inputRef}
          type="text"
          className="p-preview-url"
          value={input}
          placeholder={adding || !cur ? "输入本机地址，比如 localhost:5173" : ""}
          aria-label="预览地址"
          spellCheck={false}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              go(input);
            }
            if (e.key === "Escape" && adding) {
              e.preventDefault();
              setAdding(false);
            }
          }}
        />
        {canForward && (
          <button
            type="button"
            className="p-btn"
            disabled={!online}
            title={online ? undefined : unavailable}
            aria-expanded={portForm && online}
            onClick={() => {
              setPortForm((open) => !open);
              setWebScan((n) => n + 1);
            }}
          >
            云端端口
          </button>
        )}
        <button
          type="button"
          className={"p-btn" + (picking ? " primary" : "")}
          disabled={!cur || adding || popout || pickBusy}
          onClick={() => setPicking((v) => !v)}
          title="点选页面元素加到输入框（带源码行号与截图，Esc 退出）"
          aria-pressed={picking}
        >
          {picking ? "点选中…" : "点选"}
        </button>
        <button
          type="button"
          className="p-btn"
          disabled={!cur || adding}
          onClick={() => {
            if (cur) {
              resetPreviewBridge(cur.id);
              reloadPreview(cur.id);
            }
          }}
          title="刷新"
          aria-label="刷新"
        >
          <RefreshIcon size={13} />
        </button>
        <button
          type="button"
          className="p-btn"
          disabled={!cur || adding}
          onClick={() => cur && openExternal(cur.url)}
          title="在系统浏览器打开"
          aria-label="在系统浏览器打开"
        >
          <ExternalIcon size={13} />
        </button>
      </div>

      {canForward && !online && <div className="p-muted">{unavailable}</div>}
      {live.length > 0 && (
        <div className="p-preview-chips">
          <span className="p-muted">云端在跑的网页：</span>
          {chips(live)}
        </div>
      )}
      {canForward && portForm && online && (
        <form
          className="pv-port-form"
          onSubmit={(e) => {
            e.preventDefault();
            void openPort(Number(portInput.trim()));
          }}
        >
          <input
            className="p-preview-url"
            aria-label="云端端口号"
            placeholder="例如 3000"
            inputMode="numeric"
            value={portInput}
            onChange={(e) => setPortInput(e.target.value)}
            autoFocus
          />
          <button
            type="submit"
            className="p-btn"
            disabled={
              forwarding || !/^\d{1,5}$/.test(portInput.trim()) || Number(portInput) > 65535 || Number(portInput) < 1
            }
          >
            转发并预览
          </button>
        </form>
      )}
      {canForward && ports.length > 0 && (
        <section className="pv-ports" aria-label="已转发的云端端口">
          <ul className="pv-port-list">
            {ports.map((row) => (
              <li className="pv-port-row" key={row.local}>
                <div className="pv-port-info">
                  <b>云端 {row.remote}</b>
                  <code>{portAddress(row.local)}</code>
                  <span className="p-muted">{row.connections} 个连接</span>
                </div>
                {row.error && <div className="pv-port-error">{portErrorText(row.error)}</div>}
                <div className="pv-port-actions">
                  <button type="button" className="p-btn" onClick={() => openExternal(portAddress(row.local))}>
                    在浏览器打开
                  </button>
                  <button type="button" className="p-btn danger" onClick={() => void stopPort(row)}>
                    停止
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="p-muted">停止会关闭预览标签。系统浏览器里已经打开的连接会保留到浏览器关闭连接。</div>
        </section>
      )}

      {(servers.length > 0 || idle.length > 0 || launch.error || (!popout && folder && checks.length > 0)) && (
        <div className="pv-srvs" aria-label="开发服务器与自检">
          {servers.map((s) => (
            <span key={s.id} className="pv-srv" data-status={DOT[s.state]} title={s.command}>
              <i className="term-dot" aria-hidden="true" />
              <span className="pv-srv-name">{s.name}</span>
              <span className="p-muted">
                {s.state === "running"
                  ? s.port
                    ? `:${s.port}`
                    : "在跑"
                  : s.state === "starting"
                    ? "启动中…"
                    : s.state === "failed"
                      ? "没起来"
                      : "已停"}
              </span>
              {!popout && (
                <button type="button" className="pv-srv-act" onClick={() => showLog(s)}>
                  日志
                </button>
              )}
              {!popout && (s.state === "running" || s.state === "starting") && (
                <button type="button" className="pv-srv-act" onClick={() => void stop(s)}>
                  停止
                </button>
              )}
              {!popout && (s.state === "stopped" || s.state === "failed") && (
                <button
                  type="button"
                  className="pv-srv-act"
                  aria-label={`从列表去掉 ${s.name}`}
                  title="从列表去掉"
                  onClick={() => forgetServer(s.id)}
                >
                  <CloseIcon size={13} />
                </button>
              )}
            </span>
          ))}
          {!popout &&
            idle.map((c) => (
              <button
                key={c.command}
                type="button"
                className="p-btn"
                disabled={busyStart === c.command}
                title={c.command}
                onClick={() => void start(c)}
              >
                {busyStart === c.command ? "查端口…" : `启动 ${c.name}`}
              </button>
            ))}
          {!popout && folder && checks.length > 0 && (
            <span className="pv-sc-bar" title={`检查项：${checks.map((c) => `${c.name}(${c.command})`).join("、")}`}>
              <label className="pv-sc-toggle">
                <input type="checkbox" checked={scOn} onChange={(e) => setSelfCheckEnabled(folder, e.target.checked)} />
                <span>改后自检</span>
              </label>
              <button
                type="button"
                className="pv-srv-act"
                disabled={scBusy}
                onClick={() => void runSelfCheck(folder, { defs: checks })}
              >
                {scBusy ? (scMine ? "自检中…" : "其他对话自检中…") : "立即跑"}
              </button>
            </span>
          )}
          {popout && idle.length > 0 && !servers.length && (
            <span className="p-muted">开发服务器在主窗口的预览里启动</span>
          )}
          {launch.error && <span className="p-muted">{launch.error}</span>}
        </div>
      )}

      {!popout && scReport && (
        <div className={"pv-sc-report" + (scReport.ok ? " is-ok" : " is-fail")}>
          <div className="pv-sc-head">
            <span>
              {scReport.ok ? (
                <>
                  <CheckIcon size={12} /> 自检通过
                </>
              ) : (
                <>
                  <CloseIcon size={12} /> 自检失败（{scReport.steps.filter((x) => !x.ok).length}/{scReport.steps.length}
                  ）
                </>
              )}
            </span>
            <span className="p-muted">{scReport.engineNote}</span>
            <span className="grow" />
            <button type="button" className="pv-srv-act" onClick={() => setScOpen((v) => !v)}>
              {scOpen ? "收起" : "详情"}
            </button>
            {!scReport.ok && (
              <button
                type="button"
                className="p-btn"
                onClick={() => useC2.getState().insertDraft(formatFailurePrompt(scReport))}
              >
                填到输入框修
              </button>
            )}
          </div>
          {scOpen && (
            <div className="pv-sc-steps">
              {scReport.steps.map((st, idx) => (
                <div key={idx} className="pv-sc-step">
                  <div>
                    {st.ok ? <CheckIcon size={12} /> : <CloseIcon size={12} />} <b>{st.name}</b>{" "}
                    <span className="p-muted">
                      <code>{st.command}</code> · 退出码 {st.code} · {st.ms} ms
                    </span>
                  </div>
                  {st.output && <pre className="pv-sc-out">{st.output.slice(-2000)}</pre>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {servers
        .filter((s) => s.error)
        .map((s) => (
          <div key={s.id} className="p-err">
            {s.name}：{s.error}
          </div>
        ))}

      {notice && (
        <div className={notice.k === "err" ? "p-err" : "pv-note"} role="status">
          <span>{notice.text}</span>
          {notice.k === "busy" && (
            <span className="pv-note-acts">
              <button
                type="button"
                className="p-btn"
                onClick={() => {
                  openPreview(folder, `http://localhost:${notice.port}/`);
                  setNotice(null);
                }}
              >
                在预览里打开它
              </button>
              <button
                type="button"
                className="p-btn"
                onClick={() => void start(notice.cfg, true, folder)}
                title="服务器自己可能会换一个端口"
              >
                仍然启动
              </button>
            </span>
          )}
          {notice.k === "ext" && (
            <span className="pv-note-acts">
              <button
                type="button"
                className="p-btn"
                onClick={() => {
                  openExternal(notice.url);
                  setNotice(null);
                }}
              >
                在浏览器打开
              </button>
            </span>
          )}
          <button type="button" className="pv-srv-act" aria-label="关掉提示" onClick={() => setNotice(null)}>
            <CloseIcon size={13} />
          </button>
        </div>
      )}

      {mentioned.length > 0 && (
        <div className="p-preview-chips">
          <span className="p-muted">命令输出里的地址：</span>
          {chips(mentioned)}
        </div>
      )}

      <div className="pv-frames">
        {tabs.map((t) => (
          <Frame key={t.id} t={t} on={!adding && t.id === cur?.id} />
        ))}
        {picking && cur && !adding && !popout && (
          <div
            className="pv-pick-mask"
            role="button"
            tabIndex={0}
            aria-label="点选页面元素"
            onPointerMove={(e) => {
              const f = getPreviewFrame(cur.id);
              if (!f) return;
              const r = f.getBoundingClientRect();
              const x = e.clientX - r.left,
                y = e.clientY - r.top;
              if (hoverRaf.current) cancelAnimationFrame(hoverRaf.current);
              hoverRaf.current = requestAnimationFrame(() => {
                hoverRaf.current = 0;
                sendPickHover(cur.id, x, y);
              });
            }}
            onPointerLeave={() => {
              sendPickClear(cur.id);
              setHoverInfo(null);
            }}
            onClick={async (e) => {
              const f = getPreviewFrame(cur.id);
              if (!f || pickBusy) return;
              const r = f.getBoundingClientRect();
              const x = e.clientX - r.left,
                y = e.clientY - r.top;
              const st0 = useC2.getState();
              const scope = pickScopeKey(st0.prefs.active, folder, st0.current);
              setPickBusy(true);
              setPicking(false);
              // 等遮罩卸载后再点选与截图，避免遮挡检查或截图拍进遮罩
              await new Promise((res) => requestAnimationFrame(() => res(null)));
              try {
                const picked = await pickAt(cur.id, x, y, scope);
                if (picked) {
                  addPickedCard(picked, scope);
                  const stNow = useC2.getState();
                  const curScope = pickScopeKey(stNow.prefs.active, folderOf(stNow), stNow.current);
                  setNotice({
                    k: "info",
                    text:
                      curScope !== scope
                        ? `已选元素 ${picked.src || picked.url}，已保存到原对话草稿（未放入当前切换后的对话）。`
                        : picked.src
                          ? `已选元素 ${picked.src}${picked.shared ? "（使用处，组件定义在别处）" : ""}，已加入输入框。`
                          : "已截取点击位置与页面地址并加入输入框（该页面未接入 Vite 点选插件，无源码行号）。",
                  });
                }
              } finally {
                setPickBusy(false);
              }
            }}
          >
            <div className="pv-pick-tip">
              {hoverInfo ? (
                <>
                  <strong>{hoverInfo.src || `<${hoverInfo.tag}>`}</strong>
                  {hoverInfo.shared && <span className="pv-pick-badge">使用处</span>}
                  {hoverInfo.text && <span className="pv-pick-txt">{hoverInfo.text.slice(0, 40)}</span>}
                </>
              ) : (
                <span>点击页面元素加入输入框（Esc 退出）</span>
              )}
            </div>
          </div>
        )}
        {(!tabs.length || adding) && (
          <div className="p-empty pv-empty">
            {adding
              ? "在上面输入地址，回车打开。"
              : live.length
                ? "云端有网页在跑，点上面的地址打开。"
                : webPorts
                  ? "云端还没有网页服务在跑。让 Claude 启动一个，地址会自动出现在这里。"
                  : idle.length && !popout
                    ? "还没有预览。点上面的「启动」跑开发服务器，认出地址后会自动在这里打开；也可以直接输入地址。"
                    : "还没有预览。在上面输入本机或局域网地址，回车打开。"}
            {!launch.configs.length && !launch.error && folder && !popout && !webPorts && (
              <div className="p-muted pv-empty-sub">
                这个项目没有找到启动配置（.claude/launch.json，或 package.json 里的 dev / start 脚本）。
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
