// 对话在这台电脑和云端之间搬：进度。本机的包由假的 conv_* 命令给，服务器按协议一块一块收发。
import { chat, conv, fake, got, list, push, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { LocalNote } from "../../src/components/Cloud";
import { useC2 } from "../../src/store";

type Obj = Record<string, any>;
const MB = 1024 * 1024;
/** 正在搬的那行提示，整行的字 */
const note = () =>
  [...document.querySelectorAll(".note")].map((x) => x.textContent!).find((t) => t.startsWith("正在把对话"));
const answer = (kind: string, v: Obj) => chat({ t: "event", session: v.session, kind, text: JSON.stringify(v) });
const b64 = (n: number) => btoa("x".repeat(n));

let handlers: typeof fake.on;
beforeEach(() => {
  handlers = { ...fake.on };
});
afterEach(() => {
  fake.on = handlers;
});

test("送回云端：显示传了多少，服务器收到一块走一步", async () => {
  const size = 12.5 * MB;
  let held = [{ id: "old", head: { title: "旧对话", updated_at: 1 }, size }];
  Object.assign(fake.on, {
    conv_list: () => held,
    conv_events: () => [[1, "user", "你好"]],
    conv_digest: () => ({ digest: "d", size }),
    conv_read: (a: Obj) => b64(Math.min(a.len, size - a.offset)),
    conv_remove: () => {
      held = [];
      return null;
    },
  });
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("a"));
  await vi.waitFor(() => expect(useC2.getState().sessions.some((c) => c.id === "old" && c.local)).toBe(true));
  await show(<LocalNote id="old" />);
  await page.getByRole("button", { name: "现在送回" }).click();
  await expect.poll(note).toBe("正在把对话送回云端… 0 / 13 MB");

  const puts = () => got("conv_put");
  for (let i = 1; i <= 3; i++) {
    await vi.waitFor(() => expect(puts().length).toBe(i));
    await answer("conv_part", { session: "old", next: puts()[i - 1].offset + 512 * 1024 });
  }
  await expect.poll(note).toBe("正在把对话送回云端… 1 / 13 MB");
  // 服务器说从更后面接着收（上次断在半路）
  await vi.waitFor(() => expect(puts().length).toBe(4));
  await answer("conv_part", { session: "old", next: 12 * MB });
  await expect.poll(note).toBe("正在把对话送回云端… 12 / 13 MB");
  await vi.waitFor(() => expect(puts().at(-1)).toMatchObject({ offset: 12 * MB, last: true }));
  await answer("conv_back", { session: "old" });
  await expect.poll(note).toBeUndefined();
});

test("移到这台电脑：同样显示；不到 1 MB 的一两下就完，不显示数字", async () => {
  Object.assign(fake.on, {
    conv_list: () => [],
    conv_begin: () => null,
    conv_write: () => null,
    conv_end: () => ({ digest: "d", size: 4 * MB }),
  });
  await push("c2ly-usage", { me: "m1", cloud: true });
  await list(conv("big"), conv("small"));
  await show(
    <div>
      <LocalNote id="big" />
      <LocalNote id="small" />
    </div>,
  );
  for (const [id, size, want] of [
    ["big", 4 * MB, "正在把对话移到这台电脑… 0.5 / 4.0 MB"],
    ["small", 900 * 1024, "正在把对话移到这台电脑…"],
  ] as const) {
    const moving = useC2.getState().moveConvHere(id, true);
    await vi.waitFor(() => expect(got("conv_move").at(-1)?.session).toBe(id));
    await answer("conv_ready", { session: id, digest: "d", size });
    await vi.waitFor(() => expect(got("conv_get").at(-1)).toMatchObject({ session: id, offset: 0 }));
    const bytes = new Uint8Array(512 * 1024).fill(120);
    const sum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("");
    await answer("conv_data", { session: id, offset: 0, data: b64(bytes.length), sum, last: false });
    await vi.waitFor(() => expect(got("conv_get").at(-1)).toMatchObject({ session: id, offset: bytes.length }));
    await expect.poll(note).toBe(want);
    await answer("conv_error", { session: id, error: "this conversation is in use again; it stays on the server" });
    expect(await moving).toBe(false);
  }
});
