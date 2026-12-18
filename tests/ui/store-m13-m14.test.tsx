import { chat, conv, got, list } from "./mount";
import { expect, test } from "vitest";
import { useC2 } from "../../src/store";
import { seal, stats, text, user } from "../unit/events";

const state = () => useC2.getState();
const event = (session: string, kind: string, text: string) => chat({ t: "event", session, kind, text });

test("M13 rewind-created branch clears old paging, loading, and panel state", async () => {
  await list(conv("m13-old"));
  state().open("m13-old");
  await chat({ t: "history", session: "m13-old", events: [{ ...user("old"), id: 401 }], more: true });
  useC2.setState({ panelFile: "old.ts", panelTurn: { id: "old" } as any });
  state().loadOlder();
  const requestsBeforeCreated = got("chat_history").length;
  state().startRewind("m13-old", "at", "branch");
  await state().send("branch", []);
  await event("m13-branch", "created", "");
  expect(state().current).toBe("m13-branch");
  expect(state().hasMore).toBe(false);
  expect(state().loading).toBe(false);
  expect(state().panelFile).toBeNull();
  expect(state().panelTurn).toBeNull();
  state().loadOlder();
  expect(got("chat_history")).toHaveLength(requestsBeforeCreated);
  expect(got("chat_history").at(-1)).toMatchObject({ session: "m13-old", before: 401 });
});

test("M14 queued notes appear once for matching cache and survive changed server history", async () => {
  const events = seal([user("hello"), text("hi"), stats()]);
  await list(conv("m14-a"), conv("m14-b"));
  state().open("m14-a");
  await chat({ t: "history", session: "m14-a", events, more: false });
  state().open("m14-b");
  state().localNoteFor("m14-a", "review queue note");
  const count = () => state().items.filter((item) => item.k === "note" && item.text === "review queue note").length;
  state().open("m14-a");
  expect(count()).toBe(1);
  await chat({ t: "history", session: "m14-a", events, more: false });
  expect(count()).toBe(1);

  state().open("m14-b");
  state().localNoteFor("m14-a", "replay queue note");
  state().open("m14-a");
  const replayCount = () =>
    state().items.filter((item) => item.k === "note" && item.text === "replay queue note").length;
  expect(replayCount()).toBe(1);
  const changed = seal([user("server update"), text("changed history"), stats()]).map((item) => ({
    ...item,
    id: item.id! + 50,
  }));
  await chat({ t: "history", session: "m14-a", events: changed, more: false });
  expect(state().items.some((item) => item.k === "user" && item.text === "server update")).toBe(true);
  expect(replayCount()).toBe(1);
});
