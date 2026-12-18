// 主窗口去掉系统标题栏（12-02）：c2native 1.2.0 的 win.chrome / win.drag / win.zoom。
// 页面铺满整窗，红绿灯由原生挪到和顶栏同一行（中心离顶 23px，对齐 46px 高的 .top）。
// html 上加 c2win，--tl-right 给出红绿灯右边缘，侧栏品牌行和收起侧栏后的顶栏据此让位；全屏时红绿灯消失，加 c2win-full。
// 网页里拖不动窗口：在顶栏 / 品牌行的空白处按下时交给原生 performWindowDrag，双击按系统设置缩放。
import { call, has, hello, on } from "./native";

const LIGHTS_CY = 23;
type Rect = { left: number; right: number; top: number; bottom: number } | null;

function apply(lights: Rect, fullscreen: boolean) {
  const root = document.documentElement;
  root.classList.add("c2win");
  root.classList.toggle("c2win-full", fullscreen || !lights);
  if (lights) root.style.setProperty("--tl-right", `${Math.ceil(lights.right)}px`);
}

// 这些地方按下是正常点击 / 选字，不拖窗口
const INTERACTIVE =
  "button, a, input, textarea, select, label, summary, [role=button], [role=menuitem], [role=tab], [contenteditable], [draggable=true], .no-drag";
const DRAG_ZONES = ".top, .brand, .side-top";

function onMouseDown(ev: MouseEvent) {
  if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
  const t = ev.target as Element | null;
  if (!t?.closest?.(DRAG_ZONES) || t.closest(INTERACTIVE)) return;
  // 顶栏里的标题文字也算空白（只显示，不可编辑）
  if (ev.detail === 2) {
    ev.preventDefault();
    void call("win.zoom", {}, 3000).catch(() => {});
    return;
  }
  if (ev.detail > 2) return;
  void call("win.drag", {}, 3000).catch(() => {});
}

export async function initWinChrome(): Promise<void> {
  const h = await hello();
  if (!h || h.win !== 0 || !(await has("win.chrome"))) return;
  try {
    const r = await call<{ lights: Rect; fullscreen: boolean }>(
      "win.chrome",
      { hide: true, lightsY: LIGHTS_CY, title: "Urd Desktop", appName: "Urd Desktop" },
      5000,
    );
    apply(r.lights, r.fullscreen);
  } catch (e) {
    console.warn("[winchrome]", e);
    return;
  }
  on("win.chrome", (ev) => apply(ev.lights, ev.fullscreen));
  document.addEventListener("mousedown", onMouseDown);
}
