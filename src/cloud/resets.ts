// C2 Cloud：免费限额重置（limit_resets / limit_reset_use）、到期日剩余时间、消耗速度预测、新对话快捷模板（对应原版 app.js）。
import { create } from "zustand";
import { control } from "../bridge";

export interface ResetGrant {
  id: string;
  label?: string;
  ends_at?: string;
  left: number;
  total: number;
  paused?: boolean;
  usable_now?: boolean;
  needs_limit?: boolean;
}

interface ResetsState {
  grants: ResetGrant[];
  busy: boolean;
}

export const useResets = create<ResetsState>(() => ({ grants: [], busy: false }));

const USED_MSG: Record<string, string> = {
  reset: "已重置，额度已恢复。",
  already_used: "这次重置已经用过了。",
  not_limited: "额度还没用到上限，现在不需要重置。",
  cooldown: "刚重置过，稍后才能再用。",
  ineligible: "这个账户现在不能用免费重置。",
};

export const isResetEvent = (kind: unknown) => kind === "limit_resets" || kind === "limit_resets_error";

export function onResetEvent(kind: string, text: string, notify: (msg: string, tone?: "err") => void) {
  useResets.setState({ busy: false });
  if (kind === "limit_resets_error") return;
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    return;
  }
  const grants: ResetGrant[] = Array.isArray(data?.grants) ? data.grants : [];
  useResets.setState({ grants });
  const used = data?.used?.result;
  if (used) {
    const msg = USED_MSG[used] || "官方暂时不让用这次重置，请稍后再试。";
    notify(msg, used === "reset" ? undefined : "err");
  }
}

export function fetchResets() {
  control({ t: "limit_resets" }).catch(() => {});
}

export function useGrant(grantId: string) {
  useResets.setState({ busy: true });
  control({ t: "limit_reset_use", grant_id: grantId }).catch(() => useResets.setState({ busy: false }));
}

export function resetResets() {
  useResets.setState({ grants: [], busy: false });
}

/** 账号到期日后面显示的「剩 X 天 / 剩 X 小时 Y 分 / 已到期」（照原版 app.js:615）。 */
export function expiryLeft(expiresAt: number, now = Date.now()): { text: string; tone: "" | "warn" | "bad" } {
  const s = expiresAt - now / 1000;
  if (s <= 0) return { text: "已到期", tone: "bad" };
  const tone = s < 7 * 86400 ? "warn" : "";
  if (s >= 2 * 86400) return { text: `剩 ${Math.floor(s / 86400)} 天`, tone };
  return { text: `剩 ${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`, tone };
}

type DayStore = Pick<Storage, "getItem" | "setItem">;
/** 账号三天内到期：每个账号一天提醒一次（照官方 0.1.51 的 remindExpiry）。该提醒时返回那句话并记下今天，否则返回空串。 */
export function expiryReminder(
  u: { expires_at?: number; label?: string } | null | undefined,
  now = Date.now(),
  store: DayStore = localStorage,
): string {
  const e = Number(u?.expires_at) || 0,
    s = e - now / 1000;
  if (!e || s <= 0 || s > 3 * 86400) return "";
  const key = "c2desk-exp-remind." + (u?.label || ""),
    today = new Date(now).toDateString();
  try {
    if (store.getItem(key) === today) return "";
    store.setItem(key, today);
  } catch {
    return "";
  }
  const when = new Date(e * 1000).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `C2 账号将在 ${when} 到期（还剩约 ${Math.max(1, Math.ceil(s / 86400))} 天），到期后就不能用了。请及时续期，也可以联系代理或客服。`;
}

const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 某个时刻：同一天写 HH:MM，跨天写 周X HH:MM。 */
export function atText(sec: number, now = Date.now()): string {
  const at = new Date(sec * 1000);
  const hh = String(at.getHours()).padStart(2, "0");
  const mm = String(at.getMinutes()).padStart(2, "0");
  return at.toDateString() === new Date(now).toDateString() ? `${hh}:${mm}` : `${WEEKDAY[at.getDay()]} ${hh}:${mm}`;
}

/** 5 小时窗口的消耗速度预测：照现在的速度，重置前就会用完的时刻。 */
export function paceText(forecastSec: number, now = Date.now()): string {
  if (!forecastSec || forecastSec * 1000 <= now) return "";
  return `照现在的速度，约 ${atText(forecastSec, now)} 用完`;
}

/** 5 小时窗口到重置时不会用完：照现在的速度，重置时用到百分之几（0.1.61 的 forecast_pct）。 */
export function paceAtText(pct: unknown): string {
  return typeof pct === "number" && Number.isFinite(pct) ? `照现在的速度，重置时约用到 ${Math.round(pct)}%` : "";
}

const WEEK = 7 * 86400;
/**
 * 每周窗口用得比时间过得快：照到现在的速度，在重置前哪天用完（照官方 0.1.61 的 weekPace）。
 * 本周过了不到一成、用量不到 5%、或照这个速度到重置也用不完，都不说，免得一个忙碌的上午就报警。
 */
export function weekPace(
  w: { name: string; resets_at: number; reset?: boolean },
  usedPct: number,
  now = Date.now(),
): string {
  const t = now / 1000;
  if (w.reset || !/^seven_day/.test(w.name) || w.name === "seven_day_oauth_apps" || !w.resets_at || w.resets_at <= t)
    return "";
  const start = w.resets_at - WEEK,
    gone = (t - start) / WEEK;
  if (gone < 0.1 || gone > 1 || usedPct < 5) return "";
  const runsOut = start + ((t - start) * 100) / usedPct;
  if (runsOut >= w.resets_at) return "";
  return `本周过了 ${Math.round(gone * 100)}%，已用 ${Math.round(usedPct)}%：照这个速度约 ${atText(Math.max(t, runsOut), now)} 用完`;
}

/** 额度快用完的提醒记在这里：哪个窗口提醒到了哪一档、到什么时候作废（重置时间） */
const ALERTS_KEY = "c2desk-quota-alerts";
/** 额度窗口的中文名，照官方 qname：按模型分的周额度写成「本周（opus）」；第三方应用那一项不提 */
export function quotaName(n: string): string | null {
  if (n === "five_hour") return "5 小时";
  if (n === "seven_day") return "本周";
  if (n === "seven_day_overage_included") return "本周 Fable（订阅内）";
  if (n === "seven_day_oauth_apps") return null;
  return n.startsWith("seven_day_") ? `本周（${n.slice(10)}）` : n;
}

/**
 * 5 小时、每周窗口过 80% 提醒一次，过 95% 再提醒一次（照官方 0.1.61 的 quotaAlerts）。
 * 同一窗口同一档只提醒一次，重启后也不重复；窗口重置后作废，下一个窗口重新算。
 * me 是 C2 账号（usage.me），who 是助手名，label 区分 Gemini 的模型组。返回这次要提醒的话，由调用方发通知。
 */
export function quotaAlerts(
  me: string,
  who: string,
  rows: { name: string; label?: string; utilization: number; resets_at: number; reset?: boolean }[],
  now = Date.now(),
  store: Pick<Storage, "getItem" | "setItem"> = localStorage,
): string[] {
  let told: Record<string, { level: number; until: number }> = {};
  try {
    told = JSON.parse(store.getItem(ALERTS_KEY) || "{}") || {};
  } catch {
    /* 坏了就从头记 */
  }
  const t = now / 1000,
    out: string[] = [];
  let changed = false;
  for (const [k, v] of Object.entries(told))
    if (!(v?.until > t)) {
      delete told[k];
      changed = true;
    }
  for (const w of rows) {
    if (w.reset || !w.resets_at || w.resets_at <= t) continue;
    if (!(w.name === "five_hour" || /^seven_day/.test(w.name)) || !quotaName(w.name)) continue;
    const level = w.utilization >= 95 ? 2 : w.utilization >= 80 ? 1 : 0;
    const key = [me, who, w.name, w.label || "", w.resets_at].join("|");
    if (!level || (told[key]?.level ?? 0) >= level) continue;
    told[key] = { level, until: w.resets_at };
    changed = true;
    const name = w.label || quotaName(w.name) || w.name;
    out.push(`${who} ${name} 已用 ${Math.round(w.utilization)}%，${atText(w.resets_at, now)} 重置`);
  }
  if (changed)
    try {
      store.setItem(ALERTS_KEY, JSON.stringify(told));
    } catch {
      /* 存不下就算了 */
    }
  return out;
}

/** 新对话空白页快捷模板（C2 Cloud，照原版 app.js:2116）。点一下放进输入框，并选中第一个【…】。 */
export const CLOUD_TEMPLATES: [string, string][] = [
  [
    "写周报",
    "帮我写一份本周工作周报。我这周做了：【在这里列出要点】。按“完成 / 进行中 / 下周计划 / 需要协助”分段，语气简洁专业。",
  ],
  [
    "修网站问题",
    "我的网站有个问题：【描述看到的现象，附上网址或项目文件夹】。请先找出原因，告诉我打算怎么改，等我同意后再动手。",
  ],
  [
    "做一个网页",
    "帮我做一个单页网站，用来【用途，比如个人作品集 / 活动报名】。要好看，手机上也好用，做完告诉我怎么预览。",
  ],
  ["分析表格", "我上传了一个表格【文件名】。请读懂它，告诉我关键数字和趋势，画几张图，把结果存成一个文件给我。"],
  [
    "整理文件",
    "帮我整理【文件夹】里的文件：按类型和日期归类，重名或重复的告诉我，不要删除任何东西。先给我看整理计划。",
  ],
  ["审查代码", "请审查这个项目最近的改动：找出 bug、安全问题和可以简化的地方，按严重程度排序。先不要改代码。"],
];
