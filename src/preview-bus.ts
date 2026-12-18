// 阶段 4.3：c2-preview MCP 的界面侧总线。
// - 定期读 C2Refresh/preview-bus.json（支持多实例数组，优先连最新活跃实例，退出时自动回退到仍在运行的旧实例）。
// - 响应 MCP 发来的查询：preview_tabs / preview_console / preview_snapshot / preview_text；
//   以及动作（自用放宽 12-01）：preview_click / preview_fill / preview_eval，经页面里的桥接脚本执行。
// - 默认标签优先取当前激活项目的预览标签；若「预览」已弹出成独立窗口，自动经 popout 通道转发到弹出窗口执行。
// - 不切换 C2 的预览标签；截图带 selector 时元素不在视口里会先让页面滚过去。
import * as native from "./native";
import { ensureScript } from "./scripts";
import { activeTab, previewSnapshot, tabLabel, type PvTab } from "./preview";
import { devServerSnapshot } from "./devserver";
import {
  actPreview,
  getPreviewConsole,
  isBridgeReady,
  pingPreviewTab,
  queryPreviewElementRect,
  queryPreviewText,
  snapshotPreviewTab,
} from "./pick";
import { baseName } from "./paths";
import { folderOf, useC2 } from "./store";
import { askPopoutPreview, popoutWinId } from "./popout";

interface BusInstance {
  port: number;
  token: string;
  pid: number;
  startedAt: number;
}

function tabSummary(t: PvTab) {
  const srvs = devServerSnapshot();
  const srv = t.server ? srvs.find((s) => s.id === t.server) : undefined;
  const cur = activeTab(t.folder);
  return {
    id: t.id,
    url: t.url,
    title: t.title || tabLabel(t),
    folder: t.folder,
    project: baseName(t.folder),
    active: cur?.id === t.id,
    bridgeReady: isBridgeReady(t.id),
    devServer: srv ? { name: srv.name, state: srv.state, port: srv.port ?? null } : null,
  };
}

function resolveTab(tabId?: string): { tab: PvTab | null; err?: string } {
  const st = previewSnapshot();
  if (tabId) {
    const hit = st.tabs.find((t) => t.id === tabId) ?? null;
    return hit ? { tab: hit } : { tab: null, err: `找不到预览标签 ${tabId}` };
  }
  // 没传 tabId：严格按当前项目取激活标签，当前项目没开预览时不静默跳去读别的项目
  const curFolder = folderOf(useC2.getState());
  if (curFolder) {
    const curTab = activeTab(curFolder);
    return curTab
      ? { tab: curTab }
      : { tab: null, err: "当前项目还没有打开预览标签，请先打开预览或在调用时指定 tabId" };
  }
  for (const folder of Object.keys(st.active)) {
    const id = st.active[folder];
    const hit = st.tabs.find((t) => t.id === id);
    if (hit) return { tab: hit };
  }
  const last = st.tabs[st.tabs.length - 1] ?? null;
  return last ? { tab: last } : { tab: null, err: "当前没有打开任何预览标签" };
}

/** 在当前窗口（主窗或弹出子窗）里直接执行单条只读查询。 */
export async function handleLocalPreviewQuery(op: string, args: Record<string, unknown> = {}): Promise<unknown> {
  if (op === "preview_tabs") {
    const tabs = previewSnapshot().tabs.map(tabSummary);
    return { count: tabs.length, tabs };
  }
  const { tab, err } = resolveTab(typeof args.tabId === "string" ? args.tabId : undefined);
  if (!tab) return { error: err || "当前没有打开任何预览标签" };
  const summary = tabSummary(tab);

  if (op === "preview_console") {
    const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 200);
    let ready = isBridgeReady(tab.id);
    if (!ready) {
      const p = await pingPreviewTab(tab.id, 400);
      ready = p.ok;
    }
    const entries = getPreviewConsole(tab.id)
      .slice(-limit)
      .map((e) => ({
        ...e,
        isoTime: new Date(e.time).toISOString(),
      }));
    return {
      tab: { ...summary, bridgeReady: ready },
      count: entries.length,
      entries,
      ...(ready
        ? {}
        : {
            note: "该页面未注入预览桥接脚本（非经 C2 包装配置启动的 Vite 项目），无法收集控制台报错与失败请求；仍可查看地址、标题，或用 preview_snapshot 截图。",
          }),
    };
  }

  if (op === "preview_text") {
    const maxChars = Math.min(Math.max(Number(args.maxChars) || 12000, 500), 40000);
    const r = await queryPreviewText(tab.id, maxChars);
    if (!r) {
      return {
        tab: { ...summary, bridgeReady: false },
        url: tab.url,
        title: tab.title,
        headings: [],
        text: "",
        truncated: false,
        note: "该页面未注入预览桥接脚本（非经 C2 包装配置启动的 Vite 项目），无法读取页面文字，可改用 preview_snapshot 查看截图。",
      };
    }
    return {
      tab: { ...summary, bridgeReady: true },
      url: r.url,
      title: r.title,
      headings: r.headings,
      text: r.text,
      truncated: r.truncated,
    };
  }

  if (op === "preview_snapshot") {
    const maxWidth = Math.min(Math.max(Number(args.maxWidth) || 1600, 64), 1600);
    const selector = typeof args.selector === "string" ? args.selector.trim() : "";
    let innerRect;
    let note: string | undefined;
    if (selector) {
      const qr = await queryPreviewElementRect(tab.id, selector, true);
      if (!qr) {
        // 没有桥接脚本时查不了元素位置：退回整页截图，说清楚没按选择器裁
        note = `该页面未注入预览桥接脚本或元素查询超时，没法按选择器 ${selector} 截取，返回的是整页截图。`;
      } else if (!qr.found || !qr.rect || qr.rect.width <= 0 || qr.rect.height <= 0) {
        return { error: `在页面里找不到可见元素：${selector}`, tab: summary };
      } else {
        innerRect = qr.rect;
      }
    }
    const snap = await snapshotPreviewTab(tab.id, { innerRect, pad: innerRect ? 8 : 0, maxWidth });
    if ("error" in snap) return { error: snap.error, tab: summary };
    return {
      tab: summary,
      width: snap.width,
      height: snap.height,
      png: snap.png,
      ...(selector && innerRect ? { selector } : {}),
      ...(note ? { note } : {}),
    };
  }

  if (op === "preview_click" || op === "preview_fill" || op === "preview_eval") {
    const noBridge =
      "该页面未注入预览桥接脚本（非经 C2 包装配置启动的 Vite 项目，或开发服务器是在桥接升级前启动的，重启一下就行），没法在页面里操作。";
    const selector = typeof args.selector === "string" ? args.selector.trim().slice(0, 1000) : "";
    if (!isBridgeReady(tab.id)) return { error: noBridge, tab: summary };
    let r: Record<string, unknown> | null;
    if (op === "preview_eval") {
      const code = typeof args.code === "string" ? args.code : "";
      if (!code.trim()) return { error: "缺少 code", tab: summary };
      const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 10_000, 200), 60_000);
      r = await actPreview(tab.id, { c2pv: "act-eval", code, maxChars: Number(args.maxChars) || undefined }, timeoutMs);
      if (!r)
        return {
          error: isBridgeReady(tab.id) ? `执行超时（${timeoutMs} ms）或页面在执行中跳走了` : noBridge,
          tab: summary,
        };
    } else {
      if (!selector) return { error: "缺少 selector", tab: summary };
      r =
        op === "preview_click"
          ? await actPreview(tab.id, { c2pv: "act-click", selector })
          : await actPreview(tab.id, { c2pv: "act-fill", selector, value: args.value ?? "", submit: !!args.submit });
      if (!r) return { error: isBridgeReady(tab.id) ? "页面没响应（可能正在跳转）" : noBridge, tab: summary };
    }
    if (r.ok === false) return { error: String(r.error || "操作失败"), tab: summary };
    return { tab: summary, ...r };
  }

  throw new Error(`不支持的操作：${op}`);
}

/** 处理单条只读查询：若「预览」面板已弹出到独立窗口，自动转发给该子窗口执行。 */
export async function handlePreviewBusQuery(op: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const popWin = popoutWinId("preview");
  if (popWin != null) {
    return askPopoutPreview(popWin, op, args);
  }
  return handleLocalPreviewQuery(op, args);
}

// ---- WebSocket 客户端管理（支持多实例回退） ----

let started = false;
let ws: WebSocket | null = null;
let curKey = "";
let pollTimer = 0;
let dataDir = "";
let lastBusSig = "";
let cachedList: BusInstance[] = [];
// 连接失败的实例先短暂跳过（15 秒），避免最新实例异常崩溃后卡死在失效端口上无法回退到旧实例
const failedUntil = new Map<string, number>();

async function readBusInstances(): Promise<BusInstance[]> {
  if (!dataDir) {
    const h = await native.hello();
    if (!h?.dataDir || h.win !== 0) return [];
    dataDir = h.dataDir;
  }
  const path = `${dataDir}/preview-bus.json`;
  try {
    // 先 stat 检查修改时间和体积，没变化就不反复读盘解析 JSON
    const st = await native.stat(path);
    if (!st.exists || st.type !== "file") {
      lastBusSig = "";
      cachedList = [];
      return [];
    }
    const sig = `${st.mtimeMs ?? 0}:${st.size ?? 0}`;
    if (sig === lastBusSig && cachedList.length) return cachedList;
    const raw = await native.readText(path, 64 * 1024);
    const j = JSON.parse(raw);
    const list: unknown[] = Array.isArray(j?.instances) ? j.instances : j && typeof j.port === "number" ? [j] : [];
    cachedList = list.filter(
      (x): x is BusInstance =>
        !!x &&
        typeof (x as BusInstance).port === "number" &&
        typeof (x as BusInstance).token === "string" &&
        (x as BusInstance).port > 0,
    );
    lastBusSig = sig;
    return cachedList;
  } catch {
    lastBusSig = "";
    cachedList = [];
    return [];
  }
}

async function tick() {
  pollTimer = 0;
  if (!started) return;
  const list = await readBusInstances();
  if (list.length) {
    const now = Date.now();
    // 从最新实例往前找第一个未在冷却期内的活跃实例
    const ordered = [...list].reverse();
    const target = ordered.find((x) => (failedUntil.get(`${x.port}:${x.token}`) ?? 0) <= now) || ordered[0];
    const key = `${target.port}:${target.token}`;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING || curKey !== key) {
      connect(target, key);
    }
  }
  const connected = !!ws && ws.readyState === WebSocket.OPEN;
  // 已连通或文件不存在且窗口不可见时放缓轮询，减少空转原生调用
  const delay = document.hidden ? 10_000 : connected ? 5000 : list.length ? 2000 : 5000;
  pollTimer = window.setTimeout(() => void tick(), delay);
}

function connect(cfg: BusInstance, key: string) {
  if (ws) {
    try {
      ws.close();
    } catch {
      /* */
    }
    ws = null;
  }
  curKey = key;
  let opened = false;
  let sock: WebSocket;
  try {
    sock = new WebSocket(`ws://127.0.0.1:${cfg.port}/?token=${encodeURIComponent(cfg.token)}`);
  } catch {
    failedUntil.set(key, Date.now() + 15_000);
    return;
  }
  ws = sock;
  sock.onopen = () => {
    opened = true;
    failedUntil.delete(key);
  };
  sock.onmessage = async (ev) => {
    let req: { id?: string; op?: string; args?: Record<string, unknown> };
    try {
      req = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (!req?.id || !req.op) return;
    try {
      const result = await handlePreviewBusQuery(req.op, req.args || {});
      if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ id: req.id, ok: true, result }));
    } catch (e) {
      if (sock.readyState === WebSocket.OPEN) {
        sock.send(JSON.stringify({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) }));
      }
    }
  };
  sock.onclose = () => {
    if (!opened) failedUntil.set(key, Date.now() + 15_000);
    if (ws === sock) {
      ws = null;
      curKey = "";
    }
  };
  sock.onerror = () => {
    if (!opened) failedUntil.set(key, Date.now() + 15_000);
    try {
      sock.close();
    } catch {
      /* */
    }
  };
}

/** 在主窗口启动预览总线（幂等）。 */
export function startPreviewBus(): void {
  if (started) return;
  started = true;
  void tick();
}

export function stopPreviewBus(): void {
  started = false;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = 0;
  }
  if (ws) {
    try {
      ws.close();
    } catch {
      /* */
    }
    ws = null;
  }
  curKey = "";
}

/** 当前 c2-preview MCP 的标准命令（供设置页一键添加）。 */
export async function previewMcpCommand(): Promise<string> {
  const script = await ensureScript("c2-preview-mcp/server.mjs");
  return `${native.cmdPath((await native.findNode()) || "node")} "${script}"`;
}
