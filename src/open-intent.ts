import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useDrafts } from "./drafts";
import { IS_WIN } from "./paths";
import { useProject } from "./project/store";
import { normKey } from "./sidebar/tree";
import { useC2 } from "./store";

export interface OpenIntent {
  folder?: string | null;
  prompt?: string | null;
  warning?: string | null;
}

export function closeChatOverlays() {
  const s = useC2.getState();
  s.closeSettings();
  s.closeSearch();
  s.setShortcutsOpen(false);
  s.setBtwOpen(false);
  s.setCrossOpen(null);
  useProject.getState().closePage();
}

export async function applyOpenIntent({ folder, prompt, warning }: OpenIntent) {
  closeChatOverlays();
  const s = useC2.getState();
  s.newChat();
  if (folder) {
    const dir = IS_WIN ? folder.replace(/\//g, "\\") : folder;
    const key = normKey(dir);
    const allowed = () => useC2.getState().prefs.folders.some((f) => normKey(f) === key);
    if (!allowed()) await s.addAllowedFolder(dir, true);
    if (allowed()) s.setPick({ folder: dir });
  }
  if (warning) s.localNote(warning, "warn");
  if (prompt) {
    const scope = `${useC2.getState().prefs.active || ""}::__new__`;
    useDrafts.getState().setText(scope, (prev) => {
      if (!prev.trim()) return prompt;
      if (prev.trim() === prompt.trim() || prev.trimEnd().endsWith(`\n\n${prompt.trimEnd()}`)) return prev;
      return `${prev.trimEnd()}\n\n${prompt}`;
    });
  }
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLTextAreaElement>(".primary-pane .input-box textarea");
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });
}

export function watchOpenIntents() {
  const pending: OpenIntent[] = [];
  let active = true, ready = false, draining = false;
  const drain = async () => {
    if (!ready || draining || !useC2.getState().prefsLoaded) return;
    draining = true;
    try {
      while (active && pending.length) await applyOpenIntent(pending.shift()!);
    } finally {
      draining = false;
    }
  };
  const unsubscribe = useC2.subscribe((s, prev) => {
    if (s.prefsLoaded && !prev.prefsLoaded) void drain();
  });
  const listener = getCurrentWebviewWindow().listen<OpenIntent>("urd-open-intent", ({ payload }) => {
    pending.push(payload);
    void drain();
  });
  void listener.then(async () => {
    if (!active) return;
    // 取队列的 IPC 回来之前，热启动事件可能已经到了；冷启动的仍要排在前面。
    const initial = await invoke<OpenIntent[]>("take_open_intents");
    if (Array.isArray(initial)) pending.unshift(...initial);
    ready = true;
    await drain();
  }).catch(() => console.warn("无法读取打开请求"));
  return () => {
    active = false;
    unsubscribe();
    void listener.then((off) => off()).catch(() => {});
  };
}
