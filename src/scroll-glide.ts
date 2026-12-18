// 跳转滑行（DSH engine/scroll-ease + turn-nav-jump glideLanding）：远的目标先一步跳到只差 lead 的地方，
// 最后一段走临界阻尼弹簧（不过冲），短距离 95% 约 170ms 走完。滑行中有人动了滚动位置（滚轮、拖滚动条）就让出。
import { motionReduced } from "./motion";

const OMEGA = 28;
const MAX_SPEED = 2400; // px/s
const MAX_ACCEL = 24000; // px/s²
const STEP_S = 0.001;
const DONE_PX = 0.5;
const REST_PX_S = 10;
const MOVED_PX = 1.5;
const MAX_FRAME_MS = 64;
const NOMINAL_FRAME_MS = 16.7;

const running = new WeakMap<HTMLElement, number>();

function stepSpring(position: number, velocity: number, target: number, seconds: number) {
  for (let spent = 0; spent < seconds; spent += STEP_S) {
    const step = Math.min(STEP_S, seconds - spent);
    let a = OMEGA * OMEGA * (target - position) - 2 * OMEGA * velocity;
    a = Math.max(-MAX_ACCEL, Math.min(MAX_ACCEL, a));
    velocity = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, velocity + a * step));
    position += velocity * step;
  }
  return { position, velocity };
}

export function stopGlide(el: HTMLElement) {
  const id = running.get(el);
  if (id !== undefined) cancelAnimationFrame(id);
  running.delete(el);
}

/** 把 el 滚到 destination()（每帧现量，目标在长也追得上）。 */
export function glideScroll(el: HTMLElement, destination: () => number, lead = 480) {
  stopGlide(el);
  const end = () => el.scrollHeight - el.clientHeight;
  const clampTarget = () => Math.max(0, Math.min(end(), destination()));
  if (motionReduced()) {
    el.scrollTop = clampTarget();
    return;
  }
  let target = clampTarget();
  let position = el.scrollTop;
  if (Math.abs(target - position) <= 1) return;
  if (Math.abs(target - position) > lead) position = target - Math.sign(target - position) * lead;
  el.scrollTop = position;
  let written = el.scrollTop;
  let velocity = 0;
  let last = 0;
  const frame = (now: number) => {
    if (!el.isConnected || Math.abs(el.scrollTop - written) > MOVED_PX) {
      running.delete(el);
      return;
    }
    const ms = last === 0 ? NOMINAL_FRAME_MS : Math.min(MAX_FRAME_MS, Math.max(0, now - last));
    last = now;
    target = clampTarget();
    const m = stepSpring(position, velocity, target, ms / 1000);
    velocity = m.velocity;
    position = Math.max(0, Math.min(end(), m.position));
    if (Math.abs(target - position) <= DONE_PX && Math.abs(velocity) <= REST_PX_S) {
      el.scrollTop = target;
      running.delete(el);
      return;
    }
    el.scrollTop = position;
    written = el.scrollTop;
    if (Math.abs(written - position) > MOVED_PX) {
      running.delete(el);
      return;
    }
    running.set(el, requestAnimationFrame(frame));
  };
  running.set(el, requestAnimationFrame(frame));
}
