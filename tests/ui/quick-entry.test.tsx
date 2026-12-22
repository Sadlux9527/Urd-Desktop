import { fake, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { QuickEntry } from "../../src/components/QuickEntry";
import { GeneralTab } from "../../src/components/settings/GeneralTab";
import { isMac } from "../../src/paths";

afterEach(() => {
  for (const name of Object.keys(fake.on)) if (name.startsWith("quick_entry_")) delete fake.on[name];
});

test("组字回车不提交，Shift+Enter 换行，Enter 原样填草稿", async () => {
  const submit = (fake.on.quick_entry_submit = vi.fn());
  await show(<QuickEntry />);
  const field = page.getByRole("textbox", { name: "快速输入" });
  await field.fill("第一行");
  field.element().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}第二行");
  await expect.element(field).toHaveValue("第一行\n第二行");
  expect(submit).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => submit.mock.calls).toEqual([[{ text: "第一行\n第二行", images: [] }]]);
  await expect.element(field).toHaveValue("");
});

test("空白不提交，Esc 隐藏", async () => {
  const submit = (fake.on.quick_entry_submit = vi.fn());
  const hide = (fake.on.quick_entry_hide = vi.fn());
  await show(<QuickEntry />);
  await page.getByRole("textbox", { name: "快速输入" }).fill("   ");
  await userEvent.keyboard("{Enter}{Escape}");
  await expect.poll(() => hide.mock.calls.length).toBe(1);
  expect(submit).not.toHaveBeenCalled();
});

const capture = () => page.getByRole("button", { name: "截图", exact: true });
const remove = () => page.getByRole("button", { name: "去掉这张图" });
async function png() {
  const canvas = document.createElement("canvas");
  return (await fetch(canvas.toDataURL())).arrayBuffer();
}

test("连截两张，删除第一张，只有图片也能提交", async () => {
  fake.on.quick_entry_capture = vi.fn().mockResolvedValueOnce("a.png").mockResolvedValueOnce("b.png");
  fake.on.quick_entry_read = vi.fn(png);
  const deleted = (fake.on.quick_entry_delete = vi.fn());
  const submit = (fake.on.quick_entry_submit = vi.fn());
  await show(<QuickEntry />);
  await capture().click();
  await expect.element(page.getByRole("img")).toBeVisible();
  await capture().click();
  // 12-17 发版机上停在 1 张过：带出是没点到（截图只调了 1 次）、还在做缩略图、还是出错了
  try {
    await expect.poll(() => remove().all().length).toBe(2);
  } catch (e) {
    const calls = (name: string) => vi.mocked(fake.on[name]).mock.calls.length;
    const state =
      `截图调用 ${calls("quick_entry_capture")} 次、读图 ${calls("quick_entry_read")} 次、删除 ${JSON.stringify(deleted.mock.calls)}；` +
      `截图按钮${capture().element().hasAttribute("disabled") ? "不可点（还在处理）" : "可点"}；提示：${page.getByRole("alert").query()?.textContent ?? "无"}`;
    throw Object.assign(e as Error, { message: `${(e as Error).message}\n${state}` });
  }
  await remove().first().click();
  await expect.poll(() => deleted.mock.calls).toEqual([[{ path: "a.png" }]]);
  await expect.element(page.getByRole("textbox")).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => submit.mock.calls).toEqual([[{ text: "", images: ["b.png"] }]]);
  await expect.element(remove()).not.toBeInTheDocument();
});

test("从表格复制粘进来是文字，预览图不附上；之后粘截图照旧附上", async () => {
  const widths: number[] = [];
  // 原生收到的是 PNG 字节本身
  fake.on.quick_entry_save = vi.fn(async (bytes) => {
    const bmp = await createImageBitmap(new Blob([bytes as unknown as BlobPart]));
    widths.push(bmp.width);
    bmp.close();
    return `shot-${widths.length}.png`;
  });
  await show(<QuickEntry />);
  const field = page.getByRole("textbox", { name: "快速输入" }).element();
  // 预览图和截图尺寸不同，看原生收到的是哪一张（等待中的第二次粘贴会被忽略，只数张数分不出来）
  const image = async (width: number) => {
    const c = Object.assign(document.createElement("canvas"), { width, height: 20 });
    return new File([await (await fetch(c.toDataURL())).blob()], "image.png", { type: "image/png" });
  };
  const pasteInto = async (width: number, text?: { plain: string; html: string }) => {
    const d = new DataTransfer();
    if (text) {
      d.setData("text/plain", text.plain);
      d.setData("text/html", text.html);
    }
    d.items.add(await image(width));
    const e = new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true });
    field.dispatchEvent(e);
    return e;
  };
  const table = { plain: "名字\t数量\n苹果\t3", html: "<table><tr><td>名字</td><td>数量</td></tr></table>" };
  expect((await pasteInto(40, table)).defaultPrevented).toBe(false);
  expect((await pasteInto(60)).defaultPrevented).toBe(true);
  await expect.poll(() => remove().all().length).toBe(1);
  expect(widths).toEqual([60]);
  expect(page.getByRole("alert").query()).toBeNull();
});

test("取消截图静默恢复，权限失败能打开设置", async () => {
  const shot = (fake.on.quick_entry_capture = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce("screen-permission"));
  const settings = (fake.on.quick_entry_settings = vi.fn());
  await show(<QuickEntry />);
  await capture().click();
  await expect.poll(() => shot.mock.calls.length).toBe(1);
  await expect.element(page.getByRole("textbox")).toHaveFocus();
  expect(page.getByRole("alert").query()).toBeNull();
  expect(remove().query()).toBeNull();
  await capture().click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("请到「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」允许 Urd。前往系统设置");
  await page.getByRole("button", { name: "前往系统设置" }).click();
  await expect.poll(() => settings.mock.calls.length).toBe(1);
});

test.each([
  ["capture-timeout", "等待截图超时，可以重试或直接 Ctrl+V 粘贴图片"],
  ["screenclip-unavailable", "打不开系统截图工具，截完图后直接 Ctrl+V 粘贴"],
  ["capture already in progress", "capture already in progress"],
])("截图错误 %s 显示原因而非权限引导", async (error, message) => {
  fake.on.quick_entry_capture = vi.fn().mockRejectedValue(error);
  await show(<QuickEntry />);
  await capture().click();
  await expect.element(page.getByRole("alert")).toHaveTextContent(message);
  await expect.element(page.getByRole("textbox")).toHaveFocus();
});

test("粘贴图片生成临时文件和缩略图", async () => {
  const bytes = await png();
  const save = (fake.on.quick_entry_save = vi.fn(() => "paste.png"));
  await show(<QuickEntry />);
  const data = new DataTransfer();
  data.items.add(new File([bytes], "clip.png", { type: "image/png" }));
  page
    .getByRole("textbox")
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("img")).toBeVisible();
  expect(save).toHaveBeenCalledWith(new Uint8Array(bytes));
});

// Chromium 的 canvas.toBlob 要等主线程空闲才编码，等不到就干等约 1 秒，每张图都等一次
test("主线程一直忙着（对话正在输出）时连贴三张图，缩略图也马上出来", async () => {
  let saved = 0;
  fake.on.quick_entry_save = () => `paste-${++saved}.png`;
  const bytes = await png();
  await show(<QuickEntry />);
  let frame = requestAnimationFrame(function work() {
    const start = performance.now();
    while (performance.now() - start < 20);
    frame = requestAnimationFrame(work);
  });
  try {
    const data = new DataTransfer();
    for (const name of ["1.png", "2.png", "3.png"]) data.items.add(new File([bytes], name, { type: "image/png" }));
    page
      .getByRole("textbox")
      .element()
      .dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    await expect.poll(() => remove().all().length).toBe(3);
  } finally {
    cancelAnimationFrame(frame);
  }
});

const toggle = () => page.getByRole("switch", { name: "全局快捷输入条" });
const recorder = () => page.getByRole("textbox", { name: "录制快捷键" });

test("仅按修饰键等待主键，Shift 加字母不能注册", async () => {
  const set = (fake.on.quick_entry_set_shortcut = vi.fn());
  await show(<GeneralTab />);
  await recorder().click();
  await userEvent.keyboard("{Control>}{/Control}{Shift>}");
  expect(page.getByRole("alert").query()).toBeNull();
  await userEvent.keyboard("k{/Shift}");
  await expect.element(page.getByRole("alert")).toHaveTextContent("快捷键需要 Ctrl、Alt 或 Cmd/Win");
  expect(set).not.toHaveBeenCalled();
});

test("启动冲突显示已存键和原因，开关关闭，重试用原键", async () => {
  const error = "快捷键无法注册，可能已被占用";
  fake.on.quick_entry_get_shortcut = () => ({ shortcut: "Ctrl+Shift+K", active: false, error });
  const set = (fake.on.quick_entry_set_shortcut = vi.fn());
  await show(<GeneralTab />);
  await expect.element(recorder()).toHaveValue(isMac() ? "⌃⇧K" : "Ctrl+Shift+K");
  await expect.element(page.getByRole("alert")).toHaveTextContent(error);
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  await toggle().click();
  await expect.poll(() => set.mock.calls).toEqual([[{ shortcut: "Ctrl+Shift+K" }]]);
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
});

test("新键保存成功，旧键注销失败只记原生日志，界面显示新键", async () => {
  fake.on.quick_entry_get_shortcut = () => ({ shortcut: "Alt+J", active: true, error: null });
  const set = (fake.on.quick_entry_set_shortcut = vi.fn());
  await show(<GeneralTab />);
  await expect.element(recorder()).toHaveValue(isMac() ? "⌥J" : "Alt+J");
  await recorder().click();
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect.element(recorder()).toHaveValue(isMac() ? "⌃K" : "Ctrl+K");
  expect(set.mock.calls).toEqual([[{ shortcut: "Ctrl+K" }]]);
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
});

test("默认关闭，开启注册推荐键，无修饰键提示，关闭注销", async () => {
  const set = (fake.on.quick_entry_set_shortcut = vi.fn());
  await show(<GeneralTab />);
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  await toggle().click();
  await expect.poll(() => set.mock.calls).toEqual([[{ shortcut: "Alt+Shift+Space" }]]);
  await page.getByRole("textbox", { name: "录制快捷键" }).click();
  await userEvent.keyboard("k");
  await expect.element(page.getByRole("alert")).toHaveTextContent("快捷键需要 Ctrl、Alt 或 Cmd/Win");
  await toggle().click();
  expect(set.mock.calls.at(-1)).toEqual([{ shortcut: null }]);
});

test("注册冲突提示被占用，保持关闭，允许直接录制其他键", async () => {
  fake.on.quick_entry_set_shortcut = ({ shortcut }) => {
    if (shortcut === "Alt+Shift+Space") throw "快捷键被占用，请换一个";
  };
  await show(<GeneralTab />);
  await toggle().click();
  await expect.element(page.getByText("快捷键被占用，请换一个")).toBeVisible();
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  await page.getByRole("textbox", { name: "录制快捷键" }).click();
  await userEvent.keyboard("{Control>}k{/Control}");
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
});
