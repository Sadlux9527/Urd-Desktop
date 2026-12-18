import { isCoreMode, isEmbedded, readParentLastUpdate, transport } from "../bridge";
import type { UpdateNotice, CtlJob, C2State, SetC2, GetC2 } from "./types";

const LS_UPD_DISMISS = "c2-refresh-update-dismissed";

type Slice = Pick<
  C2State,
  | "update"
  | "applying"
  | "c2"
  | "ctlJob"
  | "refreshUpdate"
  | "inspectUpdate"
  | "applyUpdate"
  | "dismissUpdate"
  | "revealUpdate"
  | "c2Action"
  | "trustVersion"
>;

export function createUpdateSlice(set: SetC2, get: GetC2): Slice {
  const { invoke, on } = transport;
  // 升级通知：转发模式由本地服务整理；内嵌模式直接接收 c2ly-update 事件并记录在本地。
  const takeUpdate = (payload: any) => {
    if (!payload || typeof payload !== "object" || !payload.version) return;
    const notice: UpdateNotice = {
      version: String(payload.version),
      current: String(payload.current || get().c2?.version || ""),
      notes: String(payload.notes || ""),
      platform: String(payload.platform || ""),
      artifact: payload.artifact || null,
    };
    const dismissedVer = (() => {
      try {
        return localStorage.getItem(LS_UPD_DISMISS) || "";
      } catch {
        return "";
      }
    })();
    set({ update: { notice, current: notice.current, dismissed: dismissedVer === notice.version, job: null } });
  };
  on("c2ly-update", (payload: any) => {
    // 内置核心的升级随 Urd 统一发版，不单独提醒用户；有新版只走 Urd 自己的更新横条（app-update.ts）
    if (isCoreMode) return;
    if (!isEmbedded) {
      setTimeout(() => get().refreshUpdate(), 400);
      return;
    }
    takeUpdate(payload);
  });
  // iframe 刷新期间推来的更新由父页面 boot.js 记着，启动时补上
  // 延后一拍：这里还在 create() 里，现在 set 会被初始状态盖掉
  if (isEmbedded) setTimeout(() => takeUpdate(readParentLastUpdate()), 0);
  return {
    update: null,
    applying: "",
    c2: null,
    ctlJob: null,
    async refreshUpdate() {
      if (isEmbedded) return;
      try {
        set({ update: await (await fetch("/api/update", { cache: "no-store" })).json() });
      } catch {
        /* 本地服务是旧版时没有这个接口 */
      }
    },
    async inspectUpdate() {
      if (isEmbedded) return;
      const post = await fetch("/api/update/inspect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      set({ update: await post.json() });
      while (get().update?.job && get().update!.job!.ok === undefined) {
        await new Promise((ok) => setTimeout(ok, 700));
        await get().refreshUpdate();
      }
    },
    async applyUpdate() {
      // C2 自己下载、验签、替换并重启；成功的话连接会断开，重连后 bridge.json 里是新版本号。
      set({ applying: "working" });
      try {
        await invoke("apply_update", {}, 10 * 60 * 1000);
      } catch (e: any) {
        if (/连接断开/.test(e.message)) return; // C2 已经在重启
        set({ applying: e.message || String(e) });
      }
    },
    dismissUpdate() {
      const v = get().update?.notice?.version;
      if (!v) return;
      if (isEmbedded) {
        try {
          localStorage.setItem(LS_UPD_DISMISS, v);
        } catch {
          /* */
        }
        set((s) => (s.update ? { update: { ...s.update, dismissed: true } } : {}));
        return;
      }
      fetch("/api/update/dismiss", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version: v }),
      })
        .then((r) => r.json())
        .then((u) => set({ update: u }))
        .catch(() => {});
    },
    revealUpdate() {
      if (isEmbedded) return;
      fetch("/api/update/reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }).catch(() => {});
    },

    async c2Action(act) {
      if (isEmbedded) return;
      const post = (p: string) =>
        fetch(p, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      let r: Response;
      try {
        r = await post(`/api/c2/${act}`);
      } catch {
        set({ ctlJob: { kind: act, phase: "failed", detail: "本地服务没有响应", ok: false } });
        return;
      }
      const v = await r.json().catch(() => ({}));
      if (r.status !== 202) {
        set({
          ctlJob: {
            kind: act,
            phase: "failed",
            detail: r.status === 409 ? "另一个操作还在进行，等一下再试" : v.error || `没有开始（${r.status}）`,
            ok: false,
          },
        });
        return;
      }
      set({ ctlJob: v.job });
      for (;;) {
        await new Promise((ok) => setTimeout(ok, 800));
        let j: CtlJob | null;
        try {
          j = (await (await fetch("/api/c2", { cache: "no-store" })).json()).job;
        } catch {
          continue;
        }
        set({ ctlJob: j });
        if (!j || j.ok !== undefined) break;
      }
      if (get().ctlJob?.ok)
        setTimeout(() => {
          if (get().ctlJob?.ok) set({ ctlJob: null });
        }, 5000);
    },
    async trustVersion() {
      const version = get().c2?.version;
      if (!version) return;
      try {
        const r = await fetch("/api/c2/trust", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version }),
        });
        const v = await r.json();
        if (r.ok) set({ c2: { version, tested: !!v.tested } });
        else set({ error: v.error || "没有记下" });
      } catch {
        /* */
      }
    },
  };
}
