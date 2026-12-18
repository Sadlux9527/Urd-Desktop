import { conv, fake, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { RightPanel } from "../../src/components/Panel";
import { openTabs, useC2 } from "../../src/store";
import { useUiPrefs } from "../../src/ui-prefs";

const st = () => useC2.getState();
const strip = page.getByRole("tablist", { name: "面板标签" });
const tab = (name: string) => strip.getByRole("tab", { name: new RegExp(`^${name}`) });
const tabs = () =>
  [...document.querySelectorAll('[aria-label="面板标签"] [role=tab]')].map((x) => x.firstChild!.textContent);
const plus = page.getByRole("button", { name: /^打开其他标签/ });
const onDisk = () => JSON.parse(localStorage.getItem("c2-refresh") || "{}").panelTabs;
const add = async (name: string) => {
  await userEvent.click(plus);
  await userEvent.click(page.getByRole("menuitem", { name: new RegExp(`^${name}`) }));
};

beforeEach(async () => {
  fake.on.list_dir = ({ rel }) =>
    (
      ({
        "": [
          ["src", true],
          ["README.md", false],
        ],
        src: [["App.tsx", false]],
      }) as Record<string, unknown>
    )[rel] ?? [];
  useC2.setState({ panelTabs: ["changes", "files"], panelTab: "changes", unseen: { changes: 0, output: 0 } });
  await list(conv("a", "甲", { folder: "/work", on_computer: true }));
  st().open("a");
  st().setPanel(true);
  await show(<RightPanel />);
});

test("平时只有改动和文件；从「+」打开的会记住，关掉的不再占地方", async () => {
  await expect.poll(tabs).toEqual(["改动", "文件"]);
  await add("任务");
  await expect.poll(tabs).toEqual(["改动", "文件", "任务"]);
  await expect.element(tab("任务")).toHaveAttribute("aria-selected", "true");
  expect(onDisk()).toEqual(["changes", "files", "tasks"]);
  await userEvent.click(strip.getByRole("button", { name: "关闭文件" }));
  await expect.poll(tabs).toEqual(["改动", "任务"]);
  await userEvent.click(tab("改动"), { button: "middle" });
  await expect.poll(tabs).toEqual(["任务"]);
  expect(onDisk()).toEqual(["tasks"]);
});

test("从老版本升上来：上次停在哪个标签，那个也开着", () => {
  expect(openTabs({})).toEqual(["changes", "files"]);
  expect(openTabs({ panelTab: "terminal" })).toEqual(["changes", "files", "terminal"]);
  expect(openTabs({ panelTab: "files", panelTabs: ["files", "没有这个", "files"] })).toEqual(["files"]);
  expect(openTabs({ panelTab: "files", panelTabs: [] })).toEqual([]);
});

test("从别处跳到没打开的标签，会自己打开", async () => {
  st().setPanelTab("details");
  await expect.element(tab("详情")).toHaveAttribute("aria-selected", "true");
  await userEvent.click(strip.getByRole("button", { name: "关闭文件" }));
  await st().openPanelFile("README.md");
  await expect.element(tab("文件")).toHaveAttribute("aria-selected", "true");
});

test("没打开的标签来了新内容，数字在「+」上", async () => {
  await push("c2ly-activity", { tool: "exec", command: "ls", ok: true, code: 0, at: Date.now(), root: "/work" });
  await expect.element(plus).toHaveTextContent("1");
  await add("输出");
  await expect.element(plus).not.toHaveTextContent("1");
  await expect.element(page.getByText("ls", { exact: true })).toBeVisible();
});

test("全关掉以后给几个入口，点一下就打开", async () => {
  await userEvent.click(strip.getByRole("button", { name: "关闭改动" }));
  await userEvent.click(strip.getByRole("button", { name: "关闭文件" }));
  await expect.poll(tabs).toEqual([]);
  await userEvent.click(page.getByRole("button", { name: /^文件/ }));
  await expect.poll(tabs).toEqual(["文件"]);
  await expect.element(page.getByText("README.md")).toBeVisible();
});

test("方向键在标签之间走，Delete 关掉", async () => {
  await userEvent.click(tab("改动"));
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(tab("文件")).toHaveFocus();
  await expect.element(tab("文件")).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Delete}");
  await expect.poll(tabs).toEqual(["改动"]);
  await expect.element(tab("改动")).toHaveFocus();
});

test("预览切走再回来，填到一半的地址还在；关掉标签才重新开始", async () => {
  await add("预览");
  const url = page.getByRole("textbox", { name: "预览地址" });
  await userEvent.fill(url, "localhost:51");
  await userEvent.click(tab("文件"));
  await expect.element(url).not.toBeInTheDocument();
  await userEvent.click(tab("预览"));
  await expect.element(url).toHaveValue("localhost:51");
  await userEvent.click(strip.getByRole("button", { name: "关闭预览" }));
  await add("预览");
  await expect.element(url).toHaveValue("");
});

test("文件页：按名字找到文件夹里的文件，顶上是完整路径", async () => {
  await userEvent.click(tab("文件"));
  await expect.element(page.getByText("/work", { exact: true })).toBeVisible();
  await expect.element(page.getByText("App.tsx")).not.toBeInTheDocument();
  await userEvent.fill(page.getByRole("searchbox", { name: "按文件名找" }), "app");
  await expect.element(page.getByText("App.tsx")).toBeVisible();
  await expect.element(page.getByText("README.md")).not.toBeInTheDocument();
  await userEvent.click(page.getByText("App.tsx"));
  await expect.poll(() => st().panelFile).toBe("src/App.tsx");
});

test.each(["手动选择", "跟随对话"])("文件页在云端（%s）时，点本机文件链接会切回本机", async (source) => {
  await push("c2ly-usage", { me: "m1", cloud: true });
  if (source === "跟随对话") await list(conv("a", "甲", { folder: "/work", on_computer: false }));
  useC2.setState((s) => ({ prefs: { ...s.prefs, filesPlace: source === "跟随对话" ? "" : "cloud" } }));
  await userEvent.click(tab("文件"));
  await expect.element(page.getByRole("radio", { name: "云端" })).toHaveAttribute("aria-checked", "true");
  await st().openPanelFile("README.md");
  // 打开的是本机文件页：顶上是这个文件，能回到本机文件树
  await expect.element(page.getByRole("button", { name: "返回" })).toBeVisible();
  await expect.element(page.getByRole("radio", { name: "云端" })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "返回" }));
  await expect.element(page.getByRole("radio", { name: "本机" })).toHaveAttribute("aria-checked", "true");
  expect(st().prefs.filesPlace).toBe("pc");
});

afterEach(() => {
  useC2.setState({ activities: [] });
  useUiPrefs.getState().setDiffWrap(false);
});

test("改动页自动换行开关：默认不换行，打开后长行折行并记住偏好", async () => {
  const longLine = "const veryLongIdentifierName = " + "abcdefghij".repeat(25) + ";";
  await push("c2ly-activity", {
    tool: "fs_edit",
    path: "src/demo.ts",
    ok: true,
    at: Date.now(),
    root: "/work",
    old: "const x = 1;",
    new: longLine,
  });
  await expect.element(page.getByText("src/demo.ts")).toBeVisible();

  const toggle = page.getByRole("button", { name: "自动换行", exact: true });
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  const diff = document.querySelector<HTMLElement>(".p-diff")!;
  const addRow = document.querySelector<HTMLElement>(".p-diff-row.add")!;
  expect(getComputedStyle(addRow).whiteSpace).toBe("pre");
  const singleLineHeight = addRow.getBoundingClientRect().height;
  expect(diff.scrollWidth).toBeGreaterThan(diff.clientWidth);

  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => getComputedStyle(addRow).whiteSpace).toBe("pre-wrap");
  await expect.poll(() => addRow.getBoundingClientRect().height).toBeGreaterThan(singleLineHeight);
  expect(JSON.parse(localStorage.getItem("c2-refresh") || "{}").diffWrap).toBe(true);

  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => getComputedStyle(addRow).whiteSpace).toBe("pre");
  expect(JSON.parse(localStorage.getItem("c2-refresh") || "{}").diffWrap).toBe(false);
});

test("详情里的分支：再打开时是现在的分支", async () => {
  let branch = "main";
  fake.on.native = ({ op }: any) => {
    if (op === "hello") return { ops: [], dataDir: "/data" };
    if (op === "proc.run")
      return { code: 0, signal: 0, stdout: branch + "\n", stderr: "", truncated: false, timedOut: false, ms: 1 };
    throw op;
  };
  st().setPanelTab("details");
  await expect.element(page.getByText("main", { exact: true })).toBeVisible();
  st().setPanelTab("files");
  await expect.element(page.getByText("main", { exact: true })).not.toBeInTheDocument();
  branch = "换了";
  st().setPanelTab("details");
  await expect.element(page.getByText("换了", { exact: true })).toBeVisible();
  delete fake.on.native;
});
