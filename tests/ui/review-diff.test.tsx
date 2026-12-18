import { conv, fake, got, list, show } from "./mount";
import { flushSync } from "react-dom";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ChangesTab } from "../../src/components/ChangesTab";
import { CloudChangesTab } from "../../src/components/CloudPanel";
import { RightPanel } from "../../src/components/Panel";
import { useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";

const rec = {
  id: "edit",
  tool: "fs_edit",
  path: "a.ts",
  old: "first\nold",
  new: "first\nnext",
  ok: true,
  at: 1,
  root: "/work",
};
const click = (name: string) => userEvent.click(page.getByRole("button", { name, exact: true }));
async function comment() {
  await userEvent.click(page.getByText("next", { exact: true }));
  const box = page.getByPlaceholder(/针对 a.ts:2/);
  await expect.element(box).toBeVisible();
  await userEvent.fill(box, "换个名字");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("换个名字")).toBeVisible();
}

beforeEach(async ({ task }) => {
  await list(conv(task.id, "审查", { folder: "/work", on_computer: true }));
  useC2.getState().open(task.id);
  useC2.setState({ activities: [rec], panelOpen: true, panelTabs: ["changes", "files"], panelTab: "changes" });
  useUiPrefs.setState({ diffLayout: "auto", diffWrap: false });
});

test("切到文件再回来，批注还在", async () => {
  fake.on.list_dir = () => [];
  await show(<RightPanel />);
  await comment();
  await userEvent.click(page.getByRole("tab", { name: /^文件/ }));
  await expect.element(page.getByText("换个名字")).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("tab", { name: /^改动/ }));
  await expect.element(page.getByText("换个名字")).toBeVisible();
});

test("宽时分栏、窄时单列，手动切换后批注仍属于新行", async () => {
  const host = await show(<ChangesTab items={[rec]} root="/work" />);
  const rect = (side: string) => host.querySelector(`.p-diff-row.${side}`)!.getBoundingClientRect();
  const split = () => rect("add").top === rect("del").top && rect("add").left > rect("del").left;
  await expect.poll(split).toBe(true);
  await comment();
  host.style.width = "30rem";
  await expect.poll(() => rect("add").top > rect("del").top).toBe(true);
  for (const [layout, isSplit] of [
    ["分栏", true],
    ["单列", false],
  ] as const) {
    await userEvent.selectOptions(page.getByRole("combobox", { name: "差异布局" }), layout);
    await expect.poll(split).toBe(isSplit);
    await userEvent.click(page.getByText("换个名字"));
    await expect.element(page.getByPlaceholder(/针对 a.ts:2/)).toHaveValue("换个名字");
    await click("取消");
    expect(host.querySelector(".has-cmt .tx")?.textContent).toBe("next");
  }
});

test("云端局部批注按片段行号和原文发到当前对话", async () => {
  const conv = useC2.getState().current!;
  await show(<CloudChangesTab all={[{ ...rec, cloud: true, conv }]} />);
  await comment();
  await click("一并发送给 Claude");
  await expect
    .poll(() => got("chat_send").map((m) => [m.session, m.text]))
    .toEqual([[conv, "请按以下文件行审查意见修改：\n\n- `a.ts`（这次编辑片段里的第 2 行：`next`）— 换个名字"]]);
});

test.each(["unified", "split"] as const)("不换行时长行不挤走折叠提示和批注操作：%s", async (diffLayout) => {
  useUiPrefs.setState({ diffLayout, diffWrap: false });
  const prefix = "context\n".repeat(15),
    long = "x".repeat(300);
  const host = await show(<ChangesTab items={[{ ...rec, old: prefix + long, new: prefix + "next" }]} root="/work" />);
  host.style.width = "30rem";
  const diff = host.querySelector(".p-diff")!;
  const visible = (selector: string) => {
    const rect = diff.querySelector(selector)!.getBoundingClientRect();
    expect.soft(rect.left).toBeGreaterThanOrEqual(diff.getBoundingClientRect().left);
    expect.soft(rect.right).toBeLessThanOrEqual(diff.getBoundingClientRect().right);
  };
  visible(".p-diff-fold");
  await userEvent.click(page.getByText("next", { exact: true }));
  await userEvent.fill(page.getByRole("textbox"), "保留");
  visible(".p-cmt-box");
  visible(".p-cmt-acts .primary");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("保留")).toBeVisible();
  visible('[aria-label="删除评论"]');
});

test.each(["Control", "Meta"])("键盘批注、组字、取消、重编和 %s+Enter 发送", async (modifier) => {
  let escaped = false;
  const host = await show(
    <div
      onKeyDown={(e) => {
        if (e.key === "Escape") escaped = true;
      }}
    >
      <ChangesTab items={[rec]} root="/work" />
    </div>,
  );
  const row = host.querySelector<HTMLElement>(".p-diff-row.add")!;
  row.focus();
  expect(document.activeElement).toBe(row);
  const composing = (el: Element) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
  composing(row);
  await userEvent.keyboard("{Enter}");
  const box = page.getByRole("textbox");
  await expect.element(box).toHaveFocus();
  await userEvent.fill(box, "初稿");
  composing(box.element());
  await userEvent.keyboard("{Escape}");
  await expect.element(box).not.toBeInTheDocument();
  expect(escaped).toBe(false);
  expect(page.getByText("初稿").elements()).toHaveLength(0);
  row.focus();
  await userEvent.keyboard(" ");
  await userEvent.fill(box, "保存");
  await userEvent.keyboard("{Enter}");
  const saved = page.getByText("保存", { exact: true });
  await expect.element(saved).toBeVisible();
  (saved.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(box).toHaveValue("保存");
  await userEvent.fill(box, "改名");
  await userEvent.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);
  await expect
    .poll(() => got("chat_send").map((m) => m.text))
    .toEqual(["请按以下文件行审查意见修改：\n\n- `a.ts`（这次编辑片段里的第 2 行：`next`）— 改名"]);
});

test("整文件删除行标明改动前，新行沿用文件行号", async () => {
  await show(<ChangesTab items={[{ ...rec, tool: "fs_write" }]} root="/work" />);
  await userEvent.click(page.getByText("old", { exact: true }));
  await userEvent.fill(page.getByRole("textbox"), "保留");
  await userEvent.keyboard("{Enter}");
  await comment();
  await click("一并发送给 Claude");
  await expect
    .poll(() => got("chat_send").map((m) => m.text))
    .toEqual(["请按以下文件行审查意见修改：\n\n- `a.ts:2`（改动前第 2 行） — 保留\n- `a.ts:2` — 换个名字"]);
});

test("大块替换分页时左右配对一起出现", async () => {
  const block = (prefix: string) => Array.from({ length: 405 }, (_, i) => prefix + i).join("\n");
  await show(<ChangesTab items={[{ ...rec, old: block("before"), new: block("after") }]} root="/work" />);
  expect(page.getByText("before399", { exact: true }).elements()).toHaveLength(1);
  expect(page.getByText("after399", { exact: true }).elements()).toHaveLength(1);
  expect(page.getByText("after400", { exact: true }).elements()).toHaveLength(0);
});

test("同一文件五次编辑只显示一个文件头，展开可逐条撤销", async () => {
  const edits = Array.from({ length: 5 }, (_, i) => ({ ...rec, id: `edit${i}`, new: `value${i}` }));
  useC2.setState({ activities: edits });
  fake.on.undo_change = () => true;
  await show(<RightPanel />);
  await expect.element(page.getByText("5 次编辑")).toBeVisible();
  expect(page.getByText("a.ts", { exact: true }).elements()).toHaveLength(1);
  await userEvent.click(page.getByText("5 次编辑"));
  await expect.element(page.getByText("value0")).not.toBeInTheDocument();
  await userEvent.click(page.getByText("5 次编辑"));
  const undo = page.getByRole("button", { name: "撤销", exact: true });
  expect(undo.elements()).toHaveLength(5);
  await userEvent.click(undo.first());
  await expect.element(page.getByText("已撤销")).toBeVisible();
  expect(undo.elements()).toHaveLength(4);
});

test("分组展开后长行折行，批注和撤销按钮都不被裁切", async () => {
  useUiPrefs.setState({ diffWrap: true });
  const host = await show(<ChangesTab items={[rec, { ...rec, id: "second", new: "x".repeat(300) }]} root="/work" />);
  await comment();
  const diff = host.querySelector(".p-diff")!.getBoundingClientRect();
  const undo = page.getByRole("button", { name: "撤销", exact: true }).first().element().getBoundingClientRect();
  expect(diff.top).toBeGreaterThanOrEqual(undo.bottom);
  expect([...host.querySelectorAll(".p-diff")].every((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
});

test("同一份文件切账号、切对话不带出批注，切回来还能改", async () => {
  const { current, prefs } = useC2.getState();
  await show(<ChangesTab items={[rec]} root="/work" />);
  await comment();
  try {
    flushSync(() => useC2.setState({ current: "other" }));
    await expect.element(page.getByText("换个名字")).not.toBeInTheDocument();
    flushSync(() => useC2.setState({ current, prefs: { ...prefs, active: "other" } }));
    await expect.element(page.getByText("已写 1 条评论")).not.toBeInTheDocument();
  } finally {
    useC2.setState({ current, prefs });
  }
  await userEvent.click(page.getByText("换个名字"));
  await expect.element(page.getByPlaceholder(/针对 a.ts:2/)).toHaveValue("换个名字");
});

test("长差异分批展开，末尾批注使用实际行号", async () => {
  const text = Array.from({ length: 405 }, (_, i) => `item-${i + 1}`).join("\n");
  await show(<ChangesTab items={[{ ...rec, old: "", new: text }]} root="/work" />);
  const last = page.getByText("item-405", { exact: true });
  await expect.element(last).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: /^显示更多/ }));
  await userEvent.click(last);
  await expect.element(page.getByPlaceholder(/针对 a.ts:405/)).toBeVisible();
});
