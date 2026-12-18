// 发出后多久去查连接：小消息 3 秒没回音就查，带大图的按大小多等，免得传得慢被当成断线。
// 探测的计时全由测试推。send.test.tsx 整个文件模拟着 Date 和 setInterval，中途换时钟会丢掉那边排好的定时扫描，所以单放一个文件。
import { chat, conv, fake, got, history, list, push, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";
import type { ChatEvent } from "../../src/timeline";

afterEach(async () => {
  for (const k of Object.keys(fake.on)) delete fake.on[k];
  // 服务器收下，发件箱清空，不留给别的测试
  for (const m of got("chat_send")) {
    await chat({ t: "event", session: "", kind: "accepted", text: m.id });
    await chat({ t: "event", session: m.session, kind: "user", text: m.text });
  }
});

test("带大图的消息传得慢，不当成断线去查连接；小消息照旧 3 秒查一次", async () => {
  let probes = 0;
  fake.on.probe_link = () => {
    probes++;
    return null;
  };
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("a"));
  useC2.getState().open("a");
  await history("a", [[1, "user", "旧的一句"]] as unknown as ChatEvent[]);
  await show(<Composer />);
  const { send } = useC2.getState();
  // 先发 2 MB 的图（按 50 KB/s 多等 40 秒），再发一句小的。发件箱 3 分钟才放弃，推 43 秒碰不到
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await send("看图", [{ media_type: "image/png", data: "x".repeat(2_000_000) }]);
    await send("小的", []);
    expect(got("chat_send").map((m) => m.text)).toEqual(["看图", "小的"]);
    await vi.advanceTimersByTimeAsync(2999);
    expect(probes).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(probes).toBe(1); // 小的到 3 秒，查一次；图还在传，不查
    await vi.advanceTimersByTimeAsync(39_999);
    expect(probes).toBe(1); // 图要等足 3 + 40 秒
    await vi.advanceTimersByTimeAsync(1);
    expect(probes).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});
