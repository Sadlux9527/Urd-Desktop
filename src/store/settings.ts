import { control, isCoreMode, isEmbedded, transport, writeParentPrefs } from "../bridge";
import { mcpForKernel, mcpKey, prepareMcp, sameMcp, saveOwnMcp, type McpRuntimeState, type McpServerCfg } from "../mcp";
import { KERNEL_CMD, type PrefKey } from "../kernel-prefs";
import { parseInvite } from "../core/invite";
import type { Prefs, C2State, SetC2, GetC2 } from "./types";
import { save } from "./local-cache";
import { saveFailed, savingDraft } from "../edit-drafts";

// 设置写回原版 C2：只在内嵌模式下有意义（浏览器开发模式没有原版窗口可写）。
export const persistToC2 = async (get: GetC2, patch: Record<string, unknown>) => {
  if (isEmbedded && !(await writeParentPrefs(patch))) {
    get().localNote("改动仅对本次使用生效。要保留这个设置，请在 C2 Cloud App 中修改。", "warn");
  }
};

type Slice = Pick<
  C2State,
  | "settingsTab"
  | "settingsTarget"
  | "cardNotice"
  | "acctAsk"
  | "mcpState"
  | "adminNet"
  | "setConsentMode"
  | "setLocalPref"
  | "saveSnippets"
  | "openSettings"
  | "closeSettings"
  | "fetchCCSettings"
  | "saveCCSettings"
  | "fetchInstructions"
  | "saveInstructions"
  | "fetchAccountInfo"
  | "askAdmin"
  | "redeemCard"
  | "redeemMonth"
  | "refreshMcp"
  | "toggleMcp"
  | "reconnectMcp"
  | "importMcp"
  | "addMcpServer"
  | "removeMcpServer"
  | "setPick"
>;

export function createSettingsSlice(set: SetC2, get: GetC2): Slice {
  const { invoke } = transport;
  const changePref = async <K extends PrefKey>(key: K, value: Prefs[K]) => {
    const cmd = KERNEL_CMD[key]?.(value);
    if (cmd) await invoke(...cmd);
    set((s) => ({ prefs: { ...s.prefs, [key]: value } }));
    await persistToC2(get, { [key]: value });
  };

  const pushMcp = async (list: McpServerCfg[]) => {
    await prepareMcp(list).catch((e) => console.warn("[mcp] 写脚本", e));
    await invoke("set_mcp", { servers: mcpForKernel(list) });
  };
  /** 改 MCP 列表都走这里：内核收下了才存 */
  const changeMcp = async (next: McpServerCfg[]) => {
    await pushMcp(next);
    set((s) => ({ prefs: { ...s.prefs, mcp: next } }));
    if (isCoreMode) await saveOwnMcp(next);
    else await persistToC2(get, { mcp: next });
    await get().refreshMcp();
  };
  let targetSeq = 0;
  return {
    settingsTab: null,
    settingsTarget: null,
    cardNotice: null,
    acctAsk: "",
    mcpState: [],
    adminNet: true,
    async setConsentMode(mode) {
      try {
        await changePref("consent", mode);
      } catch (e: any) {
        get().localNote(`切换权限档位失败：${e?.message || String(e)}`, "err");
      }
    },
    async setLocalPref(key, value) {
      try {
        await changePref(key, value);
        if (key === "desktop" && !value) get().clearDesktopActing();
        return true;
      } catch (e: any) {
        get().localNote(`更新设置失败：${e?.message || String(e)}`, "err");
        return false;
      }
    },
    saveSnippets(snippets) {
      void changePref("snippets", snippets);
    },
    openSettings(tab = "general", target) {
      set({
        settingsTab: tab,
        settingsTarget: target ? { ...target, seq: ++targetSeq } : null,
        cardNotice: null,
        instNotice: "",
      });
      if (tab === "mcp") get().refreshMcp();
      if (tab === "account" || tab === "cloud") get().fetchAccountInfo();
    },
    closeSettings() {
      set({ settingsTab: null, settingsTarget: null });
    },
    fetchCCSettings() {
      control({ t: "settings_get" }).catch(() => {});
    },
    saveCCSettings(values) {
      set({ ccSaving: true });
      control({ t: "settings_set", values }).catch((e: any) => {
        set({ ccSaving: false });
        get().localNote(`保存 Claude Code 设置失败：${e?.message || String(e)}`, "err");
      });
    },
    fetchInstructions() {
      control({ t: "instructions_get" }).catch(() => {});
    },
    saveInstructions(text) {
      // 不先把服务器值改成要存的：没存上时界面还显示服务器上原来的，草稿另放（edit-drafts），回执追上了才清
      const account = get().prefs.active;
      savingDraft(`${account}::inst`, text);
      set({ instSaving: true, instNotice: "" });
      control({ t: "instructions_set", text }).catch((e: any) => {
        saveFailed(`${account}::inst`);
        if (get().prefs.active !== account) return; // 已经换了账号：别动新账号的保存状态
        set({ instSaving: false });
        get().localNote(`保存长期指令失败：${e?.message || String(e)}`, "err");
      });
    },
    fetchAccountInfo() {
      control({ t: "account_get" }).catch(() => {});
    },
    askAdmin() {
      set({ acctAsk: "busy" });
      control({ t: "account_ask" }).catch(() => set({ acctAsk: "" }));
    },
    async redeemCard(code) {
      set({ cardNotice: null });
      if (parseInvite(code)) {
        set({ cardNotice: { ok: false, text: "这是加入码，用来添加账号，不能续期。" } });
        return;
      }
      try {
        await control({ t: "redeem_card", code: code.trim() });
      } catch (e: any) {
        set({ cardNotice: { ok: false, text: e?.message || String(e) } });
      }
    },
    async redeemMonth() {
      set({ cardNotice: null });
      try {
        await control({ t: "redeem_month" });
      } catch (e: any) {
        set({ cardNotice: { ok: false, text: e?.message || String(e) } });
      }
    },
    async refreshMcp() {
      try {
        const st = await invoke<McpRuntimeState[]>("mcp_status");
        if (JSON.stringify(st) !== JSON.stringify(get().mcpState)) set({ mcpState: st });
      } catch {
        /* */
      }
    },
    async toggleMcp(name, on) {
      const next = get().prefs.mcp.map((m) => {
        if (m.name !== name) return m;
        const { off: _off, ...rest } = m;
        return on ? rest : { ...rest, off: true };
      });
      try {
        await changeMcp(next);
      } catch (e: any) {
        get().localNote(`更新 MCP 失败：${e?.message || String(e)}`, "err");
      }
    },
    async reconnectMcp(name) {
      try {
        set({ mcpState: await invoke<McpRuntimeState[]>("mcp_reconnect", { name: mcpKey(name) }) });
      } catch {
        await get().refreshMcp();
      }
    },
    async importMcp() {
      try {
        const r = await invoke<{ servers: McpServerCfg[]; found: string[]; skipped: string[] }>("import_mcp");
        if (!r.found.length) return "没找到 Claude Desktop 或 Claude Code 的 MCP 配置。";
        const have = get().prefs.mcp;
        const added = r.servers.filter((m) => !have.some((x) => sameMcp(x.name, m.name)));
        if (added.length) await changeMcp([...have, ...added]);
        const skipped = r.skipped.length ? ` 远程服务器内核接不了，没有导入：${r.skipped.join("、")}。` : "";
        return (
          (added.length
            ? `已导入 ${added.length} 个 MCP 服务器：${added.map((x) => x.name).join("、")}。`
            : "没有发现新的 MCP 配置。") + skipped
        );
      } catch (e: any) {
        return `导入失败：${e?.message || String(e)}`;
      }
    },
    /** 加一个；replace 或同名的已有时换掉那一个，位置不变 */
    async addMcpServer(cfg, replace = cfg.name) {
      const prev = get().prefs.mcp;
      const at = prev.findIndex((m) => sameMcp(m.name, replace));
      try {
        await changeMcp(at < 0 ? [...prev, cfg] : prev.map((m, i) => (i === at ? cfg : m)));
        return { ok: true, message: at < 0 ? `已添加 ${cfg.name}` : `已更新 ${cfg.name}` };
      } catch (e: any) {
        return { ok: false, message: `保存 ${cfg.name} 失败：${e?.message || String(e)}` };
      }
    },
    async removeMcpServer(name) {
      const prev = get().prefs.mcp;
      const next = prev.filter((m) => !sameMcp(m.name, name));
      if (next.length === prev.length) return { ok: true, message: `列表里没有 ${name}` };
      try {
        await changeMcp(next);
        return { ok: true, message: `已删除 ${name}` };
      } catch (e: any) {
        return { ok: false, message: `删除 ${name} 失败：${e?.message || String(e)}` };
      }
    },
    setPick(p) {
      const pick = "folder" in p ? { ...p, noFolder: !p.folder && !!p.noFolder } : p;
      set(pick);
      save(pick);
    },
  };
}
