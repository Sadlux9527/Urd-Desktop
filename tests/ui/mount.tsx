// 界面测试共用：真组件、真样式、真 store，只有 Tauri 那一侧是假的（tests/unit/fake-tauri.ts）。
// 要写在第一个 import，理由和 fake-tauri 一样。
import { chat, fake, push } from "../unit/fake-tauri";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, vi } from "vitest";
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
});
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
