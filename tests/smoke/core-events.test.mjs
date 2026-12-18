import assert from "node:assert/strict";
import { test } from "node:test";
import { mockIPC, mockWindows, clearMocks } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { createCoreTransport } from "../../src/core/transport.ts";

test("先恢复发件箱再就绪，随后回放快照和新消息，去重并忽略旧代次", async () => {
  globalThis.window = globalThis;
  mockWindows("main");
  const event = (seq, name, payload, generation = 2) => ({ seq, name, payload, generation });
  const online = event(5, "c2ly-status", "online");
  const pending = { msg: { id: "m1", text: "待确认" }, typed: "待确认", at: 10, account: "one", from: "main" };
  const calls = [];
  mockIPC(
    async (cmd, args) => {
      calls.push(cmd);
      if (cmd === "core_prefs") return { active: "one" };
      if (cmd === "core_snapshot") {
        await emit("core-event", event(2, "c2ly-status", "connecting"));
        await emit("core-event", event(3, "c2ly-consent", { id: 3 })); // expired before snapshot
        await emit("core-event", online);
        await emit("core-event", event(7, "c2ly-chat", "transient"));
        return { generation: 2, seq: 7, events: [online, event(6, "c2ly-consent", { id: 6 })], outbox: [pending] };
      }
      if (cmd === "consent_reply") {
        assert.deepEqual(args, { id: 6, allow: false });
        return true;
      }
      assert.fail(`unexpected ${cmd}`);
    },
    { shouldMockEvents: true },
  );
  try {
    const t = createCoreTransport(),
      seen = [];
    for (const name of ["core-outbox", "c2ly-consent", "c2ly-status", "c2ly-chat"]) t.on(name, (v) => seen.push(v));
    const ready = new Promise((ok, fail) =>
      t.onConn((s) => {
        if (s === "ready") {
          seen.push("ready");
          ok();
        }
        if (s === "disconnected") fail();
      }),
    );
    t.start();
    t.start();
    await ready;
    await emit("core-event", event(8, "c2ly-status", "stopped", 1));
    await emit("core-event", online);
    assert.deepEqual(seen, [[pending], "ready", "online", { id: 6 }, "transient"]);
    assert.equal(await t.invoke("consent_reply", { id: "6", allow: false }), true);
    assert.deepEqual(calls, ["core_prefs", "core_snapshot", "consent_reply"]);
  } finally {
    clearMocks();
  }
});
