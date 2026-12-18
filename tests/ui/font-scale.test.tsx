import { conv, fake, history, list, push, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import App from "../../src/App";
import { Composer } from "../../src/components/Composer";
import { Consents } from "../../src/components/Consent";
import { FileEditor } from "../../src/components/FileEditor";
import { InstructionsTab } from "../../src/components/settings/InstructionsTab";
import { Steps } from "../../src/components/Steps";
import { useC2 } from "../../src/store";
import { applyTheme, loadTheme } from "../../src/theme";
import { useUiPrefs } from "../../src/ui-prefs";

const fontSize = (el: Element) => parseFloat(getComputedStyle(el).fontSize);

afterEach(() => {
  localStorage.removeItem("c2-refresh-theme");
  applyTheme(loadTheme(), false, false);
  useC2.getState().closeSettings();
  useC2.getState().closeSearch();
  useC2.getState().setPanel(false);
  useC2.setState({ consents: [] });
});

const scaleTo = (fontScale: number) => applyTheme({ ...loadTheme(), fontScale }, false, false);

test("窄栏、界面字号 120%：权限确认卡的按钮折行也装得下字", async () => {
  scaleTo(1.2);
  // 窗口最窄 720、侧栏收起、分屏拖到 0.3：一栏约 216px，dock 本身还有左右内边距
  await show(
    <div style={{ width: "216px" }}>
      <div className="dock">
        <Consents />
      </div>
    </div>,
  );
  await push("c2ly-consent", { id: 7001, tool: "exec", summary: "pnpm install" });
  for (const name of ["允许", "拒绝", "这条命令以后不问"]) {
    const btn = page.getByRole("button", { name, exact: true });
    await expect.element(btn).toBeVisible();
    const el = btn.element();
    expect(el.scrollHeight, name).toBeLessThanOrEqual(el.clientHeight);
    expect(el.scrollWidth, name).toBeLessThanOrEqual(el.clientWidth);
  }
});

test("思考窗口已经往上推过时调大界面字号，最新一行仍在窗口里", async () => {
  const mode = useUiPrefs.getState().thinkMode;
  useUiPrefs.getState().setThinkMode("progressive");
  try {
    const text = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 行思考`).join("\n");
    // 正在流式输出的思考（读历史出来的都不是 live）
    await show(
      <Steps item={{ k: "steps", id: 1, steps: [{ k: "think", text, live: true }], closed: false } as never} />,
    );
    const win = () => document.querySelector(".think-window")!;
    // 最后一个字画在哪儿，和窗口边框比
    const lastInside = () => {
      const node = win().querySelector("pre")!.firstChild as Text;
      const r = document.createRange();
      r.setStart(node, node.length - 1);
      r.setEnd(node, node.length);
      const a = r.getBoundingClientRect(),
        b = win().getBoundingClientRect();
      return a.top >= b.top && a.bottom <= b.bottom;
    };
    await expect.poll(lastInside).toBe(true);
    scaleTo(1.2);
    await expect.poll(lastInside).toBe(true);
  } finally {
    useUiPrefs.getState().setThinkMode(mode);
  }
});

test("调大「界面字号」后，设置页、搜索框、右侧面板里的字跟着变大；回答正文和代码块字号保持独立", async () => {
  const folder = "/work/demo";
  fake.on.list_dir = ({ rel }) =>
    rel
      ? []
      : [
          ["README.md", false],
          ["src", true],
        ];
  await list(conv("s1", "看看布局", { folder, on_computer: true }));

  await show(<App />, false);
  useC2.getState().open("s1");
  await history("s1", [
    { kind: "user", text: "看看这段代码" },
    { kind: "text", text: "正文回答内容。\n\n```ts\nconst x = 1;\n```" },
  ] as never);
  useC2.getState().setPanel(true);
  useC2.getState().setPanelTab("files");

  await expect.element(page.getByText("正文回答内容。")).toBeVisible();
  await expect.element(page.getByText("README.md")).toBeVisible();

  const proseEl = () => document.querySelector(".chat .prose")!;
  const codeEl = () => document.querySelector(".chat .prose pre")!;
  const panelRowEl = () => document.querySelector(".rpanel .p-trow")!;
  const panelTabEl = () => document.querySelector(".rpanel .ptabs .term-chip-main")!;

  const beforeProse = fontSize(proseEl());
  const beforeCode = fontSize(codeEl());
  const beforePanelRow = fontSize(panelRowEl());
  const beforePanelTab = fontSize(panelTabEl());

  // 打开搜索框测默认字号
  useC2.getState().openSearch("all");
  const searchInput = page.getByPlaceholder("搜索", { exact: true });
  await expect.element(searchInput).toBeVisible();
  const beforeSearchInput = fontSize(searchInput.element());
  const beforeSearchTitle = fontSize(document.querySelector(".spal-row-title")!);
  useC2.getState().closeSearch();

  // 打开设置页 -> 外观与动效 -> 文字，测默认字号并把界面字号调到 120%
  useC2.getState().openSettings("appearance");
  await userEvent.click(page.getByRole("radiogroup", { name: "外观分类" }).getByRole("radio", { name: "文字" }));
  const scaleInput = page.getByRole("textbox", { name: "界面字号" });
  await expect.element(scaleInput).toBeVisible();

  const setTitleEl = () => document.querySelector(".set-t")!;
  const setDescEl = () => document.querySelector(".set-d")!;
  const beforeSetTitle = fontSize(setTitleEl());
  const beforeSetDesc = fontSize(setDescEl());

  await userEvent.fill(scaleInput, "120");
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => fontSize(setTitleEl())).toBeGreaterThan(beforeSetTitle);
  await expect.poll(() => fontSize(setDescEl())).toBeGreaterThan(beforeSetDesc);
  await expect.poll(() => fontSize(panelRowEl())).toBeGreaterThan(beforePanelRow);
  await expect.poll(() => fontSize(panelTabEl())).toBeGreaterThan(beforePanelTab);

  // 回答正文与代码块字号不随界面字号变化
  expect(fontSize(proseEl())).toBe(beforeProse);
  expect(fontSize(codeEl())).toBe(beforeCode);

  // 关设置、开搜索框，确认搜索框和结果标题也跟着变大
  useC2.getState().closeSettings();
  useC2.getState().openSearch("all");
  await expect.element(searchInput).toBeVisible();
  await expect.poll(() => fontSize(searchInput.element())).toBeGreaterThan(beforeSearchInput);
  await expect.poll(() => fontSize(document.querySelector(".spal-row-title")!)).toBeGreaterThan(beforeSearchTitle);
});

test("页面缩放 115%、输入框空着：占位文字不被横向滚动条挤掉；文件编辑器的长行照样能横着滚", async () => {
  applyTheme({ ...loadTheme(), zoom: 1.15 }, false, false);
  useC2.setState({ instructions: "" });
  await show(
    <>
      <Composer />
      <InstructionsTab />
      <div style={{ height: "200px", display: "flex" }}>
        <FileEditor
          root="/w"
          rel="long.txt"
          base={"x".repeat(2000)}
          onBack={() => {}}
          onSaved={() => {}}
          onDone={() => {}}
        />
      </div>
    </>,
  );
  const main = page.getByRole("combobox").first();
  const inst = page.getByPlaceholder("写下你的长期规则", { exact: false });
  for (const [name, box] of [
    ["主输入框", main],
    ["长期指令", inst],
  ] as const) {
    await expect.element(box).toBeVisible();
    const el = box.element() as HTMLTextAreaElement;
    expect(el.value, name).toBe("");
    expect(el.scrollHeight, name).toBeLessThanOrEqual(el.clientHeight);
    // 没有横向滚动条占掉底部
    const cs = getComputedStyle(el);
    // （clientHeight 取整，差不到一个像素是舍入）
    expect(
      el.offsetHeight - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth) - el.clientHeight,
      name,
    ).toBeLessThan(1);
  }
  const editor = page.getByRole("textbox", { name: "编辑 long.txt" }).element();
  expect(editor.scrollWidth).toBeGreaterThan(editor.clientWidth);
  editor.scrollLeft = 500;
  expect(editor.scrollLeft).toBeGreaterThan(0);
});
