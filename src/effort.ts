// 推理等级滑块的手感和点阵，照 DSH Claude Style 插件 features/effort 移植：
// field（matrix-field.ts + matrix.ts）画最高档的像素点阵，createEffortSlider（slider.ts + name-swap.ts）管拖动、吸附和档位名。
// 结构和样式在 ComposerControls.tsx 的 EffortPicker、styles.css 的 .effort-*。
import { motionMs, motionReduced } from "./motion";

/** 这一档在「浅 → 深」颜色坡上的位置（0–1）。第一档是「默认」，没有强弱，用平常的字色。 */
export const effortTint = (index: number, count: number) => (index <= 0 ? null : index / (count - 1));

// ---------- 缓动 ----------
type Ease = (p: number) => number;
/** CSS 的 cubic-bezier 算成查表函数：点阵一帧要算几百次 */
function bezier(x1: number, y1: number, x2: number, y2: number): Ease {
  const at = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  const N = 256;
  const table = Float32Array.from({ length: N + 1 }, (_, i) => {
    let lo = 0,
      hi = 1;
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2;
      if (at(mid, x1, x2) < i / N) lo = mid;
      else hi = mid;
    }
    return at((lo + hi) / 2, y1, y2);
  });
  return (p) => (p <= 0 ? 0 : p >= 1 ? 1 : table[Math.round(p * N)]);
}
const ease = bezier(0.25, 0.1, 0.25, 1);
const easeInOut = bezier(0.42, 0, 0.58, 1);

// ---------- 最高档的点阵 ----------
const BAND_H = 26;
const ROWS = 5;
const CLUSTERS = 9;
type RGB = [number, number, number];
interface Block {
  x: number;
  y: number;
  /** 闪到最亮时浅色占多少、闪的错开时间和周期（秒） */
  peak: number;
  flashDelay: number;
  flashDur: number;
  /** 进场的错开时间：从右往左铺开 */
  entrance: number;
  /** 光流的错开时间和这一格能带多少光 */
  flowOffset: number;
  flow: number;
  /** 往左渐渐化进轨道 */
  fade: number;
}

/** 每格一个打散的随机数：线性取模会排出斜纹，先把行列搅一遍 */
function cellUnit(r: number, c: number, seed: number) {
  let h = Math.imul(r + 1, 0x9e3779b1) ^ Math.imul(c + 1, 0x85ebca6b) ^ Math.imul(seed + 1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2545f491);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}
function smoothstep(a: number, b: number, v: number) {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 在设备像素上排格子，格子和缝都是整数像素，才不会有的宽有的窄 */
function solveField(w: number, dpr: number, FLASH: number, FLOW: number) {
  const gap = Math.max(1, Math.round(dpr));
  const margin = Math.max(1, Math.round(0.5 * dpr));
  const h = Math.round(BAND_H * dpr);
  const size = Math.max(3, Math.floor((h - 2 * margin - (ROWS - 1) * gap) / ROWS));
  const cols = Math.max(1, Math.floor((w + gap) / (size + gap)));
  const left = Math.floor((w - (cols * size + (cols - 1) * gap)) / 2);
  const top = Math.floor((h - (ROWS * size + (ROWS - 1) * gap)) / 2);
  const blocks: Block[] = [];
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < cols; c++) {
      const fx = cols > 1 ? c / (cols - 1) : 1;
      // 光流只挑一部分格子带，看着是一粒粒往左飘，不是一条竖杠扫过去
      const gate = cellUnit(Math.min(CLUSTERS - 1, Math.floor(fx * CLUSTERS)), r, 6) * 0.4 + cellUnit(r, c, 7) * 0.6;
      blocks.push({
        x: left + c * (size + gap),
        y: top + r * (size + gap),
        peak: (38 + cellUnit(r, c, 1) * 22) / 100,
        flashDelay: cellUnit(r, c, 2) * FLASH * 0.95 + FLASH * 0.21,
        flashDur: FLASH * (0.92 + cellUnit(r, c, 3) * 0.16),
        entrance: (1 - fx) * FLASH * 0.31 + cellUnit(r, c, 4) * FLASH * 0.055,
        flowOffset: fx * FLOW + r * FLOW * 0.03 + cellUnit(r, c, 5) * FLOW * 0.05,
        flow: (0.04 + smoothstep(0.46, 0.58, gate) * 0.92) * 0.95,
        fade: smoothstep(0.05, 0.75, fx),
      });
    }
  return { w, h, size, radius: Math.min(Math.max(1, Math.round(dpr)), size / 2), blocks };
}

const wrap = (v: number) => ((v % 1) + 1) % 1;
const flashAt = (p: number) =>
  p < 0.14 ? 0 : p < 0.2 ? easeInOut((p - 0.14) / 0.06) : p <= 0.34 ? 1 : 1 - easeInOut((p - 0.34) / 0.66);
const flowAt = (p: number) => (p < 0.03 ? p / 0.03 : p < 0.06 ? 1 - (p - 0.03) / 0.03 : 0);
const glowAt = (p: number) => (p <= 0 || p >= 1 ? 0 : 0.9 * (p < 0.3 ? ease(p / 0.3) : 1 - ease((p - 0.3) / 0.7)));

/** 任意 CSS 颜色（oklch、color-mix 的结果）换成 0–255 三个数 */
function rgb(css: string): RGB {
  const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d")!;
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/** 点阵：只在卡片开着、停在最高档时画；减弱动效时画一张静止的 */
function createField(track: HTMLElement, canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  let raf = 0;
  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
  };
  const start = () => {
    stop();
    const width = track.clientWidth;
    if (!width) return;
    // 页面缩放（#root 的 zoom）也算进像素比，放大后格子还是清楚的
    const dpr = Math.min(3, (devicePixelRatio || 1) * (track.getBoundingClientRect().width / width));
    const FLASH = motionMs("--dsh-claude-period-flash", 1450) / 1000;
    const FLOW = motionMs("--dsh-claude-period-flow", 4000) / 1000;
    const RISE = motionMs("--dsh-claude-duration-surface", 150) / 1000;
    const grid = solveField(Math.round(width * dpr), dpr, FLASH, FLOW);
    canvas.width = grid.w;
    canvas.height = grid.h;
    // 两个颜色写在样式里：外层 color 是主色，canvas 的 color 是闪光色
    const base = rgb(getComputedStyle(canvas.parentElement!).color);
    const lit = rgb(getComputedStyle(canvas).color);
    const block = (b: Block) => {
      ctx.beginPath();
      ctx.roundRect(b.x, b.y, grid.size, grid.size, grid.radius);
      ctx.fill();
    };
    const still = () => {
      ctx.clearRect(0, 0, grid.w, grid.h);
      ctx.fillStyle = `rgb(${base.join(" ")})`;
      for (const b of grid.blocks)
        if (b.fade) {
          ctx.globalAlpha = b.fade;
          block(b);
        }
    };
    let from = 0;
    const frame = (now: number) => {
      if (motionReduced()) {
        raf = 0;
        still();
        return;
      }
      from ||= now;
      const t = (now - from) / 1000;
      ctx.clearRect(0, 0, grid.w, grid.h);
      for (const b of grid.blocks) {
        const arrive = (t - b.entrance) / RISE;
        if (arrive <= 0 || !b.fade) continue;
        const flash = b.peak * flashAt(wrap((t - b.flashDelay) / b.flashDur));
        const glow = glowAt(arrive);
        const flow = b.flow * flowAt(wrap((t + b.flowOffset) / FLOW));
        const share = 1 - (1 - flash) * (1 - glow) * (1 - flow);
        const mix = (i: number) => Math.round(base[i] + (lit[i] - base[i]) * share);
        ctx.globalAlpha = b.fade * ease(arrive);
        ctx.fillStyle = `rgb(${mix(0)} ${mix(1)} ${mix(2)})`;
        block(b);
      }
      raf = requestAnimationFrame(frame);
    };
    if (motionReduced()) still();
    else raf = requestAnimationFrame(frame);
  };
  return { start, stop };
}

// ---------- 滑块 ----------
/** 离开一档时的阻力：滑块先慢慢挪、到中间追上指针。要小于 1，否则位移会倒退 */
const DETENT = 0.8;
/** 按下后移动超过这么多才算拖，点一下带出来的一两像素不算 */
const DRAG_PX = 3;

/**
 * 接管 EffortPicker 画好的结构。滑块跟着指针连续走，松手吸到最近一档才提交；
 * 档位名有两层，进度就是滑块走过的路程，拖一半停住，字也停在一半。
 * 位置写成 --pos（0–1），样式表用它摆滑块和填充，这里不用量尺寸。
 */
export function createEffortSlider(root: HTMLElement, names: string[], onPick: (index: number) => void) {
  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const track = q(".effort-track"),
    knob = q(".effort-knob"),
    input = q<HTMLInputElement>("input");
  const value = q(".effort-val"),
    preview = q(".effort-val-next");
  const field = createField(track, q<HTMLCanvasElement>("canvas"));
  const max = names.length - 1;
  const off = new AbortController();
  const on = { signal: off.signal };

  let selected = -1,
    live = 0,
    pos = 0,
    dir = 0;
  let pressed = false,
    dragging = false,
    downX = 0,
    pointer = -1;
  let open = false,
    apex = false;
  let left = 0,
    span = 1,
    half = 8;

  const moveTo = (p: number) => {
    pos = p;
    root.style.setProperty("--pos", String(p));
  };
  const paintApex = (at: number) => {
    const want = at === max;
    if (want === apex) return;
    apex = want;
    root.toggleAttribute("data-apex", want);
    if (want && open) field.start();
    else field.stop();
  };

  // 档位名
  let base = 0,
    target = 0,
    foldTimer = 0;
  const write = (from: number, to: number, share: number) => {
    base = from;
    target = to;
    if (value.textContent !== names[from] || preview.textContent !== names[to]) {
      value.textContent = names[from];
      preview.textContent = names[to];
      preview.style.left = `${value.offsetLeft}px`;
    }
    root.style.setProperty("--swap-p", String(share));
    root.style.setProperty("--swap-dir", to >= from ? "1" : "-1");
    const tint = effortTint(to, names.length);
    root.toggleAttribute("data-tint", tint !== null);
    root.style.setProperty("--effort-tint", String(Math.round((tint ?? 0) * 100)));
  };
  /** 不带过渡地写：先定好方向和起点，再让下一步动起来 */
  const writeNow = (from: number, to: number) => {
    root.setAttribute("data-swap-reset", "");
    write(from, to, 0);
    void preview.offsetWidth;
    root.removeAttribute("data-swap-reset");
  };
  const fold = () => {
    clearTimeout(foldTimer);
    foldTimer = 0;
    writeNow(selected, selected);
  };
  const foldLater = () => {
    clearTimeout(foldTimer);
    foldTimer = window.setTimeout(fold, motionMs("--dsh-claude-duration-move", 200) + 16);
  };
  const swapTo = (from: number, to: number) => {
    clearTimeout(foldTimer);
    writeNow(from, to);
    write(from, to, 1);
    foldLater();
  };

  // 拖动
  const follow = (clientX: number) => {
    const raw = Math.max(0, Math.min(1, (clientX - left - half) / span)) * max;
    const i = Math.min(max - 1, Math.floor(raw)),
      t = raw - i;
    const p = (i + t - (DETENT * Math.sin(2 * Math.PI * t)) / (2 * Math.PI)) / max;
    if (Math.abs(p - pos) * span > 0.1) dir = Math.sign(p - pos);
    moveTo(p);
    live = Math.round(raw);
    if (dragging) {
      const at = p * max;
      if (dir > 0) {
        const f = Math.min(max - 1, Math.floor(at));
        write(f, f + 1, at - f);
      } else if (dir < 0) {
        const f = Math.min(max - 1, Math.floor(at));
        write(f + 1, f, 1 - (at - f));
      }
    }
    paintApex(live);
  };
  const settle = () => {
    if (!pressed) return;
    pressed = dragging = false;
    root.removeAttribute("data-dragging");
    const before = selected;
    selected = live;
    moveTo(selected / max);
    paintApex(selected);
    // 拖到一半的字接着走完，或者退回去；没拖、直接点过去的从头换一次
    if (base !== target && (selected === target || selected === base)) {
      write(base, target, selected === target ? 1 : 0);
      foldLater();
    } else if (selected !== before) swapTo(before, selected);
    else fold();
    if (selected !== before) onPick(selected);
  };

  track.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      root.setAttribute("data-mouse", "");
      input.focus({ preventScroll: true });
      track.setPointerCapture(e.pointerId);
      const rect = track.getBoundingClientRect();
      const zoom = rect.width / track.clientWidth || 1;
      left = rect.left;
      half = (knob.offsetWidth / 2) * zoom;
      span = Math.max(1, rect.width - 2 * half);
      pressed = true;
      pointer = e.pointerId;
      downX = e.clientX;
      dir = 0;
      fold();
      follow(e.clientX);
    },
    on,
  );
  track.addEventListener(
    "pointermove",
    (e) => {
      if (!pressed || e.pointerId !== pointer) return;
      if (!dragging && Math.abs(e.clientX - downX) >= DRAG_PX) {
        dragging = true;
        root.setAttribute("data-dragging", "");
      }
      follow(e.clientX);
    },
    on,
  );
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
    track.addEventListener(type, settle, on);
  input.addEventListener("keydown", () => root.removeAttribute("data-mouse"), on);

  return {
    /** 档位从外面变了（键盘、换对话）：滑过去；第一次直接摆好 */
    select(index: number) {
      if (pressed || index === selected) return;
      const before = selected;
      selected = index;
      moveTo(index / max);
      paintApex(index);
      if (before < 0) fold();
      else swapTo(before, index);
    },
    /** 卡片开关：点阵只在开着时画，每次打开重新从右边铺开 */
    show(next: boolean) {
      open = next;
      if (open && apex) field.start();
      else field.stop();
    },
    dispose() {
      off.abort();
      clearTimeout(foldTimer);
      field.stop();
    },
  };
}
