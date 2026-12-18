import { invoke } from "@tauri-apps/api/core";
import { isShell } from "./bridge";
import { isPopout } from "./popout-link";
import { selfCheckSnapshot, subscribeSelfCheck, type SelfCheckState } from "./selfcheck";
import { useC2 } from "./store";
import { sessionOnComputer } from "./store/selectors";
import { useUiPrefs } from "./ui-prefs";

export const LEASE_TTL_MS = 90_000;
export const RENEW_INTERVAL_MS = 25_000;

function hasLocalRunningWork(c2: ReturnType<typeof useC2.getState>, sc: SelfCheckState) {
  return (
    (c2.status !== "stopped" && c2.sessions.some((c) => c.running && sessionOnComputer(c2, c))) ||
    c2.shell.some((c) => c.running && !c.cloud) ||
    Object.values(sc.running).some(Boolean)
  );
}

export function watchKeepAwake() {
  if (!isShell || isPopout) return () => {};
  let timer: number | undefined;
  const renew = () => {
    void invoke("keepawake_lease", { ttlMs: LEASE_TTL_MS }).catch(() => {});
  };
  const release = () => {
    if (timer === undefined) return;
    window.clearInterval(timer);
    timer = undefined;
    void invoke("keepawake_release").catch(() => {});
  };
  const sync = () => {
    if (!useUiPrefs.getState().keepAwake || !hasLocalRunningWork(useC2.getState(), selfCheckSnapshot())) {
      release();
    } else if (timer === undefined) {
      renew();
      timer = window.setInterval(renew, RENEW_INTERVAL_MS);
    }
  };
  const visible = () => {
    if (!document.hidden && timer !== undefined) renew();
  };
  const offC2 = useC2.subscribe((s, prev) => {
    if (s.sessions !== prev.sessions || s.shell !== prev.shell || s.status !== prev.status) sync();
  });
  const offChecks = subscribeSelfCheck(sync);
  const offPrefs = useUiPrefs.subscribe((s, prev) => {
    if (s.keepAwake !== prev.keepAwake) sync();
  });
  document.addEventListener("visibilitychange", visible);
  sync();
  return () => {
    offC2();
    offChecks();
    offPrefs();
    document.removeEventListener("visibilitychange", visible);
    release();
  };
}
