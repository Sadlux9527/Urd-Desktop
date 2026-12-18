// 文件页边看文件边换文件：面板够宽时目录树留在左边；窄的时候文件占满，目录树从左边拉出来
import { conv, list, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { RightPanel } from "../../src/components/Panel";
import { useC2 } from "../../src/store";
import { put, useDisk } from "./disk";

const st = () => useC2.getState();
/** 目录树里的一行（行的悬停提示是相对路径） */
const row = (rel: string) => page.getByLabelText("文件列表", { exact: true }).getByTitle(rel, { exact: true });
const treeBtn = () => page.getByRole("button", { name: "打开文件列表" });

beforeEach(async () => {
  useDisk();
  put("/work/a.txt", "甲文件");
  put("/work/b.txt", "乙文件");
  put("/work/docs/c.md", "# 丙\n");
  await list(conv("a", "甲", { folder: "/work", on_computer: true }));
  st().open("a");
  st().setPanel(true);
  st().setPanelTab("files");
  await page.viewport(1280, 800);
});
const wide = async () => {
  st().setPanelWidth(820);
  await show(<RightPanel />);
};
const narrow = async () => {
  st().setPanelWidth(420);
  await show(<RightPanel />);
  await st().openPanelFile("a.txt");
};

test("面板够宽：打开文件后目录树还在左边，点另一个文件直接换，展开的文件夹还展开着", async () => {
  await wide();
  await userEvent.click(row("docs"));
  await userEvent.click(row("a.txt"));
  await expect.element(page.getByText("甲文件")).toBeVisible();
  await expect.element(row("docs/c.md")).toBeVisible();
  await expect.element(row("a.txt")).toHaveAttribute("aria-current", "true");
  await expect.element(page.getByTitle("打开文件列表")).not.toBeVisible();

  await userEvent.click(row("docs/c.md"));
  await expect.element(page.getByRole("heading", { name: "丙" })).toBeVisible();
  await expect.element(row("docs/c.md")).toHaveAttribute("aria-current", "true");
  await expect.element(row("a.txt")).not.toHaveAttribute("aria-current");
  await expect.element(row("b.txt")).toBeVisible();
});

test("面板窄：文件占满，点「打开文件列表」拉出目录树，点文件换过去、树收起", async () => {
  await narrow();
  await expect.element(page.getByText("甲文件")).toBeVisible();
  await expect.element(row("b.txt")).not.toBeVisible();

  await userEvent.click(treeBtn());
  await expect.element(row("b.txt")).toBeVisible();
  await expect.element(treeBtn()).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(row("b.txt"));
  await expect.element(page.getByText("乙文件")).toBeVisible();
  await expect.element(row("b.txt")).not.toBeVisible();
  await expect.element(treeBtn()).toHaveAttribute("aria-expanded", "false");
});

test("面板窄时拉出来的目录树：按 Esc、点旁边都收起，文件不换", async () => {
  await narrow();
  await userEvent.click(treeBtn());
  await expect.element(row("b.txt")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(row("b.txt")).not.toBeVisible();
  await expect.element(treeBtn()).toHaveAttribute("aria-expanded", "false");

  await userEvent.click(treeBtn());
  await expect.element(row("b.txt")).toBeVisible();
  // 点文件页最右边那一条（拉出来的目录树最多占八成五宽，盖不到这里），落在遮罩上
  const file = document.querySelector<HTMLElement>(".p-fileview")!.getBoundingClientRect();
  const x = file.right - file.width * 0.05,
    y = (file.top + file.bottom) / 2;
  const under = document.elementFromPoint(x, y) as HTMLElement,
    r = under.getBoundingClientRect();
  await userEvent.click(page.elementLocator(under), { position: { x: x - r.left, y: y - r.top } });
  await expect.element(row("b.txt")).not.toBeVisible();
  await expect.element(page.getByText("甲文件")).toBeVisible();
});
