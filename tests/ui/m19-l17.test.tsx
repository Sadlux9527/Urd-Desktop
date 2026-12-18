import { chat, conv, got, list, show } from "./mount";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { SplitPane } from "../../src/components/SplitPane";
import { Composer } from "../../src/components/Composer";
import { Chat } from "../../src/components/Chat";
import { useC2 } from "../../src/store";
import { seal, stats, text, user } from "../unit/events";

const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

test("M19 turn navigation keeps rail and expanded list in the same zoomed coordinates", async () => {
  await list(conv("nav-m19"));
  useC2.getState().open("nav-m19");
  const host = await show(<Chat />);
  host.style.width = "1100px";
  host.style.setProperty("--page-zoom", "1.5");
  await chat({
    t: "history",
    session: "nav-m19",
    events: seal(Array.from({ length: 15 }, (_, i) => [user(`Turn ${i}`), text("Reply"), stats()]).flat()),
  });
  const rail = () => document.querySelector<HTMLElement>(".turn-rail")!;
  const card = () => document.querySelector<HTMLElement>(".turn-card-list")!;
  await vi.waitFor(() => expect(rail().offsetParent).toBeTruthy());
  rail().dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  await vi.waitFor(() => expect(card().style.height).toBeTruthy());
  expect(card().getBoundingClientRect().height).toBeCloseTo(rail().getBoundingClientRect().height, 1);
  expect(Math.abs(card().getBoundingClientRect().top - rail().getBoundingClientRect().top)).toBeLessThan(2);
  card().scrollTop = card().scrollHeight;
  await vi.waitFor(() => {
    const last = rail().querySelector(".turn-rail-mark:last-child")!.getBoundingClientRect();
    expect(last.bottom - rail().getBoundingClientRect().bottom).toBeLessThan(2);
  });
  expect(rail().hasAttribute("data-fade-bottom")).toBe(false);
});

test("M19 custom caret stays aligned after page zoom changes", async () => {
  await list(conv("caret-m19"));
  useC2.getState().open("caret-m19");
  const host = await show(<Composer />);
  await userEvent.click(page.getByRole("combobox"));
  const ta = page.getByRole("combobox").element() as HTMLTextAreaElement;
  const bar = () => document.querySelector<HTMLElement>(".caret-bar.on")!;
  const dx = () => bar().getBoundingClientRect().left - ta.getBoundingClientRect().left;
  await vi.waitFor(() => expect(Math.abs(dx())).toBeLessThan(2));
  host.style.setProperty("--page-zoom", "1.5");
  ta.dispatchEvent(new KeyboardEvent("keyup", { key: "Home", bubbles: true }));
  await vi.waitFor(() => expect(Math.abs(dx())).toBeLessThan(2));
});

test("L17 split pagination and later content growth preserve the visible anchor", async () => {
  const all = seal(
    Array.from({ length: 16 }, (_, i) => [
      user(`Q${i + 1}`),
      text(`A${i + 1}\n\n${"Long answer line. ".repeat(8 + (i % 5))}`),
      stats(),
    ]).flat(),
  );
  const cut = 24;
  await list(conv("split-l17"));
  useC2.getState().openSplit("split-l17");
  const root = await show(
    <div style={{ display: "flex", flexDirection: "column", height: 480, width: 420 }}>
      <SplitPane />
    </div>,
  );
  root.style.setProperty("--page-zoom", "1.5");
  await chat({ t: "history", session: "split-l17", events: all.slice(cut), more: true });
  const box = () => document.querySelector<HTMLElement>(".split-chat")!;
  await vi.waitFor(() => expect(box().textContent).toContain("A16"));
  box().style.overflowAnchor = "none";
  box().scrollTop = 0;
  box().dispatchEvent(new Event("scroll"));
  await frames();
  const anchor = [...box().querySelectorAll<HTMLElement>(".m.user")].find(
    (row) => row.getBoundingClientRect().top > box().getBoundingClientRect().top,
  )!;
  const top = anchor.getBoundingClientRect().top - box().getBoundingClientRect().top;
  await userEvent.click(page.getByRole("button", { name: "加载更早的内容" }));
  await vi.waitFor(() => expect(got("chat_history").at(-1)).toMatchObject({ session: "split-l17", before: cut + 1 }));
  await chat({ t: "history", session: "split-l17", before: cut + 1, events: all.slice(0, cut), more: false });
  await vi.waitFor(() => expect(box().textContent).toContain("A1"));
  await frames();
  expect(anchor.isConnected).toBe(true);
  expect(Math.abs(anchor.getBoundingClientRect().top - box().getBoundingClientRect().top - top)).toBeLessThan(2);
  const above = [...box().querySelectorAll<HTMLElement>(".m.ai")].find(
    (row) => row.getBoundingClientRect().top < anchor.getBoundingClientRect().top,
  )!;
  above.style.paddingBottom = "300px";
  await vi.waitFor(() =>
    expect(Math.abs(anchor.getBoundingClientRect().top - box().getBoundingClientRect().top - top)).toBeLessThan(2),
  );
});

test("split stays at the bottom when an already rendered answer grows", async () => {
  await list(conv("split-follow"));
  useC2.getState().openSplit("split-follow");
  await show(
    <div style={{ display: "flex", flexDirection: "column", height: 420, width: 420 }}>
      <SplitPane />
    </div>,
  );
  await chat({ t: "history", session: "split-follow", events: seal([user("Question"), text("Last answer"), stats()]) });
  const box = document.querySelector<HTMLElement>(".split-chat")!;
  box.style.overflowAnchor = "none";
  await expect.element(page.getByText("Last answer")).toBeVisible();
  box.querySelector<HTMLElement>(".m.ai")!.style.paddingBottom = `${box.clientHeight * 2}px`;
  await vi.waitFor(() => expect(box.scrollHeight - box.clientHeight - box.scrollTop).toBeLessThan(2));
});

test.each(["jump", "send"] as const)("at 150% page zoom the question lands near the top (%s)", async (how) => {
  const id = `zoom-${how}`,
    events = seal(
      Array.from({ length: 12 }, (_, i) => [
        user(`Question ${i}`),
        text(`Reply ${i}\n\n${"Long answer line. ".repeat(40)}`),
        stats(),
      ]).flat(),
    );
  document.documentElement.dataset.motion = "reduced";
  document.documentElement.style.setProperty("--page-zoom", "1.5");
  try {
    await list(conv(id));
    useC2.getState().open(id);
    await show(<Chat />);
    await chat({ t: "history", session: id, events });
    const box = () => document.querySelector<HTMLElement>(".chat")!;
    await expect.poll(() => box().textContent).toContain("Reply 11");
    const gap = (label: string) => {
      const row = [...box().querySelectorAll<HTMLElement>(".m.user")].find((m) => m.textContent!.includes(label));
      return row ? row.getBoundingClientRect().top - box().getBoundingClientRect().top : NaN;
    };
    const label = how === "jump" ? "Question 6" : "Question new";
    if (how === "jump") {
      const rail = document.querySelector<HTMLElement>(".turn-rail")!;
      rail.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      await vi.waitFor(() => expect(document.querySelectorAll(".turn-card-row")).toHaveLength(12));
      document.querySelectorAll<HTMLElement>(".turn-card-row")[6].click();
    } else {
      await chat({ t: "event", session: id, kind: "status", text: "running" });
      await chat({ t: "event", session: id, kind: "user", text: label });
    }
    await expect
      .poll(() => {
        const g = gap(label);
        return g >= 0 && g < 60 ? "near the top" : g;
      })
      .toBe("near the top");
  } finally {
    delete document.documentElement.dataset.motion;
    document.documentElement.style.removeProperty("--page-zoom");
  }
});
