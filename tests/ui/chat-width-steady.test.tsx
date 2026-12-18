// 短对话里流式一段长回答：竖向滚动条出现的那一下，已有的消息不能左右挪、不能重新折行。
// 滚动条的位置一直留着（scrollbar-gutter: stable）。Windows 的 WebView2 画 10px 的滚动条，
// 测试里的 Chromium 也要显示滚动条才看得到（vitest.config.ts 去掉了 --hide-scrollbars）。
import { chat, conv, got, history, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";
import { seal, stats, text, user } from "../unit/events";

const live = (kind: string, t = "") => chat({ t: "event", session: "a", kind, text: t });

test("回答变长、出现滚动条时，上面的消息不挪位置", async () => {
  await list(conv("a", "甲"));
  useC2.getState().open("a");
  const host = await show(
    <div className="primary-pane" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <Chat />
      <div className="dock">
        <Composer />
      </div>
    </div>,
  );
  await history("a", seal([user("问一"), text("短回答。"), stats()]));
  await vi.waitFor(() => expect(host.querySelectorAll(".m.ai")).toHaveLength(1));
  const sc = host.querySelector<HTMLElement>(".chat")!;
  const first = host.querySelector<HTMLElement>(".m.ai")!;
  expect(sc.scrollHeight).toBeLessThanOrEqual(sc.clientHeight); // 开始时还没有滚动条
  const before = first.getBoundingClientRect();

  void useC2.getState().send("再问一句", []);
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1));
  await live("status", "running");
  await live("user", "再问一句");
  for (let i = 0; i < 80; i++) await live("delta", i % 5 === 4 ? "\n\n" : `第${i}块比较长的一句话，让它多占几行，`);
  await vi.waitFor(() => expect(sc.scrollHeight).toBeGreaterThan(sc.clientHeight)); // 已经长出滚动条

  const after = first.getBoundingClientRect();
  expect([after.left, after.width]).toEqual([before.left, before.width]);
});
