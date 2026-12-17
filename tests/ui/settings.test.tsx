// 固定成 Mac：Windows 上 Urd 会往长期指令末尾补一段（决策 0064），这里测的切账号不该跟着平台变
import "../as-mac";
import { chat, fake, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SettingsModal } from "../../src/components/Settings";
import { switchTo } from "../../src/core/conn";
import { useC2 } from "../../src/store";
import { applyTheme, loadTheme, updateTheme } from "../../src/theme";

const tab = (name: string) => userEvent.click(page.getByRole("dialog").getByRole("button", { name }).first());

beforeEach(async () => {
  useC2.getState().openSettings("general");
  await show(<SettingsModal />);
});

test("改一个开关：马上生效，也写进了存设置的文件，重启后还在", async () => {
  const net = page.getByRole("switch", { name: "允许联网" });
  const was = net.element().getAttribute("aria-checked") === "true";
  await userEvent.click(net);
  await expect.element(net).toHaveAttribute("aria-checked", String(!was));
  // fake.prefs 就是核心存设置的那个文件，重启后界面从它读
  await expect.poll(() => fake.prefs.net).toBe(!was);
  await userEvent.click(net);
  await expect.poll(() => fake.prefs.net).toBe(was);
});

test("切到外观页选深色：整个界面跟着变，存了下来", async () => {
  await tab("外观与动效");
  const modes = page.getByRole("radiogroup", { name: "外观模式" });
  const color = () =>
    getComputedStyle(document.documentElement).getPropertyValue("color-scheme") +
    getComputedStyle(document.body).backgroundColor;
  await userEvent.click(modes.getByRole("radio", { name: "浅色" }));
  const light = color();
  await userEvent.click(modes.getByRole("radio", { name: "深色" }));
  await expect.poll(color).not.toBe(light);
  await expect.element(modes.getByRole("radio", { name: "深色" })).toHaveAttribute("aria-checked", "true");
  expect(JSON.parse(localStorage.getItem("c2-refresh-theme")!).appearance).toBe("dark");
  // 键盘也能换
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(modes.getByRole("radio", { name: "浅色" })).toHaveAttribute("aria-checked", "true");
});

test("去掉账号在「…」里，点了还要确认；取消就什么都不动", async () => {
  await tab("账号与用量");
  const remove = page.getByRole("menuitem", { name: "从这台电脑上去掉…" });
  await expect.element(remove).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "「乙」的更多操作" }));
  await userEvent.click(remove);
  const dlg = page.getByRole("dialog", { name: "从这台电脑上去掉「乙」？" });
  await userEvent.click(dlg.getByRole("button", { name: "取消" }));
  await expect.element(dlg).not.toBeInTheDocument();
  expect(fake.prefs.connections.map((c: { name: string }) => c.name)).toEqual(["甲", "乙"]);
  // 账号名在这一页只出现一次
  expect(page.getByText("甲", { exact: true }).elements()).toHaveLength(1);
});

test("切账号后，长期指令不再是上一个账号的", async () => {
  await tab("长期指令");
  await chat({ t: "instructions", text: "甲的长期指令" });
  const text = () =>
    page
      .getByRole("dialog")
      .getByRole("textbox")
      .elements()
      .map((x) => (x as HTMLTextAreaElement).value)
      .join();
  await expect.poll(text).toContain("甲的长期指令");
  await switchTo("c2");
  await vi.waitFor(() => expect(useC2.getState().prefs.active).toBe("c2"));
  await expect.poll(text).not.toContain("甲");
  await push("c2ly-status", "online");
  await chat({ t: "instructions", text: "乙的长期指令" });
  await expect.poll(text).toContain("乙的长期指令");
  await switchTo("c1");
  await push("c2ly-status", "online");
});

test("Esc 关掉设置", async () => {
  expect(useC2.getState().settingsTab).toBe("general");
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => useC2.getState().settingsTab).toBe(null);
});

let restoreStorage: (() => void) | undefined;

/** 要 localStorage.clear() 的用例：结束时把整份存储放回去，别的用例还靠它。
 *  放回去要在 afterEach 重新套主题之前；onTestFinished 在 afterEach 之后才跑，用例留下的对话缓存会让主题被当成老用户 */
function keepStorage() {
  const saved = Object.entries(localStorage);
  restoreStorage = () => {
    localStorage.clear();
    for (const [key, value] of saved) localStorage.setItem(key, value);
  };
}

afterEach(() => {
  restoreStorage?.();
  restoreStorage = undefined;
  useC2.setState({ settingsTab: null });
  localStorage.removeItem("c2-refresh-theme");
  applyTheme(loadTheme(), false, false);
});

test("新装默认配色是 Urd、原默认改名 Claude，正文默认无衬线且衬线仍可选", async () => {
  keepStorage();
  // 新装：这台电脑上还没有任何东西
  localStorage.clear();
  applyTheme(loadTheme(), false, false);

  expect(document.documentElement.dataset.palette).toBe("urd");
  expect(document.documentElement.style.getPropertyValue("--font-prose")).toBe("var(--font-ui)");

  // 用过一阵、留下了对话缓存，再启动也还是新默认，不被当成老用户
  localStorage.setItem("c2-refresh-sessions-v1", "{}");
  applyTheme(loadTheme(), false, false);
  expect(document.documentElement.dataset.palette).toBe("urd");
  expect(document.documentElement.style.getPropertyValue("--font-prose")).toBe("var(--font-ui)");

  await tab("外观与动效");
  const palettes = page.getByRole("radiogroup", { name: "配色方案" });
  await expect.element(palettes.getByRole("radio", { name: "Urd" })).toHaveAttribute("aria-checked", "true");
  await expect.element(palettes.getByRole("radio", { name: "Claude" })).toHaveAttribute("aria-checked", "false");
  await expect.element(palettes.getByRole("radio", { name: "默认" })).not.toBeInTheDocument();

  await userEvent.click(page.getByRole("radiogroup", { name: "外观分类" }).getByRole("radio", { name: "文字" }));
  const proseCard = page.getByRole("button", { name: /正文字体/ });
  await expect.element(proseCard.getByText("无衬线", { exact: true })).toBeVisible();

  await userEvent.click(proseCard);
  await expect.element(page.getByRole("menuitemradio", { name: /^无衬线/ })).toHaveAttribute("aria-checked", "true");
  const serifOpt = page.getByRole("menuitemradio", { name: /^Anthropic 衬线/ });
  await expect.element(serifOpt).toBeVisible();
  await expect.element(page.getByRole("menuitemradio", { name: /^衬线 \+ 中文宋体/ })).toBeVisible();
  await userEvent.click(serifOpt);
  await expect.element(proseCard.getByText("Anthropic 衬线", { exact: true })).toBeVisible();
  expect(document.documentElement.style.getPropertyValue("--font-prose")).toBe("");
});

test("存过主题设置、但那时还没有配色和正文字体这两项的，也照原来的 Claude 配色和衬线", () => {
  localStorage.setItem("c2-refresh-theme", JSON.stringify({ appearance: "dark" }));
  applyTheme(loadTheme(), false, false);
  expect(document.documentElement.dataset.palette).toBe("claude");
  expect(document.documentElement.style.getPropertyValue("--font-prose")).toBe("");
});

test("老版本用过、从没动过主题设置的，更新后照原来的 Claude 配色和衬线，并且存下来", () => {
  keepStorage();
  localStorage.clear();
  // 老版本平时会留下的东西（对话列表缓存），但没有主题记录
  localStorage.setItem("c2-refresh-sessions-v1", "{}");
  applyTheme(loadTheme(), false, false);
  expect(document.documentElement.dataset.palette).toBe("claude");
  expect(document.documentElement.style.getPropertyValue("--font-prose")).toBe("");
  const kept = JSON.parse(localStorage.getItem("c2-refresh-theme") ?? "{}");
  expect([kept.palette, kept.proseFont]).toEqual(["claude", "serif"]);
});

test("已经存过主题设置时，保留原来的 Claude 配色和衬线正文不变", async () => {
  localStorage.setItem("c2-refresh-theme", JSON.stringify({ palette: "claude", proseFont: "serif" }));
  applyTheme(loadTheme(), false, false);

  expect(document.documentElement.dataset.palette).toBe("claude");
  expect(document.documentElement.style.getPropertyValue("--font-prose")).toBe("");

  await tab("外观与动效");
  const palettes = page.getByRole("radiogroup", { name: "配色方案" });
  await expect.element(palettes.getByRole("radio", { name: "Claude" })).toHaveAttribute("aria-checked", "true");
  await expect.element(palettes.getByRole("radio", { name: "Urd" })).toHaveAttribute("aria-checked", "false");

  await userEvent.click(page.getByRole("radiogroup", { name: "外观分类" }).getByRole("radio", { name: "文字" }));
  await expect
    .element(page.getByRole("button", { name: /正文字体/ }).getByText("Anthropic 衬线", { exact: true }))
    .toBeVisible();
});

test("自定义强调色太浅时，按钮上的字换成深色；够深的照旧用白字；没自定义就不动", () => {
  const onAccent = () => document.documentElement.style.getPropertyValue("--on-accent");
  applyTheme(loadTheme(), false, false);
  expect(onAccent()).toBe("");
  updateTheme({ custom: { accent: "#ffffff" } });
  expect(onAccent()).toBe("#141413");
  updateTheme({ custom: { accent: "#4f45b0" } });
  expect(onAccent()).toBe("#ffffff");
  updateTheme({ custom: {} });
  expect(onAccent()).toBe("");
});

test("提示片段可编辑、改名不留旧条目，编辑中可取消", async ({ onTestFinished }) => {
  const prev = useC2.getState().prefs.snippets;
  onTestFinished(() => useC2.getState().saveSnippets(prev));
  useC2.getState().saveSnippets([
    { n: "review", v: "请逐行审查变更" },
    { n: "sum", v: "总结要点" },
  ]);

  await tab("提示片段");
  await expect.element(page.getByText(";review")).toBeVisible();
  const editBtns = page.getByRole("button", { name: "编辑", exact: true });
  await userEvent.click(editBtns.first());

  const nameInput = page.getByPlaceholder("简短名称，同名会覆盖");
  const bodyInput = page.getByPlaceholder("片段正文内容…");
  await expect.element(nameInput).toHaveValue("review");
  await expect.element(bodyInput).toHaveValue("请逐行审查变更");

  // 取消编辑清空表单且不改动数据
  await userEvent.click(page.getByRole("button", { name: "取消", exact: true }));
  await expect.element(nameInput).toHaveValue("");
  await expect.element(bodyInput).toHaveValue("");
  await expect.element(page.getByRole("button", { name: "取消", exact: true })).not.toBeInTheDocument();

  // 重新编辑并改名、改正文，保存后替换原条目不留旧名
  await userEvent.click(editBtns.first());
  await userEvent.fill(nameInput, "code-review");
  await userEvent.fill(bodyInput, "请重点检查边界条件和错误处理");
  await userEvent.click(page.getByRole("button", { name: "保存修改", exact: true }));

  await expect.element(page.getByText(";code-review")).toBeVisible();
  await expect.element(page.getByText(";review")).not.toBeInTheDocument();
  await expect
    .poll(() => useC2.getState().prefs.snippets)
    .toEqual([
      { n: "code-review", v: "请重点检查边界条件和错误处理" },
      { n: "sum", v: "总结要点" },
    ]);
});
