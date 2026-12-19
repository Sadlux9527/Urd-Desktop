// 菜单用键盘打开时焦点进第一项、方向键选、回车执行，关掉后焦点回到触发按钮；鼠标打开不抢焦点（前端查漏 F5a）
import { conv, history, list, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent, type Locator } from "vitest/browser";
import { useRef, useState } from "react";
import App from "../../src/App";
import { Composer } from "../../src/components/Composer";
import { AgentChip } from "../../src/components/ComposerControls";
import { PopItem, Popover } from "../../src/components/ui";
import { useAgents } from "../../src/cloud/agents";
import { useC2 } from "../../src/store";
import { useDisk } from "./disk";

const st = useC2.getState;
const inMenu = () => !!document.activeElement?.closest('[role="menu"]');
const focused = () => document.activeElement?.textContent?.trim() ?? "";

afterEach(() => {
  st().closeSplit();
  useC2.setState({ panelOpen: false });
});

async function start() {
  await list(
    conv("a", "甲对话", { folder: "/w/app", on_computer: true }),
    conv("b", "乙对话", { folder: "/w/app", on_computer: true }),
  );
  st().open("a");
  await history("a", []);
  await show(<App />, false);
  await expect.element(page.getByRole("combobox")).toBeVisible();
}
/** 用键盘按下按钮：先让它有焦点，再按回车 */
async function pressWithKeyboard(name: string | Locator) {
  const btn = typeof name === "string" ? page.getByRole("button", { name, exact: true }) : name;
  (btn.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  return btn;
}

test("顶栏「对话操作」用键盘打开：焦点在第一项，方向键往下走，回车执行；只复制不开别的东西的项执行后焦点回到按钮", async () => {
  await start();
  const btn = await pressWithKeyboard("对话操作");
  await expect.poll(inMenu).toBe(true);
  expect(focused()).toMatch(/^重命名对话/);
  await userEvent.keyboard("{ArrowDown}");
  expect(focused()).not.toMatch(/^重命名对话/);
  for (let i = 0; i < 20 && !focused().startsWith("复制 Markdown"); i++) await userEvent.keyboard("{ArrowDown}");
  expect(focused()).toMatch(/^复制 Markdown/);
  await userEvent.keyboard("{Enter}");
  await expect.element(btn).toHaveAttribute("aria-expanded", "false");
  await expect.element(btn).toHaveFocus();
});

test("「对话操作」里选了重命名：焦点留在重命名框，不被拉回按钮", async () => {
  await start();
  await pressWithKeyboard("对话操作");
  await expect.poll(inMenu).toBe(true);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => document.activeElement?.tagName).toBe("INPUT");
});

test("「视图选项」用键盘打开：焦点在「分屏」，往下一项是「轮次导航」", async () => {
  await start();
  await pressWithKeyboard("视图选项");
  await expect.poll(focused).toMatch(/^分屏/);
  await userEvent.keyboard("{ArrowDown}");
  expect(focused()).toMatch(/^轮次导航/);
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("button", { name: "视图选项" })).toHaveFocus();
});

test("刚按过键再用鼠标点开菜单：焦点不进菜单", async () => {
  await start();
  // 先在输入框以外按一下键（输入框里打字本来就不算键盘打开）
  (document.activeElement as HTMLElement | null)?.blur();
  await userEvent.keyboard("{Shift}");
  await page.getByRole("button", { name: "视图选项" }).click();
  await expect.element(page.getByRole("menuitemradio", { name: /分屏/ })).toBeVisible();
  expect(inMenu()).toBe(false);
});

test("分屏切换对话用键盘打开：焦点在第一个对话，回车切过去", async () => {
  await start();
  await history("b", []);
  st().openSplit("b");
  const pane = page.getByRole("region", { name: "分屏对话窗格" });
  await expect.element(pane).toBeVisible();
  await pressWithKeyboard(pane.getByRole("button", { name: /^乙对话/ }));
  await expect.poll(inMenu).toBe(true);
  const first = focused();
  expect(first).toMatch(/对话/);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => st().splitSession).not.toBe("b");
});

test("工作区「打开其他标签」用键盘打开：焦点在第一项，回车打开那个标签", async () => {
  await start();
  useC2.setState({ panelOpen: true, panelTabs: ["changes"], panelTab: "changes" });
  await expect.element(page.getByRole("button", { name: "打开其他标签" })).toBeVisible();
  await pressWithKeyboard("打开其他标签");
  await expect.poll(inMenu).toBe(true);
  const first = focused();
  expect(first).not.toBe("");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => st().panelTabs.length).toBe(2);
  // 选中的那项随关闭从菜单里没了，焦点不掉到 body，回到按钮
  await expect.element(page.getByRole("button", { name: "打开其他标签" })).toHaveFocus();
});

test("输入框「+」键盘选「插入命令 / 技能」：焦点回输入框，不被拉回「+」", async () => {
  useDisk(); // 插入「/」会去读项目命令
  await start();
  await pressWithKeyboard(page.getByRole("button", { name: "添加附件、技能或工作树" }));
  await expect.poll(inMenu).toBe(true);
  for (let i = 0; i < 20 && !focused().startsWith("插入命令"); i++) await userEvent.keyboard("{ArrowDown}");
  expect(focused()).toMatch(/^插入命令/);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("combobox")).toHaveValue("/");
  await expect.element(page.getByRole("combobox")).toHaveFocus();
});

test("「视图选项」里回车切「轮次导航」，菜单重画、变高后焦点还在「轮次导航」，不跳回第一项", async () => {
  await start();
  await pressWithKeyboard("视图选项");
  await expect.poll(focused).toMatch(/^分屏/);
  await userEvent.keyboard("{ArrowDown}");
  const item = document.activeElement;
  expect(focused()).toMatch(/^轮次导航/);
  const checked = item?.getAttribute("aria-checked");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => item?.getAttribute("aria-checked")).not.toBe(checked);
  // 等两帧：菜单变高后 ResizeObserver 在下一帧画之前回调、改位置、重画
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  expect(document.activeElement).toBe(item);
});

let arrive: (items: string[]) => void = () => {};
/** 打开时菜单还空着，调 arrive 才有菜单项（像「从成品添加…」等成品列表读回来） */
function LateMenu() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<string[]>([]);
  arrive = setItems;
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={btn} type="button" onClick={() => setOpen(!open)}>
        挑一个
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={btn} side="below-left">
        <div role="menu">
          {items.map((t) => (
            <PopItem key={t} onClick={() => setOpen(false)}>
              {t}
            </PopItem>
          ))}
        </div>
      </Popover>
    </>
  );
}

test("菜单项晚到（打开时还空着）：键盘打开后，菜单项到了焦点进第一项", async () => {
  await show(<LateMenu />);
  await pressWithKeyboard("挑一个");
  await expect.element(page.getByRole("menu")).toBeInTheDocument();
  arrive(["成品甲", "成品乙"]);
  await expect.poll(focused).toBe("成品甲");
});

test("在输入框里打完字，程序自己打开「用哪个助手」菜单：焦点留在输入框", async ({ onTestFinished }) => {
  onTestFinished(() => useAgents.setState({ state: null, pickNow: false }));
  useAgents.setState({ state: { on: true, agents: [{ id: "codex", signed_in: true }] } as never, pickNow: false });
  await show(
    <>
      <input aria-label="草稿" />
      <AgentChip />
    </>,
    false,
  );
  const input = page.getByRole("textbox", { name: "草稿" });
  await input.click();
  await userEvent.keyboard("a");
  useAgents.setState({ pickNow: true });
  await expect.element(page.getByRole("button", { name: "Claude" })).toHaveAttribute("aria-expanded", "true");
  await expect.element(input).toHaveFocus();
});

test("工作区菜单（文件夹多于 8 个，带搜索框）用键盘打开：焦点先给搜索框", async ({ onTestFinished }) => {
  const prev = st().prefs.folders;
  onTestFinished(() => useC2.setState(({ prefs }) => ({ prefs: { ...prefs, folders: prev } })));
  useC2.setState(({ prefs }) => ({
    prefs: { ...prefs, folders: Array.from({ length: 9 }, (_, i) => `/work/repo-${i}`) },
  }));
  st().newChat();
  await show(<Composer home />);
  const btn = page.getByRole("button", { name: /^(选择工作区|repo-\d)$/ });
  await pressWithKeyboard(btn);
  await expect.element(page.getByRole("searchbox", { name: "搜索工作区" })).toHaveFocus();
});
