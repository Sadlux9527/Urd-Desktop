import { chat, conv, fake, list, push, show } from "./mount";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CloudFilesTab } from "../../src/components/CloudPanel";
import { SettingsModal } from "../../src/components/Settings";
import { useC2 } from "../../src/store";

beforeEach(async () => {
  await list(conv("l8"));
});

test("L8: 未知用量不显示为长期有效，明确无到期时间才显示", async () => {
  useC2.setState({ usage: null });
  useC2.getState().openSettings("account");
  await show(<SettingsModal />);
  await expect.element(page.getByText("长期有效", { exact: true })).not.toBeInTheDocument();
  await push("c2ly-usage", { expires_at: null, today: {}, week: {}, month: {} });
  await expect.element(page.getByText("长期有效", { exact: true })).toBeVisible();
});

test("L9: 无换行的截断文本仍显示首块，且不渲染不完整 UTF-8 字符", async () => {
  const data = new TextEncoder().encode("完整行末尾\u{1F642}");
  const cut = data.subarray(0, data.length - 1);
  const sum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", cut))]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  await show(<CloudFilesTab head={<span>云端文件</span>} />);
  await expect.poll(() => fake.sent.some((m) => m.t === "file_list")).toBe(true);
  const listRequest = fake.sent.find((m) => m.t === "file_list")!;
  chat({
    t: "event",
    kind: "file_list",
    text: JSON.stringify({ id: listRequest.id, entries: [{ name: "large.log", dir: false, size: data.length }] }),
  });
  await expect.element(page.getByText("large.log", { exact: true })).toBeVisible();
  await userEvent.click(page.getByText("large.log", { exact: true }));
  await expect.poll(() => fake.sent.some((m) => m.t === "file_get")).toBe(true);
  const getRequest = fake.sent.find((m) => m.t === "file_get")!;
  await chat({
    t: "event",
    kind: "file_data",
    text: JSON.stringify({
      id: getRequest.id,
      offset: 0,
      data: btoa(String.fromCharCode(...cut)),
      sum,
      size: data.length,
      last: false,
    }),
  });
  await expect.element(page.getByText("完整行末尾", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/只显示了开头/)).toBeVisible();
  expect(document.querySelector(".p-code")?.textContent).not.toContain("�");
});
