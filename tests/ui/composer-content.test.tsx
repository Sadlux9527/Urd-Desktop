import { chat, fake, got, push, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useOutbox } from "../../src/cloud/send";
import { Composer } from "../../src/components/Composer";
import { addSource, writeNotes } from "../../src/project/store";
import { useC2 } from "../../src/store";
import { put, useDisk } from "./disk";

/** 服务器确认、建好对话，发件箱才放下这条；不然它留到后面的用例，重连时被重发。用例中途失败也要放下 */
afterEach(async () => {
  delete fake.on.native;
  for (const [i, u] of useOutbox.getState().list.entries()) {
    await chat({ t: "event", session: "", kind: "accepted", text: u.id });
    await chat({ t: "event", session: `landed-${i}`, kind: "created", text: u.msg.text ?? "" });
  }
  await expect.poll(() => useOutbox.getState().list).toEqual([]);
});

test("the visible project context card can be sent on its own", async () => {
  useDisk({
    "fs.list": () => ({ entries: [] }),
    "fs.remove": () => ({}),
    "fs.write": ({ path, text }) => {
      put(path.startsWith("/") ? path : `/data/${path}`, text);
      return { length: text.length };
    },
  });
  const folder = "/project-cards-only";
  await writeNotes(folder, "仅发送项目约定");
  useC2.setState({ folder });
  await push("c2ly-status", "online");
  await show(<Composer home />);
  await expect.element(page.getByText(/项目资料，会随这条消息发出/)).toBeVisible();
  const send = page.getByRole("button", { name: "发送", exact: true });
  await expect.element(send).toBeEnabled();
  await userEvent.click(send);
  await expect.poll(() => got("chat_send").at(-1)?.text).toContain("仅发送项目约定");
});

test("改写问题后立即发送，不附上上一句检索到的资料", async () => {
  useDisk({
    "fs.list": () => ({ entries: [] }),
    "fs.remove": () => ({}),
    "fs.write": ({ path, text }) => {
      put("/data/" + path, text);
      return { length: text.length };
    },
  });
  const folder = "/project-query";
  put(folder + "/报价.md", "含税单价三十二元");
  await addSource(folder, folder + "/报价.md");
  useC2.setState({ folder });
  await push("c2ly-status", "online");
  await show(<Composer home />);
  const box = page.getByRole("combobox");
  await userEvent.fill(box, "含税单价");
  await expect.element(page.getByText(/项目资料，会随这条消息发出/)).toBeVisible();
  await userEvent.fill(box, "去公园散步");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => got("chat_send").at(-1)?.text).toBe("去公园散步");
});
