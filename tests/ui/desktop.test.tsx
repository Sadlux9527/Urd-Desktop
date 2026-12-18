import { fake, push, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { Consents } from "../../src/components/Consent";
import { useC2 } from "../../src/store";
import { desktopText } from "../../src/desktop-text";
import { toolKind, toolLine } from "../../src/step-display";
import { GeneralTab } from "../../src/components/settings/GeneralTab";
import { isMac } from "../../src/paths";
import { officialPrefs } from "../../src/kernel-prefs";
import { Steps } from "../../src/components/Steps";
import { useUiPrefs } from "../../src/ui-prefs";
import { call, open, result, seal, stats, user } from "../unit/events";

const setPlatform = (platform: string) =>
  Object.defineProperty(navigator, "platform", { configurable: true, value: platform });

afterEach(async () => {
  vi.useRealTimers();
  await push("c2ly-status", "online");
  if (useC2.getState().prefs.active !== "c1") await useC2.getState().switchAccount("c1");
  delete fake.on.consent_reply;
  delete fake.on.set_desktop;
  fake.prefs.desktop = false;
  useC2.getState().clearDesktopActing();
  useC2.setState({
    error: "",
    consents: [],
    consentReplies: new Set(),
    prefs: { ...useC2.getState().prefs, desktop: false },
  });
  delete (navigator as { platform?: string }).platform; // 拿掉测试盖上的那层，回到浏览器自己的
});

test("鼠标键盘权限确认可短时允许，普通允许不带 minutes", async () => {
  const replies: Record<string, unknown>[] = [];
  fake.on.consent_reply = (args) => {
    replies.push(args);
    return true;
  };
  await show(
    <div>
      <Consents />
    </div>,
  );
  push("c2ly-consent", { id: 8101, tool: "desktop_click", summary: "click at 10, 20" });
  await expect.element(page.getByRole("heading", { name: "Claude 想要操作鼠标键盘" })).toBeVisible();
  await expect.element(page.getByText("点击 10, 20", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "10 分钟内都允许" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "这条命令以后不问" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "10 分钟内都允许" }).click();
  await expect.poll(() => replies).toEqual([{ id: 8101, allow: true, minutes: 10 }]);

  push("c2ly-consent", { id: 8102, tool: "desktop_key", summary: "press cmd+c" });
  await page.getByRole("button", { name: "允许", exact: true }).click();
  await expect.poll(() => replies.at(-1)).toEqual({ id: 8102, allow: true });

  // 运行命令只能一次一次允许
  push("c2ly-consent", { id: 8103, tool: "exec", summary: "ls" });
  await expect.element(page.getByRole("heading", { name: "Claude 想要运行命令" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "10 分钟内都允许" })).not.toBeInTheDocument();
});

test("确认卡片上要打的字原样显示，换行和引号都在", async () => {
  fake.on.consent_reply = () => true;
  await show(
    <div>
      <Consents />
    </div>,
  );
  push("c2ly-consent", { id: 8104, tool: "desktop_type", summary: 'type "第一行\n他说"好""' });
  await expect.poll(() => document.querySelector(".ask code")?.textContent).toBe('输入“第一行\n他说"好"”');
});

test("操作提示条可关闭桌面工具并把开关命令发给核心", async () => {
  const commands: Record<string, unknown>[] = [];
  fake.on.set_desktop = (args) => {
    commands.push(args);
    return null;
  };
  useC2.setState({ prefs: { ...useC2.getState().prefs, desktop: true } });
  await show(
    <div>
      <Consents />
    </div>,
  );
  push("c2ly-desktop", { tool: "desktop_type", what: 'type "hi"' });
  await expect.element(page.getByText("Claude 正在操控这台电脑：输入“hi”", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "停止并关闭" }).click();
  await expect.poll(() => commands).toEqual([{ on: false }]);
  await expect.element(page.getByRole("button", { name: "停止并关闭" })).not.toBeInTheDocument();
  expect(useC2.getState().prefs.desktop).toBe(false);
  expect(fake.prefs.desktop).toBe(false);
  expect(useC2.getState().error).toBe("已收回鼠标和键盘：设置 → 通用与权限 里的「让 Claude 使用鼠标和键盘」已关闭。");
});

test("开关没关上（核心报错）时，提示条留着", async () => {
  fake.on.set_desktop = () => {
    throw "核心没响应";
  };
  fake.prefs.desktop = true;
  useC2.setState({ prefs: { ...useC2.getState().prefs, desktop: true } });
  await show(
    <div>
      <Consents />
    </div>,
  );
  push("c2ly-desktop", { tool: "desktop_click", what: "click at 1, 2" });
  await page.getByRole("button", { name: "停止并关闭" }).click();
  await expect.poll(() => useC2.getState().error).toMatch(/^更新设置失败/);
  await expect.element(page.getByText("Claude 正在操控这台电脑：点击 1, 2", { exact: true })).toBeVisible();
  expect(useC2.getState().prefs.desktop).toBe(true);
});

test("切账号时提示条收起", async () => {
  await show(
    <div>
      <Consents />
    </div>,
  );
  push("c2ly-desktop", { tool: "desktop_click", what: "click at 1, 2" });
  await expect.element(page.getByRole("button", { name: "停止并关闭" })).toBeVisible();
  await useC2.getState().switchAccount("c2");
  await expect.element(page.getByRole("button", { name: "停止并关闭" })).not.toBeInTheDocument();
});

test("收起的步骤摘要把鼠标键盘算作操作电脑，不算看屏幕", async () => {
  useUiPrefs.getState().setViewMode("chat");
  const t = open(
    seal([
      user("帮我在备忘录里写一行"),
      call("screen_capture", {}),
      result("ok"),
      call("desktop_click", { x: 1, y: 2 }),
      result("ok"),
      call("desktop_type", { text: "hi" }),
      result("ok"),
      stats(),
    ]),
  );
  await show(<Steps item={t.items.find((x) => x.k === "steps") as never} />);
  await expect.element(page.getByRole("button", { name: /看了 1 次屏幕 · 操作电脑 2 步/ })).toBeVisible();
});

test("桌面动作摘要与步骤名可读，未知英文原样保留", () => {
  expect(desktopText("right-click at -5, 20")).toBe("右键点击 -5, 20");
  expect(desktopText("scroll left at 3, 4")).toBe("在 3, 4 向左滚动");
  expect(desktopText('put "a\nb" on the clipboard')).toBe("把“a\nb”放进剪贴板");
  expect(desktopText("bring Notes to the front")).toBe("切换到 Notes");
  expect(desktopText("press cmd+shift+t")).toBe("按键 cmd+shift+t");
  expect(desktopText("read the clipboard")).toBe("读取剪贴板");
  expect(desktopText("unrecognized action")).toBe("unrecognized action");
  expect(toolLine('desktop_scroll({"x":1,"y":2,"direction":"up"})')).toBe("向上滚动");
  expect(toolLine('desktop_click({"x":10,"y":20,"double":true})')).toBe("双击 10,20");
  expect(toolLine('desktop_clipboard({"text":"hi"})')).toBe("写入剪贴板");
  expect(toolLine("desktop_clipboard({})")).toBe("读取剪贴板");
  expect(toolLine("desktop_apps({})")).toBe("查看打开的窗口");
  expect(toolLine('desktop_type({"text":"hi"})')).toBe("输入“hi”");
  expect(toolLine('desktop_key({"keys":"cmd+c"})')).toBe("按键 cmd+c");
  expect(toolLine('desktop_focus({"app":"Notes"})')).toBe("切换到 Notes");
  expect(toolKind("desktop_click")).toBe("desktop");
});

test("按控件编号点击（核心 0.1.60）：确认摘要和步骤名都说清点的是哪个", () => {
  expect(desktopText('click button "Save" in TextEdit')).toBe("点击 TextEdit 里的按钮“Save”");
  expect(desktopText("right-click text field in 备忘录")).toBe("右键点击 备忘录 里的输入框");
  expect(desktopText('double-click slider "音量 "大"" in Music')).toBe('双击 Music 里的 slider“音量 "大"”');
  expect(desktopText("click [7]")).toBe("点击控件 [7]");
  expect(toolLine('desktop_click({"ref":3})')).toBe("点击控件 [3]");
  expect(toolLine('desktop_click({"ref":3,"button":"right"})')).toBe("右键点击控件 [3]");
  expect(toolLine("desktop_read({})")).toBe("读取窗口里的控件");
  expect(toolLine('desktop_read({"app":"Notes","find":"保存"})')).toBe("读取 Notes 的控件（找“保存”）");
});

test("20 秒没有新动作时提示条收起", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await show(
    <div>
      <Consents />
    </div>,
  );
  push("c2ly-desktop", { tool: "desktop_focus", what: "bring Notes to the front" });
  await expect.element(page.getByRole("button", { name: "停止并关闭" })).toBeVisible();
  await vi.advanceTimersByTimeAsync(20_000);
  await expect.element(page.getByRole("button", { name: "停止并关闭" })).not.toBeInTheDocument();
});

test("在设置里关闭开关或连接停下时提示条立即收起", async () => {
  fake.on.set_desktop = () => null;
  useC2.setState({ prefs: { ...useC2.getState().prefs, desktop: true } });
  await show(
    <div>
      <Consents />
    </div>,
  );
  push("c2ly-desktop", { tool: "desktop_clipboard", what: "read the clipboard" });
  await expect.element(page.getByRole("button", { name: "停止并关闭" })).toBeVisible();
  await useC2.getState().setLocalPref("desktop", false);
  await expect.element(page.getByRole("button", { name: "停止并关闭" })).not.toBeInTheDocument();

  push("c2ly-desktop", { tool: "desktop_clipboard", what: "read the clipboard" });
  await expect.element(page.getByRole("button", { name: "停止并关闭" })).toBeVisible();
  push("c2ly-status", "stopped");
  await expect.element(page.getByRole("button", { name: "停止并关闭" })).not.toBeInTheDocument();
});

test("macOS 设置页有开关，说明写 macOS 的授权；变更写入偏好并发送核心命令", async () => {
  const commands: Record<string, unknown>[] = [];
  fake.on.set_desktop = (args) => {
    commands.push(args);
    return null;
  };
  setPlatform("MacIntel");
  expect(isMac()).toBe(true);
  await show(
    <div>
      <GeneralTab />
    </div>,
  );
  const toggle = page.getByRole("switch", { name: "让 Claude 使用鼠标和键盘" });
  await expect.element(toggle).toBeVisible();
  await expect.element(page.getByText(/辅助功能/)).toBeVisible();
  await expect.element(page.getByText(/以管理员身份运行/)).not.toBeInTheDocument();
  await toggle.click();
  await expect.poll(() => commands).toEqual([{ on: true }]);
  expect(fake.prefs.desktop).toBe(true);

  await toggle.click();
  await expect.poll(() => commands).toEqual([{ on: true }, { on: false }]);
  expect(fake.prefs.desktop).toBe(false);
});

// 官方 0.1.59 起 Windows 也能用鼠标键盘：原来这条断言 Windows 没有开关，需求变了
test("Windows 设置页也有开关，说明写 Windows 够不着的地方", async () => {
  const commands: Record<string, unknown>[] = [];
  fake.on.set_desktop = (args) => {
    commands.push(args);
    return null;
  };
  setPlatform("Win32");
  await show(
    <div>
      <GeneralTab />
    </div>,
  );
  const toggle = page.getByRole("switch", { name: "让 Claude 使用鼠标和键盘" });
  await expect.element(toggle).toBeVisible();
  await expect.element(page.getByText(/以管理员身份运行/)).toBeVisible();
  await expect.element(page.getByText(/辅助功能/)).not.toBeInTheDocument();
  await toggle.click();
  await expect.poll(() => commands).toEqual([{ on: true }]);
  expect(fake.prefs.desktop).toBe(true);
});

// 默认开：没存过就是开，只有存了 false 才是关（跟官方 0.1.59 的 prefs.desktop !== false）
test("从官方设置载入桌面开关：没存过是开，关过才是关", () => {
  expect(officialPrefs({ desktop: true }).desktop).toBe(true);
  expect(officialPrefs({}).desktop).toBe(true);
  expect(officialPrefs({ desktop: false }).desktop).toBe(false);
});
