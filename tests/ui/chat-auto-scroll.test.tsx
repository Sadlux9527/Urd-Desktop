import { chat, conv, fake, got, list, show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";
import type { ChatEvent } from "../../src/timeline";
import { seal, stats, text, user } from "../unit/events";

const full = seal(Array.from({ length: 24 }, (_, i) => [
  user(`Question ${i + 1}`),
  text(`Answer ${i + 1}\n\n${"This line should wrap in a narrow window. ".repeat(6)}`),
  stats(),
]).flat());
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
  await show(<div style={{ display: "flex", flexDirection: "column", height: 460, width: 380 }}>
    <Chat />
    <button onClick={() => void useC2.getState().exportChat("md")}>Export Markdown</button>
  </div>);
  await reply(id, events, true);
  await expect.element(more).toBeEnabled();
  await expect.poll(bottomGap).toBeLessThan(2);
  if (events === latest) await scrollTo(box().clientHeight * 4);
}

async function press(key: "Home" | "PageUp") {
  const el = box();
  el.focus({ preventScroll: true });
  const from = el.scrollTop;
  let finished = false, min = from;
  const onEnd = () => { finished = true; };
  // 12-09 发版机上 Home 后停在 227：记下这次到过的最小位置，分清「没到过顶」还是「到顶后被拉走」
  const onScroll = () => { min = Math.min(min, el.scrollTop); };
  const why = () => `按 ${key}：从 ${from}，最小到过 ${min}，现在 ${el.scrollTop}，scrollHeight ${el.scrollHeight}，clientHeight ${el.clientHeight}，scrollend ${finished}`;
  el.addEventListener("scrollend", onEnd);
  el.addEventListener("scroll", onScroll);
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
  }
}

async function scrollTo(top: number) {
  const el = box();
  let scrolled = false;
  const event = "onscrollend" in el ? "scrollend" : "scroll";
  const onScroll = () => { scrolled = true; };
  el.addEventListener(event, onScroll, { once: true });
  try {
    el.scrollTop = top;
    await expect.poll(() => scrolled).toBe(true);
    // 12-09 发版机上偶发差 82px，本机复现不出来；挂了时把当时的样子带出来
    const rows = [...el.querySelectorAll<HTMLElement>(".col > *")].map((r) => `${r.dataset.laidOut ? "L" : "-"}${r.getBoundingClientRect().height.toFixed(1)}`);
    expect(Math.abs(el.scrollTop - top), `scrollTop ${el.scrollTop}，目标 ${top}，scrollHeight ${el.scrollHeight}，clientHeight ${el.clientHeight}，行 ${rows.join(" ")}`).toBeLessThan(2);
  } finally {
    el.removeEventListener(event, onScroll);
  }
}

test("主对话向上读时只请求一页，旧页插入和晚到的图片都不挪动视线", async () => {
  const id = "auto-image";
  const canvas = document.createElement("canvas");
  canvas.width = 160; canvas.height = 320;
  const b64 = canvas.toDataURL().split(",")[1], size = atob(b64).length;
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
    await press("Home");
    expect(older()).toHaveLength(1);
    const mark = box().querySelector(".m.user")!;
    const before = topOf(mark);
    const fetched = full.slice(0, cut).map((e) => e.id === cut - 1 ? { ...e, text: `${e.text}\n\n![Late picture](late-history.png)` } : e);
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
  const busy = () => { const t = performance.now(); while (performance.now() - t < 300) { /* 模拟机器忙 */ } };
  window.addEventListener("keydown", busy, { once: true });
  await press("Home");
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
  await reply(id, full.slice(0, cut), false, cut + 1);
});

test("机器忙、按 Home 滚到一半卡住一阵，到顶照样自动加载更早的一页", async () => {
  const id = "auto-stall-mid";
  await start(id);
  // 12-13 发版机上 Home 到了顶却没翻页：滚动途中两帧之间隔得比停手判定还久。这里在第二下滚动时把主线程占 300 毫秒
  let n = 0;
  const busy = () => { if (++n !== 2) return; const t = performance.now(); while (performance.now() - t < 300) { /* 模拟机器忙 */ } };
  box().addEventListener("scroll", busy);
  try {
    await press("Home");
  } finally {
    box().removeEventListener("scroll", busy);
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
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }, { session: other, before: cut + 1 }]);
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
  await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }, { session: id, before: cut + 1 }]);
  await reply(id, full.slice(0, cut), false, cut + 1);
});

test.each(["export", "digest"])("向上滚动不抢占主动读取，完成后可自动翻页：%s", async (mode) => {
  const id = `auto-${mode}`;
  let written = "";
  fake.on.save_text = ({ text }) => { written = text; return "Export.md"; };
  try {
    await start(id);
    const digest = mode === "digest" ? useC2.getState().fetchSessionDigest(id).catch((e: Error) => e.message) : undefined;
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
    await press("Home");
    await expect.poll(older).toMatchObject([{ session: id, before: cut + 1 }]);
    await reply(id, full.slice(0, cut), false, cut + 1);
  } finally {
    delete fake.on.save_text;
  }
});

test("只有向上滚进两屏内才自动翻页，短首屏、程序滚动和恢复位置不会触发", async () => {
  const id = "auto-gesture";
  await start(id, full.slice(-3).map((e) => e.kind === "text" ? { ...e, text: "Short answer" } : e));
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
