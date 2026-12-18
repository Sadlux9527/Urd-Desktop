// 窗格弹出：右侧面板的某个标签单独开成原生窗口（win.open），可以拖到第二块屏幕。
//
// 主窗口（这里的 host* 部分）：
// - win.open 打开 /claude/index.html?popout=<标签>；子窗口报到（ready）后推一份完整状态，之后只推变了的字段（节流）。
// - 子窗口要办的事经 win.post 回来：store 的动作（act）在主窗口执行；组件直接调的几个只读命令（invoke）按白名单转给 C2。
// - 子窗口关掉（win.closed）后，面板回到右侧并切到那个标签。
// - 主窗口刷新后旧的子窗口句柄会失效，所以刷新后先关掉、再按原样重开。
// - 切换 C2 账号时子窗口一起关。
//
// 子窗口（child* 部分）：store 只做主窗口的镜像，数据全部来自主窗口推送；store 里的函数都换成「请主窗口执行」。
import { useSyncExternalStore } from "react";
import * as native from "./native";
import { transport, isCoreMode } from "./bridge";
import { useC2, type PanelTab } from "./store";
import { applyTheme, loadTheme, type Theme } from "./theme";
import { askHost, decode, encode, onHost, postHost, selfId, type PopMsg } from "./popout-link";
import {
  canRelayPopoutCloudReply,
  isPopoutInvokeAllowed,
  relayPopoutCloudReply,
  shouldMirrorPopoutField,
} from "./popout-cloud";
import { askPreview, failPreviewWaits as rejectPreviewWaits, singleFlight } from "./popout-requests";

export const PANEL_TITLES: Record<PanelTab, string> = {
  changes: "改动",
  files: "文件",
  output: "输出",
  terminal: "终端",
  preview: "预览",
  artifacts: "成品",
  tasks: "任务",
  details: "详情",
};

/** 能弹出的标签。终端不行：PTY 的输出只推给一个 frame，跨窗口接管留到以后。 */
export const POPPABLE = new Set<PanelTab>(["changes", "files", "output", "preview", "artifacts", "tasks", "details"]);

// 子窗口跑的是同一份新界面代码，不是外部内容，所以不按标签设白名单；只拦会动账号、升级、窗口布局的。
/** 子窗口能让主窗口代调的 C2 命令：面板只读操作及云端面板请求。 */
/** 子窗口不能叫主窗口执行的 store 动作：会动账号、升级、窗口布局的。 */
const ACT_DENY = new Set([
  "switchAccount",
  "applyUpdate",
  "inspectUpdate",
  "openSplit",
  "closeSplit",
  "swapSplit",
  "setSplitRatio",
  "setPanelWidth",
]);
/** 不推给子窗口的字段：分屏右侧的时间线。 */
const SKIP_KEYS = new Set(["splitItems", "desktopActing"]);

// ===================================================================
// 主窗口
// ===================================================================

interface Pop {
  id: number;
  tab: PanelTab;
  ready: boolean;
}
const pops = new Map<number, Pop>();
let accountVersion = 0;
const SS = "c2-refresh-popouts";

let popSnap: Partial<Record<PanelTab, number>> = {};
const popSubs = new Set<() => void>();
function popChanged() {
  popSnap = Object.fromEntries([...pops.values()].map((p) => [p.tab, p.id]));
  try {
    sessionStorage.setItem(SS, JSON.stringify([...pops.values()].map((p) => ({ id: p.id, tab: p.tab }))));
  } catch {
    /* */
  }
  popSubs.forEach((f) => f());
}
/** 哪些标签现在在独立窗口里：{ 标签: 窗口 id } */
export function usePopouts() {
  return useSyncExternalStore(
    (f) => {
      popSubs.add(f);
      return () => {
        popSubs.delete(f);
      };
    },
    () => popSnap,
  );
}
export function popoutWinId(tab: PanelTab): number | null {
  return popSnap[tab] ?? null;
}

const pvWaits = new Map<number, { winId: number; ok: (v: unknown) => void; fail: (e: Error) => void; timer: number }>();
let pvSeq = 0;

/** 主窗口把 c2-preview 只读查询转发给已弹出的「预览」子窗口执行。 */
export function askPopoutPreview(
  winId: number,
  op: string,
  args: Record<string, unknown>,
  timeoutMs = 12_000,
): Promise<unknown> {
  const id = ++pvSeq;
  return askPreview(
    pvWaits,
    id,
    winId,
    () => sendRequest(winId, { t: "pv-query", id, op, args }),
    timeoutMs,
    window.setTimeout,
    clearTimeout,
  );
}

let canPop: boolean | null = null;
export async function popoutSupported(): Promise<boolean> {
  if (canPop == null) {
    const h = await native.hello();
    canPop = !!h && h.win === 0 && h.ops.includes("win.open") && h.ops.includes("win.post");
  }
  return canPop;
}

const sendRequest = (id: number, m: PopMsg) => native.call("win.post", { to: id, msg: encode(m) });
const send = (id: number, m: PopMsg) => sendRequest(id, m).catch(() => {});

function failPreviewWaits(winId: number) {
  rejectPreviewWaits(pvWaits, winId, clearTimeout);
}

function dataOf(s: Record<string, unknown>, tab: PanelTab, keys?: Iterable<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys ?? Object.keys(s)) {
    const v = s[k];
    if (typeof v === "function" || SKIP_KEYS.has(k)) continue;
    if (!shouldMirrorPopoutField(tab, k)) continue;
    out[k] = v;
  }
  return out;
}

// 镜像：收集变了的字段，120ms 推一次
const dirty = new Set<string>();
let flushTimer = 0;
function flush() {
  flushTimer = 0;
  if (!dirty.size) return;
  const keys = [...dirty];
  dirty.clear();
  const s = useC2.getState() as unknown as Record<string, unknown>;
  for (const p of pops.values()) {
    if (!p.ready) continue;
    const patch = dataOf(s, p.tab, keys);
    if (Object.keys(patch).length) void send(p.id, { t: "state", full: false, patch });
  }
}

async function handle(from: number, m: PopMsg) {
  const p = pops.get(from);
  if (!p) return;
  if (useC2.getState().switchJob?.phase === "switching") return;
  if (m.t === "ready") {
    p.ready = true;
    const s = useC2.getState() as unknown as Record<string, unknown>;
    void send(p.id, { t: "state", full: true, patch: dataOf(s, p.tab), theme: loadTheme() });
    return;
  }
  if (m.t === "close") {
    void native.call("win.close", { id: from }).catch(() => {});
    return;
  }
  if (m.t === "pv-reply") {
    const w = pvWaits.get(m.id);
    if (!w || w.winId !== from) return;
    pvWaits.delete(m.id);
    clearTimeout(w.timer);
    if (m.ok) w.ok(m.value);
    else w.fail(new Error(m.error || "弹出预览查询失败"));
    return;
  }
  if (m.t !== "invoke" && m.t !== "act") return;
  const reply = (ok: boolean, value?: unknown, error?: string) => {
    if (pops.get(from) === p) void send(from, { t: "reply", id: m.id, ok, value: value ?? null, error });
  };
  try {
    if (m.t === "invoke") {
      const args = m.args && typeof m.args === "object" ? { ...m.args } : {};
      if (!isPopoutInvokeAllowed(m.cmd, args)) throw new Error(`弹出窗口里不能调用 ${m.cmd}`);
      if (m.cmd === "open_url") {
        const u = typeof args.url === "string" ? args.url.trim() : "";
        if (!/^https?:\/\//i.test(u)) throw new Error("弹出窗口只允许打开 http/https 链接");
      }
      void reply(true, await transport.invoke(m.cmd, args, Math.min(Number(m.timeoutMs) || 60_000, 120_000)));
    } else {
      const fn = (useC2.getState() as unknown as Record<string, unknown>)[m.name];
      if (typeof fn !== "function" || ACT_DENY.has(m.name)) throw new Error(`弹出窗口里不能执行 ${m.name}`);
      void reply(true, await (fn as (...a: unknown[]) => unknown)(...(Array.isArray(m.args) ? m.args : [])));
    }
  } catch (e) {
    void reply(false, undefined, e instanceof Error ? e.message : String(e));
  }
}

let hostHooked = false;
function hookHost() {
  if (hostHooked) return;
  hostHooked = true;
  native.on("win.message", (ev) => {
    const m = decode(ev.msg);
    if (m) void handle(ev.from, m);
  });
  transport.on("c2ly-chat", (value: any) => {
    for (const p of pops.values()) {
      if (p.ready && canRelayPopoutCloudReply(value, useC2.getState().switchJob?.phase === "switching"))
        relayPopoutCloudReply(value, (payload) => {
          void send(p.id, { t: "event", name: "c2ly-chat", payload });
        });
    }
  });
  native.on("win.closed", (ev) => {
    const p = pops.get(ev.id);
    if (!p) return;
    pops.delete(ev.id);
    failPreviewWaits(ev.id);
    popChanged();
    // 面板回到原位置
    const st = useC2.getState();
    st.setPanelTab(p.tab);
    if (!st.panelOpen) st.setPanel(true);
  });
  useC2.subscribe((s, prev) => {
    // 内置核心切账号直接更新 prefs；旧入口走 switchJob。
    if (
      (prev.prefs.active && s.prefs.active !== prev.prefs.active) ||
      (s.switchJob?.phase === "switching" && prev.switchJob?.phase !== "switching")
    ) {
      accountVersion++;
      closeAllPopouts();
      return;
    }
    if (!pops.size) return;
    const a = s as unknown as Record<string, unknown>,
      b = prev as unknown as Record<string, unknown>;
    for (const k of Object.keys(a)) if (a[k] !== b[k] && typeof a[k] !== "function") dirty.add(k);
    if (dirty.size && !flushTimer) flushTimer = window.setTimeout(flush, 120);
  });
}

/** 把右侧面板的一个标签弹出成独立窗口；已经弹出的不重复开。 */
const opening = new Map<PanelTab, Promise<void>>();
export function popOut(tab: PanelTab): Promise<void> {
  if (!POPPABLE.has(tab)) return Promise.resolve();
  const pending = opening.get(tab);
  if (pending) return pending;
  if ([...pops.values()].some((p) => p.tab === tab)) return Promise.resolve();
  return singleFlight(opening, tab, () => openPopout(tab));
}

async function openPopout(tab: PanelTab): Promise<void> {
  hookHost();
  const version = accountVersion;
  if (!(await popoutSupported()) || version !== accountVersion) return;
  if ([...pops.values()].some((p) => p.tab === tab)) return;
  const r = await native.call<{ id: number }>("win.open", {
    path: `/claude/index.html?popout=${encodeURIComponent(tab)}`,
    title: `Urd Desktop · ${PANEL_TITLES[tab]}`,
    w: 560,
    h: 760,
  });
  if (version !== accountVersion) {
    await native.call("win.close", { id: r.id }).catch(() => {});
    return;
  }
  pops.set(r.id, { id: r.id, tab, ready: false });
  popChanged();
  // 弹出的标签不留在侧栏里占位：侧栏切到别的标签
  const st = useC2.getState();
  if (st.panelTab === tab) {
    const next = st.panelTabs.find((t) => t !== tab && ![...pops.values()].some((p) => p.tab === t));
    if (next) st.setPanelTab(next);
  }
}

/** 成品页弹出去了的话，让那个窗口重读列表、打开这一个 */
export function showArtifactInPopout(id: string) {
  for (const p of pops.values()) if (p.tab === "artifacts") void send(p.id, { t: "artifact", id });
}

/** 收回到侧栏：关掉对应的子窗口（win.closed 里会把面板切回来）。 */
export function dock(tab: PanelTab) {
  for (const p of pops.values()) if (p.tab === tab) void native.call("win.close", { id: p.id }).catch(() => {});
}

function closeAllPopouts() {
  if (!pops.size) return;
  const ids = [...pops.keys()];
  pops.clear();
  popChanged();
  for (const id of ids) {
    failPreviewWaits(id);
    void native.call("win.close", { id }).catch(() => {});
  }
}

/** 主窗口启动时：上次（刷新前）开着的子窗口已经联系不上了，关掉按原样重开。 */
export async function restorePopouts(): Promise<void> {
  let saved: { id: number; tab: PanelTab }[] = [];
  try {
    saved = JSON.parse(sessionStorage.getItem(SS) || "[]");
  } catch {
    /* */
  }
  if (!Array.isArray(saved) || !saved.length) return;
  try {
    sessionStorage.removeItem(SS);
  } catch {
    /* */
  }
  if (!(await popoutSupported())) return;
  hookHost();
  for (const s of saved) {
    if (!s || typeof s.id !== "number" || !POPPABLE.has(s.tab)) continue;
    if (isCoreMode) {
      pops.set(s.id, { id: s.id, tab: s.tab, ready: false });
      try {
        await native.call("win.post", { to: s.id, msg: encode({ t: "host-ready" }) });
      } catch {
        pops.delete(s.id);
      }
      popChanged();
      continue;
    }
    await native.call("win.close", { id: s.id }).catch(() => {});
    await popOut(s.tab).catch(() => {});
  }
}

// ===================================================================
// 子窗口
// ===================================================================

/** 子窗口启动：store 改成主窗口的镜像，然后向主窗口报到。 */
export function startChildMirror(): void {
  const st = useC2.getState() as unknown as Record<string, unknown>;
  const proxied: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(st)) {
    if (typeof v === "function")
      proxied[k] = (...args: unknown[]) =>
        askHost({ t: "act", name: k, args: args.map((a) => (a === undefined ? null : a)) });
  }
  useC2.setState(proxied as never);

  onHost((m) => {
    if (m.t === "host-ready") {
      void postHost({ t: "ready" });
    } else if (m.t === "state") {
      useC2.setState(m.patch as never);
      if (m.theme) applyTheme(m.theme as Theme, false, false);
    } else if (m.t === "artifact") {
      void import("./artifacts/store").then(async ({ useArtifacts }) => {
        await useArtifacts.getState().refresh();
        useArtifacts.getState().open(m.id);
      });
    } else if (m.t === "pv-query") {
      void import("./preview-bus").then(async ({ handleLocalPreviewQuery }) => {
        try {
          const value = await handleLocalPreviewQuery(m.op, m.args || {});
          await postHost({ t: "pv-reply", id: m.id, ok: true, value });
        } catch (e) {
          await postHost({ t: "pv-reply", id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
        }
      });
    }
  });
  void postHost({ t: "ready" }).catch((e) => console.error("[popout] 报到失败", e));
}

/** 子窗口关自己（「收回到侧栏」、Cmd+W）。 */
export async function closeSelf(): Promise<void> {
  const id = await selfId();
  await native.call("win.close", { id }).catch(() => {});
}
