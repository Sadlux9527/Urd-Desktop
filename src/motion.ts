import { useEffect, useRef, useState } from "react";
// 读动效 token 的毫秒数。tokens.css 里写的是 240ms，但 Vite 压缩 CSS 时会改写成 .24s，所以两种单位都要认。
/** 设置里的「动效」：data-motion 已经算上了系统的「减弱动态效果」，不要再自己查媒体查询（会盖掉「总是」）。 */
export const motionReduced = () => document.documentElement.dataset.motion === "reduced";

export function motionMs(name: string, fallback: number) {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const v = parseFloat(raw);
  if (!Number.isFinite(v)) return fallback;
  return /ms$/.test(raw) ? v : /s$/.test(raw) ? v * 1000 : v;
}

/**
 * 侧栏这类「开关后整块挂载 / 卸载」的面板：关的时候先留在 DOM 里播完退场，再卸载。
 * closing 时组件自己加 data-closing 走 CSS 退场；anim 表示这次是用户开关的（首屏挂载不播入场）。
 */
export function usePresence(open: boolean, exitVar: string, fallback: number) {
  const [mounted, setMounted] = useState(open);
  const initial = useRef(open);
  const toggled = useRef(false);
  // 渲染里就要知道：开的那一帧元素挂载时已带 data-anim，@starting-style 才会生效
  if (open !== initial.current) toggled.current = true;
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    // 遮挡时 CSS 已关掉过渡，后台定时器还可能被节流。
    if (motionReduced() || document.documentElement.hasAttribute("data-page-hidden")) {
      setMounted(false);
      return;
    }
    const t = setTimeout(() => setMounted(false), motionMs(exitVar, fallback));
    return () => clearTimeout(t);
  }, [open]);
  return { mounted: open || mounted, closing: !open && mounted, anim: toggled.current };
}
