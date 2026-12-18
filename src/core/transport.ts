import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { C2Info, C2Transport, ConnState } from "../bridge";

type Prefs = Record<string, any>;
let prefs: Prefs | null = null;
export const readCorePrefs = () => prefs;
export async function writeCorePrefs(patch: Prefs) {
  prefs = await invoke<Prefs>("core_prefs", { patch });
  return true;
}

/** 壳自己的 Tauri 事件（拖放文件 tauri://drag-drop 等）直接听本窗口。每种只订一次，收到后由 emit 分给各处。 */
function tauriEvents(emit: (name: string, payload: unknown) => void) {
  const subs = new Set<string>();
  return (name: string) => {
    if (!name.startsWith("tauri://") || subs.has(name)) return;
    subs.add(name);
    void getCurrentWebviewWindow()
      .listen(name, (e) => emit(name, e.payload))
      .catch(() => subs.delete(name));
  };
}

export interface CoreEvent {
  generation: number;
  seq: number;
  name: string;
  payload: any;
}
type CoreSnapshot = { version?: string; generation: number; seq: number; events: CoreEvent[]; outbox: unknown[] };
export function createCoreTransport(): C2Transport {
  const handlers = new Map<string, Set<(v: unknown) => void>>();
  const listeners = new Set<(s: ConnState, detail?: string) => void>();
  let state: ConnState = "connecting",
    started = false,
    generation = 0,
    lastSeq = 0;
  let detail: string | undefined,
    listening = false,
    early: CoreEvent[] | null = null;
  const infoListeners = new Set<(i: C2Info) => void>();
  let info: C2Info | null = null;
  // 一个订阅者抛错不拖累别的，也不能让握手停在半路
  const emit = (name: string, value: unknown) =>
    handlers.get(name)?.forEach((f) => {
      try {
        f(value);
      } catch (e) {
        console.error(name, e);
      }
    });
  const subTauri = tauriEvents(emit);
  const change = (s: ConnState, why?: string) => {
    state = s;
    detail = why;
    listeners.forEach((f) => f(s, why));
  };
  const dispatch = (e: CoreEvent) => {
    if (e.generation < generation || e.seq <= lastSeq) return;
    lastSeq = e.seq;
    generation = e.generation;
    emit(e.name, e.payload);
  };
  async function connect() {
    early = [];
    let snap: CoreSnapshot;
    try {
      if (!listening) {
        await getCurrentWebviewWindow().listen<CoreEvent>("core-event", ({ payload }) => {
          if (early) early.push(payload);
          else if (state === "ready") dispatch(payload);
        });
        listening = true;
      }
      const loaded = await invoke<Prefs | null>("core_prefs");
      snap = await invoke<CoreSnapshot>("core_snapshot");
      prefs = loaded;
    } catch (e) {
      early = null;
      started = false;
      change("disconnected", (e instanceof Error ? e.message : String(e || "")) || "内置核心事件通道初始化失败");
      return;
    }
    generation = snap.generation;
    info = { version: snap.version || "", tested: true };
    infoListeners.forEach((f) => f(info!));
    // Snapshot is authoritative for state and unanswered questions. During the
    // handshake preserve transient messages the snapshot cannot contain.
    const buffered = early.filter(
      (e) =>
        e.seq > snap.seq || ["c2ly-chat", "c2ly-activity", "c2ly-update", "c2ly-log", "c2ly-desktop"].includes(e.name),
    );
    const events = new Map([...snap.events, ...buffered].map((e) => [e.seq, e]));
    early = null;
    emit("core-outbox", snap.outbox);
    change("ready");
    for (const e of [...events.values()].sort((a, b) => a.seq - b.seq)) dispatch(e);
    lastSeq = Math.max(lastSeq, snap.seq);
  }
  return {
    start() {
      if (started) return;
      started = true;
      if (state !== "connecting") change("connecting");
      void connect();
    },
    async invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
      if (cmd === "__prefs") {
        if (!prefs) throw new Error("请先载入连接设置");
        return { "c2ly-prefs": JSON.stringify(prefs) } as T;
      }
      if (cmd === "consent_reply") return invoke<T>(cmd, { ...args, id: Number(args.id) });
      if (cmd === "open_url") return invoke<T>("plugin:opener|open_url", args);
      return invoke<T>(cmd, args);
    },
    on(name, h) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name)!.add(h);
      subTauri(name);
      return () => {
        handlers.get(name)?.delete(h);
      };
    },
    onConn(f) {
      listeners.add(f);
      f(state, detail);
      return () => {
        listeners.delete(f);
      };
    },
    onInfo(f) {
      infoListeners.add(f);
      if (info) f(info);
      return () => {
        infoListeners.delete(f);
      };
    },
    state: () => state,
  };
}
