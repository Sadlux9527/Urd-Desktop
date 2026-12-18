import { useSyncExternalStore } from "react";
import { motionMs } from "./motion";

// 外观偏好：配色、浅深（切换时一帧换完，照 DSH theme-flip）、自定义颜色覆写与 WCAG 对比度检查、三种字体角色、动效档位、页面缩放、界面字号。
// 色值在 tokens.css（tools/gen-tokens.mjs 从 DSH 生成）和 styles/palette-urd.css（Urd 配色），这里只往 <html> 上写属性和覆写变量。

export interface Palette {
  id: string;
  name: string;
  accent: string;
  /** 4 个重叠色点：强调色、浅色画布、深色画布、代码墨色（照 DSH settings-brand.css） */
  swatches: [string, string, string, string];
}

export const PALETTES: Palette[] = [
  { id: "claude", name: "Claude", accent: "#d97757", swatches: ["#d97757", "#ffffff", "#191919", "#161616"] },
  { id: "urd", name: "Urd", accent: "#4f45b0", swatches: ["#4f45b0", "#e0b04f", "#ffffff", "#17171d"] },
  { id: "deepseek", name: "DeepSeek", accent: "#4d6bfe", swatches: ["#4d6bfe", "#fbfcff", "#13161d", "#0f1115"] },
  { id: "parchment", name: "羊皮纸", accent: "#b5673a", swatches: ["#b5673a", "#f7f1e3", "#1d1a16", "#2a241c"] },
  { id: "forest", name: "森林", accent: "#3f8f6f", swatches: ["#3f8f6f", "#f7fbf7", "#151a17", "#14201a"] },
  { id: "dusk", name: "暮色", accent: "#8a6ae6", swatches: ["#8a6ae6", "#faf8ff", "#18161f", "#17132a"] },
  { id: "rose", name: "蔷薇", accent: "#d4577c", swatches: ["#d4577c", "#fdf1f2", "#1d1618", "#24141a"] },
];

export type Appearance = "system" | "light" | "dark";
export type Motion = "system" | "reduced" | "always";
export type UiFont = "default" | "system" | "inter";
export type ProseFont = "serif" | "serif-song" | "sans" | "system";
export type CodeFont = "anthropic" | "jetbrains" | "system";
export type BrandMode = "default" | "hidden" | "custom";

export interface CustomColors {
  accent?: string;
  canvas?: string;
  ink?: string;
  codeInk?: string;
  link?: string;
}

export interface Theme {
  palette: string;
  appearance: Appearance;
  motion: Motion;
  zoom: number;
  fontScale: number;
  uiFont: UiFont;
  proseFont: ProseFont;
  codeFont: CodeFont;
  custom: CustomColors;
  /** 品牌栏：默认 Urd、隐藏、或自定义名称与图标（DSH brand） */
  brandMode?: BrandMode;
  brandName?: string;
  brandIcon?: string;
}

const KEY = "c2-refresh-theme";
const DEFAULT: Theme = {
  palette: "urd",
  appearance: "system",
  motion: "system",
  zoom: 1,
  fontScale: 1,
  uiFont: "default",
  proseFont: "sans",
  codeFont: "anthropic",
  custom: {},
};

const UI_FONTS: Record<UiFont, string | null> = {
  default: null,
  system: `-apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC','Hiragino Sans GB',sans-serif`,
  inter: `'Claude Style Inter',-apple-system,'PingFang SC',sans-serif`,
};

/**
 * 「衬线 + 中文宋体」：Anthropic 衬线只有拉丁字母，中文交给 styles.css 里的 "C2 CJK Serif"（只管汉字和中文标点，
 * 先思源宋体后系统宋体）；它没认上时再按族名找一遍，最后才退回苹方。设置页的预览也用这一串。
 */
export const PROSE_SONG_STACK = `'Anthropic Serif Web Text','Anthropic Serif','Claude Style Noto Serif','Claude Style Symbols','C2 CJK Serif','Source Han Serif SC VF','Source Han Serif SC','Noto Serif SC','Noto Serif CJK SC','Songti SC','STSong','PingFang SC',serif`;

const PROSE_FONTS: Record<ProseFont, string | null> = {
  serif: null,
  "serif-song": PROSE_SONG_STACK,
  sans: `var(--font-ui)`,
  system: `-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB',sans-serif`,
};

const CODE_FONTS: Record<CodeFont, string | null> = {
  anthropic: null,
  jetbrains: `'JetBrains Mono',ui-monospace,'SF Mono',Menlo,monospace`,
  system: `ui-monospace,'SF Mono',Menlo,Monaco,monospace`,
};

/** 这两项的默认值后来换过。老用户（存过主题设置但里面没有这两项，或者从没存过）照当时的默认来 */
const DEFAULT_WHEN_SAVED: Pick<Theme, "palette" | "proseFont"> = { palette: "claude", proseFont: "serif" };
/** 0.4.2 及以前平时用着就会留下的记录。有这些、却没有主题记录的，是从没动过主题设置的老用户 */
const OLD_TRACES = [
  "c2-refresh-sessions-v1",
  "c2-refresh-usage",
  "c2-refresh",
  "c2-refresh-side",
  "c2desk-login-day",
  "c2-refresh-attention",
];

export function loadTheme(): Theme {
  try {
    let saved = localStorage.getItem(KEY);
    if (saved === null) {
      // 第一次读主题：按新装还是老用户定下这两项并存下来。不存的话，新装的用过一阵也会留下上面那些记录，下次就被当成老用户
      const old = OLD_TRACES.some((k) => localStorage.getItem(k) !== null);
      saved = JSON.stringify(old ? DEFAULT_WHEN_SAVED : { palette: DEFAULT.palette, proseFont: DEFAULT.proseFont });
      try {
        localStorage.setItem(KEY, saved);
      } catch {
        /* 存不下就只管这次 */
      }
    }
    const raw = JSON.parse(saved);
    // 剔除已下架的壁纸大字段，避免旧配置中的 base64 data URL 反复序列化占用配额
    const { wallpaper: _w, wallpaperOpacity: _wo, wallpaperBlur: _wb, ...rest } = raw || {};
    if (rest.brandMode === "claude") rest.brandMode = "default";
    return { ...DEFAULT, ...DEFAULT_WHEN_SAVED, ...rest, custom: { ...(rest.custom || {}) } };
  } catch {
    return { ...DEFAULT, custom: {} };
  }
}

const darkMedia = matchMedia("(prefers-color-scheme: dark)");
const reduceMedia = matchMedia("(prefers-reduced-motion: reduce)");
let flipTimer = 0;
let flipSweep = 0;

// 换配色时会变的绘制属性；只取消这些过渡，transform / opacity 的悬停反馈照常跑。
const FLIP_PROPS = new Set([
  "border-color",
  "border",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "box-shadow",
  "color",
  "background-color",
  "background",
  "background-image",
  "outline-color",
  "fill",
  "stroke",
  "text-decoration-color",
  "caret-color",
]);

function cancelFlipTransitions() {
  for (const a of document.getAnimations()) {
    if (a instanceof CSSTransition && FLIP_PROPS.has(a.transitionProperty)) a.cancel();
  }
}

/** DSH theme-flip：浅深 / 配色一帧换完。先挂标记压掉所有过渡（styles.css），
 *  再强制重算样式，把已经起跑的颜色过渡当场取消，后两帧再扫一遍；标记 fade（300ms）后撤掉。 */
function beginThemeFlip(root: HTMLElement) {
  root.dataset.themeFlip = "1";
  clearTimeout(flipTimer);
  cancelAnimationFrame(flipSweep);
  flipTimer = window.setTimeout(
    () => {
      delete root.dataset.themeFlip;
    },
    motionMs("--dsh-claude-duration-fade", 300),
  );
}

function finishThemeFlip(root: HTMLElement) {
  void root.offsetHeight;
  cancelFlipTransitions();
  flipSweep = requestAnimationFrame(() => {
    cancelFlipTransitions();
    flipSweep = requestAnimationFrame(cancelFlipTransitions);
  });
}

let currentTheme: Theme = loadTheme();
const themeListeners = new Set<(t: Theme) => void>();

export function applyTheme(t: Theme, withFlip = false, persist = true) {
  currentTheme = t;
  if (persist) {
    try {
      localStorage.setItem(KEY, JSON.stringify(t));
    } catch {
      /* 存不下就保留在内存 */
    }
  }
  const root = document.documentElement;
  const palette = PALETTES.some((p) => p.id === t.palette) ? t.palette : DEFAULT.palette;
  const dark = t.appearance === "dark" || (t.appearance === "system" && darkMedia.matches);
  const reduced = t.motion === "reduced" || (t.motion === "system" && reduceMedia.matches);

  const prevMode = root.dataset.mode;
  const nextMode = dark ? "dark" : "light";
  const flipping = withFlip && !!prevMode && (prevMode !== nextMode || root.dataset.palette !== palette);
  if (flipping) beginThemeFlip(root);

  root.dataset.palette = palette;
  root.dataset.mode = nextMode;
  root.dataset.motion = reduced ? "reduced" : "full";
  root.style.setProperty("--page-zoom", String(t.zoom || 1));
  root.style.setProperty("--ui-font-scale", String(t.fontScale || 1));

  // 三种字体角色
  const setOrDel = (k: string, v: string | null | undefined) => {
    if (v) root.style.setProperty(k, v);
    else root.style.removeProperty(k);
  };
  setOrDel("--font-ui", UI_FONTS[t.uiFont || "default"]);
  setOrDel("--font-prose", PROSE_FONTS[t.proseFont || DEFAULT.proseFont]);
  setOrDel("--font-code", CODE_FONTS[t.codeFont || "anthropic"]);

  // 自定义颜色覆写
  const c = t.custom || {};
  setOrDel("--accent", c.accent);
  // 主按钮是强调色底：自定义的强调色太浅、白字看不清时换成深色字
  const onWhite = c.accent ? contrastRatio("#ffffff", c.accent) : null;
  setOrDel("--on-accent", onWhite === null ? undefined : onWhite >= 3 ? "#ffffff" : "#141413");
  // 强调色当文字的那一档跟着自定义的强调色走
  setOrDel("--accent-ink", c.accent ? `color-mix(in oklch, ${c.accent} 80%, var(--ink))` : undefined);
  if (c.accent) root.dataset.customAccent = "";
  else delete root.dataset.customAccent;
  setOrDel("--canvas", c.canvas);
  setOrDel("--ink", c.ink);
  setOrDel("--code-ink", c.codeInk);
  setOrDel("--link", c.link);

  // 品牌（DSH brand）
  root.dataset.brand = t.brandMode || "default";
  delete root.dataset.wallpaper;
  root.style.removeProperty("--c2-wallpaper");
  root.style.removeProperty("--c2-wallpaper-opacity");
  root.style.removeProperty("--c2-wallpaper-blur");

  themeListeners.forEach((fn) => fn(t));
  if (flipping) finishThemeFlip(root);
}

/** 单一写入入口：基于最新主题增量合并并广播，Footer / Settings / Sidebar 不再各自保存旧状态互相覆盖 */
export function updateTheme(patch: Partial<Theme>, withFlip = false): Theme {
  const next: Theme = {
    ...currentTheme,
    ...patch,
    custom: patch.custom ? { ...patch.custom } : { ...currentTheme.custom },
  };
  applyTheme(next, withFlip);
  return next;
}

export function subscribeTheme(fn: (t: Theme) => void): () => void {
  themeListeners.add(fn);
  return () => themeListeners.delete(fn);
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (cb) => subscribeTheme(() => cb()),
    () => currentTheme,
  );
}

// ---- WCAG 2.1 相对亮度与对比度计算（照 DSH shared/contrast.ts） ----
function parseHex(hex: string): [number, number, number] | null {
  const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function parseRgbCss(val: string): [number, number, number, number] | null {
  if (val.startsWith("#")) {
    const p = parseHex(val);
    return p ? [p[0], p[1], p[2], 1] : null;
  }
  const m = val.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?/i);
  if (!m) return null;
  let a = 1;
  if (m[4] != null) a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), Math.min(1, Math.max(0, a))];
}

function compositeOver(fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] {
  const a = fg[3];
  return [
    Math.round(fg[0] * a + bg[0] * (1 - a)),
    Math.round(fg[1] * a + bg[1] * (1 - a)),
    Math.round(fg[2] * a + bg[2] * (1 - a)),
  ];
}

function luminance([r, g, b]: [number, number, number]): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** 计算两个颜色之间的 WCAG 对比度（1 ～ 21），半透明背景自动按 baseBg（默认画布）混合。 */
export function contrastRatio(fg: string, bg: string, baseBg?: string): number | null {
  const a = parseRgbCss(fg),
    b = parseRgbCss(bg);
  if (!a || !b) return null;
  const baseRaw = baseBg ? parseRgbCss(baseBg) : null;
  const base: [number, number, number] = baseRaw ? [baseRaw[0], baseRaw[1], baseRaw[2]] : [255, 255, 255];
  const bgRgb = b[3] < 1 ? compositeOver(b, base) : ([b[0], b[1], b[2]] as [number, number, number]);
  const fgRgb = a[3] < 1 ? compositeOver(a, bgRgb) : ([a[0], a[1], a[2]] as [number, number, number]);
  const la = luminance(fgRgb),
    lb = luminance(bgRgb);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 读取某个 CSS 变量当前解析出来的 RGB 字符串（用于对比度实时检查）。 */
export function resolveCssColor(varName: string): string {
  const el = document.createElement("span");
  el.style.color = `var(${varName})`;
  el.style.display = "none";
  document.body.appendChild(el);
  const rgb = getComputedStyle(el).color;
  el.remove();
  return rgb;
}

/** 把 CSS 变量当前解析出的颜色转成 #rrggbb（供 <input type="color"> 显示真实预设色）。 */
export function resolveCssHex(varName: string, fallback = "#d97757"): string {
  const p = parseRgbCss(resolveCssColor(varName));
  if (!p) return fallback;
  const hex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${hex(p[0])}${hex(p[1])}${hex(p[2])}`;
}

// 被遮挡的 WKWebView 暂停绘制，但仍会收到回答并装卸对话行。
const syncVisibility = () => document.documentElement.toggleAttribute("data-page-hidden", document.hidden);
syncVisibility();
document.addEventListener("visibilitychange", syncVisibility);

// 系统外观或减弱动效变化时只按最新落盘主题重绘样式，不写回 localStorage（避免多窗口旧副本覆盖主窗口新配色）
const follow = () => applyTheme(loadTheme(), true, false);
darkMedia.addEventListener("change", follow);
reduceMedia.addEventListener("change", follow);
// 主窗口修改配色后，弹出窗口同步更新显示（不写回）
window.addEventListener("storage", (e) => {
  if (e.key === KEY) applyTheme(loadTheme(), true, false);
});
