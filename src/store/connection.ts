import { control, isCoreMode, isEmbedded, readParentPrefs, transport } from "../bridge";
import { reportQuota, syncParentNotifyDedup } from "../attention";
import { adoptFormer } from "../cloud/convs";
import { setOnline } from "../cloud/files";
import { PROXY_BAD, onProxyStatus, watchNetworkBack } from "../cloud/net";
import { expiryReminder, fetchResets, quotaAlerts } from "../cloud/resets";
import { fetchAgents, offlineAgents } from "../cloud/agents";
import { offlineCloudSet } from "../cloud/settings";
import { ask } from "../components/ui";
import { lostRewinds, resendUnacked, type Waiting } from "../cloud/send";
import type { SetC2, GetC2 } from "./types";
import { cloudOn, liveQuota } from "./selectors";
import { saveUsageCache } from "./local-cache";
import { askBashHint, hintAccount } from "../windows-bash-hint";

interface ConnectionHooks {
  loadPrefsFromC2(): void;
  isLocal(id: string): boolean;
  loadHistory(id: string): void;
  cancelHistory(): void;
  mark(label: string): void;
  giveBack(u: Waiting, why: string): void;
  account(): string;
  loadLocal(): void;
  cancelExports(): void;
}

/** 发送准备期间（拍快照、画附图）分叉、重来的位置改了或取消了：按下发送时的那个已经不算数 */
export const REWIND_MOVED = "发送准备期间改了分叉或重来的位置，这条没有发出，字还在输入框里";
export const rewindLost = (fork?: boolean) =>
  `「${fork ? "分叉" : "从这里重来"}」发出时断了线，不确定服务器收到没有（收到的话左边会多出一个新对话）`;

export function bindConnection(set: SetC2, get: GetC2, hooks: ConnectionHooks) {
  const { mark, isLocal, loadHistory, cancelHistory, loadPrefsFromC2, giveBack, account, loadLocal, cancelExports } =
    hooks;
  const { on, onConn, onInfo, invoke } = transport;
  let resetsAsked = false;
  const refreshHistory = () => {
    const { current, splitSession } = get();
    const requested = new Set<string>();
    for (const id of new Set([current, splitSession]))
      if (id && !isLocal(id)) {
        requested.add(id);
        loadHistory(id);
      }
    return requested;
  };
  onConn((conn, connDetail) => {
    set({ conn, connDetail });
    mark(`conn ${conn}`);
    if (conn !== "ready") cancelHistory();
    if (conn === "ready") {
      if (isCoreMode) {
        void loadPrefsFromC2();
        if (!get().status) set({ status: "stopped" });
        return; // the snapshot/live online event triggers chat/history requests once
      }
      syncParentNotifyDedup();
      // 内嵌模式没有握手快照，iframe 刷新后不知道当前连接状态：先问原版设备循环在不在跑。
      // 没在跑就记成 stopped（和原版 c2ly-status 同名），不再等会话列表回来后猜成 online。
      if (isEmbedded) {
        invoke<boolean>("is_running", {}, 5000)
          .then((running) => {
            if (!running && get().status !== "stopped") set({ status: "stopped" });
          })
          .catch(() => {});
      }
      control({ t: "chat_list" }).catch(() => {});
      get().fetchCCSettings(); // 上下文圆环要按自动压缩阈值算
      loadPrefsFromC2();
      setOnline(true);
      resendUnacked(get().prefs.active, refreshHistory()); // 重连后补上断开期间的内容
      if (get().applying === "working") set({ applying: "" }); // C2 装完重启后又连上了
      if (!isEmbedded) get().refreshUpdate();
    }
  });
  onInfo((c2) => set({ c2 }));
  watchNetworkBack(() => cloudOn(get()));
  setInterval(() => {
    if (get().status === "online" && cloudOn(get())) fetchResets();
  }, 15 * 60_000);
  on("c2ly-status", (p) => {
    const raw = String(p || "");
    const next = raw.split("|")[0] || raw;
    const prev = get().status;
    if (next !== "online") get().clearDesktopActing();
    const stoppedWithError = isCoreMode && raw.startsWith("stopped|");
    set({ status: next, ...(stoppedWithError ? { consents: [], consentReplies: new Set<string>() } : {}) });
    if (next !== "online") {
      cancelHistory();
      cancelExports();
      offlineCloudSet();
      offlineAgents();
    }
    setOnline(next === "online");
    if (!isCoreMode) onProxyStatus(raw, cloudOn(get()), (msg) => set({ error: msg })); // 内置核心在 core/conn.ts 处理
    if (next === "online" && get().error === PROXY_BAD) set({ error: "" });
    if (prev === "online" && next !== "online")
      for (const u of lostRewinds(get().prefs.active)) giveBack(u, rewindLost(u.rewind?.fork));
    // 冷启动或热切换账号后服务器刚变成 online 时，补拉会话列表、设置和当前历史
    if (next === "online" && (prev !== "online" || get().sessions.length === 0)) {
      askBashHint(hintAccount(get().prefs.active), () => {
        control({ t: "instructions_get" }).catch(() => {});
      });
      control({ t: "chat_list" }).catch(() => {});
      get().fetchCCSettings();
      // 其他助手的状态也在这时问：不等 account 回复，Urd 只在打开后第一次上线、或当天第一次上线时发 account_get
      if (cloudOn(get())) {
        resetsAsked = true;
        fetchResets();
        fetchAgents();
      }
      loadPrefsFromC2();
      const refreshing = refreshHistory();
      if (prev !== "online") resendUnacked(isCoreMode ? readParentPrefs()?.active : get().prefs.active, refreshing);
    }
  });
  on("c2ly-member", (p: any) => set({ member: p?.name || "" }));
  on("c2ly-usage", (p: any) => {
    const me = account();
    set({ usage: p });
    saveUsageCache(get().prefs.active, p);
    if (p?.cloud && !resetsAsked && get().status === "online") {
      resetsAsked = true;
      fetchResets();
      fetchAgents();
    }
    for (const body of quotaAlerts(String(p?.me || get().prefs.me || ""), "Claude", liveQuota(p)))
      reportQuota(body, get().prefs.active);
    const soon = expiryReminder(p);
    if (soon) {
      if (!document.hasFocus())
        invoke("notify", {
          title: "Urd",
          body: soon,
          sound: false,
          target: { kind: "openSettings", account: get().prefs.active, tab: "subscription" },
        }).catch(() => {});
      void ask({ title: "账号快到期了", body: soon, ok: "去续期", cancel: "以后再说" }).then((go) => {
        if (go) get().openSettings("subscription");
      });
    }
    const adopting = adoptFormer(String(p?.me || ""), p?.former);
    if (adopting) void adopting.then(() => loadLocal());
    else if (account() !== me) void loadLocal();
  });
  return () => {
    resetsAsked = false;
  };
}
