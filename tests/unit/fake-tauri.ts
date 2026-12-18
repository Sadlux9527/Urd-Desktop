// Tauri 那一侧的替身：命令由这里回答，核心推来的事件从这里发。界面和 store 都是真的。
// 要写在第一个 import：bridge.ts 一加载就要看是不是在 Tauri 里。
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

type Obj = Record<string, any>;
export const fake = {
  prefs: {
    privacy: "x",
    active: "c1",
    connected: true,
    folders: [],
    connections: [
      { id: "c1", name: "甲", url: "wss://a", joined: true, profile: "a" },
      { id: "c2", name: "乙", url: "wss://b", joined: true, profile: "b" },
    ],
  } as Obj,
  /** 界面发给服务器的消息 */
  sent: [] as Obj[],
  /** 另外要回答的命令 */
  on: {} as Record<string, (args: Obj) => unknown>,
};
(globalThis as { isTauri?: boolean }).isTauri = true;
// 草稿会存进 localStorage（drafts.ts）；每个测试文件从空的开始，别读到上一个文件打的字
localStorage.removeItem("c2desk-drafts");
mockWindows("main");
let linked = true;
// 核心记着的未确认发送：照 c2/mod.rs 的 send_tracked，入过队的不被后来的暂存盖掉，收到 accepted 或 core_forget_send 才移走
const outbox = new Map<string, Obj>();
mockIPC(
  (cmd, a) => {
    const args = (a ?? {}) as Obj;
    if (cmd in fake.on) return fake.on[cmd](args);
    // 照 conversations.rs 的 read_archive_page：只配了整份归档（conv_events）的用例，按页读时从它切
    if (cmd === "conv_events_page" && "conv_events" in fake.on)
      return Promise.resolve(fake.on.conv_events(args)).then((list) => {
        const all = list as unknown[];
        const end = args.before == null ? all.length : Math.min(Math.max(0, args.before - 1), all.length),
          start = Math.max(0, end - 400);
        return { firstId: start + 1, events: all.slice(start, end), more: start > 0 };
      });
    if (cmd === "core_prefs") {
      if (args.patch) fake.prefs = { ...fake.prefs, ...args.patch };
      return fake.prefs;
    }
    if (cmd === "quick_entry_get_shortcut") return { shortcut: null, active: false, error: null };
    if (cmd === "core_snapshot") return { generation: 1, seq: 0, events: [], outbox: [...outbox.values()] };
    if (cmd === "control") {
      fake.sent.push(args.msg);
      return null;
    }
    if (cmd === "core_send_tracked") {
      if (!linked && !args.hold) throw "尚未连接";
      const id = args.entry.msg.id;
      if (!outbox.get(id)?.sent) outbox.set(id, { ...args.entry, sent: linked });
      if (linked) fake.sent.push(args.entry.msg);
      return linked;
    }
    if (cmd === "core_forget_send") {
      outbox.delete(args.id);
      return null;
    }
    if (cmd === "core_update_send_skips") {
      for (const [id, skip] of Object.entries(args.skips as Record<string, number>)) {
        const entry = outbox.get(id);
        if (entry?.sent) entry.skip = Math.max(skip, entry.skip || 0);
      }
      return null;
    }
    if (cmd === "kernel_info") return { found: false, alive: false, running: false, port: 0, token: "" };
    if (cmd === "native") return args.op === "hello" ? { bundleId: "test", platform: "mac" } : {};
    return cmd === "is_running" ? true : null;
  },
  { shouldMockEvents: true },
);

let seq = 0;
/** 核心推来一件事 */
export const push = (name: string, payload: unknown) => {
  if (name === "c2ly-status") linked = String(payload).split("|")[0] === "online";
  const accepted = name === "c2ly-chat" && (payload as Obj).kind === "accepted";
  if (accepted) outbox.delete(String((payload as Obj).text));
  return emit("core-event", { generation: 1, seq: ++seq, name, payload });
};
/** 服务器来的对话消息 */
export const chat = (payload: object) => push("c2ly-chat", payload);
