// 官方只在导入账号与设置时连接。用本机桥接的公开消息格式模拟官方应用。
import { fake } from "../unit/fake-tauri";
import { afterEach, beforeEach, expect, test } from "vitest";
import { importFromOfficial } from "../../src/core/import";

type Obj = Record<string, any>;
const PORT = 4999;

/** 官方程序：记下收到的每条消息，照真程序的规矩回 */
const app = {
  bridge: 2 as number | undefined,
  keys: new Set<string>(),
  answer: "allow" as "allow" | "deny",
  first: [] as Obj[],
  calls: [] as Obj[],
  live: null as Conn | null,
  n: 0,
};
let vault: string | null = null;
const officialPrefs = {
  active: "imported",
  connected: true,
  folders: ["/project"],
  connections: [{ id: "imported", url: "wss://example.test/", name: "已有账号", joined: true }],
};

class Conn {
  readyState = 0;
  onopen?: () => void;
  onclose?: () => void;
  onerror?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor() {
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  say(v: Obj) {
    setTimeout(() => {
      if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(v) });
    });
  }
  close() {
    setTimeout(() => {
      if (this.readyState === 3) return;
      this.readyState = 3;
      if (app.live === this) app.live = null;
      this.onclose?.();
    });
  }
  refuse(error: string) {
    this.say({ t: "error", error });
    this.close();
  }
  enter() {
    app.live = this;
    this.say({
      t: "hello",
      version: app.bridge ? "0.1.48" : "0.1.47",
      ...(app.bridge ? { scope: "full" } : {}),
      state: [{ name: "c2ly-status", payload: "online" }],
    });
  }
  send(text: string) {
    const m = JSON.parse(text);
    if (m.t === "invoke") {
      app.calls.push(m);
      this.say({
        t: "reply",
        id: m.id,
        ok: true,
        value: m.cmd === "__prefs" ? { "c2ly-prefs": JSON.stringify(officialPrefs) } : null,
      });
      return;
    }
    app.first.push(m);
    if (!app.bridge) {
      if (m.token === "tok") this.enter();
      else this.close();
      return;
    }
    if (m.t === "hello") {
      if (app.keys.has(m.key)) this.enter();
      else this.refuse(m.token ? "pair first: this app needs a key of its own" : "unknown key: pair again");
      return;
    }
    if (m.t !== "pair" || m.token !== "tok") {
      this.refuse("wrong token");
      return;
    }
    if (app.answer === "deny") this.refuse("the owner did not allow this app");
    if (app.answer !== "allow") return;
    const key = `key-${++app.n}`;
    app.keys.add(key);
    this.say({ t: "paired", key, scope: m.scope });
    this.enter();
  }
}
const Real = globalThis.WebSocket;
globalThis.WebSocket = new Proxy(Real, {
  construct: (T, a) => (String(a[0]).includes(`:${PORT}`) ? new Conn() : Reflect.construct(T, a)) as object,
});

Object.assign(fake.on, {
  kernel_info: () => ({
    id: "x",
    found: true,
    alive: true,
    running: true,
    port: PORT,
    token: "tok",
    pid: 1,
    version: "x",
    bridge: app.bridge,
    age: 60_000,
  }),
  bridge_key: (a: Obj) => {
    if (typeof a.next === "string") vault = a.next || null;
    return vault;
  },
});

beforeEach(() => {
  app.first.length = 0;
  app.calls.length = 0;
});
afterEach(() => {
  app.bridge = 2;
  app.answer = "allow";
});

async function read() {
  await importFromOfficial(0, () => {});
  await expect.poll(() => app.live).toBeNull();
  expect(app.calls.map((m) => m.cmd)).toEqual(["__prefs"]);
  expect(fake.prefs).toMatchObject({
    active: "imported",
    folders: ["/project"],
    connections: officialPrefs.connections,
  });
}

test("导入时配对，仅查询设置，关闭桥接后可用同一个钥匙串 key 再导入", async () => {
  await read();
  expect(app.first).toEqual([{ t: "pair", token: "tok", name: "Urd Desktop", scope: "full" }]);
  expect(vault).toBe("key-1");
  app.first.length = 0;
  app.calls.length = 0;
  await read();
  expect(app.first).toEqual([{ t: "hello", key: "key-1" }]);
});

test("官方撤销授权后，导入会丢掉旧 key 并重新配对", async () => {
  app.keys.clear();
  await read();
  expect(app.first.map((m) => m.t)).toEqual(["hello", "pair"]);
  expect(app.keys.has(vault!)).toBe(true);
});

test("官方拒绝配对时，导入失败且设置保持原样", async () => {
  app.keys.clear();
  app.answer = "deny";
  const before = { ...fake.prefs };
  await expect(importFromOfficial(0, () => {})).rejects.toThrow(/C2 Cloud 没有允许/);
  expect(app.first.map((m) => m.t)).toEqual(["hello", "pair"]);
  expect(app.calls).toEqual([]);
  expect(fake.prefs).toEqual(before);
});

test("从 0.1.47 导入时用旧版握手", async () => {
  app.bridge = undefined;
  await read();
  expect(app.first).toEqual([{ t: "hello", token: "tok" }]);
});
