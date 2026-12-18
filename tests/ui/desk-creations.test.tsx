import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

// Desk 走浏览器转发，不加载会强制启用 Cloud 的 fake-tauri。
let store: typeof import("../../src/store").useC2;
let receive: (message: object) => void;
const status = (payload: string) => receive({ t: "event", name: "c2ly-status", payload });
const event = (session: string, kind: string, text: string) =>
  receive({ t: "event", name: "c2ly-chat", payload: { t: "event", session, kind, text } });

beforeAll(async () => {
  vi.stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      readyState = 1;
      onmessage?: (e: { data: string }) => void;
      constructor() {
        receive = (message) => this.onmessage?.({ data: JSON.stringify(message) });
      }
      send(data: string) {
        receive({ t: "reply", id: JSON.parse(data).id, ok: true, value: null });
      }
    },
  );
  store = (await import("../../src/store")).useC2;
  (await import("../../src/bridge")).transport.start();
  receive({ state: [{ name: "c2ly-status", payload: "online" }] });
});
afterEach(() => {
  status("offline");
  store.getState().newChat();
  status("online");
});
afterAll(() => vi.unstubAllGlobals());

test.each(["建好", "拒收", "断线"])("Desk 前台发送后断线重连，后台任务%s", async (outcome) => {
  await store.getState().send("前台", []);
  status("offline");
  status("online");
  const run: { session?: string; note?: string } = {};
  await store.getState().sendBackground(
    "写一份日报",
    "",
    (id) => {
      run.session = id;
    },
    (why) => {
      run.note = why;
    },
  );
  if (outcome === "拒收") {
    event("", "error", "the server is busy");
    expect(run.note).toContain("the server is busy");
  } else if (outcome === "断线") {
    status("offline");
    expect(run.note).toBe("连接断开了");
  } else {
    event("daily", "created", "写一份");
    expect(run.session).toBe("daily");
  }
  expect(store.getState().current).toBeNull();
});

test("Desk 不把别处建的对话或前台纯图交给后台任务", async () => {
  const sessions: string[] = [];
  await store.getState().sendBackground(
    "写一份日报",
    "",
    (id) => sessions.push(id),
    () => {},
  );
  event("other", "created", "来自别处");
  expect(sessions).toEqual([]);
  store.getState().newChat();
  await store.getState().send("", [{ media_type: "image/png", data: "aQ==" }]);
  event("mine", "created", "🖼");
  event("daily", "created", "写一份日报");
  expect(store.getState().current).toBe("mine");
  expect(sessions).toEqual(["daily"]);
});
