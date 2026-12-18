// 发送飞行（DSH chat-send/send-flight）：按发送时记下输入框的样子，等自己那条消息出现，
// 用一个替身从输入框飞到气泡的位置，落地后真气泡现身、替身淡出。
// 竖直走欠阻尼弹簧（落地有一点回弹），横向和形状走临界阻尼、在前 45% 的时间里收拢成气泡；
// 目标每帧现量：飞行中列表还在动（流式上移、新行进来）也追得上。
import { motionMs, motionReduced } from "./motion";

const ACROSS_OMEGA = 16;
const RISE_DAMPING = 0.75;
const RISE_OMEGA = 7.5;
const MORPH_END = 0.45;
/** 发出去以后多久内出现的那条消息才算这次发送的落点 */
const ARM_MS = 2500;

function spring(u: number, damping: number, omega: number) {
  if (damping >= 1) return 1 - (1 + omega * u) * Math.exp(-omega * u);
  const d = omega * Math.sqrt(1 - damping * damping);
  return 1 - Math.exp(-damping * omega * u) * (Math.cos(d * u) + ((damping * omega) / d) * Math.sin(d * u));
}
const riseResidual = spring(1, RISE_DAMPING, RISE_OMEGA) - 1;
const rise = (u: number) => spring(u, RISE_DAMPING, RISE_OMEGA) - riseResidual * u * u * u;
const morphEnd = spring(1, 1, ACROSS_OMEGA);
const morph = (u: number) => (u >= MORPH_END ? 1 : spring(u / MORPH_END, 1, ACROSS_OMEGA) / morphEnd);

interface Look {
  left: number;
  bottom: number;
  width: number;
  height: number;
  radius: number;
  padT: number;
  padR: number;
  padB: number;
  padL: number;
  font: number;
  line: number;
  bg: string;
  border: string;
}

let armed: { look: Look; text: string; at: number } | null = null;

/** 输入框那边：发送前记下外框和文字的样子（外框 = 有底色和圆角的那一层）。 */
export function armFlight(box: HTMLElement | null, text: string) {
  armed = null;
  if (!box || document.hidden || motionReduced() || !text.trim()) return;
  const ta = box.querySelector("textarea");
  const r = box.getBoundingClientRect();
  const cs = getComputedStyle(box);
  const t = ta ? ta.getBoundingClientRect() : r;
  const ts = ta ? getComputedStyle(ta) : cs;
  const px = (v: string) => parseFloat(v) || 0;
  const font = px(ts.fontSize) || 15;
  armed = {
    text,
    at: performance.now(),
    look: {
      left: r.left,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
      radius: px(cs.borderTopLeftRadius),
      padT: t.top - r.top + px(ts.paddingTop),
      padL: t.left - r.left + px(ts.paddingLeft),
      padR: r.right - t.right + px(ts.paddingRight),
      padB: Math.max(0, r.bottom - t.bottom + px(ts.paddingBottom)),
      font,
      line: px(ts.lineHeight) || font * 1.5,
      bg: cs.backgroundColor,
      border: cs.borderTopColor,
    },
  };
}

/** 没发出去（出错、取消）：收回。 */
export function disarmFlight() {
  armed = null;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * 消息那边：自己刚发的那条挂上来时调用。对上了就起飞并返回 true（气泡先藏着），对不上返回 false，
 * 用原来的放大入场。
 */
export function fly(bubble: HTMLElement, text: string) {
  const a = armed;
  if (!a || performance.now() - a.at > ARM_MS || !(text === a.text || text.endsWith(a.text))) return false;
  armed = null;
  const from = a.look;
  const bs = getComputedStyle(bubble);
  const px = (v: string) => parseFloat(v) || 0;
  const to = {
    radius: px(bs.borderTopLeftRadius),
    padT: px(bs.paddingTop),
    padR: px(bs.paddingRight),
    padB: px(bs.paddingBottom),
    padL: px(bs.paddingLeft),
    font: px(bs.fontSize) || 15,
    line: px(bs.lineHeight) || 24,
    bg: bs.backgroundColor,
  };
  // flown 留着：落地后不要再播那个放大入场
  bubble.classList.add("flying", "flown");
  const ghost = document.createElement("div");
  ghost.className = "send-ghost";
  ghost.setAttribute("aria-hidden", "true");
  ghost.textContent = bubble.textContent;
  ghost.style.color = bs.color;
  Object.assign(ghost.style, {
    left: from.left + "px",
    top: from.bottom - from.height + "px",
    width: from.width + "px",
    height: from.height + "px",
    borderRadius: from.radius + "px",
    padding: `${from.padT}px ${from.padR}px ${from.padB}px ${from.padL}px`,
    fontSize: from.font + "px",
    lineHeight: from.line + "px",
    backgroundColor: from.bg,
  });
  document.body.appendChild(ghost);
  const duration = motionMs("--dsh-claude-duration-flight", 400);
  const landing = motionMs("--dsh-claude-duration-surface", 150);
  let start = 0;
  let raf = 0;
  const finish = () => {
    cancelAnimationFrame(raf);
    document.removeEventListener("visibilitychange", onVisibility);
    bubble.classList.remove("flying");
    ghost.remove();
  };
  const onVisibility = () => {
    if (document.hidden) finish();
  };
  document.addEventListener("visibilitychange", onVisibility);
  // 沿用飞行时的帧循环淡出。填充结束帧的动画会在 WebKit 里留住已移除的替身和气泡。
  const fade = (now: number) => {
    const opacity = 1 - (now - start) / landing;
    if (!(opacity > 0) || !bubble.isConnected) {
      finish();
      return;
    }
    ghost.style.opacity = String(opacity);
    raf = requestAnimationFrame(fade);
  };
  const frame = (now: number) => {
    if (!bubble.isConnected) {
      finish();
      return;
    }
    if (!start) start = now;
    const u = Math.min(1, (now - start) / duration);
    const m = morph(u),
      y = rise(u);
    const d = bubble.getBoundingClientRect();
    const height = lerp(from.height, d.height, m);
    const bottom = lerp(from.bottom, d.bottom, y);
    const g = ghost.style;
    g.left = lerp(from.left, d.left, m) + "px";
    g.width = lerp(from.width, d.width, m) + "px";
    g.height = height + "px";
    g.top = bottom - height + "px";
    g.borderRadius = lerp(from.radius, to.radius, m) + "px";
    g.padding = `${lerp(from.padT, to.padT, m)}px ${lerp(from.padR, to.padR, m)}px ${lerp(from.padB, to.padB, m)}px ${lerp(from.padL, to.padL, m)}px`;
    g.fontSize = lerp(from.font, to.font, m) + "px";
    g.lineHeight = lerp(from.line, to.line, m) + "px";
    g.backgroundColor = `color-mix(in srgb, ${to.bg} ${(m * 100).toFixed(1)}%, ${from.bg})`;
    g.boxShadow = `inset 0 0 0 1px color-mix(in srgb, ${from.border} ${((1 - m) * 100).toFixed(1)}%, transparent)`;
    if (u < 1) raf = requestAnimationFrame(frame);
    else {
      bubble.classList.remove("flying");
      start = now;
      raf = requestAnimationFrame(fade);
    }
  };
  // 等这一轮提交里 Chat 跟到底部以后再量第一帧（rAF 在这次绘制之前跑，气泡不会先露一帧）
  raf = requestAnimationFrame(frame);
  return true;
}
