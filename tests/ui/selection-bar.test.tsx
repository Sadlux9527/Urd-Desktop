import { chat, conv, history, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useC2 } from "../../src/store";
import { Chat } from "../../src/components/Chat";
import { seal, text, user, stats } from "../unit/events";

const chooseRange = (a: Node, b: Node, start = 0, end = 1) => {
  const range = new Range();
  range.setStart(a, start);
  range.setEnd(b, end);
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
};

async function setup(id: string) {
  await list(conv(id));
  useC2.getState().open(id);
  await show(<Chat />);
  await history(id, seal([user("Question"), text("Left word and right word"), stats()]));
  const para = () => document.querySelector<HTMLElement>(".m.ai p")!;
  await expect.poll(() => para().firstChild).toBeTruthy();
  return para;
}

test("copy timeout for old selection does not hide a new selection", async () => {
  const spy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  try {
    const para = await setup("copy");
    chooseRange(para().firstChild!, para().firstChild!, 0, 4);
    const bar = page.getByRole("toolbar", { name: "选中的文字" });
    await userEvent.click(bar.getByRole("button", { name: "复制" }));
    await expect.element(bar.getByRole("button", { name: "已复制" })).toBeVisible();
    chooseRange(para().firstChild!, para().firstChild!, 14, 19);
    await expect.element(bar).toBeVisible();
    await new Promise((r) => setTimeout(r, 1100));
    await expect.element(bar).toBeVisible();
    expect(getSelection()!.toString()).toBe("right");
  } finally {
    spy.mockRestore();
  }
});

test("secondary pointerdown does not suppress selection changes", async () => {
  const para = await setup("right-click");
  para().dispatchEvent(new PointerEvent("pointerdown", { button: 2, pointerId: 1, bubbles: true }));
  chooseRange(para().firstChild!, para().firstChild!, 0, 3);
  const bar = page.getByRole("toolbar", { name: "选中的文字" });
  await expect.element(bar).toBeVisible();
});
