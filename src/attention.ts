// 界面第 7 批：DSH sound-cues（WebAudio 合成提示音，三档音量 + 试听）与 attention-notifications（200ms 合并后台系统通知，自动屏蔽底层 C2 重复提醒）。
import { isEmbedded, transport } from "./bridge";
import type { OpenTarget } from "./open-intent";

export type SoundLevel = "off" | "quiet" | "medium" | "loud";
export type MascotPos = "left" | "right" | "hidden";
export type CueKind = "done" | "attention";
export type AttentionEvent = "finished" | "permission" | "question" | "plan" | "error";

export interface AttentionPrefs {
  notifyEnabled: boolean;
  notifyDone: boolean;
  notifyAttention: boolean;
  /** 额度用到 80%、95% 时的系统通知（官方 0.1.61 的 ntf.quota） */
  notifyQuota: boolean;
  soundLevel: SoundLevel;
  mascotPos: MascotPos;
  mascotBubble: boolean;
  /** 气泡里各行开关（照 DSH mascot-bubble：每行能单独关，全关就不弹气泡） */
  mascotFiveHour: boolean;
  mascotWeek: boolean;
  mascotSession: boolean;
}

const KEY = "c2-refresh-attention";
const DEFAULTS: AttentionPrefs = {
  notifyEnabled: true,
  notifyDone: true,
  notifyAttention: true,
  notifyQuota: true,
  soundLevel: "medium",
  mascotPos: "hidden",
  mascotBubble: false,
  mascotFiveHour: true,
  mascotWeek: true,
  mascotSession: true,
};

const GAIN_MAP: Record<SoundLevel, number> = {
  off: 0,
  quiet: 0.25,
  medium: 0.55,
  loud: 0.9,
};
const HEADROOM = 0.55;

export function loadAttentionPrefs(): AttentionPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
    return { ...DEFAULTS, ...raw };
  } catch {
    return { ...DEFAULTS };
  }
}

const listeners = new Set<(p: AttentionPrefs) => void>();
let currentPrefs: AttentionPrefs = loadAttentionPrefs();

export function getAttentionPrefs(): AttentionPrefs {
  return currentPrefs;
}

export function subscribeAttentionPrefs(fn: (p: AttentionPrefs) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 内嵌在 C2.app 里时，由新界面负责通知和提示音，原窗口的不再响，免得每次响两下。
 * 原版 app.js 的 notify()、chime() 是顶层函数声明，挂在父窗口 window 上，app.js 每次调用都按名字去找，
 * 所以在父窗口把它们换掉就能让原版不出声。这样不改原版 prefs.notify，回退到原版界面时通知设置还是原样。
 * 原版的「连接断开」通知新界面没有，照旧交给原版。iframe 卸载时换回原函数。
 */
export function syncParentNotifyDedup(_p?: AttentionPrefs) {
  if (!isEmbedded) return;
  try {
    const pw = window.parent as any;
    if (pw.__c2uiAlertsTaken) return;
    const origNotify = pw.notify;
    const origChime = pw.chime;
    if (typeof origNotify !== "function" || typeof origChime !== "function") return;
    pw.notify = function (kind: string, body: string) {
      if (kind === "connection") return origNotify(kind, body);
    };
    pw.chime = function () {
      /* 新界面自己播提示音 */
    };
    pw.__c2uiAlertsTaken = true;
    window.addEventListener(
      "pagehide",
      () => {
        try {
          pw.notify = origNotify;
          pw.chime = origChime;
          pw.__c2uiAlertsTaken = false;
        } catch {
          /* */
        }
      },
      { once: true },
    );
  } catch {
    /* 原窗口未就绪时忽略，下次上报时再试 */
  }
}

export function saveAttentionPrefs(patch: Partial<AttentionPrefs>): AttentionPrefs {
  currentPrefs = { ...currentPrefs, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(currentPrefs));
  } catch {
    /* */
  }
  syncParentNotifyDedup(currentPrefs);
  listeners.forEach((fn) => fn(currentPrefs));
  return currentPrefs;
}

// ---- WebAudio 合成器（照 DSH features/sound-cues/synth.ts） ----
let audioCtx: AudioContext | null = null;
let unlocked = false;

function openAudio(): AudioContext | null {
  try {
    if (!audioCtx) {
      const ctor = window.AudioContext || (window as any).webkitAudioContext;
      if (!ctor) return null;
      audioCtx = new ctor();
    }
    if (audioCtx.state === "suspended") void audioCtx.resume();
    return audioCtx;
  } catch {
    return null;
  }
}

if (typeof document !== "undefined") {
  const unlock = () => {
    if (unlocked) return;
    unlocked = true;
    openAudio();
    document.removeEventListener("pointerdown", unlock, true);
    document.removeEventListener("keydown", unlock, true);
  };
  document.addEventListener("pointerdown", unlock, true);
  document.addEventListener("keydown", unlock, true);
}

function voice(
  ctx: AudioContext,
  dest: AudioNode,
  at: number,
  startHz: number,
  endHz: number,
  attack: number,
  decay: number,
  peak: number,
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(startHz, at);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, endHz), at + attack + decay);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), at + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
  osc.connect(gain).connect(dest);
  osc.start(at);
  osc.stop(at + attack + decay + 0.02);
}

let lastCueAt = 0;

/** 播放 WebAudio 合成提示音；level 可覆盖当前设置用于设置页试听。 */
export function playCue(kind: CueKind, level: SoundLevel = currentPrefs.soundLevel, force = false) {
  const g = GAIN_MAP[level];
  if (g <= 0) return;
  const now = Date.now();
  if (!force && now - lastCueAt < 1800) return;
  lastCueAt = now;

  const ctx = openAudio();
  if (!ctx) return;
  const at = ctx.currentTime + 0.01;
  const out = ctx.createGain();
  out.gain.value = g * HEADROOM;
  out.connect(ctx.destination);

  if (kind === "done") {
    // DSH SOUND_POP：三连下坠轻快泡泡音
    const blips: [number, number, number][] = [
      [0, 560, 0.9],
      [0.07, 500, 0.55],
      [0.145, 470, 0.3],
    ];
    for (const [offset, start, weight] of blips) {
      voice(ctx, out, at + offset, start, start * 0.55, 0.004, 0.09, 0.5 * weight);
    }
    return;
  }
  // DSH attention ping：清脆双泛音提醒
  voice(ctx, out, at, 760, 690, 0.002, 0.055, 0.72);
  voice(ctx, out, at, 1520, 1520, 0.002, 0.035, 0.16);
}

// ---- 后台系统通知（照 DSH features/attention-notifications/batch.ts：200ms 合并，需要处理优先于完成） ----
interface PendingNotice {
  target: OpenTarget;
  event: AttentionEvent;
  title: string;
  body: string;
}

let batchTimer: number | null = null;
let pendingNotice: PendingNotice | null = null;

function isBackground() {
  if (typeof document === "undefined") return false;
  try {
    const topDoc = isEmbedded ? window.parent.document : document;
    return topDoc.hidden || !topDoc.hasFocus();
  } catch {
    return document.hidden || !document.hasFocus();
  }
}

const PRIORITY: Record<AttentionEvent, number> = {
  finished: 1,
  error: 2,
  question: 3,
  plan: 3,
  permission: 4,
};

function flushNotice() {
  const next = pendingNotice;
  pendingNotice = null;
  batchTimer = null;
  if (!next || !isBackground()) return;
  // 我们自己播 WebAudio 提示音时关闭系统自带叮咚，避免双响
  const sysSound = currentPrefs.soundLevel === "off";
  transport
    .invoke("notify", { title: next.title, body: next.body, sound: sysSound, target: next.target })
    .catch(() => {});
}

if (typeof window !== "undefined") {
  const clearOnFocus = () => {
    if (!isBackground() && batchTimer !== null) {
      window.clearTimeout(batchTimer);
      batchTimer = null;
      pendingNotice = null;
    }
  };
  window.addEventListener("focus", clearOnFocus);
  document.addEventListener("visibilitychange", clearOnFocus);
}

/** 统一上报需要关注的事件：前台/后台按档位播提示音，后台经 200ms 合并窗口发系统通知。 */
export function reportAttention(event: AttentionEvent, body: string, title: string, target: OpenTarget) {
  const p = currentPrefs;
  syncParentNotifyDedup(p);

  const isDone = event === "finished";
  const cueKind: CueKind = isDone ? "done" : "attention";
  if (p.soundLevel !== "off") {
    if ((isDone && p.notifyDone) || (!isDone && p.notifyAttention)) {
      playCue(cueKind, p.soundLevel);
    }
  }

  if (!p.notifyEnabled || !isBackground()) return;
  if (isDone && !p.notifyDone) return;
  if (!isDone && !p.notifyAttention) return;

  if (!pendingNotice || PRIORITY[event] >= PRIORITY[pendingNotice.event]) {
    pendingNotice = { event, title, body, target };
  }
  if (batchTimer === null) {
    batchTimer = window.setTimeout(flushNotice, 200);
  }
}

/** 额度快用完：窗口在后台时发一条系统通知。不播我们自己的提示音（系统通知自带的声音照常，提示音调成「关」时也关掉）；
 *  不进合并窗口：和任务提醒不是一类事，不该互相顶掉。 */
export function reportQuota(body: string, account: string) {
  const p = currentPrefs;
  syncParentNotifyDedup(p); // 内嵌时原版自己也会提醒额度，换掉它的
  if (!p.notifyEnabled || !p.notifyQuota || !isBackground()) return;
  transport
    .invoke("notify", {
      title: "额度快用完",
      body,
      sound: p.soundLevel !== "off",
      target: { kind: "openSettings", account, tab: "account" },
    })
    .catch(() => {});
}

/** 供设置页点击「测试系统通知」验证链路。 */
export function sendTestNotification() {
  syncParentNotifyDedup(currentPrefs);
  playCue("done", currentPrefs.soundLevel === "off" ? "medium" : currentPrefs.soundLevel, true);
  return transport
    .invoke("notify", {
      title: "Urd",
      body: "这是一条测试通知：后台任务完成或需要批准时会收到类似提醒。",
      sound: currentPrefs.soundLevel === "off",
    })
    .catch(() => {});
}
