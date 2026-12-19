import { chat, conv, got, list, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, server, userEvent, type Locator } from "vitest/browser";
import { CloudChangesTab, CloudFilesTab, CloudOutputTab } from "../../src/components/CloudPanel";
import { Header } from "../../src/components/Header";
import { RightPanel } from "../../src/components/Panel";
import { useC2 } from "../../src/store";
import { disk, put, useDisk } from "./disk";
import { draftRels, setDraft } from "../../src/file-save";

const st = useC2.getState;
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const find = page.getByRole("searchbox", { name: "按文件名找" });
// macOS WebKit 默认用 Option+Tab 遍历包括按钮在内的所有控件。
const nextControl = () =>
  server.platform === "darwin" && server.browser === "webkit"
    ? userEvent.keyboard("{Alt>}{Tab}{/Alt}")
    : userEvent.tab();
const edit = {
  id: "edit",
  tool: "fs_edit",
  path: "a.txt",
  old: "before",
  new: "after",
  ok: true,
  at: 1,
  root: "/work",
};
const command = { id: "cmd", tool: "exec", command: "pwd", stdout: "/work", ok: true, code: 0, at: 1, root: "/work" };

beforeEach(async ({ task }) => {
  // 文件草稿在模块里跨用例留着：上一条留下的会让这条一打开就进编辑
  for (const rel of draftRels("/work")) setDraft("/work", rel, null);
  useDisk();
  put("/work/src/b.txt", "子目录正文");
  put("/work/a.txt", "文件正文");
  await list(conv(task.id, "键盘测试", { folder: "/work", on_computer: true }));
  st().open(task.id);
  useC2.setState({
    activities: [edit, command],
    panelOpen: true,
    panelTabs: ["changes", "files", "output"],
    panelTab: "files",
    panelTurn: null,
    panelFile: null,
  });
});

async function press(target: Locator, key = "{Enter}") {
  await expect.element(target).toBeVisible();
  (target.element() as HTMLElement).focus();
  await userEvent.keyboard(key);
}

async function toggle(target: Locator, content: Locator) {
  await expect.element(content).toBeVisible();
  await expect.element(target).toHaveAttribute("aria-expanded", "true");
  await press(target);
  await expect.element(target).toHaveAttribute("aria-expanded", "false");
  await expect.element(content).not.toBeInTheDocument();
  await userEvent.keyboard(" ");
  await expect.element(target).toHaveAttribute("aria-expanded", "true");
  await expect.element(content).toBeVisible();
}

test("本机目录回车展开，Tab 到子文件后空格打开", async () => {
  await show(<RightPanel />);
  const dir = button("src");
  await expect.element(dir).toHaveAttribute("aria-expanded", "false");
  await press(dir);
  await expect.element(dir).toHaveAttribute("aria-expanded", "true");
  await expect.element(button("b.txt")).toBeVisible();
  await nextControl();
  await expect.element(button("b.txt")).toHaveFocus();
  await userEvent.keyboard(" ");
  await expect.element(page.getByText("子目录正文")).toBeVisible();
});

test("按名字找的结果能用回车打开", async () => {
  await show(<RightPanel />);
  await find.fill("b.txt");
  await press(button(/^b\.txt/));
  await expect.element(page.getByText("子目录正文")).toBeVisible();
});

test("本机输出用回车收起、空格展开", async () => {
  st().setPanelTab("output");
  await show(<RightPanel />);
  await toggle(button(/pwd/), page.getByText("/work", { exact: true }));
});

test("云端 Git 用回车收起、空格展开", async () => {
  await show(<CloudChangesTab all={[]} />);
  await toggle(button("Git"), button("查看仓库"));
});

test("云端输出用回车收起、空格展开", async () => {
  await show(<CloudOutputTab all={[{ ...command, cloud: true, conv: st().current! }]} />);
  await toggle(button(/pwd/), page.getByText("/work", { exact: true }));
});

async function replyList(path: string, name: string, dir: boolean) {
  const request = () => got("file_list").find((m) => m.path === path);
  await expect.poll(request).toBeDefined();
  await chat({ t: "event", kind: "file_list", text: JSON.stringify({ id: request()!.id, entries: [{ name, dir }] }) });
}

test("云端文件名、下载、删除分别能聚焦，回车展开目录、空格打开文件", async () => {
  await show(<CloudFilesTab head={null} />);
  await replyList("", "src", true);
  await press(button("src"));
  await expect.element(button("src")).toHaveAttribute("aria-expanded", "true");
  await replyList("src", "b.txt", false);
  const file = button("b.txt");
  await expect.element(file).toBeVisible();
  (file.element() as HTMLElement).focus();
  await nextControl();
  await expect.element(button("下载")).toHaveFocus();
  await nextControl();
  await expect.element(button("删除 src/b.txt")).toHaveFocus();
  await press(file, " ");
  await expect.element(page.getByText("src/b.txt", { exact: true })).toBeVisible();
  await expect.poll(() => got("file_get").map((m) => m.path)).toEqual(["src/b.txt"]);
  const data = "cloud text";
  const sum = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data))), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  await chat({
    t: "event",
    kind: "file_data",
    text: JSON.stringify({
      id: got("file_get")[0].id,
      offset: 0,
      data: btoa(data),
      size: data.length,
      last: true,
      sum,
    }),
  });
  await expect.element(page.getByText(data)).toBeVisible();
});

test.each(["单轮改动", "编辑记录"])("%s的摘要可折叠，路径按钮单独打开文件", async (kind) => {
  st().setPanelTab("changes");
  if (kind === "单轮改动")
    st().showTurn({
      session: st().current!,
      folder: "/work",
      title: "修改文件",
      open: "a.txt",
      seq: 1,
      startMs: 0,
      endMs: 2,
      range: { from: "a", to: "b" },
      files: [{ path: "a.txt", status: "M", lines: null }],
    });
  await show(<RightPanel />);
  const content =
    kind === "单轮改动" ? page.getByText("不是文本，没法逐行比。") : page.getByRole("region", { name: "a.txt 差异" });
  await toggle(button(/切换.*a\.txt/), content);
  await press(button("a.txt"));
  await expect.element(page.getByText("文件正文")).toBeVisible();
});

test.each(["本机", "云端"])("%s改动卡片点头部下边缘收起、点箭头旁的上边缘展开", async (kind) => {
  if (kind === "云端") {
    await show(<CloudChangesTab all={[{ ...edit, cloud: true, conv: st().current! }]} />);
  } else {
    st().setPanelTab("changes");
    await show(<RightPanel />);
  }
  const diff = page.getByRole("region", { name: "a.txt 差异" });
  await expect.element(diff).toBeVisible();
  const toggleButton = button(/切换.*a\.txt/);
  const head = toggleButton.element().closest(".p-card-head")!;
  const { width, height } = head.getBoundingClientRect();
  await page.elementLocator(head).click({ position: { x: width / 2, y: height - 3 } });
  await expect.element(toggleButton).toHaveAttribute("aria-expanded", "false");
  await expect.element(diff).not.toBeInTheDocument();
  await page.elementLocator(head).click({ position: { x: 6, y: 3 } });
  await expect.element(toggleButton).toHaveAttribute("aria-expanded", "true");
  await expect.element(diff).toBeVisible();
});

test.each(["取消", "保存"])("评论%s后焦点回到写评论的那一行", async (action) => {
  st().setPanelTab("changes");
  await show(<RightPanel />);
  const row = button(/after/);
  await press(row);
  const box = page.getByPlaceholder(/针对 a.txt/);
  await expect.element(box).toHaveFocus();
  await box.fill("请确认");
  await userEvent.keyboard(action === "保存" ? "{Enter}" : "{Escape}");
  await expect.element(box).not.toBeInTheDocument();
  await expect.element(row).toHaveFocus();
});

test.each(["取消", "确认"])("顶栏重命名%s后焦点回到标题", async (action) => {
  await show(<Header sideHidden={false} onToggleSide={() => {}} />);
  const title = button("键盘测试");
  await press(title);
  const input = page.getByRole("textbox", { name: "对话标题" });
  await expect.element(input).toHaveFocus();
  await input.fill("新标题");
  await userEvent.keyboard(action === "确认" ? "{Enter}" : "{Escape}");
  await expect.element(title).toHaveFocus();
  expect(got("chat_rename").map((m) => m.title)).toEqual(action === "确认" ? ["新标题"] : []);
});

test("顶栏重命名时点对话操作，失焦提交后不抢回标题焦点", async () => {
  await show(<Header sideHidden={false} onToggleSide={() => {}} />);
  const title = button("键盘测试");
  await press(title);
  await page.getByRole("textbox", { name: "对话标题" }).fill("新标题");
  await button("对话操作").click();
  await expect.poll(() => got("chat_rename").map((m) => m.title)).toEqual(["新标题"]);
  await expect.element(title).toBeVisible();
  await expect.element(title).not.toHaveFocus();
});

/** 进编辑：编辑器是懒加载的，挂好后会把焦点给编辑框；等它拿到焦点再往下按，不然后面的回车会落进编辑框 */
async function startEditing(rel = "a.txt") {
  await press(button("编辑"));
  await expect.element(page.getByRole("textbox", { name: `编辑 ${rel}` })).toHaveFocus();
}

async function openFile(rel = "a.txt") {
  await show(<RightPanel />);
  await expect.element(page.getByText("a.txt", { exact: true })).toBeVisible();
  await st().openPanelFile(rel);
  await expect.element(button("编辑")).toBeVisible();
}

test.each(["完成", "放弃修改"])("%s后读完文件，焦点回到编辑", async (action) => {
  await openFile();
  await startEditing();
  if (action === "放弃修改") await page.getByRole("textbox", { name: "编辑 a.txt" }).fill("草稿");
  await press(button(action));
  if (action === "放弃修改") await press(button("放弃"));
  await expect.element(page.getByText("文件正文")).toBeVisible();
  await expect.element(button("编辑")).toHaveFocus();
});

test.each(["文件不存在", "不能编辑"])("退出编辑时%s，焦点回到返回", async (reason) => {
  await openFile();
  await startEditing();
  await expect.element(button("完成")).toBeVisible();
  if (reason === "文件不存在") disk.delete("/work/a.txt");
  else put("/work/a.txt", new Uint8Array([0, 1]));
  await press(button("完成"));
  await expect.element(page.getByText(reason === "文件不存在" ? /文件不存在/ : /这里显示不了/)).toBeVisible();
  await expect.element(button("返回")).toHaveFocus();
});

test.each(["只读", "编辑"])("从%s视图返回，焦点回到原文件行", async (mode) => {
  await openFile();
  await expect.element(page.getByPlaceholder("按文件名找")).not.toBeVisible();
  if (mode === "编辑") {
    await startEditing();
    await expect.element(button("完成")).toBeVisible();
  }
  await press(button("返回"));
  await expect.element(button("a.txt 本次有改动")).toHaveFocus();
});

test("文件所在目录没展开，返回时焦点回到搜索框", async () => {
  await openFile("src/b.txt");
  await expect.element(page.getByPlaceholder("按文件名找")).not.toBeVisible();
  await press(button("返回"));
  await expect.element(find).toHaveFocus();
});
