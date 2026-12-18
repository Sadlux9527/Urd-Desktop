// 端到端测试的页面一侧：整个界面照常跑，另外听 core-e2e.mjs 的指挥（读状态、点按钮）。只打进冒烟构建。
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import * as native from "../../src/native";
import { useC2 } from "../../src/store";
import { useConn } from "../../src/core/conn";
import * as conn from "../../src/core/conn";
import { HOME_SERVER } from "../../src/core/invite";
import * as auto from "../../src/core/auto";
import * as backup from "../../src/core/local-backup";
import { readParentPrefs, writeParentPrefs } from "../../src/bridge";
import { listSnapshots, takeSnapshot } from "../../src/rewind";
import { bench } from "../bench/page";

// 锁屏或窗口被盖住时 WebKit 不再给动画帧，流式回答就停在那里。测试要在没人看着的机器上跑，这时改用计时器。
const raf = window.requestAnimationFrame.bind(window),
  caf = window.cancelAnimationFrame.bind(window);
window.requestAnimationFrame = (cb) =>
  document.hidden ? -window.setTimeout(() => cb(performance.now()), 16) : raf(cb);
window.cancelAnimationFrame = (id) => (id < 0 ? clearTimeout(-id) : caf(id));

// 失败时留现场：最近 20 条核心事件，和连接状态每次变成了什么。只记字段名和长度有限的内容，不记手机登录链接和激活码。
const AT = performance.now();
const ms = () => Math.round(performance.now() - AT);
const cut = (v: unknown) => {
  const s = typeof v === "string" ? v : (JSON.stringify(v) ?? "");
  return s.length > 300 ? `${s.slice(0, 300)}…（共 ${s.length} 字）` : s;
};
const recent: { ms: number; generation: number; seq: number; name: string; payload: string }[] = [];
void getCurrentWebviewWindow().listen<{ generation: number; seq: number; name: string; payload: unknown }>(
  "core-event",
  ({ payload: e }) => {
    recent.push({ ms: ms(), generation: e.generation, seq: e.seq, name: e.name, payload: cut(e.payload) });
    if (recent.length > 20) recent.shift();
  },
);
const conns: {
  ms: number;
  conn: string;
  detail: string;
  status: string;
  busy: string;
  why: string;
  running: boolean;
  official: boolean;
}[] = [];
const noteConn = () => {
  const { busy, why, running, official } = useConn.getState(),
    c = useC2.getState();
  const now = {
    conn: String(c.conn),
    detail: c.connDetail ?? "",
    status: String(c.status),
    busy,
    why,
    running,
    official,
  };
  const last = conns[conns.length - 1];
  if (last && (Object.keys(now) as (keyof typeof now)[]).every((k) => last[k] === now[k])) return;
  conns.push({ ms: ms(), ...now });
};
noteConn();
useConn.subscribe(noteConn);
useC2.subscribe(noteConn);
/** 交给 harness 写进 tmp/verify/ */
async function scene() {
  const snap = await invoke<{ generation: number; seq: number; outbox: unknown[] }>("core_snapshot").catch((e) => ({
    error: String(e),
  }));
  const outbox = "outbox" in snap ? snap.outbox.map(cut) : snap;
  return {
    ms: ms(),
    core: "seq" in snap ? { generation: snap.generation, seq: snap.seq } : null,
    outbox,
    events: recent,
    conn: conns.slice(-40),
  };
}

const shown = (e: Element) => !!(e as HTMLElement).offsetParent || e.closest("dialog[open], .dlg-host") !== null;
const top = () =>
  document.querySelector("dialog[open]") ||
  document.querySelector(".dlg-host:not([data-leaving]) .dlg") ||
  document.body;
const app = {
  invoke,
  native,
  useC2,
  useConn,
  conn,
  auto,
  backup,
  readParentPrefs,
  writeParentPrefs,
  listSnapshots,
  takeSnapshot,
  closeMain: () => getCurrentWebviewWindow().close(),
  hideMain: () => getCurrentWebviewWindow().hide(),
  focusMain: () => getCurrentWebviewWindow().setFocus(),
  terminal: () => import("../../src/terminal"),
  useTestHome(url: string, pin: string) {
    if (new URL(url).hostname !== "127.0.0.1") throw new Error("测试主服必须在回环地址");
    Object.assign(HOME_SERVER, { u: url, p: pin, a: "" });
  },
  text: () => (top() as HTMLElement).innerText,
  dialog: () => (top() === document.body ? "" : (top() as HTMLElement).innerText),
  click(label: string) {
    const b = [...top().querySelectorAll("button")].find(
      (x) => x.textContent!.trim() === label && shown(x) && !x.disabled,
    );
    if (!b) throw new Error(`没有按钮「${label}」：${(top() as HTMLElement).innerText.slice(0, 300)}`);
    b.click();
  },
  fill(label: string, value: string) {
    const l = [...top().querySelectorAll("label")].find((x) => x.textContent!.trim() === label),
      i = l && (document.getElementById(l.htmlFor) as HTMLInputElement | null);
    if (!i) throw new Error(`没有输入框「${label}」`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, value);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  },
};
/** 对话场景用的：照人的操作来，读界面上画出来的字。屏幕外的行浏览器不排版，innerText 是空的，所以读 textContent */
const chat = {
  /** 在侧栏点开一个对话 */
  pick(title: string) {
    const row = [...document.querySelectorAll<HTMLElement>(".conv")].find(
      (x) => x.querySelector(".t")?.textContent === title,
    );
    if (!row) throw new Error(`侧栏里没有「${title}」`);
    const at = { bubbles: true, button: 0, pointerId: 1, isPrimary: true };
    row.dispatchEvent(new PointerEvent("pointerdown", at));
    row.dispatchEvent(new PointerEvent("pointerup", at));
    row.click();
  },
  /** 打字和发送：pane 是 .primary-pane 或 .secondary-pane */
  type(text: string, pane = ".primary-pane") {
    const el = document.querySelector<HTMLTextAreaElement>(`${pane} .composer textarea`);
    if (!el) throw new Error("没有输入框");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  },
  submit(pane = ".primary-pane") {
    const b = document.querySelector<HTMLButtonElement>(`${pane} .composer .inline-send:not(:disabled)`);
    if (!b) throw new Error("发送按钮点不了");
    b.click();
  },
  /** 从上到下看得见的每一条：[谁, 文字] */
  rows(box = ".chat"): [string, string][] {
    const t = (e: Element | null) => (e?.textContent ?? "").replace(/\s+/g, " ").trim();
    return [...document.querySelectorAll(`${box} :is(.m.user, .m.ai, .steps, .qcard, .note)`)].map((e) =>
      e.matches(".m.user")
        ? ["问", t(e.querySelector(".bubble"))]
        : e.matches(".m.ai")
          ? ["答", t(e.querySelector(".prose"))]
          : e.matches(".steps")
            ? ["步", t(e.querySelector(".steps-sum"))]
            : ["提示", t(e)],
    );
  },
  /** 把步骤全展开，读每一步的命令和结果 */
  async steps(box = ".chat") {
    const paint = () => new Promise((ok) => setTimeout(ok, 60));
    for (const b of document.querySelectorAll<HTMLElement>(`${box} .steps-head[aria-expanded="false"]`)) b.click();
    await paint();
    for (const b of document.querySelectorAll<HTMLElement>(`${box} .step:not(.open) > .step-head`)) b.click();
    await paint();
    return [...document.querySelectorAll(`${box} .step`)].map((e) => [
      e.querySelector(".line")?.textContent ?? "",
      e.querySelector(".result, .think-body, .aresult, .cc-out")?.textContent?.trim() ?? "",
    ]);
  },
  box: (sel = ".chat") => document.querySelector<HTMLElement>(sel)!,
  /** 从外面按快捷键 */
  key: (key: string, more: KeyboardEventInit = {}) =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })),
};
Object.assign(app, { chat, bench, scene });
const port = new URLSearchParams(location.search).get("port");
if (native.hello && port)
  void native.hello().then((h) => {
    if (h?.bundleId !== "io.urd.desktop.coretest") return;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    ws.onmessage = async ({ data }) => {
      const { id, js } = JSON.parse(data);
      let out: object;
      try {
        out = { id, value: await new Function("app", `return (async () => { ${js} })()`)(app) };
      } catch (e) {
        out = { id, error: e instanceof Error ? e.message : String(e) };
      }
      ws.send(JSON.stringify(out));
    };
  });
