import { fake, list, push, show } from "./mount";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { Header } from "../../src/components/Header";
import { useC2 } from "../../src/store";

test("本机长归档只读分页，往前翻两页保持顺序，导出仍包含尚未翻到的内容", async () => {
  const id = "long-local-history";
  const marks = new Map([
    [1, "Archived earliest"],
    [2, "Archived second older page"],
    [402, "Archived first older page"],
    [802, "Archived latest page start"],
    [1201, "Archived latest message"],
  ]);
  const events = Array.from({ length: 1201 }, (_, i): [number, string, string] => {
    const label = marks.get(i + 1);
    return label ? [i + 1, "user", label] : [i + 1, "stats", "{}"];
  });
  const cursors: (number | null)[] = [];
  let fullReads = 0,
    written = "";
  Object.assign(fake.on, {
    conv_list: () => [{ id, head: { title: "本机长归档", updated_at: 1 }, size: 1000 }],
    conv_events: () => {
      fullReads++;
      return events;
    },
    conv_events_page: ({ before }: { before: number | null }) => {
      cursors.push(before);
      const end = before == null ? events.length : before - 1;
      const start = Math.max(0, end - 400);
      return { firstId: start + 1, events: events.slice(start, end), more: start > 0 };
    },
    save_text: ({ text }: { text: string }) => {
      written = text;
      return "Archive.md";
    },
  });
  const more = page.getByRole("button", { name: "加载更早的内容" });
  const shown = () => [...document.querySelectorAll(".chat .m.user .bubble")].map((el) => el.textContent);
  const labels = [...marks.values()];
  try {
    await push("c2ly-usage", { me: "m-local-test", cloud: true });
    await list();
    await expect.poll(() => useC2.getState().sessions.some((c) => c.id === id && c.local)).toBe(true);
    useC2.getState().open(id);
    await show(
      <>
        <Header sideHidden={false} onToggleSide={() => {}} />
        <Chat />
      </>,
    );
    await expect.poll(shown).toEqual(labels.slice(3));
    expect(fullReads).toBe(0);
    await more.click();
    await expect.poll(shown).toEqual(labels.slice(2));
    await more.click();
    await expect.poll(shown).toEqual(labels.slice(1));
    expect(cursors).toEqual([null, 802, 402]);
    expect(fullReads).toBe(0);

    await page.getByRole("button", { name: "对话操作" }).click();
    await page.getByRole("menuitem", { name: /导出 Markdown/ }).click();
    await expect.poll(() => written.match(/Archived [^\n]+/g)).toEqual(labels);
    expect(fullReads).toBe(1);
    expect(shown()).toEqual(labels.slice(1));
  } finally {
    for (const key of ["conv_list", "conv_events", "conv_events_page", "save_text"]) delete fake.on[key];
  }
});

test("本机归档往前翻时断线：读盘照常翻完，不报加载失败", async () => {
  const id = "local-offline-older";
  const events: [number, string, string][] = [
    [1, "user", "Older local page"],
    [2, "user", "Newest local page"],
  ];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  Object.assign(fake.on, {
    conv_list: () => [{ id, head: { title: "本机归档断线", updated_at: 1 }, size: 10 }],
    conv_events_page: async ({ before }: { before: number | null }) => {
      if (before == null) return { firstId: 2, events: events.slice(1), more: true };
      await held;
      return { firstId: 1, events: events.slice(0, 1), more: false };
    },
  });
  const shown = () => [...document.querySelectorAll(".chat .m.user .bubble")].map((el) => el.textContent);
  try {
    await push("c2ly-usage", { me: "m-local-test", cloud: true });
    await list();
    await useC2.getState().reloadLocal();
    await expect.poll(() => useC2.getState().sessions.some((c) => c.id === id && c.local)).toBe(true);
    useC2.getState().open(id);
    await show(<Chat />);
    await expect.poll(shown).toEqual(["Newest local page"]);
    await page.getByRole("button", { name: "加载更早的内容" }).click();
    await push("c2ly-status", "offline");
    release();
    await expect.poll(shown).toEqual(["Older local page", "Newest local page"]);
    await expect.element(page.getByText(/对话没有加载出来/)).not.toBeInTheDocument();
  } finally {
    await push("c2ly-status", "online");
    for (const key of ["conv_list", "conv_events_page"]) delete fake.on[key];
  }
});
