import { chat, conv, got, history, list, push, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import App from "../../src/App";
import { useC2 } from "../../src/store";
import { closeTerminal, terminalSnapshot } from "../../src/terminal";
import { call, ev, result, seal, stats, text, user } from "../unit/events";
import { put, useDisk } from "./disk";

const st = useC2.getState;
const find = page.getByRole("searchbox", { name: "在对话里查找" });
const composer = page.getByRole("combobox");
const count = (n: string) => page.getByText(n, { exact: true });
const transcript = (line: string, split = false) =>
  page.elementLocator(document.querySelector(split ? ".split-col" : ".chat .col")!).getByText(line, { exact: true });
useDisk({
  "pty.list": () => [],
  "pty.attach": () => ({}),
  "pty.open": () => ({ id: 42, pid: 42 }),
  "pty.resize": () => ({}),
  "pty.write": () => ({}),
  "pty.kill": () => ({}),
});
const highlighted = () =>
  [...(CSS.highlights?.get("chat-find-current") ?? [])].map((range) => {
    const r = document.createRange();
    r.setStart(range.startContainer, range.startOffset);
    r.setEnd(range.endContainer, range.endOffset);
    return r.toString();
  });
const assertHit = async (word: string, line: string, split = false) => {
  await expect.element(transcript(line, split)).toBeInViewport();
  await expect.poll(highlighted).toEqual([word]);
};
const shortcuts = {
  cmd: () => userEvent.keyboard("{Meta>}f{/Meta}"),
  ctrl: () => userEvent.keyboard("{Control>}f{/Control}"),
};
// 每个用例一个新的对话 id：读到哪儿、翻过的旧页都按对话记着，不带到下一个用例
let n = 0,
  main = "";
const start = async (events: ReturnType<typeof seal>, more = false, running = false) => {
  main = `main-${++n}`;
  await list(conv(main, "项目讨论", { folder: "/work", on_computer: true, running }));
  st().open(main);
  await chat({ t: "history", session: main, events, more });
  await show(<App />, false);
};
const openFind = async (which: keyof typeof shortcuts = "cmd") => {
  await composer.click();
  await shortcuts[which]();
  await expect.element(find).toHaveFocus();
};

afterEach(async () => {
  st().closeSearch();
  st().setShortcutsOpen(false);
  st().closeSplit();
  st().setPanel(false);
  for (const { key } of terminalSnapshot().list) closeTerminal(key);
  await page.viewport(1200, 800);
});

test("1200 条对话：中文命中能从底部跳到视口并高亮", async () => {
  const line = "早先讨论的是中文检索";
  await start(seal([user(line), ...Array.from({ length: 1199 }, (_, i) => user(`普通消息 ${i}`))]));
  await expect.element(transcript(line)).not.toBeInViewport();
  await openFind();
  await find.fill("中文");
  await expect.element(count("1 / 1")).toBeVisible();
  await assertHit("中文", line);
});

test("Ctrl+F 忽略英文大小写，支持跨 Markdown 行内样式和来回切换", async () => {
  await start(seal([user("Alpha 是第一处"), text("第二处是 **AL**PHA，再说 alpha。"), stats()]));
  await openFind("ctrl");
  await find.fill("aLpHa");
  await expect.element(count("1 / 3")).toBeVisible();
  await assertHit("Alpha", "Alpha 是第一处");
  await userEvent.keyboard("{Enter}");
  await expect.element(count("2 / 3")).toBeVisible();
  await expect.poll(highlighted).toEqual(["ALPHA"]);
  await page.getByRole("button", { name: "下一个匹配" }).click();
  await expect.element(count("3 / 3")).toBeVisible();
  await expect.poll(highlighted).toEqual(["alpha"]);
  await page.getByRole("button", { name: "上一个匹配" }).click();
  await expect.element(count("2 / 3")).toBeVisible();
  await find.click();
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  await expect.element(count("1 / 3")).toBeVisible();
  await expect.poll(highlighted).toEqual(["Alpha"]);
});

test("勾选包括步骤才命中，跳转时展开收起的组和工具输出", async () => {
  const line = "工具结果里才有步骤暗号";
  await start(seal([user("运行检查"), call("exec", { command: "pnpm test" }), result(line), text("做完了"), stats()]));
  const group = page.getByRole("button", { name: /运行 1 条命令/ });
  await expect.element(group).toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByText(line)).not.toBeInTheDocument();
  await openFind();
  await find.fill("步骤暗号");
  await expect.element(count("0 / 0")).toBeVisible();
  await page.getByRole("checkbox", { name: "包括步骤" }).click();
  await expect.element(count("1 / 1")).toBeVisible();
  await expect.element(group).toHaveAttribute("aria-expanded", "true");
  await assertHit("步骤暗号", line);
});

test("普通查找只查已加载内容，主动往上加载后继续找", async () => {
  const older = "旧消息里的分页暗号";
  const events = seal([user(older), user("最新一页")]);
  const before = events[1].id;
  await start(events.slice(1), true);
  await openFind();
  await find.fill("分页暗号");
  await expect.element(count("0 / 0")).toBeVisible();
  await expect.element(page.getByText("更早的内容还没加载")).toBeVisible();
  expect(got("chat_history").filter((m) => m.before)).toEqual([]);
  await page.getByRole("button", { name: "加载并继续找" }).click();
  await expect.poll(() => got("chat_history").at(-1)).toMatchObject({ session: main, before });
  await chat({ t: "history", session: main, before, events: events.slice(0, 1), more: false });
  await expect.element(count("1 / 1")).toBeVisible();
  await assertHit("分页暗号", older);
  await expect.element(page.getByText("更早的内容还没加载")).not.toBeInTheDocument();
});

test("从眼前的内容找起，不跳回对话开头；再往下到头就绕回第一处", async () => {
  const early = "开头提过一次位置暗号",
    late = "最近又提了位置暗号";
  await start(seal([user(early), ...Array.from({ length: 80 }, (_, i) => user(`普通消息 ${i}`)), user(late)]));
  await expect.element(transcript(late)).toBeInViewport();
  await openFind();
  await find.fill("位置暗号");
  await expect.element(count("2 / 2")).toBeVisible();
  await assertHit("位置暗号", late);
  await userEvent.keyboard("{Enter}");
  await expect.element(count("1 / 2")).toBeVisible();
  await assertHit("位置暗号", early);
});

test("加载并继续找：这一页没有就接着往前翻，翻到有命中的那一页停下", async () => {
  const older = "很早以前的翻页暗号";
  const events = seal([user("最早的一条"), user(older), user("中间一页"), user("再中间一页"), user("最新一页")]);
  await start(events.slice(4), true);
  await openFind();
  await find.fill("翻页暗号");
  await expect.element(count("0 / 0")).toBeVisible();
  await page.getByRole("button", { name: "加载并继续找" }).click();
  for (const i of [4, 3, 2]) {
    const before = events[i].id;
    await expect.poll(() => got("chat_history").at(-1)).toMatchObject({ session: main, before });
    await chat({ t: "history", session: main, before, events: events.slice(i - 1, i), more: true });
  }
  await expect.element(count("1 / 1")).toBeVisible();
  await assertHit("翻页暗号", older);
  // 找到了就停，不把剩下的也翻完
  await expect.element(page.getByRole("button", { name: "加载并继续找" })).toBeEnabled();
  expect(got("chat_history").at(-1)).toMatchObject({ before: events[2].id });
});

test("加载并继续找：往前翻的那一页和这一页的开头并在一起时，新翻出来的命中照样认得", async () => {
  const older = "更早一页的并页暗号";
  const events = seal([
    user(older),
    call("exec", { command: "pnpm test" }),
    result("跑完了"),
    text("这一页也有并页暗号"),
    stats(),
  ]);
  await start(events.slice(2), true);
  await openFind();
  await find.fill("并页暗号");
  await expect.element(count("1 / 1")).toBeVisible();
  await page.getByRole("button", { name: "加载并继续找" }).click();
  const before = events[2].id;
  await expect.poll(() => got("chat_history").at(-1)).toMatchObject({ session: main, before });
  await chat({ t: "history", session: main, before, events: events.slice(0, 2), more: false });
  await expect.element(count("1 / 2")).toBeVisible();
  await assertHit("并页暗号", older);
});

test("只数页面上看得到的字：公式不重复数，列表符号不算，文件卡片和计划卡里的字找得到", async () => {
  await start(
    seal([
      user("看一下"),
      text("公式 $x + 1 = 2$ 之后是 x 轴。"),
      text("- 短横线开头的一行"),
      ev("file", { path: "/out/汇总.xlsx", size: 10240, note: "10 月的卡片暗号" }),
      ev("plan", { id: "p1", plan: "第一步：处理**计划暗号**" }),
    ]),
    false,
    true,
  );
  await openFind();
  await find.fill("x");
  // 公式里一处、正文一处、文件名 xlsx 里两处
  await expect.element(count("1 / 4")).toBeVisible();
  await expect.poll(highlighted).toEqual(["x"]);
  await find.fill("-");
  await expect.element(count("0 / 0")).toBeVisible();
  await find.fill("10");
  await expect.element(count("1 / 1")).toBeVisible();
  await expect
    .poll(
      () => CSS.highlights?.get("chat-find-current")?.values().next().value?.startContainer.parentElement?.textContent,
    )
    .toBe("10 月的卡片暗号");
  await find.fill("计划暗号");
  await expect.element(count("1 / 1")).toBeVisible();
  await expect.poll(highlighted).toEqual(["计划暗号"]);
});

test("弹窗开着时 ⌘F 不在它后面打开查找条", async () => {
  await start(seal([user("主对话")]));
  await composer.click();
  st().setShortcutsOpen(true);
  await expect.element(page.getByRole("dialog", { name: "键盘快捷键" })).toBeVisible();
  await shortcuts.cmd();
  await expect.element(page.getByRole("dialog", { name: "键盘快捷键" })).toBeVisible();
  await expect.element(find).not.toBeInTheDocument();
  st().setShortcutsOpen(false);
  await openFind();
});

test("分屏里加载并继续找：也一直往前翻到有命中的那一页；翻不动了就停", async () => {
  const events = seal([user("分屏里的旧暗号"), user("中间一页"), user("最新一页")]);
  await start([]);
  const side = `find-split-${main}`;
  await list(conv(main, "左侧"), conv(side, "右侧"));
  st().openSplit(side);
  await chat({ t: "history", session: side, events: events.slice(2), more: true });
  await page
    .getByRole("region", { name: "分屏对话窗格" })
    .getByPlaceholder(/发消息给/)
    .click();
  await shortcuts.cmd();
  await find.fill("旧暗号");
  await page.getByRole("button", { name: "加载并继续找" }).click();
  for (const i of [2, 1]) {
    const before = events[i].id;
    await expect.poll(() => got("chat_history").at(-1)).toMatchObject({ session: side, before });
    await chat({ t: "history", session: side, before, events: events.slice(i - 1, i), more: true });
  }
  await expect.element(count("1 / 1")).toBeVisible();

  await find.fill("哪一页都没有");
  const more = page.getByRole("button", { name: "加载并继续找" });
  await more.click();
  await expect.poll(() => got("chat_history").at(-1)).toMatchObject({ session: side, before: events[0].id });
  const asked = got("chat_history");
  await push("c2ly-status", "offline|session ended; reconnecting");
  await push("c2ly-status", "online");
  // 重连会刷新两栏的首页。不回包的话，按钮要等历史请求超时才恢复。
  await expect
    .poll(() =>
      got("chat_history")
        .slice(asked.length)
        .filter((m) => m.before === null)
        .map((m) => m.session)
        .sort(),
    )
    .toEqual([main, side].sort());
  await history(main, []);
  await chat({ t: "history", session: side, events: events.slice(2), more: true });
  await expect.element(more).toBeEnabled();
  expect(got("chat_history").filter((m) => m.before != null)).toEqual(asked.filter((m) => m.before != null));
});

test("两栏同一对话：分屏查找自动往前翻时让着正在读的摘要，读完后点按钮接着找", async () => {
  const events = seal([user("分屏里的旧暗号"), user("中间一页"), user("最新一页")]);
  await start(events.slice(2), true);
  st().openSplit(main);
  await chat({ t: "history", session: main, events: events.slice(2), more: true });
  await page
    .getByRole("region", { name: "分屏对话窗格" })
    .getByPlaceholder(/发消息给/)
    .click();
  await shortcuts.cmd();
  await find.fill("旧暗号");
  const more = page.getByRole("button", { name: "加载并继续找" });
  await more.click();
  await expect.poll(() => got("chat_history").at(-1)).toMatchObject({ session: main, before: events[2].id });
  const digest = st()
    .fetchSessionDigest(main)
    .catch((e: Error) => e.message);
  await expect.poll(() => got("chat_export")).toHaveLength(1);
  await chat({ t: "history", session: main, before: events[2].id, events: events.slice(1, 2), more: true });
  await expect.element(more).toBeEnabled();
  expect(got("chat_history").filter((m) => m.session === main && m.before != null)).toHaveLength(1);
  await chat({ t: "history", session: main, events, more: false });
  expect(await digest).toContain("分屏里的旧暗号");
  await more.click();
  await expect.poll(() => got("chat_history").at(-1)).toMatchObject({ session: main, before: events[1].id });
  await chat({ t: "history", session: main, before: events[1].id, events: events.slice(0, 1), more: false });
  await expect.element(count("1 / 1")).toBeVisible();
});

test("窄窗口里分屏查找跟随焦点，计数和高亮只在该侧", async () => {
  await page.viewport(820, 800);
  await start(seal([user("左侧分屏测试")]));
  await list(conv(main, "左侧"), conv("other", "右侧"));
  st().openSplit("other");
  await history("other", seal([user("右侧分屏测试"), user("右侧还有分屏测试")]));
  const right = page.getByRole("region", { name: "分屏对话窗格" });
  await right.getByPlaceholder(/发消息给/).click();
  await shortcuts.cmd();
  await expect.element(right.getByRole("searchbox", { name: "在对话里查找" })).toHaveFocus();
  await find.fill("分屏测试");
  await expect.element(count("1 / 2")).toBeVisible();
  await assertHit("分屏测试", "右侧分屏测试", true);
  await openFind();
  await expect.element(right.getByRole("searchbox")).not.toBeInTheDocument();
  await find.fill("分屏测试");
  await expect.element(count("1 / 1")).toBeVisible();
  await assertHit("分屏测试", "左侧分屏测试");
});

test.each(["已加载", "还没加载"] as const)("⌘K 全文命中（%s）：打开对话后直接看到第一处命中", async (where) => {
  const line = "归档的全文暗号是这一句";
  const events = seal([user(line), ...Array.from({ length: 35 }, (_, i) => user(`讨论 ${i}`))]);
  await start(seal([user("另一个对话")]));
  const target = `${main}-target`;
  await list(conv(main, "项目讨论"), conv(target, "讨论记录"));
  await composer.click();
  await userEvent.keyboard("{Meta>}k{/Meta}");
  await page.getByPlaceholder("搜索", { exact: true }).fill("全文暗号");
  await expect.poll(() => got("chat_search").at(-1)).toMatchObject({ q: "全文暗号" });
  await chat({ t: "chat_search_hits", q: "全文暗号", hits: [{ session: target, snippet: `…${line}…` }] });
  await page.getByRole("option", { name: /讨论记录/ }).click();
  await expect.poll(() => got("chat_history").at(-1)).toMatchObject({ session: target, before: null });
  const older = where === "还没加载";
  await chat({ t: "history", session: target, events: older ? events.slice(2) : events, more: older });
  if (older) {
    for (const i of [2, 1]) {
      const before = events[i].id;
      await expect.poll(() => got("chat_history").at(-1)).toMatchObject({ session: target, before });
      await chat({ t: "history", session: target, before, events: events.slice(i - 1, i), more: i > 1 });
    }
  }
  await expect.element(find).toHaveValue("全文暗号");
  await expect.element(count("1 / 1")).toBeVisible();
  await assertHit("全文暗号", line);
});

test("选字的 Enter / Esc 不导航或关闭；普通 Esc 只关闭查找条", async () => {
  await start(seal([user("中文第一处"), user("中文第二处")]), false, true);
  const view = page.getByRole("button", { name: "视图选项" });
  await view.click();
  await expect.element(view).toHaveAttribute("aria-expanded", "true");
  await shortcuts.cmd();
  await expect.element(find).toHaveFocus();
  await find.fill("中文");
  await expect.element(count("1 / 2")).toBeVisible();
  st().setShortcutsOpen(true);
  const dialog = page.getByRole("dialog", { name: "键盘快捷键" });
  await expect.element(dialog).toBeVisible();
  await expect.element(find).toHaveFocus();
  for (const how of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      find.element().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...how }));
      await expect.element(count("1 / 2")).toBeVisible();
      await expect.element(dialog).toBeVisible();
      await expect.element(view).toHaveAttribute("aria-expanded", "true");
    }
  }
  await userEvent.keyboard("{Escape}");
  await expect.element(find).not.toBeInTheDocument();
  await expect.element(dialog).toBeVisible();
  await expect.element(view).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("再按一次 Esc 停止")).not.toBeInTheDocument();
  expect(got("chat_stop")).toEqual([]);
  await expect.poll(highlighted).toEqual([]);
});

test.each(["文件编辑器", "终端"] as const)("焦点在%s时不抢 ⌘F 和 Ctrl+F", async (host) => {
  put("/work/a.txt", "待编辑");
  await start(seal([user("主对话")]));
  const editor = host === "文件编辑器";
  if (editor) {
    await st().openPanelFile("a.txt");
    await page
      .getByRole("complementary", { name: "工作区侧栏" })
      .getByRole("button", { name: "编辑", exact: true })
      .click();
  } else {
    st().setPanel(true);
    st().setPanelTab("terminal");
  }
  const target = page.getByRole("textbox", { name: editor ? "编辑 a.txt" : "Terminal input" });
  await expect.element(target).toBeInTheDocument();
  (target.element() as HTMLElement).focus();
  await expect.element(target).toHaveFocus();
  for (const key of [shortcuts.cmd, shortcuts.ctrl]) {
    await key();
    await expect.element(find).not.toBeInTheDocument();
    await expect.element(target).toHaveFocus();
  }
  await openFind();
});
