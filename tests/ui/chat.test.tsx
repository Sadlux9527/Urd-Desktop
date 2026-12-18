import { chat, conv, got, history, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";
import { ev, seal, stats, text, user } from "../unit/events";

const frame = () => new Promise((ok) => requestAnimationFrame(ok));
const live = (kind: string, text = "") => chat({ t: "event", session: "a", kind, text });
const long = (n: number) =>
  Array.from({ length: n }, (_, i) => `第 ${i + 1} 段，这里写几句话，让它占上一两行，看看收尾的时候画面动不动。`).join(
    "\n\n",
  );

/** 发一条消息，流式收完回答和一次工具，返回收尾前后每一帧里同一段文字的位移 */
async function finish(anchor: boolean, paragraphs: number) {
  useUiPrefs.getState().setChatAnchor(anchor);
  await list(conv("a", "甲"));
  useC2.getState().open("a");
  const host = await show(<Chat />);
  await history("a", seal([user("先问一句"), text(long(12)), stats()]));
  await vi.waitFor(() => expect(host.querySelectorAll(".m.ai")).toHaveLength(1));
  void useC2.getState().send("再问一句", []);
  await vi.waitFor(() => expect(got("chat_send")).toHaveLength(1));
  await live("status", "running");
  await live("user", "再问一句");
  await live("thinking", "想一想");
  await live("tool_call", 'exec({"command":"ls"})');
  await live("tool_result", "a\nb\nc");
  const answer = long(paragraphs),
    chars = [...answer];
  for (let i = 0; i < chars.length; i += 12) {
    await live("delta", chars.slice(i, i + 12).join(""));
    if (i % 48 === 0) await frame();
  }
  const mark = () =>
    [...[...host.querySelectorAll(".m.ai")].at(-1)!.querySelectorAll("p")].find((p) =>
      p.textContent!.startsWith(`第 ${paragraphs - 1} 段`),
    )!;
  // 等滑动停下来。回答行上还有 transform 过渡在跑（scrollTop、offsetTop 不变，屏幕位置在变），
  // 慢机器上会拖过 expect.poll 默认的 1 秒：先等有限时长的动画真的结束（等待行的循环动画不算），再确认位置不动
  // 逐帧看，不等 finished：元素被移走的动画在 WebKit 里 finished 一直不落定
  const moving = () =>
    document
      .getAnimations()
      .some((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity);
  while (moving()) await frame();
  let last = NaN;
  await expect
    .poll(
      async () => {
        const y = mark().getBoundingClientRect().top,
          still = y === last;
        last = y;
        await frame();
        await frame();
        return still;
      },
      { interval: 100 },
    )
    .toBe(true);

  const before = mark().getBoundingClientRect().top,
    moves: number[] = [];
  let on = true;
  const watch = (async () => {
    while (on) {
      await frame();
      moves.push(Math.round(mark().getBoundingClientRect().top - before));
    }
  })();
  try {
    await live("text", answer);
    await frame();
    await frame();
    await live("mark", "m-2");
    await live("stats", JSON.stringify({ ms: 1000, output: 9, context: 9000 }));
    await live("status", "idle");
    // 保留原来的观察窗口，慢机器还要采够帧，且确实画完收尾。
    await new Promise((ok) => setTimeout(ok, 800));
    await expect.poll(() => moves.length).toBeGreaterThan(10);
    await expect.poll(() => host.querySelector(".working, .m.ai.streaming")).toBeNull();
  } finally {
    on = false;
    await watch;
  }
  expect(moves.length).toBeGreaterThan(10);
  return moves;
}

// 收尾会多出一行时间和用量，跟着底部走时可以往上让一点，但不能来回甩
test.each([
  ["跟着底部走，回答比窗口长", false, 24],
  ["定在提问那一行，回答很短", true, 3],
  ["定在提问那一行，回答比窗口长", true, 24],
])("回答收尾时画面不上下跳：%s", async (_, anchor, paragraphs) => {
  const moves = await finish(anchor, paragraphs),
    down = moves.map((y, i) => y - (moves[i - 1] ?? 0));
  expect(Math.max(...down), `每一帧的位移：${moves.join(" ")}`).toBeLessThanOrEqual(2);
  expect(Math.min(...moves), `每一帧的位移：${moves.join(" ")}`).toBeGreaterThan(anchor ? -3 : -80);
});

test("跨两条提问选字，取消后重新布局中间的回答", async () => {
  await list(conv("a"));
  useC2.getState().open("a");
  const host = await show(<Chat />);
  await history("a", seal([user("第一问"), text("中间的回答"), stats(), user("第二问"), text("最后的回答"), stats()]));
  const row = () =>
    [...host.querySelectorAll<HTMLElement>(".row-skip")].find((r) => r.textContent?.includes("中间的回答"));
  await vi.waitFor(() => expect(row()?.dataset.laidOut).toBe("1"));
  const [start, end] = ["第一问", "第二问"].map((ask) => {
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent === ask) return n;
    throw new Error(`找不到「${ask}」`);
  });
  const sel = getSelection()!;
  sel.setBaseAndExtent(start, 0, end, end.textContent!.length);
  document.dispatchEvent(new Event("selectionchange"));
  expect(sel.toString()).toContain("中间的回答");
  sel.removeAllRanges();
  document.dispatchEvent(new Event("selectionchange"));
  expect(row()?.dataset.laidOut).toBeUndefined();
  await vi.waitFor(() => expect(row()?.dataset.laidOut).toBe("1"));
});

test("M22 切换运行中对话后等待计时不继承上个会话的挂载时间", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
    await list(conv("working-clock-a", "甲", { running: true }), conv("working-clock-b", "乙", { running: true }));
    useC2.getState().open("working-clock-a");
    const host = await show(<Chat />);
    const pageAt = (label: string) =>
      seal([user(label), text(`${label} 的回答`), stats()]).map((item) => ({ ...item, at: Date.now() / 1000 }));
    await history("working-clock-a", pageAt("A 的问题"));
    const aClock = host.querySelector(".wait-clock")!;
    await vi.waitFor(() => expect(aClock.textContent).toBe("1秒"));

    vi.setSystemTime(new Date("2026-12-06T10:00:30Z"));
    useC2.getState().open("working-clock-b");
    await history(
      "working-clock-b",
      pageAt("B 的问题").map((item) => ({ ...item, at: Date.now() / 1000 + 30 })),
    );
    const bClock = host.querySelector(".wait-clock")!;
    await vi.waitFor(() => expect(bClock.textContent).toBe("1秒"));
    expect(bClock).not.toBe(aClock);
  } finally {
    vi.useRealTimers();
  }
});

test("点「从这里重来」不弹确认框，直接把消息放进输入框并显示重来条", async () => {
  await list(conv("rw", "重来测试"));
  useC2.getState().open("rw");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await history("rw", seal([user("原始提问"), text("一段回答"), ev("mark", "m1"), stats()]));

  const rewindBtn = page.getByRole("button", { name: "从这里重来", exact: true });
  const rerunBtn = page.getByRole("button", { name: "重跑这一轮", exact: true });
  await expect.element(rewindBtn).toBeVisible();
  await expect.element(rerunBtn).toBeVisible();

  await userEvent.click(rewindBtn);
  await expect.element(page.getByRole("combobox")).toHaveValue("原始提问");
  await expect.element(page.getByText(/从这条消息重新开始/)).toBeVisible();
  expect(document.querySelector(".dlg")).toBeNull();
});

test("对话在跑时，历史里的编辑、重来、重跑、分叉都要等这一轮停下；停下后马上能点", async () => {
  await list(conv("busy", "在跑"));
  useC2.getState().open("busy");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await history("busy", seal([user("原始提问"), text("一段回答"), ev("mark", "m1"), stats()]));
  const names = ["编辑", "从这里重来", "重跑这一轮", "分叉"];
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  for (const n of names) await expect.element(btn(n)).toBeEnabled();
  await chat({ t: "event", session: "busy", kind: "status", text: "running" });
  for (const n of names) await expect.element(btn(n)).toBeDisabled();
  await expect.element(btn("编辑")).toHaveAttribute("title", "等这一轮停下来再编辑");
  await expect.element(btn("分叉")).toHaveAttribute("title", "等这一轮停下来再分叉");
  await chat({ t: "event", session: "busy", kind: "status", text: "idle" });
  for (const n of names) await expect.element(btn(n)).toBeEnabled();
  await expect.element(btn("重跑这一轮")).toHaveAttribute("title", "开新对话重新生成这一轮回答");
});

test("行内编辑框开着时对话开始跑：按回车不发出去，编辑框留着", async () => {
  await list(conv("busy-ed", "在跑"));
  useC2.getState().open("busy-ed");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await history("busy-ed", seal([user("原始提问"), text("一段回答"), ev("mark", "m1"), stats()]));
  await userEvent.click(page.getByRole("button", { name: "编辑", exact: true }));
  const editor = document.querySelector<HTMLTextAreaElement>(".msg-editor-input")!;
  await userEvent.fill(editor, "改过的提问");
  await chat({ t: "event", session: "busy-ed", kind: "status", text: "running" });
  await expect.element(page.getByRole("button", { name: "分叉", exact: true })).toBeDisabled();
  await userEvent.type(editor, "{Enter}");
  await frame();
  await frame();
  expect(document.querySelector(".msg-ed-btn.save")?.textContent).toBe("保存并重来");
  expect(got("chat_send")).toHaveLength(0);
  expect(editor.isConnected).toBe(true);
});

test("输入框里有没发的字时点「从这里重来」：取消后原来的字还在", async () => {
  await list(conv("rwd", "重来和草稿"));
  useC2.getState().open("rwd");
  await show(
    <>
      <Chat />
      <Composer />
    </>,
  );
  await history("rwd", seal([user("原始提问"), text("一段回答"), ev("mark", "m1"), stats()]));
  const box = page.getByRole("combobox");
  await userEvent.fill(box, "写了一半的草稿");
  await userEvent.click(page.getByRole("button", { name: "从这里重来", exact: true }));
  await expect.element(box).toHaveValue("原始提问");
  await userEvent.click(page.getByRole("button", { name: "取消", exact: true }));
  await expect.element(box).toHaveValue("写了一半的草稿");
  await userEvent.fill(box, "");
});
