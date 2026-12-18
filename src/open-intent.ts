import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { IMAGE_LIMIT, shrinkToSend } from "./attach/image";
import { asDraftImg, useDrafts, type DraftImg } from "./drafts";
import { closeChatOverlays, focusInbox, openInboxChat } from "./inbox";
import { IS_WIN } from "./paths";
import { normKey } from "./sidebar/tree";
import { useC2, type SettingsTab } from "./store";

export type OpenTarget =
  | { kind: "focusSession"; account: string; session: string }
  | { kind: "openInbox"; account: string; consent?: string }
  | { kind: "openSettings"; account: string; tab: SettingsTab };

export interface OpenIntent {
  target?: OpenTarget;
  folder?: string | null;
  prompt?: string | null;
  images?: string[];
  warning?: string | null;
}

export async function applyOpenIntent({ folder, prompt, warning, target, images }: OpenIntent) {
  if (target) {
    const s = useC2.getState();
    if (target.account !== s.prefs.active) return;
    switch (target.kind) {
      case "focusSession":
        return openInboxChat(target.session);
      case "openInbox":
        return focusInbox(target.consent ? `consent:${target.consent}` : "");
      case "openSettings":
        closeChatOverlays();
        return s.openSettings(target.tab);
    }
  }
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
  const scope = `${useC2.getState().prefs.active || ""}::__new__`;
  if (images?.length) {
    const added: DraftImg[] = [];
    let unreadable = false;
    for (const path of images) {
      try {
        const raw = await invoke<ArrayBuffer>("quick_entry_read", { path });
        await invoke("quick_entry_delete", { path }).catch(() => s.localNote("临时图片未能清理", "warn"));
        added.push(asDraftImg(await shrinkToSend(new Uint8Array(raw), "image/png")));
      } catch {
        unreadable = true;
      }
    }
    if (unreadable) s.localNote("有图片无法读取，未附上", "warn");
    const drafts = useDrafts.getState();
    const room = Math.max(0, IMAGE_LIMIT - (drafts.buckets[scope]?.imgs.length ?? 0));
    if (added.length > room) s.localNote(`一条消息最多带 ${IMAGE_LIMIT} 张图，超出的图片未附上`, "warn");
    if (room && added.length) drafts.setImgs(scope, (prev) => [...prev, ...added.slice(0, room)]);
  }
  if (prompt) {
    useDrafts.getState().setText(scope, (prev) => {
      if (!prev.trim()) return prompt;
      if (prev.trim() === prompt.trim() || prev.trimEnd().endsWith(`\n\n${prompt.trimEnd()}`)) return prev;
      return `${prev.trimEnd()}\n\n${prompt}`;
    });
  }
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLTextAreaElement>(".primary-pane .input-box textarea");
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  });
}

export function watchOpenIntents() {
  const pending: OpenIntent[] = [];
  let active = true,
    ready = false,
    draining = false;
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
  void listener
    .then(async () => {
      if (!active) return;
      // 取队列的 IPC 回来之前，热启动事件可能已经到了；冷启动的仍要排在前面。
      const initial = await invoke<OpenIntent[]>("take_open_intents");
      if (Array.isArray(initial)) pending.unshift(...initial);
      ready = true;
      await drain();
    })
    .catch(() => console.warn("无法读取打开请求"));
  return () => {
    active = false;
    unsubscribe();
    void listener.then((off) => off()).catch(() => {});
  };
}
