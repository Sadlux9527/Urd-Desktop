import { chat, conv, fake, got, hide, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SearchPalette } from "../../src/components/SearchPalette";
import { SettingsModal } from "../../src/components/Settings";
import { loadAttentionPrefs, saveAttentionPrefs } from "../../src/attention";
import { hasDesktop } from "../../src/paths";
import { SETTINGS_INDEX } from "../../src/settings-index";
import { useC2 } from "../../src/store";

const tab = () => page.getByRole("radiogroup", { name: "搜索分类" }).getByRole("radio", { checked: true });

beforeEach(async () => {
  const now = Math.floor(Date.now() / 1000);
  await list(
    conv("a", "整理发票", { folder: "/work/账本", updated_at: now - 120 }),
    conv("b", "周报草稿", { folder: "/work/周报", updated_at: now - 7200 }),
  );
  useC2.getState().openSearch("all");
  await show(<SearchPalette />);
});

afterEach(async () => {
  useC2.getState().closeSettings();
  useC2.getState().search("");
  await push("c2ly-status", "online");
});

test("一条结果一行：标题、项目名、时间；只有全文命中才多一行摘录", async () => {
  await expect.element(page.getByPlaceholder("搜索", { exact: true })).toBeVisible();
  const row = page.getByRole("option", { name: /整理发票/ });
  await expect.element(row).toHaveTextContent("整理发票账本2 分钟前");
  expect(document.querySelectorAll(".spal-row-sub")).toHaveLength(0);

  await userEvent.fill(page.getByPlaceholder("搜索", { exact: true }), "报销");
  await expect.poll(() => useC2.getState().filter).toBe("报销");
  await chat({ t: "chat_search_hits", q: "报销", hits: [{ session: "b", snippet: "…下周把报销单交了…" }] });
  const hit = page.getByRole("option", { name: /周报草稿/ });
  await expect.element(hit).toHaveTextContent("周报草稿周报…下周把报销单交了…2 小时前");
  // 摘录在标题下面另起一行
  const box = (sel: string) => hit.element().querySelector(sel)!.getBoundingClientRect();
  expect(box(".spal-row-sub").top).toBeGreaterThanOrEqual(box(".spal-row-title").bottom);
  await expect.element(page.getByRole("option", { name: /整理发票/ })).not.toBeInTheDocument();
});

test("摘录里标出命中的词，不分大小写，出现几次标几次", async () => {
  await userEvent.fill(page.getByPlaceholder("搜索", { exact: true }), "readme");
  await expect.poll(() => useC2.getState().filter).toBe("readme");
  await chat({
    t: "chat_search_hits",
    q: "readme",
    hits: [{ session: "b", snippet: "…先改 README，再把 Readme 里的端口…" }],
  });
  const sub = page
    .getByRole("option", { name: /周报草稿/ })
    .element()
    .querySelector(".spal-row-sub");
  await expect
    .poll(() => [...(sub?.querySelectorAll("mark") ?? [])].map((m) => m.textContent))
    .toEqual(["README", "Readme"]);
  expect(sub!.textContent).toBe("…先改 README，再把 Readme 里的端口…");
});

test("Tab 换到下一个分类，Shift+Tab 换回来，焦点留在输入框；底下写着怎么换", async () => {
  const input = page.getByPlaceholder("搜索", { exact: true });
  await expect.element(input).toHaveFocus();
  await expect.element(tab()).toHaveTextContent("全部");
  await userEvent.keyboard("{Tab}");
  await expect.element(tab()).toHaveTextContent("对话");
  await userEvent.keyboard("{Tab}");
  await expect.element(tab()).toHaveTextContent("文件夹");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(tab()).toHaveTextContent("对话");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Shift>}{Tab}{/Shift}");
  await expect.element(tab()).toHaveTextContent("快捷操作");
  await expect.element(input).toHaveFocus();
  await expect.element(page.getByText("Tab 换分类")).toBeVisible();
});

test("点过分类以后按 Esc 也能关掉", async () => {
  await userEvent.click(page.getByRole("radio", { name: "文件夹" }));
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => useC2.getState().searchOpen).toBe(false);
});

test("换了搜索词，上一个词的命中马上不显示", async () => {
  const input = page.getByPlaceholder("搜索", { exact: true });
  await userEvent.fill(input, "报销");
  await expect.poll(() => useC2.getState().filter).toBe("报销");
  await chat({ t: "chat_search_hits", q: "报销", hits: [{ session: "b", snippet: "…下周把报销单交了…" }] });
  await expect.element(page.getByRole("option", { name: /周报草稿/ })).toBeVisible();
  await userEvent.fill(input, "发票");
  await expect.element(page.getByRole("option", { name: /整理发票/ })).toBeVisible();
  // 新词的结果还没回来
  expect(page.getByRole("option", { name: /周报草稿/ }).elements()).toHaveLength(0);
});

test("搜文件夹不用打全，名字里有的排在前面", async () => {
  useC2.setState((s) => ({ prefs: { ...s.prefs, folders: ["/w/design-export-site", "/w/my-desk"] } }));
  await userEvent.fill(page.getByPlaceholder("搜索", { exact: true }), "des");
  const titles = () =>
    [...document.querySelectorAll(".spal-row-title")].map((x) => x.textContent).filter((t) => /de/.test(t!));
  await expect.poll(titles).toEqual(["design-export-site", "my-desk"]);
  await userEvent.fill(page.getByPlaceholder("搜索", { exact: true }), "mdk");
  await expect.poll(titles).toEqual(["my-desk"]);
});

const input = page.getByPlaceholder("搜索", { exact: true });
const searchingNote = page.getByText("正在搜索对话内容…", { exact: true });
const noMatch = page.getByText("没有匹配结果", { exact: true });
const asked = (q: string) => got("chat_search").filter((m) => m.q === q).length;

test("全文搜索发出去、还没回来时显示正在搜索，回了空结果才说没有匹配结果", async () => {
  await userEvent.fill(input, "找不到的内容");
  await expect.element(searchingNote).toBeVisible();
  await expect.element(noMatch).not.toBeInTheDocument();
  await expect.poll(() => asked("找不到的内容")).toBe(1);
  await expect.element(searchingNote).toBeVisible();
  await chat({ t: "chat_search_hits", q: "找不到的内容", hits: [] });
  await expect.element(noMatch).toBeVisible();
  await expect.element(searchingNote).not.toBeInTheDocument();
});

test("搜索发出去以后断线就不再等；没连上时搜，不显示正在搜索", async () => {
  await userEvent.fill(input, "发出去才断线");
  await expect.poll(() => asked("发出去才断线")).toBe(1);
  await expect.element(searchingNote).toBeVisible();
  await push("c2ly-status", "offline|session ended; reconnecting");
  await expect.element(noMatch).toBeVisible();
  await userEvent.fill(input, "离线时搜");
  await expect.element(noMatch).toBeVisible();
  await expect.element(searchingNote).not.toBeInTheDocument();
});

test("同一个词改走又改回来，上一次的回包先到：这一次照样发出去", async () => {
  await userEvent.fill(input, "来回的词");
  await expect.poll(() => asked("来回的词")).toBe(1);
  await userEvent.fill(input, "别的词");
  await userEvent.fill(input, "来回的词");
  await chat({ t: "chat_search_hits", q: "来回的词", hits: [] });
  await expect.poll(() => asked("来回的词")).toBe(2);
});

test("搜索发出去了服务器一直不回：到时间不再等，说没有匹配结果", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await userEvent.fill(input, "一直不回的词");
    await expect.element(searchingNote).toBeVisible();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked("一直不回的词")).toBe(1);
    await expect.element(noMatch).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

test("Windows 上 ⌘K 也搜得到鼠标键盘开关，点了滚到那一项", async ({ onTestFinished }) => {
  const was = Object.getOwnPropertyDescriptor(navigator, "platform");
  Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
  onTestFinished(() => {
    if (was) Object.defineProperty(navigator, "platform", was);
    else delete (navigator as { platform?: string }).platform;
  });
  hide();
  await show(
    <>
      <SearchPalette />
      <SettingsModal />
    </>,
  );
  await userEvent.fill(input, "鼠标");
  const item = page.getByRole("option", { name: /让 Claude 使用鼠标和键盘/ });
  await expect.element(item).toBeVisible();
  await userEvent.click(item);
  const dlg = page.getByRole("dialog", { name: "设置中心" });
  await expect.element(dlg.getByRole("switch", { name: "让 Claude 使用鼠标和键盘" })).toBeInViewport();
});

test("⌘K 搜索设置项（支持别名），选中后打开对应设置页并切到对应子页且滚到可见", async () => {
  hide();
  await show(
    <>
      <SearchPalette />
      <SettingsModal />
    </>,
  );
  await userEvent.fill(input, "吉祥物");
  await expect.element(page.getByText("设置", { exact: true })).toBeVisible();
  const swan = page.getByRole("option", { name: /天鹅位置/ });
  await expect.element(swan).toBeVisible();
  await userEvent.click(swan);

  const dlg = page.getByRole("dialog", { name: "设置中心" });
  await expect.element(dlg).toBeVisible();
  expect(useC2.getState().settingsTab).toBe("general");
  await expect.element(dlg.getByText("天鹅位置", { exact: true })).toBeInViewport();

  // 搜索外观页子分类里的设置项（例如「字号」-> 外观与动效 -> 文字 -> 界面字号）
  useC2.getState().closeSettings();
  useC2.getState().openSearch("all");
  await userEvent.fill(input, "字号");
  const fontScale = page.getByRole("option", { name: /界面字号/ });
  await expect.element(fontScale).toBeVisible();
  await userEvent.click(fontScale);

  expect(useC2.getState().settingsTab).toBe("appearance");
  await expect.element(dlg.getByText("界面字号", { exact: true })).toBeVisible();
});

test("设置搜索：目标行在打开设置后才出现，也能定位", async ({ onTestFinished }) => {
  hide();
  const mascotPos = loadAttentionPrefs().mascotPos;
  onTestFinished(() => {
    saveAttentionPrefs({ mascotPos });
  });
  saveAttentionPrefs({ mascotPos: "hidden" });
  const title = "天鹅头顶像素气泡";
  useC2.getState().openSettings("general", { title });
  await show(<SettingsModal />);
  await expect.element(page.getByRole("radio", { name: "隐藏", checked: true })).toBeVisible();
  expect(document.body.textContent).not.toContain(title);
  await userEvent.click(page.getByRole("radio", { name: "右侧", exact: true }));
  await expect.element(page.getByText(title, { exact: true })).toBeVisible();
  await expect.poll(() => document.querySelector("[data-set-found]")?.textContent ?? "").toContain(title);
});

test("设置搜索清单防过期：清单里每一项打开对应设置页都能找到这个名称", async ({ onTestFinished }) => {
  hide();
  const prevMascot = loadAttentionPrefs().mascotPos;
  const prevMcpStatus = fake.on.mcp_status;
  fake.on.mcp_status = () => [];
  onTestFinished(() => {
    saveAttentionPrefs({ mascotPos: prevMascot });
    if (prevMcpStatus) fake.on.mcp_status = prevMcpStatus;
    else delete fake.on.mcp_status;
  });
  // 打开条件显示的选项与云端标记，确保清单里所有项都真实渲染出来被校验
  saveAttentionPrefs({ mascotPos: "right" });
  await push("c2ly-usage", { me: "m-settings", cloud: true });
  useC2.getState().openSettings("general");
  await show(<SettingsModal />);
  const dlg = page.getByRole("dialog", { name: "设置中心" });
  const main = dlg.element().querySelector(".set-main")!;

  for (const item of SETTINGS_INDEX.filter((it) => !it.desktopOnly || hasDesktop())) {
    useC2
      .getState()
      .openSettings(item.tab, item.page ? undefined : { title: item.title, sub: item.sub, fallback: item.fallback });
    await expect.element(dlg.getByRole("heading", { level: 2, name: item.tabLabel, exact: true })).toBeVisible();
    // 整页的结果只开页；指到某一项的要真的滚到那一项并标出来，光是页面上有这几个字不算
    if (!item.page)
      await expect
        .poll(() => main.querySelector("[data-set-found]")?.textContent ?? "", { message: item.title })
        .toContain(item.title);
  }
});
