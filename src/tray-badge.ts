import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useOutbox } from "./cloud/send";
import { onSchedules } from "./core/auto";
import { getBlockingCount, toggleInbox, useInbox } from "./inbox";
import { subscribeSelfCheck } from "./selfcheck";
import { useC2 } from "./store";

export function watchTrayBadge(popout: boolean) {
  if (popout) return;
  let active = true,
    timer: number | undefined,
    last: number | undefined;
  const schedule = () => {
    // 后台窗口也要更新；从第一次变化开始合批，避免连续事件一直推迟同步。
    if (timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      const blocking = getBlockingCount();
      if (blocking === last) return;
      last = blocking;
      void invoke("set_attention_badge", { blocking }).catch((e) => {
        if (last === blocking) last = undefined;
        console.warn("[tray]", e);
      });
    }, 50);
  };
  const off = [
    useC2.subscribe((s, prev) => {
      if (
        s.sessions !== prev.sessions ||
        s.consents !== prev.consents ||
        s.awaitingSessions !== prev.awaitingSessions ||
        s.prefs.active !== prev.prefs.active
      )
        schedule();
    }),
    useOutbox.subscribe(schedule),
    onSchedules(schedule),
    subscribeSelfCheck(schedule),
    useInbox.subscribe((s, prev) => {
      if (s.dismissed !== prev.dismissed) schedule();
    }),
  ];
  const listener = getCurrentWebviewWindow().listen("urd-tray-open-inbox", () => {
    if (active && !useInbox.getState().open) toggleInbox();
  });
  schedule();
  return () => {
    active = false;
    clearTimeout(timer);
    off.forEach((stop) => stop());
    void listener.then((stop) => stop()).catch(() => {});
  };
}
