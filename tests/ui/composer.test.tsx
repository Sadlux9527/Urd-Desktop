import { conv, got, hide, list, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { DOUBLE_ESC_MS } from "../../src/esc-stop";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";

const box = page.getByRole("combobox");
const el = () => box.element() as HTMLTextAreaElement;
const sent = () => got("chat_send").map((m) => [m.session, m.text]);

beforeEach(async () => {
  await list(conv("a"), conv("b"));
  useC2.getState().open("a");
  await show(<Composer />);
});

afterEach(() => {
  vi.useRealTimers();
  useC2.getState().closeSplit();
});

test("Enter 发送并清空，Shift+Enter 换行", async () => {
  await userEvent.click(box);
  await userEvent.keyboard("第一行{Shift>}{Enter}{/Shift}第二行");
  await expect.element(box).toHaveValue("第一行\n第二行");
  expect(sent()).toEqual([]);
  await userEvent.keyboard("{Enter}");
  await expect.element(box).toHaveValue("");
  expect(sent()).toEqual([["a", "第一行\n第二行"]]);
});

test("中文输入法选字时按 Enter 不会发出去", async () => {
  await userEvent.fill(box, "你好");
  // 两种引擎报法不同：Chromium 带 isComposing，Safari 在选字结束之后才来，只有 keyCode 229
  for (const how of [{ isComposing: true }, { keyCode: 229 }])
    el().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...how }));
  await new Promise((ok) => setTimeout(ok, 50));
  expect(sent()).toEqual([]);
  await expect.element(box).toHaveValue("你好");
});

test("没写完的字按对话分开存，切回来还在", async () => {
  await userEvent.fill(box, "写给甲的");
  useC2.getState().open("b");
  await expect.element(box).toHaveValue("");
  await userEvent.fill(box, "写给乙的");
  useC2.getState().open("a");
  await expect.element(box).toHaveValue("写给甲的");
  useC2.getState().open("b");
  await expect.element(box).toHaveValue("写给乙的");
});

test("输入框跟着内容长高，到上限后在里面滚，清空后缩回去", async () => {
  const empty = el().offsetHeight;
  await userEvent.fill(box, "一行\n二行\n三行\n四行");
  await expect.poll(() => el().offsetHeight).toBeGreaterThan(empty);
  expect(el().scrollHeight, "每一行都看得见").toBeLessThanOrEqual(el().clientHeight + 1);
  await userEvent.fill(box, Array.from({ length: 60 }, (_, i) => `第 ${i} 行`).join("\n"));
  await expect.poll(() => el().scrollHeight).toBeGreaterThan(el().clientHeight * 2);
  expect(el().offsetHeight).toBeLessThan(innerHeight / 2);
  await userEvent.fill(box, "");
  await expect.poll(() => el().offsetHeight).toBe(empty);
});

test("斜杠菜单：打字筛选，方向键和 Enter 选中，Esc 关掉，都不会发出去", async () => {
  const menu = page.getByRole("listbox", { name: "补全" });
  await userEvent.click(box);
  await userEvent.keyboard("/");
  await expect.element(menu).toBeVisible();
  const all = menu.getByRole("option").elements().length;
  await userEvent.keyboard("co");
  await expect.poll(() => menu.getByRole("option").elements().length).toBeLessThan(all);
  const names = menu
    .getByRole("option")
    .elements()
    .map((x) => x.textContent!);
  expect(names.length).toBeGreaterThan(1);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(menu).not.toBeInTheDocument();
  expect(names[1]).toContain(el().value.trim());
  await userEvent.fill(box, "");
  await userEvent.keyboard("/");
  await expect.element(menu).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(menu).not.toBeInTheDocument();
  expect(sent()).toEqual([]);
});

test("斜杠菜单：方向键选到看不见的项，列表跟着滚过去", async () => {
  const menu = page.getByRole("listbox", { name: "补全" });
  const inView = () => {
    const m = menu.element().getBoundingClientRect(),
      o = menu.getByRole("option", { selected: true }).element().getBoundingClientRect();
    return o.top >= m.top && o.bottom <= m.bottom;
  };
  await userEvent.fill(box, "");
  await userEvent.keyboard("/");
  await expect.element(menu).toBeVisible();
  expect(menu.element().scrollHeight, "命令多到要滚").toBeGreaterThan(menu.element().clientHeight);
  // 从第一项往上，绕到最后一项
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(menu.getByRole("option").last()).toHaveAttribute("aria-selected", "true");
  await expect.poll(inView).toBe(true);
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(menu.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await expect.poll(inView).toBe(true);
});

test("命令不用打全：字母按顺序出现就找得到，从头匹配的排前面", async () => {
  const opts = () =>
    [...document.querySelectorAll(".popup [role=option]")].map((x) => x.textContent!.split(/[^/\w-]/)[0]);
  await userEvent.fill(box, "/c");
  await expect.poll(() => opts().slice(0, 5)).toEqual(["/compact", "/clear", "/context", "/cost", "/code-review"]);
  await userEvent.fill(box, "/cpt");
  await expect.poll(opts).toEqual(["/compact"]);
  await userEvent.fill(box, "/review");
  await expect.poll(opts).toEqual(["/code-review"]);
  await userEvent.keyboard("{Enter}");
  await expect.element(box).toHaveValue("/code-review ");
  await userEvent.fill(box, "/zzz");
  await expect.poll(opts).toEqual([]);
});

test("回答中按 Esc 需连按两次才停，超时重置，点停止按钮一次就停", async () => {
  await list(conv("a", "甲", { running: true }), conv("b"));
  const stopBtn = page.getByRole("button", { name: "停止", exact: true });
  const hint = page.getByRole("status").filter({ hasText: "再按一次 Esc 停止" });
  await expect.element(stopBtn).toBeVisible();
  await userEvent.click(box);

  // 第一次按不停，出现提示；过了期限提示消失，再按仍算第一次
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    el().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(got("chat_stop")).toEqual([]);
    expect(document.body.textContent).toContain("再按一次 Esc 停止");
    await vi.advanceTimersByTimeAsync(DOUBLE_ESC_MS - 1);
    expect(document.body.textContent).toContain("再按一次 Esc 停止");
    await vi.advanceTimersByTimeAsync(1);
  } finally {
    vi.useRealTimers();
  }
  await expect.element(hint).not.toBeInTheDocument();
  expect(got("chat_stop")).toEqual([]);

  // 两次真实按键之间的浏览器通信不计入连按期限。
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await userEvent.keyboard("{Escape}");
    await expect.element(hint).toBeVisible();
    expect(got("chat_stop")).toEqual([]);
    await userEvent.keyboard("{Escape}");
  } finally {
    vi.useRealTimers();
  }
  await expect.poll(() => got("chat_stop")).toEqual([{ t: "chat_stop", session: "a" }]);
  await expect.element(hint).not.toBeInTheDocument();

  // 停止按钮点一下直接停
  await userEvent.click(stopBtn);
  await expect
    .poll(() => got("chat_stop"))
    .toEqual([
      { t: "chat_stop", session: "a" },
      { t: "chat_stop", session: "a" },
    ]);
});

test("按一次 Esc 后按住不放、或接着打字，再按 Esc 都不算第二次", async () => {
  await list(conv("a", "甲", { running: true }), conv("b"));
  const hint = page.getByRole("status").filter({ hasText: "再按一次 Esc 停止" });
  await userEvent.click(box);
  await userEvent.keyboard("{Escape}");
  await expect.element(hint).toBeVisible();
  // 按住不放时系统自己重复发的那几下
  el().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat: true, bubbles: true, cancelable: true }));
  await expect.element(hint).toBeVisible();
  await userEvent.keyboard("x");
  await expect.element(hint).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(hint).toBeVisible();
  expect(got("chat_stop")).toEqual([]);
  await userEvent.fill(box, "");
});

test("输入分号弹层用模糊匹配找提示片段并能插入", async ({ onTestFinished }) => {
  const prev = useC2.getState().prefs.snippets;
  onTestFinished(() => useC2.getState().saveSnippets(prev));
  useC2.getState().saveSnippets([
    { n: "code-review", v: "请逐行审查这份改动" },
    { n: "release-notes", v: "整理本次发布说明" },
  ]);
  await userEvent.click(box);
  await userEvent.fill(box, ";cr");
  const opt = page.getByRole("option", { name: /code-review/ });
  await expect.element(opt).toBeVisible();
  await userEvent.click(opt);
  await expect.element(box).toHaveValue("请逐行审查这份改动");
  await userEvent.fill(box, "");
});

test("输入框 Markdown 预览收起后全局记住，换对话重挂后仍保持收起", async ({ onTestFinished }) => {
  onTestFinished(() => useUiPrefs.getState().setComposerMdFolded(false));
  await userEvent.fill(box, "## 标题\n\n- **要点一**");
  await expect.element(page.getByText("Markdown 预览")).toBeVisible();
  await expect.element(page.getByText("要点一")).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "收起", exact: true }));
  await expect.element(page.getByRole("button", { name: "展开", exact: true })).toBeVisible();
  expect(document.querySelector(".composer-md-body")).toBeNull();
  expect(JSON.parse(localStorage.getItem("c2-refresh") || "{}").composerMdFolded).toBe(true);

  // 换个对话并重新挂载 Composer（模拟首页/对话页切换）
  await userEvent.fill(box, "");
  hide();
  await list(conv("md-fold-next", "下一个对话"));
  useC2.getState().open("md-fold-next");
  await show(<Composer />);
  await userEvent.fill(box, "## 另一段\n\n- **依然收起**");
  await expect.element(page.getByText("Markdown 预览")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "展开", exact: true })).toBeVisible();
  expect(document.querySelector(".composer-md-body")).toBeNull();

  await userEvent.click(page.getByRole("button", { name: "展开", exact: true }));
  await expect.element(page.getByText("依然收起")).toBeVisible();
  expect(JSON.parse(localStorage.getItem("c2-refresh") || "{}").composerMdFolded).toBe(false);
  await userEvent.fill(box, "");
});
