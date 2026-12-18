import { chat, conv, fake, got, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";
import type { ChatEvent } from "../../src/timeline";
import { seal, stats, text, user } from "../unit/events";

const full = seal(
  Array.from({ length: 24 }, (_, i) => [
    user(`Question ${i + 1}`),
    text(`Answer ${i + 1}\n\n${"This line should wrap in a narrow window. ".repeat(6)}`),
    stats(),
  ]).flat(),
);
const cut = 36;
const latest = full.slice(cut);
const box = () => document.querySelector<HTMLElement>(".chat")!;
const older = () => got("chat_history").filter((m) => m.before != null);
const more = page.getByRole("button", { name: "加载更早的内容" });
const question = (n: number) => page.getByText(`Question ${n}`, { exact: true }).first();
const reply = (session: string, events: ChatEvent[], more = false, before?: number) =>
  chat({ t: "history", session, events, more, before });
const topOf = (el: Element) => el.getBoundingClientRect().top - box().getBoundingClientRect().top;
const bottomGap = () => box().scrollHeight - box().scrollTop - box().clientHeight;

async function start(id: string, events = latest) {
  await list(conv(id));
  useC2.getState().open(id);
  await show(
    <div style={{ display: "flex", flexDirection: "column", height: 460, width: 380 }}>
      <Chat />
      <button onClick={() => void useC2.getState().exportChat("md")}>Export Markdown</button>
    </div>,
  );
  await reply(id, events, true);
  await expect.element(more).toBeEnabled();
  await expect.poll(bottomGap).toBeLessThan(2);
  if (events === latest) await scrollTo(box().clientHeight * 4);
}

async function press(key: "Home" | "PageUp") {
  const el = box();
  el.focus({ preventScroll: true });
  const from = el.scrollTop,
    t0 = performance.now();
  let finished = false,
    min = from,
    scrolls = 0,
    firstScroll = "无",
    ended = "无",
    keydown = "没到列表";
  const at = () => `${Math.round(performance.now() - t0)}ms`;
  const onEnd = () => {
    if (!finished) ended = `${at()} 在 ${el.scrollTop}`;
    finished = true;
  };
  // 12-09 发版机上 Home 后停在 227：记下这次到过的最小位置，分清「没到过顶」还是「到顶后被拉走」。
  // 12-13 digest 那条「最小到过」等于起点却收到 scrollend：再记 scroll 次数、按键有没有到列表、scrollend 什么时候来
  const onScroll = () => {
    if (!scrolls++) firstScroll = `${at()} 在 ${el.scrollTop}`;
    min = Math.min(min, el.scrollTop);
  };
  const onKey = (e: KeyboardEvent) => {
    keydown = `${at()}，取消 ${e.defaultPrevented}`;
  };
  const why = () =>
    `按 ${key}：从 ${from}，最小到过 ${min}，现在 ${el.scrollTop}，scrollHeight ${el.scrollHeight}，clientHeight ${el.clientHeight}，` +
    `scroll ${scrolls} 次（第一次 ${firstScroll}），scrollend ${ended}，keydown ${keydown}，焦点 ${document.activeElement === el ? "在列表上" : document.activeElement?.tagName}`;
  el.addEventListener("scrollend", onEnd);
  el.addEventListener("scroll", onScroll);
  el.addEventListener("keydown", onKey);
  try {
    await userEvent.keyboard(`{${key}}`);
    if (from > 0 && "onscrollend" in el) await expect.poll(() => finished).toBe(true);
    if (key === "Home") await expect.poll(() => el.scrollTop).toBeLessThan(2);
    else await expect.poll(() => el.scrollTop).toBeLessThan(from);
  } catch (e) {
    throw Object.assign(e as Error, { message: `${(e as Error).message}\n${why()}` });
  } finally {
    el.removeEventListener("scrollend", onEnd);
    el.removeEventListener("scroll", onScroll);
    el.removeEventListener("keydown", onKey);
  }
}

/** 程序改 scrollTop，等它的 scroll 事件派发完 */
async function moveTo(top: number) {
  const el = box();
  const seen = new Promise((resolve) => el.addEventListener("scroll", resolve, { once: true }));
  el.scrollTop = top;
  await seen;
}

async function scrollTo(top: number) {
  const el = box();
  let scrolled = false;
  const event = "onscrollend" in el ? "scrollend" : "scroll";
  const onScroll = () => {
    scrolled = true;
  };
  el.addEventListener(event, onScroll, { once: true });
  try {
    // 写之前、写完当场读、事件到了以后各记一次：当场就差是当时滚不到那么远，事后才差是被什么挪了
    const was = `写前 ${el.scrollTop}/${el.scrollHeight - el.clientHeight}`;
    el.scrollTop = top;
    const wrote = `写完当场 ${el.scrollTop}`;
    await expect.poll(() => scrolled).toBe(true);
    // 12-09、12-14 发版机上差 82px：写完以后视口上方的行换字体矮了一行字（字体现在由 mount 先加载）。再挂看字体状态和列宽
    const rows = [...el.querySelectorAll<HTMLElement>(".col > *")].map(
      (r) => `${r.dataset.laidOut ? "L" : "-"}${r.getBoundingClientRect().height.toFixed(1)}`,
    );
    expect(
      Math.abs(el.scrollTop - top),
      `${was}，${wrote}，差 ${el.scrollTop - top}，scrollTop ${el.scrollTop}，目标 ${top}，scrollHeight ${el.scrollHeight}，clientHeight ${el.clientHeight}，列宽 ${el.querySelector(".col")?.clientWidth}，字体 ${document.fonts.status}，行 ${rows.join(" ")}`,
    ).toBeLessThan(2);
  } finally {
    el.removeEventListener(event, onScroll);
  }
}

test("主对话向上读时只请求一页，旧页插入和晚到的图片都不挪动视线", async () => {
  const id = "auto-image";
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 320;
  const b64 = canvas.toDataURL().split(",")[1],
    size = atob(b64).length;
  let release!: () => void;
  const imageBytes = new Promise<object>((resolve) => {
    release = () => resolve({ b64, size, length: size, eof: true, mtimeMs: 1 });
  });
  fake.on.native = ({ op, args }) => {
    if (op === "hello") return { ops: ["fs.read"], limits: { readMax: size }, platform: "windows" };
    if (op === "fs.stat") return { path: args.path, exists: true, type: "file", size, mtimeMs: 1 };
    if (op === "fs.read") return imageBytes;
    return {};
  };
  try {
    await start(id);
    await press("Home");
    await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
    await scrollTo(box().clientHeight);
    // 第二次上滚验证在途请求去重。和停手计时用例一样给出按键和滚动位置，
    // 不依赖 Chromium 紧接着程序滚动再启动一次原生平滑滚动。
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    await scrollTo(0);
    expect(older()).toHaveLength(1);
    const mark = box().querySelector(".m.user")!;
    const before = topOf(mark);
    const fetched = full
      .slice(0, cut)
      .map((e) => (e.id === cut - 1 ? { ...e, text: `${e.text}\n\n![Late picture](late-history.png)` } : e));
    await reply(id, fetched, false, cut + 1);
    const placeholder = page.getByText("Late picture", { exact: true });
    await expect.element(placeholder).toBeInTheDocument();
    await expect.poll(() => Math.abs(topOf(mark) - before)).toBeLessThan(2);
    const imageRow = placeholder.element().closest(".row-skip")!;
    const pendingHeight = imageRow.getBoundingClientRect().height;
    release();
    const img = page.getByAltText("Late picture", { exact: true });
    await expect.element(img).toBeInTheDocument();
    await expect.poll(() => (img.element() as HTMLImageElement).naturalHeight).toBe(canvas.height);
    await expect.poll(() => imageRow.getBoundingClientRect().height).toBeGreaterThan(pendingHeight);
    await expect.poll(() => Math.abs(topOf(mark) - before)).toBeLessThan(2);
    expect(older()).toHaveLength(1);
  } finally {
    release();
    delete fake.on.native;
  }
});

test("机器忙、按 Home 之后画面晚了才开始滚，到顶照样自动加载更早的一页", async () => {
  const id = "auto-busy";
  await start(id);
  // 发版机上见过：按键之后主线程被占了一阵，第一下滚动事件来得晚。这里在按键之后把主线程占 300 毫秒
  const busy = () => {
    const t = performance.now();
    while (performance.now() - t < 300) {
      /* 模拟机器忙 */
    }
  };
  window.addEventListener("keydown", busy, { once: true });
  await press("Home");
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  await reply(id, full.slice(0, cut), false, cut + 1);
});

test("机器忙、按 Home 滚到一半卡住一阵，到顶照样自动加载更早的一页", async ({ skip }) => {
  const id = "auto-stall-mid";
  await start(id);
  // 12-13 发版机上 Home 到了顶却没翻页：滚动途中两帧之间隔得比停手判定还久。
  // 在还没进自动翻页两屏线的第一下滚动里，把主线程占 300 毫秒。React 的 onScroll 在根上捕获阶段先跑完，
  // 停手计时已经在走。慢机器上第一下就可能进了两屏线（12-14 CI 上见过），那次没测到什么，算跳过；
  // 先后顺序由「停手计时先到、下一帧才接着滚」那条用假计时器保证
  let stalledAt = -1,
    n = 0;
  const busy = () => {
    const top = box().scrollTop;
    if (n++ > 0 || top < box().clientHeight * 2) return;
    stalledAt = top;
    const t = performance.now();
    while (performance.now() - t < 300) {
      /* 模拟机器忙 */
    }
  };
  box().addEventListener("scroll", busy);
  try {
    await press("Home");
  } finally {
    box().removeEventListener("scroll", busy);
  }
  if (stalledAt < 0) {
    await expect.poll(older).toHaveLength(1);
    await reply(id, full.slice(0, cut), false, cut + 1);
    skip("第一下滚动就进了两屏线，没卡到");
  }
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  await reply(id, full.slice(0, cut), false, cut + 1);
});

test("停手计时先到、下一帧才接着滚：不算停手，到顶照样自动翻页", async () => {
  const id = "auto-timer-first";
  await start(id);
  const el = box();
  // 把「停手计时到点」和「下一帧的 scroll 事件」的先后固定下来：计时先到，这一帧的帧回调还没跑，scroll 先来。
  // 按键和滚动位置都由测试自己给，不靠浏览器平滑滚动的节奏。
  // 一段平滑滚动中途没有 scrollend，测试一步步改 scrollTop 每步都会来一个（Chromium），在到达列表前拦下
  const midway = (e: Event) => e.stopPropagation();
  window.addEventListener("scrollend", midway, true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    vi.advanceTimersToNextFrame();
    await moveTo(el.clientHeight * 3);
    // 只跑已经排着的停手计时，它到点后再排的帧回调留到下一帧
    vi.runOnlyPendingTimers();
    expect(older()).toHaveLength(0);
    await moveTo(0);
    vi.advanceTimersToNextFrame();
  } finally {
    vi.useRealTimers();
    window.removeEventListener("scrollend", midway, true);
  }
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  await reply(id, full.slice(0, cut), false, cut + 1);
});

test("刚按了一下方向键就点「加载更早的内容」，上面的行变高时正在读的位置不动", async () => {
  const id = "auto-click-after-key";
  await start(id);
  const el = box(),
    mark = question(20).element();
  const before = topOf(mark);
  const raf = window.requestAnimationFrame.bind(window);
  const realFrame = () => new Promise((r) => raf(r));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    // 按键排下的「下一帧开始计手势」还没跑，同一帧里就点了按钮：点按钮已经不是在滚了
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    (more.element() as HTMLElement).click();
    vi.advanceTimersToNextFrame();
    const above = el.querySelector<HTMLElement>(".col > .row-skip, .col > [data-item]")!;
    above.style.minHeight = `${above.getBoundingClientRect().height + 200}px`;
    // 停手计时不往前走：等它补的话，画面已经跳过一下了。只等真的两帧，让 ResizeObserver 跑完
    await realFrame();
    await realFrame();
    expect(Math.abs(topOf(mark) - before)).toBeLessThan(2);
  } finally {
    vi.useRealTimers();
  }
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  await reply(id, full.slice(0, cut), false, cut + 1);
});

test("自动翻页失败后不自动重发，按钮仍能加载", async () => {
  const id = "auto-error";
  let fail = true;
  fake.on.control = ({ msg }) => {
    fake.sent.push(msg);
    if (msg.t === "chat_history" && msg.before != null && fail) throw new Error("history request failed");
    return null;
  };
  try {
    await start(id);
    await press("Home");
    await expect.element(page.getByText(/history request failed/)).toBeInTheDocument();
    expect(older()).toHaveLength(1);
    fail = false;
    await scrollTo(box().clientHeight);
    await press("Home");
    expect(older()).toHaveLength(1);
    await more.click();
    await expect.poll(older).toHaveLength(2);
    const middle = cut / 2;
    await reply(id, full.slice(middle, cut), true, cut + 1);
    await expect.element(question(7)).toBeInTheDocument();
    await scrollTo(box().clientHeight);
    await press("Home");
    await expect.poll(older).toMatchObject([
      { session: id, before: cut + 1 },
      { session: id, before: cut + 1 },
      { session: id, before: middle + 1 },
    ]);
    await reply(id, full.slice(0, middle), false, middle + 1);
  } finally {
    delete fake.on.control;
  }
});

test("没有推进游标时不会重复自动翻页，另一个会话不受影响", async () => {
  const id = "auto-stalled";
  const other = "auto-other";
  await start(id);
  await list(conv(id), conv(other));
  await press("Home");
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  await reply(id, [], true, cut + 1);
  await expect.element(more).toBeEnabled();
  await scrollTo(box().clientHeight);
  await press("Home");
  expect(older()).toHaveLength(1);

  useC2.getState().open(other);
  await reply(other, full.slice(cut), true);
  await expect.element(more).toBeEnabled();
  await expect.poll(bottomGap).toBeLessThan(2);
  await scrollTo(box().clientHeight * 4);
  await press("Home");
  await expect.poll(older).toMatchObject([
    { session: id, before: cut + 1 },
    { session: other, before: cut + 1 },
  ]);
  await reply(other, full.slice(0, cut), false, cut + 1);
});

test("自动翻页回包前切走，切回来往上读照样自动翻页", async () => {
  const id = "auto-away";
  const other = "auto-away-other";
  await start(id);
  await list(conv(id), conv(other));
  await press("Home");
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  useC2.getState().open(other);
  await reply(other, latest, true);
  await expect.element(more).toBeEnabled();
  useC2.getState().open(id);
  await reply(id, latest, true);
  await expect.element(more).toBeEnabled();
  await scrollTo(box().clientHeight * 4);
  await press("Home");
  await expect.poll(older).toMatchObject([
    { session: id, before: cut + 1 },
    { session: id, before: cut + 1 },
  ]);
  await reply(id, full.slice(0, cut), false, cut + 1);
});

test.each(["export", "digest"])("向上滚动不抢占主动读取，完成后可自动翻页：%s", async (mode) => {
  const id = `auto-${mode}`;
  let written = "";
  fake.on.save_text = ({ text }) => {
    written = text;
    return "Export.md";
  };
  try {
    await start(id);
    const digest =
      mode === "digest"
        ? useC2
            .getState()
            .fetchSessionDigest(id)
            .catch((e: Error) => e.message)
        : undefined;
    if (!digest) await page.getByRole("button", { name: "Export Markdown" }).click();
    await expect.poll(() => got("chat_export")).toHaveLength(1);
    const newest = [user("Newest exported message")];
    if (digest) newest.push(...Array.from({ length: 160 }, () => stats()));
    await reply(id, seal(newest), true);
    if (digest) await reply(id, seal([user("Another digest page")]), true);
    await press("Home");
    expect(older()).toHaveLength(0);
    await reply(id, seal([user("Oldest exported message")]));
    if (digest) expect(await digest).toContain("Newest exported message");
    else await expect.poll(() => written).toMatch(/Oldest exported message[\s\S]*Newest exported message/);
    await expect.element(page.getByText("Oldest exported message", { exact: true })).not.toBeInTheDocument();
    await scrollTo(box().clientHeight);
    // 这里测主动读取结束后能否翻页，第二次 Home 不依赖原生平滑滚动启动。
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    await scrollTo(0);
    await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
    await reply(id, full.slice(0, cut), false, cut + 1);
  } finally {
    delete fake.on.save_text;
  }
});

test("只有向上滚进两屏内才自动翻页，短首屏、程序滚动和恢复位置不会触发", async () => {
  const id = "auto-gesture";
  await start(
    id,
    full.slice(-3).map((e) => (e.kind === "text" ? { ...e, text: "Short answer" } : e)),
  );
  await press("Home");
  expect(older()).toHaveLength(0);

  await reply(id, full.slice(cut), true);
  await expect.poll(bottomGap).toBeLessThan(2);
  expect(older()).toHaveLength(0);
  await scrollTo(box().clientHeight * 4);
  await press("PageUp");
  expect(box().scrollTop).toBeGreaterThan(box().clientHeight * 2);
  expect(older()).toHaveLength(0);

  const mark = question(14);
  await scrollTo(box().scrollTop + topOf(mark.element()));
  const before = topOf(mark.element());
  expect(older()).toHaveLength(0);

  useC2.getState().newChat();
  await expect.element(more).not.toBeInTheDocument();
  useC2.getState().open(id);
  await reply(id, full.slice(cut), true);
  await expect.element(more).toBeEnabled();
  await expect.poll(() => Math.abs(topOf(mark.element()) - before)).toBeLessThan(2);
  expect(older()).toHaveLength(0);
  await scrollTo(box().clientHeight * 4);
  await press("Home");
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  await reply(id, full.slice(0, cut), false, cut + 1);
});
