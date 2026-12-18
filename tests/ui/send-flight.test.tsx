import { expect, test } from "vitest";
import { armFlight, fly } from "../../src/send-flight";

test("飞行中目标卸载后，替身消失，重新挂上的气泡能看见", async () => {
  const box = document.createElement("div"),
    bubble = document.createElement("div");
  box.append(document.createElement("textarea"));
  bubble.textContent = "发一条消息";
  document.body.append(box, bubble);
  try {
    armFlight(box, bubble.textContent);
    expect(fly(bubble, bubble.textContent)).toBe(true);
    expect(document.querySelector(".send-ghost")?.textContent).toBe(bubble.textContent);
    bubble.remove();
    await expect.poll(() => document.querySelector(".send-ghost")).toBeNull();
    document.body.append(bubble);
    expect(bubble.classList.contains("flying")).toBe(false);
  } finally {
    box.remove();
    bubble.remove();
  }
});
