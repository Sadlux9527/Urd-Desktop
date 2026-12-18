import { show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { askText } from "../../src/components/ui";
import { applyTheme, loadTheme } from "../../src/theme";

afterEach(() => applyTheme(loadTheme(), false, false));

const rgba = (s: string) => {
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (!m) throw new Error(`读不懂的颜色：${s}`);
  const [r, g, b, a = 1] = m[1]
    .split(/[ ,/]+/)
    .filter(Boolean)
    .map(Number);
  return { r, g, b, a };
};
const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
  const f = (c: number) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
/** 半透明的线叠在底色上，看起来的颜色和底色比 */
const contrastOn = (line: string, bg: string) => {
  const l = rgba(line),
    b = rgba(bg);
  const mix = { r: l.r * l.a + b.r * (1 - l.a), g: l.g * l.a + b.g * (1 - l.a), b: l.b * l.a + b.b * (1 - l.a) };
  const [hi, lo] = [lum(mix), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

for (const palette of ["urd", "claude", "parchment"]) {
  test(`浅色 ${palette}：用键盘回到重命名框时，框外有一圈看得清的焦点环`, async () => {
    applyTheme({ ...loadTheme(), palette, appearance: "light" }, false, false);
    await show(<div />);
    const done = askText({ title: "重命名对话", value: "旧名字" });
    const input = page.getByRole("dialog", { name: "重命名对话" }).getByRole("textbox");
    await expect.element(input).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(input).toHaveFocus();

    const el = input.element() as HTMLInputElement;
    const style = getComputedStyle(el);
    expect(style.outlineStyle).not.toBe("none");
    expect(parseFloat(style.outlineWidth)).toBeGreaterThan(0);
    const bg = getComputedStyle(el.closest(".dlg")!).backgroundColor;
    expect(contrastOn(style.outlineColor, bg)).toBeGreaterThanOrEqual(3);

    await userEvent.keyboard("{Escape}");
    expect(await done).toBeNull();
  });
}
