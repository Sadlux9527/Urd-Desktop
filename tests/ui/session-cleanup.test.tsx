import { chat, conv, list, push } from "./mount";
import { afterEach, expect, test } from "vitest";
import { useC2 } from "../../src/store";

const state = useC2.getState;
afterEach(() => {
  state().closeSplit();
  useC2.setState({ awaitingSessions: {}, handoff: null });
});

for (const action of ["archive", "remove"] as const) {
  test(`${action} closes the split conversation and clears its waiting indicator`, async () => {
    await list(conv("main"), conv("split", "分屏", { running: true }));
    state().open("main");
    state().openSplit("split");
    useC2.setState({ awaitingSessions: { split: true, main: true }, handoff: "split" });
    if (action === "archive") state().archive("split", true);
    else state().remove("split");
    expect(state()).toMatchObject({
      current: "main",
      splitSession: null,
      handoff: null,
      awaitingSessions: { main: true },
    });
    expect(state().awaitingSessions.split).toBeUndefined();
  });
}

test("a refreshed session list closes removed panes and clears stale waiting indicators", async () => {
  await push("c2ly-usage", { me: "member", cloud: false });
  await list(
    conv("split", "分屏", { waiting: "question" }),
    conv("done", "已结束", { running: true, waiting: "approve" }),
    conv("live", "进行中", { running: true }),
  );
  state().openSplit("split");
  useC2.setState({ handoff: "split" });
  await chat({ t: "event", session: "live", kind: "question", text: JSON.stringify({ id: "q", questions: [] }) });
  await list(conv("done"), conv("live", "进行中", { running: true }));
  await expect.poll(() => state()).toMatchObject({ splitSession: null, handoff: null });
  expect(state().awaitingSessions).toEqual({ live: true });
});

test("removing a conversation discards its cached first page", async () => {
  const { history } = await import("./mount");
  await list(conv("deleted-cache"));
  state().open("deleted-cache");
  await history("deleted-cache", [{ id: 1, at: 1, kind: "user", text: "旧缓存" }]);
  expect(state().items.some((item) => item.k === "user")).toBe(true);
  state().remove("deleted-cache");
  state().open("deleted-cache");
  expect(state().items.some((item) => item.k === "user")).toBe(false);
});

test("handoff completed offline can recover the summary from terminal history without stats", async () => {
  const { got, history } = await import("./mount");
  await list(conv("offline-handoff"));
  state().open("offline-handoff");
  await state().startHandoff();
  const prompt = got("chat_send").at(-1)?.text;
  expect(prompt).toContain("交接摘要");
  await push("c2ly-status", "offline");
  await push("c2ly-status", "online");
  const at = Math.round(Date.now() / 1000);
  await history("offline-handoff", [
    { id: 1, kind: "user", text: prompt, at },
    { id: 2, kind: "text", text: "离线完成的摘要", at },
    { id: 3, kind: "status", text: "idle", at },
  ]);
  expect(state()).toMatchObject({ handoff: null, draftInsert: { text: expect.stringContaining("离线完成的摘要") } });
});
