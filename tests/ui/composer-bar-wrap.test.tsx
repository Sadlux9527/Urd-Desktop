// 输入框上下两排按钮：放不下就换到下一行，不把名字截短，也不挤出输入框
import { list, show } from "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { writeCorePrefs } from "../../src/core/transport";
import { useC2 } from "../../src/store";
import { applyTheme, loadTheme } from "../../src/theme";

const NAME = "customer-portal-frontend-v2";
const LONG = "customer-portal-frontend-with-a-very-long-folder-name-that-never-ends";
let folders: string[];

beforeEach(async () => {
  folders = [...useC2.getState().prefs.folders];
  await list();
});
afterEach(async () => {
  applyTheme({ ...loadTheme(), fontScale: 1 }, false, false);
  await writeCorePrefs({ folders });
  useC2.getState().setPick({ folder: folders[0] ?? "" });
});

const bars = () => [...document.querySelectorAll<HTMLElement>(".composer-wrap .chip")];

function expectAllInside() {
  const box = document.querySelector(".composer-wrap")!.getBoundingClientRect();
  const rects = bars().map((b) => ({ name: b.textContent || b.title, r: b.getBoundingClientRect() }));
  expect(rects.length).toBeGreaterThan(3);
  for (const { name, r } of rects) {
    expect(r.left, name).toBeGreaterThanOrEqual(box.left);
    expect(r.right, name).toBeLessThanOrEqual(box.right);
  }
  for (const [i, a] of rects.entries())
    for (const b of rects.slice(i + 1)) {
      const apart = a.r.right <= b.r.left || b.r.right <= a.r.left || a.r.bottom <= b.r.top || b.r.bottom <= a.r.top;
      expect(apart, `「${a.name}」和「${b.name}」叠在一起`).toBe(true);
    }
}

test.each([true, false])("文件夹名写全，不截成省略号（首页：%s）", async (home) => {
  await useC2.getState().addAllowedFolder(`/work/${NAME}`);
  await show(<Composer home={home} />);
  const label = page.getByRole("button", { name: NAME }).getByText(NAME);
  await expect.element(label).toBeVisible();
  const el = label.element();
  expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth);
});

test.each([true, false])(
  "一栏很窄、字号 1.2 倍、文件夹名很长：按钮换行，都在框内、互不重叠（首页：%s）",
  async (home) => {
    applyTheme({ ...loadTheme(), fontScale: 1.2 }, false, false);
    await useC2.getState().addAllowedFolder(`/work/${LONG}`);
    // 分屏最窄的一栏，见 font-scale.test.tsx
    await show(
      <div style={{ width: "216px" }}>
        <Composer home={home} />
      </div>,
    );
    await expect.element(page.getByRole("button", { name: LONG })).toBeVisible();
    expectAllInside();
  },
);
