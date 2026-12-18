import { transport } from "../bridge";
import { isChangeRecord, putActivity, type ActivityRecord } from "../activity";
import * as native from "../native";
import { FILE_MANAGER, joinPath } from "../paths";
import type { C2State, SetC2, GetC2 } from "./types";
import { cloudFiles, folderOf } from "./selectors";
import { type PanelTab, openTabs } from "./panel-tabs";
import { save, saved } from "./local-cache";

type Slice = Pick<
  C2State,
  | "panelOpen"
  | "panelTab"
  | "panelTabs"
  | "panelWidth"
  | "panelTurn"
  | "showTurn"
  | "panelFile"
  | "panelFileLine"
  | "unseen"
  | "setPanel"
  | "togglePanel"
  | "setPanelTab"
  | "closePanelTab"
  | "setPanelWidth"
  | "openPanelFile"
  | "closePanelFile"
  | "undoChange"
  | "undoAllChanges"
  | "changesSince"
  | "restoreSince"
  | "runPanelShell"
  | "openInEditor"
  | "revealInFinder"
>;

export function createPanelSlice(
  set: SetC2,
  get: GetC2,
  appendActivity: (record: Omit<ActivityRecord, "id">) => void,
): Slice {
  const { invoke } = transport;
  return {
    panelOpen: !!saved.panelOpen,
    panelTab: (saved.panelTab as PanelTab) || "changes",
    panelTabs: openTabs(saved),
    panelWidth: Number(saved.panelWidth) || 400,
    panelTurn: null,
    panelFile: null,
    panelFileLine: null,
    unseen: { changes: 0, output: 0 },
    setPanel(open) {
      save({ panelOpen: open });
      set((s) => {
        const unseen = { ...s.unseen };
        const shown = open && s.panelTabs.includes(s.panelTab) ? s.panelTab : "";
        if (shown === "changes" || shown === "output") unseen[shown] = 0;
        return { panelOpen: open, unseen };
      });
    },
    togglePanel() {
      get().setPanel(!get().panelOpen);
    },
    setPanelTab(tab) {
      const panelTabs = openTabs({ panelTabs: [...get().panelTabs, tab] });
      save({ panelTab: tab, panelTabs });
      set((s) => {
        const unseen = { ...s.unseen };
        if (s.panelOpen && tab === "changes") unseen.changes = 0;
        if (s.panelOpen && tab === "output") unseen.output = 0;
        return { panelTab: tab, panelTabs, unseen };
      });
    },
    closePanelTab(tab) {
      const { panelTabs: was, panelTab, setPanelTab } = get();
      const i = was.indexOf(tab),
        panelTabs = was.filter((t) => t !== tab);
      save({ panelTabs });
      set({ panelTabs });
      if (tab === panelTab && panelTabs.length) setPanelTab(panelTabs[Math.min(i, panelTabs.length - 1)]);
    },
    setPanelWidth(w) {
      const clamped = Math.round(Math.max(300, Math.min(window.innerWidth * 0.65, w)));
      save({ panelWidth: clamped });
      set({ panelWidth: clamped });
    },
    async openPanelFile(rel, line = null) {
      let clean = String(rel || "")
        .replace(/:\d+(:\d+)?$/, "")
        .replace(/^\.\//, "");
      const root = folderOf(get());
      if (!clean || !root) return;
      try {
        const hits = await invoke<string[]>("find_file", { root, rel: clean });
        if (Array.isArray(hits) && hits.length === 1) clean = hits[0];
      } catch {
        /* */
      }
      // 文件页停在云端时看不到本机文件，切回本机
      const state = get();
      if (folderOf(state) !== root) return;
      if (cloudFiles(state)) void state.setLocalPref("filesPlace", "pc");
      get().setPanelTab("files");
      save({ panelOpen: true });
      set({ panelOpen: true, panelFile: clean, panelFileLine: line ?? null });
    },
    showTurn(turn) {
      set({ panelTurn: turn });
      if (!turn) return;
      get().setPanel(true);
      get().setPanelTab("changes");
    },
    closePanelFile() {
      set({ panelFile: null, panelFileLine: null });
    },
    async undoChange(id, quiet) {
      const s = get();
      const rec = s.activities.find((a) => a.id === id);
      if (!rec || !rec.path || rec.undone || !rec.ok || rec.cut) return false;
      const root = rec.root || folderOf(s);
      try {
        await invoke("undo_change", {
          root,
          rel: rec.path,
          old: rec.old == null ? null : rec.old,
          new: rec.new,
          edit: rec.tool === "fs_edit",
          all: !!rec.all,
        });
        const updated: ActivityRecord = { ...rec, undone: true };
        set((st) => ({ activities: st.activities.map((x) => (x.id === id ? updated : x)) }));
        putActivity(updated).catch(() => {});
        return true;
      } catch (e: any) {
        if (!quiet) get().localNote(`撤销 ${rec.path} 失败：${e?.message || String(e)}`, "err");
        return false;
      }
    },
    async undoAllChanges(ids, session) {
      let ok = 0,
        failed = 0;
      for (const id of ids) {
        if (await get().undoChange(id, true)) ok++;
        else {
          failed++;
          break;
        }
      }
      if (failed) {
        const text = `已撤销 ${ok} 处改动，遇到冲突停下。`;
        if (session) get().localNoteFor(session, text, "err");
        else get().localNote(text, "err");
      }
      return { ok, failed };
    },
    changesSince(session, atMs) {
      const s = get();
      const curRoot = folderOf(s);
      return s.activities
        .filter((a) => {
          if (!isChangeRecord(a) || !a.ok || a.cut || a.undone || a.at < atMs) return false;
          if (a.conv) return a.conv === session;
          return !!curRoot && a.root === curRoot;
        })
        .reverse();
    },
    async restoreSince(session, atMs) {
      const list = get().changesSince(session, atMs);
      if (!list.length) return true;
      const { ok, failed } = await get().undoAllChanges(list.map((a) => a.id));
      get().localNote(
        failed ? `已恢复 ${ok} 处文件改动，部分未能恢复。` : `已恢复 ${ok} 处文件改动。`,
        failed ? "err" : undefined,
      );
      return !failed;
    },
    async runPanelShell(command) {
      const root = folderOf(get());
      if (!root) {
        get().localNote("先选一个项目文件夹，命令会在那里运行。", "warn");
        return;
      }
      const cmd = command.trim();
      if (!cmd) return;
      try {
        const r = await invoke<{ code: number | null; out: string }>(
          "run_shell",
          { root, command: cmd },
          10 * 60 * 1000,
        );
        appendActivity({
          tool: "local_shell",
          root,
          command: cmd,
          ok: true,
          code: r?.code ?? 0,
          stdout: String(r?.out || ""),
          at: Date.now(),
          conv: get().current || undefined,
        });
      } catch (e: any) {
        appendActivity({
          tool: "local_shell",
          root,
          command: cmd,
          ok: false,
          error: e?.message || String(e),
          at: Date.now(),
          conv: get().current || undefined,
        });
      }
    },
    async openInEditor(rel, line = null, target) {
      const root = target?.root ?? folderOf(get());
      if (!root || !rel) return;
      try {
        await invoke("open_in_editor", { editor: get().prefs.editor || "vscode", root, rel, line });
      } catch (e: any) {
        const message = `用编辑器打开失败：${e?.message || String(e)}`;
        if (target) get().localNoteFor(target.session, message, "err");
        else get().localNote(message, "err");
      }
    },
    async revealInFinder(rel) {
      const root = folderOf(get());
      if (!root) return;
      try {
        await native.call("ws.reveal", { path: rel ? joinPath(root, rel) : root });
      } catch (e: any) {
        get().localNote(`在 ${FILE_MANAGER} 中显示失败：${e?.message || String(e)}`, "err");
      }
    },
  };
}
