// 弹窗共用一层（决策/0075）：Esc 一次只关一层、关掉后焦点回到原处、确认框背后不开界面、Tab 圈在弹窗里
import { conv, history, list, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent, type Locator } from "vitest/browser";
import { useState } from "react";
import App from "../../src/App";
import { Composer } from "../../src/components/Composer";
import { useLocalLinks } from "../../src/components/LocalLinks";
import { ask } from "../../src/components/ui";
import { askKey, closeKey } from "../../src/core/conn";
import { useProject } from "../../src/project/store";
import { useC2 } from "../../src/store";

const st = useC2.getState;
const composer = page.getByRole("combobox");
const dialog = (name: string | RegExp) => page.getByRole("dialog", { name });
const esc = () => userEvent.keyboard("{Escape}");
const cmd = (key: string) => userEvent.keyboard(`{Meta>}${key}{/Meta}`);
const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
/** 输入法选字时的 Esc：WebKit 有时只给 keyCode 229 */
const choosingEsc = async (at: Element) => {
  for (const how of [{ isComposing: true }, { keyCode: 229 }]) {
    at.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...how }));
    await frames();
  }
};

afterEach(() => {
  closeKey();
  useProject.getState().setDraft(null);
  useProject.getState().closePage();
  st().closeSettings();
  st().closeSearch();
  st().setShortcutsOpen(false);
  st().setBtwOpen(false);
  st().setCrossOpen(null);
});

async function start(extra?: React.ReactNode) {
  await list(
    conv("a", "甲对话", { folder: "/w/app", on_computer: true }),
    conv("b", "乙对话", { folder: "/w/app", on_computer: true }),
  );
  st().open("a");
  await history("a", []);
  await show(
    <>
      <App />
      {extra}
    </>,
    false,
  );
  await expect.element(composer).toBeVisible();
}
/** 输入框写 draft，选中中间的 ra */
async function draftWithSelection() {
  await composer.fill("draft");
  const ta = composer.element() as HTMLTextAreaElement;
  ta.focus();
  ta.setSelectionRange(1, 3);
}
async function typesIntoSelection() {
  await userEvent.keyboard("x");
  await expect.element(composer).toHaveValue("dxft");
}

test("设置上叠快捷键表、/btw、确认框、激活码框，Esc 一次只关一层", async () => {
  await start();
  st().openSettings("general");
  const settings = dialog("设置中心");
  await expect.element(settings).toBeVisible();
  const layers: [string, () => unknown][] = [
    ["键盘快捷键", () => cmd("/")],
    ["旁路提问 /btw", () => st().setBtwOpen(true)],
    ["上层确认", () => void ask({ title: "上层确认", ok: "继续" })],
    ["添加账号", () => askKey("add")],
  ];
  for (const [name, open] of layers) {
    await open();
    await expect.element(dialog(name)).toBeVisible();
    await esc();
    await expect.element(dialog(name)).not.toBeInTheDocument();
    await expect.element(settings).toBeVisible();
  }
  await esc();
  await expect.element(settings).not.toBeInTheDocument();
});

test("输入框选中一段，开 /btw、全局搜索、跨对话协作、项目资料页、激活码框，Esc 关掉后接着打字替换原选区", async () => {
  await start();
  const openers: [string | RegExp, () => unknown][] = [
    ["旁路提问 /btw", () => cmd(";")],
    ["全局搜索", () => cmd("k")],
    ["跨对话协作", () => st().setCrossOpen("ref")],
    [/^项目资料/, () => useProject.getState().openPage("/w/app")],
    ["添加账号", () => askKey("add")],
  ];
  for (const [name, open] of openers) {
    await draftWithSelection();
    await open();
    await expect.element(dialog(name)).toBeVisible();
    await esc();
    await expect.element(dialog(name)).not.toBeInTheDocument();
    await typesIntoSelection();
  }
});

test("搜索里选「打开设置中心」，Esc 关设置后接着打字落在最初的输入框", async () => {
  await start();
  await draftWithSelection();
  await cmd("k");
  await userEvent.keyboard("打开设置中心");
  await expect.element(page.getByRole("option", { name: /打开设置中心/ })).toBeVisible();
  await page.getByRole("option", { name: /打开设置中心/ }).click();
  await expect.element(dialog("设置中心")).toBeVisible();
  await esc();
  await expect.element(dialog("设置中心")).not.toBeInTheDocument();
  await typesIntoSelection();
});

test("开着顶栏菜单按 ⌘, 打开设置，按一次 Esc 设置就关", async () => {
  await start();
  await page.getByRole("button", { name: "对话操作" }).click();
  await expect.element(page.getByRole("menu").first()).toBeVisible();
  await cmd(",");
  await expect.element(dialog("设置中心")).toBeVisible();
  await esc();
  await expect.element(dialog("设置中心")).not.toBeInTheDocument();
});

test("确认框开着时 ⌘K、⌘,、Ctrl+Tab 不在背后打开搜索、设置或换对话", async () => {
  await start();
  void ask({ title: "上层确认", ok: "继续" });
  await expect.element(dialog("上层确认")).toBeVisible();
  await cmd("k");
  await cmd(",");
  await userEvent.keyboard("{Control>}{Tab}{/Control}");
  await expect.element(dialog("上层确认").getByRole("button", { name: "继续" })).toHaveFocus();
  await esc();
  await expect.element(dialog("上层确认")).not.toBeInTheDocument();
  expect([st().searchOpen, st().settingsTab, st().current]).toEqual([false, null, "a"]);
});

test("选字时按 Esc：项目资料页、记到项目、确认框都不关", async () => {
  await start();
  useProject.getState().openPage("/w/app");
  const proj = dialog(/^项目资料/);
  await expect.element(proj).toBeVisible();
  await choosingEsc(document.activeElement ?? document.body);
  await expect.element(proj).toBeVisible();

  useProject
    .getState()
    .setDraft({ folder: "/w/app", session: "a", sessionTitle: "甲对话", text: "一条决定", samples: [] });
  const decision = dialog("记到项目");
  await expect.element(decision).toBeVisible();
  await choosingEsc(decision.getByRole("textbox").element());
  await expect.element(decision).toBeVisible();
  useProject.getState().setDraft(null);
  useProject.getState().closePage();

  void ask({ title: "上层确认", ok: "继续" });
  await expect.element(dialog("上层确认")).toBeVisible();
  await choosingEsc(document.activeElement ?? document.body);
  await expect.element(dialog("上层确认")).toBeVisible();
  await esc();
});

test("工作区菜单里的搜索框选字时按 Esc 不关菜单", async ({ onTestFinished }) => {
  const prev = useC2.getState().prefs.folders;
  onTestFinished(() => useC2.setState(({ prefs }) => ({ prefs: { ...prefs, folders: prev } })));
  useC2.setState(({ prefs }) => ({
    prefs: { ...prefs, folders: Array.from({ length: 9 }, (_, i) => `/work/repo-${i}`) },
  }));
  st().newChat();
  await show(<Composer home />);
  await userEvent.click(page.getByRole("button", { name: /^(选择工作区|repo-\d)$/ }));
  const search = page.getByRole("searchbox", { name: "搜索工作区" });
  await expect.element(search).toBeVisible();
  await choosingEsc(search.element());
  await expect.element(search).toBeVisible();
  await esc();
  await expect.element(search).not.toBeInTheDocument();
});

const focusIn = (box: Locator) => box.element().contains(document.activeElement);

test("设置里 Tab 走到最后一个控件再按 Tab，回到设置里的第一个控件；全局搜索输入框按 Tab 仍换分类", async () => {
  await start();
  st().openSettings("general");
  const settings = dialog("设置中心");
  await expect.element(settings).toBeVisible();
  await expect.poll(() => focusIn(settings)).toBe(true);
  const controls = [
    ...settings
      .element()
      .querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select, textarea"),
  ].filter((n) => n.getClientRects().length > 0);
  controls.at(-1)!.focus();
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(controls[0]);
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  expect(document.activeElement).toBe(controls.at(-1));
  await esc();

  await cmd("k");
  const input = page.getByPlaceholder("搜索", { exact: true });
  await expect.element(input).toHaveFocus();
  const checked = () => page.getByRole("radiogroup", { name: "搜索分类" }).getByRole("radio", { checked: true });
  const before = checked().element().textContent;
  await userEvent.keyboard("{Tab}");
  await expect.poll(() => checked().element().textContent).not.toBe(before);
  await expect.element(input).toHaveFocus();
});

test("设置的外观页一路按 Tab，每次焦点都挪到看得见、Tab 能到的控件上（分段控件只停一次）", async () => {
  await start();
  st().openSettings("appearance");
  const settings = dialog("设置中心");
  await expect.element(settings).toBeVisible();
  await expect.poll(() => focusIn(settings)).toBe(true);
  const seen = new Set<Element>();
  for (let i = 0; i < 40; i++) {
    const before = document.activeElement;
    await userEvent.keyboard("{Tab}");
    const now = document.activeElement as HTMLElement;
    expect(now).not.toBe(before);
    expect(settings.element().contains(now)).toBe(true);
    expect(now.checkVisibility({ visibilityProperty: true })).toBe(true);
    expect(now.tabIndex).toBeGreaterThanOrEqual(0);
    if (seen.has(now)) break;
    seen.add(now);
  }
});

test("从顶栏「对话操作」菜单打开删除确认，Esc 取消后能接着打字", async () => {
  await start();
  const more = page.getByRole("button", { name: "对话操作" });
  await more.click();
  await page.getByRole("menuitem", { name: /删除对话/ }).click();
  const confirm = page.getByRole("dialog").filter({ hasText: "删除" });
  await expect.element(confirm).toBeVisible();
  await esc();
  await expect.element(confirm).not.toBeInTheDocument();
  await expect.poll(() => document.activeElement).not.toBe(document.body);
  await userEvent.keyboard("y");
  await expect.poll(() => (document.activeElement as HTMLInputElement | null)?.value ?? "").toContain("y");
});

test("在首页从搜索里点「开始新对话」，焦点回到首页输入框", async () => {
  await start();
  st().newChat();
  await expect.element(composer).toBeVisible();
  await draftWithSelection();
  await cmd("k");
  await userEvent.keyboard("开始新对话");
  await page.getByRole("option", { name: /开始新对话/ }).click();
  await expect.element(dialog("全局搜索")).not.toBeInTheDocument();
  await expect.element(composer).toHaveFocus();
});

test("点了别的按钮又点空白处，再开 /btw，Esc 关掉后焦点在主输入框，不跳回那个按钮", async () => {
  await start();
  const more = page.getByRole("button", { name: "对话操作" });
  more.element().focus();
  (document.activeElement as HTMLElement).blur();
  expect(document.activeElement).toBe(document.body);
  await cmd(";");
  await expect.element(dialog("旁路提问 /btw")).toBeVisible();
  await esc();
  await expect.element(dialog("旁路提问 /btw")).not.toBeInTheDocument();
  await expect.element(composer).toHaveFocus();
});

const dot =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
/** 回复里的本机图片（markdown.ts 产出的样子），点了看大图 */
function ReplyImage() {
  const { onClick, overlay } = useLocalLinks();
  return (
    <div onClick={onClick}>
      <span className="local-img" data-path="/w/app/图.png">
        <img className="local-img-el" src={dot} alt="示意图" />
      </span>
      {overlay}
    </div>
  );
}

test("大图开着时 ⌘K、⌘, 不在背后打开搜索、设置", async () => {
  await start(<ReplyImage />);
  // 点在图上（App 铺满整窗，图在它下面露不出来）
  (page.getByRole("img", { name: "示意图" }).element() as HTMLElement).click();
  const viewer = dialog(/^图片/);
  await expect.element(viewer).toBeVisible();
  await cmd("k");
  await cmd(",");
  expect([st().searchOpen, st().settingsTab]).toEqual([false, null]);
  const el = viewer.element() as HTMLDialogElement;
  await esc();
  await expect.poll(() => el.open).toBe(false);
});

function Opener() {
  const [shown, setShown] = useState(true);
  return (
    shown && (
      <button
        type="button"
        onClick={() => {
          void ask({ title: "要卸载的确认", ok: "好" });
          setShown(false);
        }}
      >
        打开确认后消失
      </button>
    )
  );
}

test("打开确认框的按钮在确认框开着时没了，关掉后焦点在主输入框", async () => {
  await start(<Opener />);
  await page.getByRole("button", { name: "打开确认后消失" }).click();
  await expect.element(dialog("要卸载的确认")).toBeVisible();
  await esc();
  await expect.element(dialog("要卸载的确认")).not.toBeInTheDocument();
  await expect.element(composer).toHaveFocus();
});

test("搜索里打开另一个对话：焦点在那个对话的输入框，不把原对话的选区套到它的草稿上", async () => {
  await start();
  await history("b", []);
  st().open("b");
  await composer.fill("乙对话的草稿");
  st().open("a");
  await expect.element(composer).not.toHaveValue("乙对话的草稿");
  await draftWithSelection();
  await cmd("k");
  await page.getByRole("option", { name: /乙对话/ }).click();
  await expect.poll(() => st().current).toBe("b");
  await expect.element(composer).toHaveFocus();
  await userEvent.keyboard("x");
  await expect.element(composer).toHaveValue("乙对话的草稿x");
});
