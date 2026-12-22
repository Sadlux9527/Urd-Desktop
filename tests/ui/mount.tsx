// 界面测试共用：真组件、真样式、真 store，只有 Tauri 那一侧是假的（tests/unit/fake-tauri.ts）。
// 要写在第一个 import，理由和 fake-tauri 一样。
import { chat, fake, push } from "../unit/fake-tauri";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, vi } from "vitest";
import { page, userEvent, type Locator } from "vitest/browser";
import { useC2 } from "../../src/store";
import type { ChatEvent } from "../../src/timeline";
import { DialogHost } from "../../src/components/ui";
import "katex/dist/katex.min.css";
import "../../src/tokens.css";
import "../../src/styles/palette-urd.css";
import "../../src/styles.css";
import "../../src/styles/sidebar.css";

export { chat, fake, push };
export const history = (session: string, events: ChatEvent[]) => chat({ t: "history", session, events, more: false });
export const conv = (id: string, title = id, more: object = {}) => ({
  id,
  title,
  running: false,
  updated_at: 1,
  ...more,
});
export const list = (...sessions: object[]) => chat({ t: "sessions", sessions });
/** 服务器收到的某一种消息 */
export const got = (t: string) => fake.sent.filter((m) => m.t === t);

/**
 * 后台通知在 src/attention.ts 里 200ms 合并一次再发。在假的 setTimeout 下跑：每批事件后调 flush() 发出这一批，
 * 再直接核对假桥收到的。不用 expect.poll 等，发版机卡顿超过 1 秒时最后一次轮询会错过已送达的通知。
 * 结束前把没发的发掉，否则合并计时器一直挂着，同文件后面的用例排不上新通知。
 */
export async function noticeBatches(run: (flush: () => void) => Promise<void>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await run(() => vi.runOnlyPendingTimers());
  } finally {
    try {
      vi.runOnlyPendingTimers();
    } finally {
      vi.useRealTimers(); // 假时钟漏到后面的用例，它们会全卡在等待上
    }
  }
}

let root: Root | null = null;
/** 画出来，等第一次提交完。外层和 App 一样占满窗口 */
export async function show(ui: ReactNode, withDialog = true) {
  const host = document.createElement("div");
  host.id = "root";
  host.style.cssText = "display:flex;flex-direction:column;height:100vh;position:relative";
  document.body.append(host);
  const r = (root = createRoot(host));
  // 当场提交第一棵树。交给调度器排队的话，机器忙时可能 1 秒都轮不到，测试还没开始就超时
  flushSync(() =>
    r.render(
      <>
        {ui}
        {withDialog && <DialogHost />}
      </>,
    ),
  );
  await expect.poll(() => host.childElementCount, { message: "show() 没有画出任何东西" }).toBeGreaterThan(0);
  return host;
}
beforeAll(async () => {
  await vi.waitFor(() => expect(useC2.getState().prefs.active).toBe("c1"));
  await push("c2ly-status", "online");
  // 字体是 font-display: swap。先用后备字体排的回答行，滚出屏幕后 content-visibility 一直记着旧高度，
  // 滚回来才换字体变矮；Windows CI 的后备字体宽一些，chat-auto-scroll 因此差 82px。先加载好再画
  const css = getComputedStyle(document.documentElement);
  await Promise.all(
    ["--font-ui", "--font-prose", "--font-code"].map((v) =>
      document.fonts.load(`16px ${css.getPropertyValue(v)}`, "Aa"),
    ),
  );
  // 同一个浏览器页面跑过的上一个文件会把鼠标留在原地；停在侧栏某行上就算悬停，那行尾巴的状态被按钮换掉。先挨到右下角
  const corner = document.body.appendChild(document.createElement("div"));
  corner.style.cssText = "position:fixed;right:0;bottom:0;width:4px;height:4px";
  await userEvent.hover(page.elementLocator(corner));
  corner.remove();
});
/**
 * 点按钮、再点菜单里的一项。Windows 的 WebKit 上偶发点了按钮菜单没出来（docs/待办-bug排查.md「发版机上的偶发失败」）：
 * 挂了带出每次按下、松开、点击落在谁身上，按钮挪没挪、开没开过，好分清是没点到还是开了又被关掉。
 */
export async function pickInMenu(button: Locator, item: Locator) {
  const trace: string[] = [];
  const start = performance.now();
  const note = (what: string) => trace.push(`${Math.round(performance.now() - start)}ms ${what}`);
  const el = button.element();
  const where = () => {
    const { x, y } = el.getBoundingClientRect();
    return `按钮在 ${Math.round(x)},${Math.round(y)}${el.isConnected ? "" : "（已不在页面上）"} expanded=${el.getAttribute("aria-expanded")}`;
  };
  const pointer = (e: Event) => {
    const t = e.target as Element;
    note(`${e.type} 落在 ${t.tagName}.${t.getAttribute("class") ?? ""}「${t.textContent?.slice(0, 12)}」，${where()}`);
  };
  const watch = new MutationObserver(() => note(where()));
  watch.observe(el, { attributeFilter: ["aria-expanded"] });
  const types = ["pointerdown", "pointerup", "click"];
  for (const type of types) addEventListener(type, pointer, true);
  try {
    await userEvent.click(button);
    await userEvent.click(item);
  } catch (e) {
    const open = [...document.querySelectorAll(".pop[data-open]")].map((p) => p.getAttribute("aria-label"));
    note(`结束，${where()}，开着的菜单：${open.join("、") || "无"}`);
    throw Object.assign(e as Error, { message: `${(e as Error).message}\n${trace.join("\n")}` });
  } finally {
    watch.disconnect();
    for (const type of types) removeEventListener(type, pointer, true);
  }
}

export function hide() {
  root?.unmount();
  root = null;
  document.getElementById("root")?.remove();
}
afterEach(() => {
  hide();
  useC2.getState().newChat();
  fake.sent.length = 0;
});
