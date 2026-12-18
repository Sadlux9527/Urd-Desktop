// 设置里的「对话宽度」四档：栏和输入框跟着变、中线对齐、记得住；切档时正在读的那一段不被推走。
import { conv, history, list, show } from "./mount";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import App from "../../src/App";
import { SplitPane } from "../../src/components/SplitPane";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";
import { seal, stats, text, user } from "../unit/events";

const original = useUiPrefs.getState();
afterEach(() => {
  original.setChatWidth("default");
  original.setShowTurnNav(original.showTurnNav);
  original.setChatAnchor(original.chatAnchor);
  useC2.getState().closeSettings();
  useC2.getState().closeSplit();
});

const para = (i: number) => `段落${i}：${"这一段写得很长，换宽度时会重新折行。".repeat(6)}`;
const LONG = Array.from({ length: 40 }, (_, i) => para(i + 1)).join("\n\n");

const box = () => document.querySelector<HTMLElement>(".chat")!;
const col = () => document.querySelector<HTMLElement>(".chat .col")!;
const bottomGap = () => box().scrollHeight - box().scrollTop - box().clientHeight;
/** 栏里放字的那一块（去掉左右内边距） */
function textBox(el: HTMLElement) {
  const r = el.getBoundingClientRect(),
    cs = getComputedStyle(el),
    z = r.width / el.offsetWidth || 1;
  const left = r.left + parseFloat(cs.paddingLeft) * z,
    right = r.right - parseFloat(cs.paddingRight) * z;
  return { left, right, width: right - left, center: (left + right) / 2 };
}

async function open(turns = 3) {
  original.setChatAnchor(false);
  await list(conv("w", "宽度"));
  useC2.getState().open("w");
  // 别的测试文件可能留着右侧面板、分屏开着（也有一个「收起侧栏」按钮）
  useC2.getState().setPanel(false);
  useC2.getState().closeSplit();
  await show(<App />, false);
  // 这里只需要侧栏卸载后的宽度，不让退场动画参与测量。
  const root = document.documentElement,
    motion = root.dataset.motion;
  root.dataset.motion = "reduced";
  try {
    await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
    await expect.poll(() => document.querySelector("aside.side")).toBeNull();
  } finally {
    if (motion === undefined) delete root.dataset.motion;
    else root.dataset.motion = motion;
  }
  await history(
    "w",
    seal(
      Array.from({ length: turns }, (_, i) => [
        user(`第 ${i + 1} 问`),
        text(i === turns - 1 ? LONG : `第 ${i + 1} 答`),
        stats(),
      ]).flat(),
    ),
  );
  await expect.element(page.getByText("段落40", { exact: false })).toBeVisible();
}

async function pick(label: string) {
  useC2.getState().openSettings("appearance");
  await page.getByRole("radio", { name: "对话与输入" }).click();
  const group = page.getByRole("radiogroup", { name: "对话宽度" });
  await group.getByRole("radio", { name: label, exact: true }).click();
  await expect.element(group.getByRole("radio", { name: label, exact: true })).toBeChecked();
  useC2.getState().closeSettings();
}

test("没设过时就是「默认」那一档，窄的更窄、宽的更宽", async () => {
  original.setShowTurnNav(false);
  await open();
  // 比栏的最宽值，和窗口多宽、动画放没放完无关
  const most = () => parseFloat(getComputedStyle(col()).maxWidth);
  const unset = most();
  await pick("默认");
  expect(most()).toBe(unset);
  await pick("窄");
  await expect.poll(most).toBeLessThan(unset);
  await pick("宽");
  await expect.poll(most).toBeGreaterThan(unset);
});

test("切到铺满：对话栏和输入框都变宽，中线对齐；设置记在本机", async () => {
  original.setShowTurnNav(false);
  await open();
  const composer = () => document.querySelector<HTMLElement>(".dock > .composer-wrap")!;
  const before = { col: textBox(col()).width, dock: composer().getBoundingClientRect().width };
  await pick("铺满");
  await expect.poll(() => textBox(col()).width).toBeGreaterThan(before.col);
  expect(composer().getBoundingClientRect().width).toBeGreaterThan(before.dock);
  const c = composer().getBoundingClientRect();
  expect(Math.abs(textBox(col()).center - (c.left + c.right) / 2)).toBeLessThan(c.width / 50);
  expect(JSON.parse(localStorage.getItem("c2-refresh") || "{}").chatWidth).toBe("full");
});

test("读到长回答中间时切档：屏幕最上面那一段还在最上面", async () => {
  original.setShowTurnNav(false);
  await open();
  const target = page.getByText("段落20", { exact: false }).element() as HTMLElement;
  const topOf = () => target.getBoundingClientRect().top - box().getBoundingClientRect().top;
  box().scrollTop += topOf();
  await expect.poll(() => Math.abs(topOf())).toBeLessThan(2);
  await expect.poll(() => bottomGap()).toBeGreaterThan(box().clientHeight);
  for (const label of ["窄", "宽"]) {
    const was = topOf();
    await pick(label);
    // scrollTop 按整像素取，每次切档差不到两个像素
    await expect.poll(() => Math.abs(topOf() - was), { message: label }).toBeLessThan(2);
  }
});

/** 分屏单独挂在一个跟着档位变的 .app 里，占满窗口宽 */
function SplitAlone() {
  const w = useUiPrefs((s) => s.chatWidth);
  return (
    <div className="app" data-chat-width={w}>
      <SplitPane />
    </div>
  );
}

test("右侧分屏读到长回答中间时切档：屏幕最上面那一段还在最上面", async () => {
  await list(conv("ws", "分屏宽度"));
  useC2.getState().openSplit("ws");
  await show(<SplitAlone />);
  await history("ws", seal([user("问"), text(LONG), stats()]));
  await expect.element(page.getByText("段落40", { exact: false })).toBeVisible();
  const pane = document.querySelector<HTMLElement>(".split-col")!.parentElement!;
  const target = page.getByText("段落20", { exact: false }).element() as HTMLElement;
  const topOf = () => target.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  // 和人滚动一样，等滚动事件到了再切（分屏靠它知道没在跟底部）
  const scrolled = new Promise((r) => pane.addEventListener("scroll", r, { once: true }));
  pane.scrollTop += topOf();
  await scrolled;
  await expect.poll(() => Math.abs(topOf())).toBeLessThan(2);
  await expect.poll(() => pane.scrollHeight - pane.scrollTop - pane.clientHeight).toBeGreaterThan(pane.clientHeight);
  for (const w of ["narrow", "wide"] as const) {
    const was = topOf();
    original.setChatWidth(w);
    await expect
      .poll(() => getComputedStyle(document.querySelector(".split-col")!).maxWidth, { message: w })
      .toBe(w === "narrow" ? "640px" : "1120px");
    await expect.poll(() => Math.abs(topOf() - was), { message: w }).toBeLessThan(2);
  }
});

test("旧引擎（不认 field-sizing）：草稿写了几行，切到窄档输入框跟着变高，不用再打一个字", async () => {
  const off = document.createElement("style");
  off.textContent = ".composer textarea { field-sizing: fixed !important; }";
  document.head.append(off);
  const supports = CSS.supports.bind(CSS);
  vi.spyOn(CSS, "supports").mockImplementation(((a: string, b?: string) =>
    a === "field-sizing" ? false : b === undefined ? supports(a) : supports(a, b)) as typeof CSS.supports);
  onTestFinished(() => {
    off.remove();
    vi.restoreAllMocks();
  });
  original.setShowTurnNav(false);
  original.setChatWidth("wide");
  await open(1);
  const ta = document.querySelector<HTMLTextAreaElement>(".dock textarea")!;
  await userEvent.fill(ta, "这是一段没发出去的草稿，换宽度以后会多折几行。".repeat(8));
  const size = () => ({
    width: ta.clientWidth,
    height: ta.getBoundingClientRect().height,
    overflow: ta.scrollHeight - ta.clientHeight,
    column: col().clientWidth,
    fonts: document.fonts.status,
    draft: ta.value.length,
  });
  await expect.poll(() => size().overflow).toBeLessThanOrEqual(1);
  const wide = size();
  original.setChatWidth("narrow");
  try {
    await expect.poll(() => ta.clientWidth).toBeLessThan(wide.width);
    await expect.poll(() => ta.getBoundingClientRect().height).toBeGreaterThan(wide.height);
    expect(ta.scrollHeight - ta.clientHeight).toBeLessThanOrEqual(1);
  } catch (e) {
    throw Object.assign(e as Error, {
      message: `${(e as Error).message}\n${JSON.stringify({ wide, narrow: size() })}`,
    });
  }
  await userEvent.fill(ta, "");
});

test("停在底部切到窄：还在底部", async () => {
  original.setShowTurnNav(false);
  await open();
  box().scrollTop = box().scrollHeight;
  await expect.poll(bottomGap).toBeLessThan(2);
  const lastLine = page.getByText("段落40", { exact: false });
  await pick("窄");
  await expect.poll(bottomGap).toBeLessThan(2);
  await expect.element(lastLine).toBeInViewport();
});

test("铺满且有轮次导航：文字不压在导航上", async () => {
  original.setShowTurnNav(true);
  await open();
  await pick("铺满");
  const rail = document.querySelector<HTMLElement>(".turn-rail")!;
  await expect.element(rail).toBeVisible();
  await expect.poll(() => textBox(col()).left).toBeGreaterThanOrEqual(rail.getBoundingClientRect().right);
});
