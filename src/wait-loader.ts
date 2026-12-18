import { easeValueAt } from "./easing";
import { motionMs, motionReduced } from "./motion";

/*
 * 等待圆点的四种走法（照搬 DSH features/chat-wait/wait-loader.ts + wait-loader-sampler.ts）。
 * 四条道（上下跳 / 沿线走 / 四角互换 / 三线交叉）一开始全建好，换走法是「交接」不是重画：
 * 离场道的每颗点等到自己静止的那一刻，沿逆时针极坐标螺旋飞到入场道搭档的位置。
 * 模型在输出时保持当前走法；一段输出结束、且离上次交接已过最短间隔（2500ms）时，随机换成另外三种之一。
 * 减弱动效：停在上下跳道的静止画面上，不交接。道和关键帧在 styles.css 的 .wait-dots 段。
 */

export type WaitLoaderMotion = "bounce" | "line" | "orbit" | "cross";

const LANES: { motion: WaitLoaderMotion; lane: string; dots: number; sync: boolean; landShare: number }[] = [
  { motion: "bounce", lane: "is-bounce", dots: 3, sync: false, landShare: 0 },
  { motion: "line", lane: "is-line", dots: 3, sync: false, landShare: 0 },
  { motion: "orbit", lane: "is-orbit", dots: 4, sync: true, landShare: 0.9583 },
  { motion: "cross", lane: "is-cross", dots: 3, sync: true, landShare: 0 },
];

const TWO_PI = Math.PI * 2;
/** 配对时偏好的逆时针扫角（约 207°）。 */
const TARGET_SWIRL = -Math.PI * 1.15;
/** 一段螺旋取样点数。 */
const SWIRL_STEPS = 16;
/** 落到波浪道前停在水平线上时，取样间隔上限。 */
const HOLD_STEP_MS = 35;
const STILL_MOTION: WaitLoaderMotion = "bounce";
const ACTIVE = "is-active";
const LEAVING = "is-leaving";
const RESTING = "is-resting";
const HAND_OVER = "wait-hand-over";
const DOT = "wl-dot";

// ---------- 缓动曲线：读 token 再用二分法求值（DSH shared/motion.ts） ----------

const EASE_FALLBACK: Record<string, string> = {
  "--dsh-claude-ease-harmonic": "cubic-bezier(0.37, 0, 0.63, 1)",
  "--dsh-claude-ease-dot-swirl": "cubic-bezier(0.28, 0, 0.2, 1)",
  "--dsh-claude-ease-damped-out": "cubic-bezier(0.33, 1, 0.68, 1)",
};
function motionEase(token: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return raw || EASE_FALLBACK[token] || "linear";
}

const motionEaseAt = (token: string, p: number) => easeValueAt(motionEase(token), p);

// ---------- 取样：把每颗点的 CSS 动画在 JS 里算出来，交接时不反复读样式 ----------

type MotionClock = { motion: CSSAnimation; turn: number; delay: number; alternate: boolean; active: number };
type DotOrigin = { originX: number; originY: number };
type Pose = { x: number; y: number; originX: number; originY: number; scaleX: number; scaleY: number };
type DotSampler = (wait: number) => Pose;
type PairStop = { offset: number; x: number; y: number; curve: string };

const PX_TOKEN_RE = /^(?:0|-?(?:\d+\.?\d*|\.\d+)px)$/;
const NUM_TOKEN_RE = /^-?(?:\d+\.?\d*|\.\d+)$/;

function clockOf(dot: Element): MotionClock {
  const motion = dot.getAnimations().find((a): a is CSSAnimation => a instanceof CSSAnimation);
  const effect = motion?.effect ?? null;
  const time = motion?.currentTime ?? null;
  if (!motion || !effect || time === null) throw new Error("wait-loader: 圆点上没有可交接的动画");
  const timing = effect.getTiming();
  const turn = typeof timing.duration === "number" ? timing.duration : 0;
  if (turn <= 0) throw new Error("wait-loader: 动画没有周期");
  const delay = Number(timing.delay ?? 0);
  return { motion, turn, delay, alternate: timing.direction === "alternate", active: Number(time) - delay };
}

function shareAt(turn: number, alternate: boolean, time: number): number {
  const passed = Math.floor(time / turn);
  const through = (time - passed * turn) / turn;
  return alternate && passed % 2 === 1 ? 1 - through : through;
}

/** 距离动画下一次走到这些进度点还有多久（毫秒，最多一整圈）。 */
function waitFor(clock: Pick<MotionClock, "turn" | "alternate" | "active">, shares: number[]): number {
  const cycle = clock.turn * (clock.alternate ? 2 : 1);
  for (let waited = 0; waited <= cycle; waited += 1) {
    const share = shareAt(clock.turn, clock.alternate, clock.active + waited);
    if (shares.some((s) => Math.abs(share - s) <= 1 / clock.turn)) return waited;
  }
  return 0;
}

function parseTranslate(raw: string): [number, number] | null {
  const t = raw.trim();
  if (t === "none") return [0, 0];
  const parts = t.split(/\s+/);
  if (parts.length < 1 || parts.length > 2 || !parts.every((p) => PX_TOKEN_RE.test(p))) return null;
  return [parseFloat(parts[0]), parts[1] === undefined ? 0 : parseFloat(parts[1])];
}

function parseScale(raw: string): [number, number] | null {
  const t = raw.trim();
  if (t === "none") return [1, 1];
  const parts = t.split(/\s+/);
  if (parts.length < 1 || parts.length > 2 || !parts.every((p) => NUM_TOKEN_RE.test(p))) return null;
  const sx = parseFloat(parts[0]);
  return [sx, parts[1] === undefined ? sx : parseFloat(parts[1])];
}

function evalTrack(stops: PairStop[], share: number, fx: number, fy: number): [number, number] {
  if (stops.length === 0) return [fx, fy];
  if (share <= stops[0].offset) return [stops[0].x, stops[0].y];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    if (share > b.offset) continue;
    const span = b.offset - a.offset;
    const e = span <= 0 ? 1 : easeValueAt(a.curve, (share - a.offset) / span);
    return [a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e];
  }
  const last = stops[stops.length - 1];
  return [last.x, last.y];
}

function originOf(dot: HTMLElement): DotOrigin {
  return { originX: dot.offsetLeft + dot.offsetWidth / 2, originY: dot.offsetTop + dot.offsetHeight / 2 };
}

function samplerOf(dot: HTMLElement, clock: MotionClock, origin: DotOrigin): DotSampler {
  const effect = clock.motion.effect;
  const keyframes = effect instanceof KeyframeEffect ? effect.getKeyframes() : [];
  const tTrack: PairStop[] = [];
  const sTrack: PairStop[] = [];
  const tSeen = new Map<string, [number, number]>();
  const sSeen = new Map<string, [number, number]>();
  const saved = clock.motion.currentTime;
  let moved = false;
  const readAt = (offset: number) => {
    const t = offset >= 1 && !clock.alternate ? Math.max(0, clock.turn - 0.01) : offset * clock.turn;
    clock.motion.currentTime = clock.delay + t;
    moved = true;
    return getComputedStyle(dot);
  };
  for (const frame of keyframes) {
    const offset = frame.computedOffset;
    if (typeof offset !== "number") continue;
    const curve = typeof frame.easing === "string" ? frame.easing : "linear";
    if (typeof frame.translate === "string") {
      let pair = parseTranslate(frame.translate) ?? tSeen.get(frame.translate) ?? null;
      if (!pair) {
        pair = parseTranslate(readAt(offset).translate) ?? [0, 0];
        tSeen.set(frame.translate, pair);
      }
      tTrack.push({ offset, x: pair[0], y: pair[1], curve });
    }
    if (typeof frame.scale === "string") {
      let pair = parseScale(frame.scale) ?? sSeen.get(frame.scale) ?? null;
      if (!pair) {
        pair = parseScale(readAt(offset).scale) ?? [1, 1];
        sSeen.set(frame.scale, pair);
      }
      sTrack.push({ offset, x: pair[0], y: pair[1], curve });
    }
  }
  if (moved) clock.motion.currentTime = saved;
  return (wait) => {
    const share = shareAt(clock.turn, clock.alternate, clock.active + wait);
    const [tx, ty] = evalTrack(tTrack, share, 0, 0);
    const [sx, sy] = evalTrack(sTrack, share, 1, 1);
    return {
      x: origin.originX + tx,
      y: origin.originY + ty,
      originX: origin.originX,
      originY: origin.originY,
      scaleX: sx,
      scaleY: sy,
    };
  };
}

// ---------- 交接 ----------

type LaneTiming = { arrives: number[]; leaves: number[]; fade: number };
type LoaderState = {
  motion: WaitLoaderMotion;
  handOvers: number;
  outputting: boolean;
  lastHandOverAt: number;
  pending: number | null;
};

const loaders = new WeakMap<HTMLElement, LoaderState>();

function laneEntry(motion: WaitLoaderMotion) {
  return LANES.find((l) => l.motion === motion)!;
}

function laneOf(loader: HTMLElement, motion: WaitLoaderMotion): Element {
  const lane = loader.querySelector(`.${laneEntry(motion).lane}`);
  if (!lane) throw new Error("wait-loader: 缺一条道");
  return lane;
}

function dotsOf(loader: HTMLElement, motion: WaitLoaderMotion): HTMLElement[] {
  return Array.from(laneOf(loader, motion).querySelectorAll<HTMLElement>(`.${DOT}`));
}

function place(loader: HTMLElement, active: WaitLoaderMotion | null, leaving: WaitLoaderMotion | null) {
  for (const { motion } of LANES) {
    const lane = laneOf(loader, motion);
    lane.classList.toggle(ACTIVE, motion === active);
    lane.classList.toggle(LEAVING, motion === leaving);
    lane.classList.toggle(RESTING, motion !== active && motion !== leaving);
  }
}

function sharesOf(style: CSSStyleDeclaration, name: string): number[] {
  return style.getPropertyValue(name).trim().split(/\s+/).filter(Boolean).map(Number);
}

function timingOf(lane: Element): LaneTiming {
  const style = getComputedStyle(lane);
  const fade = Number(style.getPropertyValue("--wl-dot-fade")) || 0.25;
  const leaves = sharesOf(style, "--wl-dot-leaves");
  return { arrives: sharesOf(style, "--wl-dot-arrives"), leaves: leaves.length ? leaves : [0], fade };
}

function centerOf(loader: HTMLElement) {
  return { x: (loader.clientWidth || 18) / 2, y: (loader.clientHeight || 14) / 2 };
}

function polarOf(p: { x: number; y: number }, c: { x: number; y: number }) {
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { r: Math.hypot(dx, dy), theta: Math.atan2(dy, dx) };
}

function ccwDelta(from: number, to: number): number {
  const raw = (((to - from) % TWO_PI) + TWO_PI) % TWO_PI;
  const ccw = raw - TWO_PI;
  return ccw > -Math.PI / 3 ? ccw - TWO_PI : ccw;
}

function swirlCost(from: Pose, to: Pose, c: { x: number; y: number }): number {
  const a = polarOf(from, c);
  const b = polarOf(to, c);
  return Math.abs(ccwDelta(a.theta, b.theta) - TARGET_SWIRL) + Math.abs(b.r - a.r) * 0.08;
}

function swirlAt(
  from: { r: number; theta: number },
  to: { r: number; theta: number },
  delta: number,
  c: { x: number; y: number },
  u: number,
) {
  const eTheta = motionEaseAt("--dsh-claude-ease-dot-swirl", u);
  const eR = motionEaseAt("--dsh-claude-ease-harmonic", u);
  const r = from.r + (to.r - from.r) * eR;
  const angle = from.theta + delta * eTheta;
  return { x: c.x + r * Math.cos(angle), y: c.y + r * Math.sin(angle) };
}

/** 离场点和入场点配对，总路程最短；点数不等时一颗点分成两颗或两颗合成一颗。 */
function pairDots(leaving: number, arriving: number, cost: (from: number, to: number) => number): [number, number][] {
  const many = Math.max(leaving, arriving);
  const few = Math.min(leaving, arriving);
  let best: [number, number][] = [];
  let least = Infinity;
  for (let code = 0; code < few ** many; code += 1) {
    const pairs: [number, number][] = [];
    const reached = new Set<number>();
    for (let at = 0, rest = code; at < many; at += 1, rest = Math.floor(rest / few)) {
      const other = rest % few;
      reached.add(other);
      pairs.push(leaving >= arriving ? [at, other] : [other, at]);
    }
    if (reached.size < few) continue;
    const total = pairs.reduce((s, [f, t]) => s + cost(f, t), 0);
    if (total < least) {
      least = total;
      best = pairs;
    }
  }
  return best;
}

function timelineNow(): number {
  return Number(document.timeline.currentTime ?? performance.now());
}

function anchor(dots: HTMLElement[], start: number, targetRel?: number, landShare = 0): MotionClock[] {
  return dots.map((dot) => {
    const clock = clockOf(dot);
    if (targetRel === undefined) {
      clock.motion.startTime = start;
    } else {
      const offsetInTurn = landShare * clock.turn;
      const cycles = Math.ceil((targetRel - offsetInTurn) / clock.turn) + 1;
      clock.motion.startTime = start + targetRel - offsetInTurn - cycles * clock.turn;
    }
    return clockOf(dot);
  });
}

// 节点卸载后，getAnimations() 在部分引擎中已经查不到仍在播放的交接动画。
const openingFades = new WeakMap<HTMLElement, () => void>();
const dotAnimations = new WeakMap<Element, Animation[]>();

function dropHandOver(loader: HTMLElement) {
  openingFades.get(loader)?.();
  for (const dot of loader.querySelectorAll(`.${DOT}`)) {
    for (const a of dotAnimations.get(dot) ?? []) a.cancel();
    dotAnimations.delete(dot);
  }
}

function handOverAnimation(
  dot: Element,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
  start: number,
): Animation {
  const a = dot.animate(keyframes, { ...options, id: HAND_OVER });
  const animations = dotAnimations.get(dot);
  if (animations) animations.push(a);
  else dotAnimations.set(dot, [a]);
  a.startTime = start;
  return a;
}

function switchDot(dot: Element, shown: boolean, wait: number, start: number): Animation {
  return handOverAnimation(
    dot,
    shown ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }],
    { duration: 0, delay: wait, fill: "both" },
    start,
  );
}

/** 开场：道进页面从头走，每颗点在它下一次走到「入场点」时，用一段腿长淡入。 */
function open(loader: HTMLElement, to: WaitLoaderMotion) {
  place(loader, to, null);
  const lane = timingOf(laneOf(loader, to));
  const start = timelineNow();
  const ease = motionEase("--dsh-claude-ease-damped-out");
  // 开场时这条道刚出现，CSS 时钟从零开始。只给透明度做淡入，不接管点本身的循环动画。
  const fades = dotsOf(loader, to).map((dot) => {
    const style = getComputedStyle(dot);
    const turn = parseFloat(style.animationDuration) * 1000;
    const active = -parseFloat(style.animationDelay) * 1000;
    const clock = { turn, active, alternate: style.animationDirection === "alternate" };
    const delay = lane.arrives.length ? waitFor(clock, lane.arrives) : 0;
    return { dot, delay, duration: Math.max(1, turn * lane.fade) };
  });
  let raf = 0;
  const finish = () => {
    cancelAnimationFrame(raf);
    for (const { dot } of fades) dot.style.removeProperty("opacity");
    openingFades.delete(loader);
  };
  const paint = (now: number) => {
    let pending = false;
    for (const { dot, delay, duration } of fades) {
      const p = (now - start - delay) / duration;
      dot.style.opacity = String(easeValueAt(ease, p));
      if (p < 1) pending = true;
    }
    if (pending && loader.isConnected) raf = requestAnimationFrame(paint);
    else finish();
  };
  openingFades.set(loader, finish);
  paint(start);
}

function arrivingSwirlKeyframes(
  sample: DotSampler,
  fromPos: Pose,
  toPos: Pose,
  c: { x: number; y: number },
  wait: number,
  swirlEnd: number,
  landEnd: number,
): Keyframe[] {
  const fromP = polarOf(fromPos, c);
  const toP = polarOf(toPos, c);
  const delta = ccwDelta(fromP.theta, toP.theta);
  const total = Math.max(1, landEnd - wait);
  const swirlSpan = Math.max(1, swirlEnd - wait);
  const frames: Keyframe[] = [];
  for (let step = 0; step <= SWIRL_STEPS; step += 1) {
    const u = step / SWIRL_STEPS;
    const t = wait + u * swirlSpan;
    const target = u === 0 ? fromPos : u === 1 ? toPos : swirlAt(fromP, toP, delta, c, u);
    const here = sample(t);
    frames.push({
      offset: (t - wait) / total,
      translate:
        step === SWIRL_STEPS && landEnd <= swirlEnd
          ? "0px 0px"
          : `${(target.x - here.x).toFixed(2)}px ${(target.y - here.y).toFixed(2)}px`,
    });
  }
  if (landEnd > swirlEnd) {
    const holdSpan = landEnd - swirlEnd;
    const holdSteps = Math.max(4, Math.ceil(holdSpan / HOLD_STEP_MS));
    for (let step = 1; step <= holdSteps; step += 1) {
      const t = swirlEnd + (step / holdSteps) * holdSpan;
      if (step === holdSteps) {
        frames.push({ offset: 1, translate: "0px 0px" });
        continue;
      }
      const here = sample(t);
      frames.push({
        offset: (t - wait) / total,
        translate: `${(toPos.x - here.x).toFixed(2)}px ${(toPos.y - here.y).toFixed(2)}px`,
      });
    }
  }
  return frames;
}

function spareSwirlKeyframes(fromPos: Pose, toPos: Pose, c: { x: number; y: number }): Keyframe[] {
  const fromP = polarOf(fromPos, c);
  const toP = polarOf(toPos, c);
  const delta = ccwDelta(fromP.theta, toP.theta);
  const frames: Keyframe[] = [];
  for (let step = 0; step <= SWIRL_STEPS; step += 1) {
    const u = step / SWIRL_STEPS;
    const target = u === 0 ? fromPos : u === 1 ? toPos : swirlAt(fromP, toP, delta, c, u);
    const sx = fromPos.scaleX + (toPos.scaleX - fromPos.scaleX) * u;
    const sy = fromPos.scaleY + (toPos.scaleY - fromPos.scaleY) * u;
    frames.push({
      offset: u,
      translate: `${(target.x - fromPos.originX).toFixed(2)}px ${(target.y - fromPos.originY).toFixed(2)}px`,
      scale: `${sx.toFixed(3)} ${sy.toFixed(3)}`,
    });
  }
  return frames;
}

/**
 * 从一种走法变到另一种：每颗离场点在自己静止时沿逆时针螺旋飞向搭档。
 * 落到同步道（orbit / cross）时所有点同一刻到；同步道落到波浪道时先一起停在顶线上、再依次往下荡；
 * 落到沿线走时每颗晚一拍落地，直接接上已经在走的步子。
 */
function morph(loader: HTMLElement, from: WaitLoaderMotion, to: WaitLoaderMotion): Animation[] {
  const start = timelineNow();
  const travel = motionMs("--dsh-claude-duration-dot-morph", 680);
  const settle = motionMs("--dsh-claude-duration-dot-settle", 80);
  const scaleEase = motionEase("--dsh-claude-ease-harmonic");
  const center = centerOf(loader);
  const fromEntry = laneEntry(from);
  const toEntry = laneEntry(to);
  const timing = timingOf(laneOf(loader, from));
  const leaving = dotsOf(loader, from);
  const leavingOrigins = leaving.map(originOf);
  const leavingClocks = leaving.map(clockOf);
  const leavingSamplers = leaving.map((dot, at) => samplerOf(dot, leavingClocks[at], leavingOrigins[at]));
  const moments = leavingClocks.map((clock) => waitFor(clock, timing.leaves));
  const stood = leavingSamplers.map((sample, at) => sample(moments[at]));
  const sharedSwirlEnd = Math.max(...moments) + travel;
  const waveSyncArrival = fromEntry.sync && to === "bounce";
  const lineWalkArrival = to === "line";
  const lineStagger = motionMs("--dsh-claude-period-dot-line", 1250) / 8;
  place(loader, to, from);
  const arriving = dotsOf(loader, to);
  const arrivingOrigins = arriving.map(originOf);
  const clocks = toEntry.sync
    ? anchor(arriving, start, sharedSwirlEnd, toEntry.landShare)
    : waveSyncArrival
      ? anchor(arriving, start, sharedSwirlEnd + settle, 0)
      : anchor(arriving, start);
  const arrivingSamplers = arriving.map((dot, at) => samplerOf(dot, clocks[at], arrivingOrigins[at]));
  const swirlEnds = arriving.map((_, at) => {
    if (toEntry.sync || waveSyncArrival) return sharedSwirlEnd;
    if (lineWalkArrival) return sharedSwirlEnd + at * lineStagger;
    return moments[Math.min(at, moments.length - 1)] + travel;
  });
  const landEnds = arriving.map((_, at) => {
    if (toEntry.sync) return sharedSwirlEnd;
    if (waveSyncArrival) return sharedSwirlEnd + settle + at * (clocks[at].turn / 6);
    return swirlEnds[at];
  });
  const pairTargets = arrivingSamplers.map((sample, at) => sample(landEnds[at]));
  const pairs = pairDots(leaving.length, arriving.length, (one, two) => {
    const target =
      toEntry.sync || waveSyncArrival || lineWalkArrival
        ? pairTargets[two]
        : arrivingSamplers[two](moments[one] + travel);
    return swirlCost(stood[one], target, center);
  });
  // 一颗入场点的几位搭档里，最先静止的那颗把位置让给它；其余的随后飞过去会合。
  const leads = arriving.map((_, at) =>
    pairs
      .filter((p) => p[1] === at)
      .map((p) => p[0])
      .reduce((first, one) => (moments[one] < moments[first] ? one : first)),
  );
  const animations: Animation[] = [];
  for (const [one, dot] of leaving.entries()) {
    if (leads.includes(one)) {
      animations.push(switchDot(dot, false, moments[one], start));
      continue;
    }
    const partner = pairs.find((p) => p[0] === one);
    if (!partner) continue;
    const arrivingAt = partner[1];
    const endAt =
      toEntry.sync || waveSyncArrival ? sharedSwirlEnd : lineWalkArrival ? landEnds[arrivingAt] : moments[one] + travel;
    const meet = arrivingSamplers[arrivingAt](waveSyncArrival || lineWalkArrival ? landEnds[arrivingAt] : endAt);
    animations.push(
      handOverAnimation(
        dot,
        spareSwirlKeyframes(stood[one], meet, center),
        { duration: Math.max(1, endAt - moments[one]), delay: moments[one], easing: "linear", fill: "forwards" },
        start,
      ),
    );
    animations.push(switchDot(dot, false, endAt, start));
  }
  for (const [at, dot] of arriving.entries()) {
    const lead = leads[at];
    const wait = moments[lead];
    const swirlEnd = toEntry.sync || waveSyncArrival ? sharedSwirlEnd : lineWalkArrival ? swirlEnds[at] : wait + travel;
    const landEnd = toEntry.sync ? sharedSwirlEnd : waveSyncArrival ? landEnds[at] : swirlEnd;
    const landed = arrivingSamplers[at](landEnd);
    animations.push(switchDot(dot, true, wait, start));
    animations.push(
      handOverAnimation(
        dot,
        arrivingSwirlKeyframes(arrivingSamplers[at], stood[lead], landed, center, wait, swirlEnd, landEnd),
        { duration: Math.max(1, landEnd - wait), delay: wait, easing: "linear", composite: "add" },
        start,
      ),
    );
    if (stood[lead].scaleX !== landed.scaleX || stood[lead].scaleY !== landed.scaleY) {
      animations.push(
        handOverAnimation(
          dot,
          [{ scale: `${stood[lead].scaleX} ${stood[lead].scaleY}` }, { scale: `${landed.scaleX} ${landed.scaleY}` }],
          { duration: Math.max(1, swirlEnd - wait), delay: wait, easing: scaleEase },
          start,
        ),
      );
    }
  }
  return animations;
}

function rendered(el: HTMLElement) {
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : el.offsetParent !== null;
}

function handOver(loader: HTMLElement, state: LoaderState, from: WaitLoaderMotion | null, to: WaitLoaderMotion) {
  dropHandOver(loader);
  state.motion = to;
  const n = ++state.handOvers;
  if (document.hidden || motionReduced() || !rendered(loader)) {
    place(loader, to, null);
    return;
  }
  if (from === null) {
    open(loader, to);
    return;
  }
  let animations: Animation[];
  try {
    animations = morph(loader, from, to);
  } catch {
    // 读不到动画（比如刚被隐藏）就直接换道，不做交接。
    dropHandOver(loader);
    place(loader, to, null);
    return;
  }
  void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
    if (!loader.isConnected || loaders.get(loader) !== state || state.handOvers !== n) return;
    place(loader, to, null);
    dropHandOver(loader);
  });
}

function nextMotion(motion: WaitLoaderMotion): WaitLoaderMotion {
  const others = LANES.filter((l) => l.motion !== motion);
  return others[Math.floor(Math.random() * others.length)].motion;
}

/** 建一个等待圆点：四条道、每条道的点一次建好。圆点只是装饰，读屏听的是外面那行的 live region。 */
export function buildWaitLoader(loader: HTMLElement) {
  loader.replaceChildren();
  for (const { lane, dots } of LANES) {
    const box = document.createElement("span");
    box.className = `wl-lane ${lane} ${RESTING}`;
    for (let i = 0; i < dots; i += 1) {
      const dot = document.createElement("i");
      dot.className = DOT;
      box.append(dot);
    }
    loader.append(box);
  }
}

/** 随机挑一种走法开场。 */
export function startWaitLoader(loader: HTMLElement) {
  if (loaders.has(loader)) return;
  const opening = motionReduced() ? STILL_MOTION : LANES[Math.floor(Math.random() * LANES.length)].motion;
  const state: LoaderState = {
    motion: opening,
    handOvers: 0,
    outputting: false,
    lastHandOverAt: timelineNow(),
    pending: null,
  };
  loaders.set(loader, state);
  handOver(loader, state, null, opening);
}

/** 模型是否正在输出。输出中保持走法；从「输出中」落到「安静」的那一刻、且距上次交接过了最短间隔，下一帧换走法。 */
export function setWaitLoaderOutputting(loader: HTMLElement, outputting: boolean) {
  const state = loaders.get(loader);
  if (!state) return;
  const was = state.outputting;
  state.outputting = outputting;
  if (!was || outputting) return;
  if (motionReduced() || !loader.isConnected || state.pending !== null) return;
  if (timelineNow() - state.lastHandOverAt < motionMs("--dsh-claude-duration-dot-handover-gap", 2500)) return;
  state.pending = requestAnimationFrame(() => {
    state.pending = null;
    if (!loader.isConnected || loaders.get(loader) !== state || motionReduced()) return;
    state.lastHandOverAt = timelineNow();
    handOver(loader, state, state.motion, nextMotion(state.motion));
  });
}

/** 动效设置变了：减弱时停回静止画面，否则保持当前走法。 */
export function resyncWaitLoader(loader: HTMLElement) {
  const state = loaders.get(loader);
  if (!state) return;
  if (state.pending !== null) cancelAnimationFrame(state.pending);
  state.pending = null;
  dropHandOver(loader);
  if (motionReduced()) state.motion = STILL_MOTION;
  place(loader, state.motion, null);
}

export function releaseWaitLoader(loader: HTMLElement) {
  const state = loaders.get(loader);
  if (state?.pending != null) cancelAnimationFrame(state.pending);
  dropHandOver(loader);
  loaders.delete(loader);
}
