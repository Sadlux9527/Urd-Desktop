// 端到端测试共用的一套：真程序（coretest 开发构建）、本机假服务器、假官方、从外面点按钮和读界面。
// HOME 和凭据都在临时文件夹里，不碰真账号、真钥匙串。假官方只有 macOS 版。
// Windows 上数据目录跟着系统的「漫游应用数据」走，换不了：测试配置写进 %APPDATA%\C2Refresh 里 coretest 自己那份，跑前备份、跑完放回；
// 工作目录和 WebView2 的存储放在临时文件夹里。
import { execFileSync, spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as https } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";

const binary = process.argv[2];
if (!binary) throw new Error("Pass the path to the coretest executable");
export const box = mkdtempSync(join(tmpdir(), "c2-e2e-"));
const shotDir = process.env.C2DESK_E2E_SHOTS;
export const KERNEL = "com.c2ly.cloud.e2e",
  sha = (b) => createHash("sha256").update(b).digest("hex");
const children = new Set();
const win = process.platform === "win32";

export async function until(what, fn, ms = 20_000) {
  const t0 = Date.now();
  let last;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
      last = undefined;
    } catch (e) {
      last = e;
    }
    if (Date.now() - t0 > ms) throw new Error(`等不到：${what}${last ? `（${last.message}）` : ""}`);
    await delay(150);
  }
}

// ---- 假服务器：登录四步，其余按 on[t] 回答 ----
// Windows 上 PATH 里一般没有 openssl，用 Git 自带的（原生版，不改写 /CN= 这种参数）
const gitOpenssl = "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe";
execFileSync(
  process.env.OPENSSL ?? (win && existsSync(gitOpenssl) ? gitOpenssl : "openssl"),
  [
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-days",
    "2",
    "-subj",
    "/CN=localhost",
    "-keyout",
    join(box, "k.pem"),
    "-out",
    join(box, "c.pem"),
  ],
  { stdio: "ignore" },
);
const tls = { key: readFileSync(join(box, "k.pem")), cert: readFileSync(join(box, "c.pem")) };
export const pin = sha(new X509Certificate(tls.cert).raw);
const servers = [];
export async function server(name) {
  let rpc = 0;
  const replies = new Map();
  const web = https(tls),
    wss = new WebSocketServer({ server: web });
  await new Promise((ok) => web.listen(0, "127.0.0.1", ok));
  const s = {
    name,
    url: `wss://127.0.0.1:${web.address().port}`,
    hellos: [],
    got: [],
    refuse: () => null,
    sessions: [],
    usage: {},
    on: {},
    /** 现在连着的那条 */
    live: null,
    kick() {
      s.live?.terminate();
      s.live = null;
    },
    send(v) {
      s.live?.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(v))]));
    },
    event(kind, v, session = "") {
      s.send({ t: "chat_event", session, kind, text: typeof v === "string" ? v : JSON.stringify(v) });
    },
    /** 让这台电脑做一件事（工具调用），等它的回答；写法照 crates/protocol 的 RpcRequest */
    call(name, args, root = "") {
      const id = ++rpc;
      s.live.send(
        Buffer.concat([
          Buffer.from([1]),
          Buffer.from(JSON.stringify({ id, method: "tools/call", params: { root, name, arguments: args } })),
        ]),
      );
      return new Promise((ok) => replies.set(id, ok));
    },
    last: (t) => s.got.filter((m) => m.t === t).at(-1),
    count: (t) => s.got.filter((m) => m.t === t).length,
  };
  servers.push(s);
  wss.on("connection", (ws) => {
    const put = (v) => ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(v))]));
    let hello;
    ws.on("error", () => {});
    ws.on("message", (data) => {
      if (data[0] === 1) {
        const r = JSON.parse(data.subarray(1));
        replies.get(r.id)?.(r);
        replies.delete(r.id);
        return;
      }
      if (data[0] !== 0) return;
      const m = JSON.parse(data.subarray(1));
      if (m.t === "hello") {
        hello = m;
        s.hellos.push(m);
        put({ t: "challenge", nonce: "n" });
        return;
      }
      if (m.t === "proof") {
        const no = s.refuse(hello);
        if (no) {
          put({ t: "error", message: no });
          return setTimeout(() => ws.close(), 50);
        }
        s.live = ws;
        put({ t: "welcome", proto: hello.proto, server: name, session_id: "s", member: `员工${name}` });
        const zero = { requests: 0, input: 0, cache_write: 0, cache_read: 0, output: 0, compactions: 0, cost_usd: 0 };
        put({
          t: "usage",
          today: zero,
          week: zero,
          month: zero,
          cloud: true,
          move_min: 0,
          me: `me-${name}`,
          ...s.usage,
        });
        return;
      }
      s.got.push(m);
      if (m.t === "chat_list") put({ t: "chat_sessions", sessions: s.sessions });
      s.on[m.t]?.(m);
    });
  });
  return s;
}

// ---- 假官方：真的 .app（系统认得它的 identifier），设置由这边的 WebSocket 回答 ----
function fakeOfficial() {
  const dir = join(box, "Fake.app/Contents");
  mkdirSync(join(dir, "MacOS"), { recursive: true });
  writeFileSync(
    join(dir, "Info.plist"),
    `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${KERNEL}</string><key>CFBundleExecutable</key><string>fake</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`,
  );
  // 启动完成（系统里认得出是它了）时打印一行，测试等到这行才写 bridge.json
  writeFileSync(
    join(box, "fake.swift"),
    "import AppKit\nNSApplication.shared.setActivationPolicy(.accessory)\n" +
      'NotificationCenter.default.addObserver(forName: NSApplication.didFinishLaunchingNotification, object: nil, queue: .main) { _ in print("ready"); fflush(stdout) }\n' +
      "NSApplication.shared.run()\n",
  );
  execFileSync("swiftc", ["-o", join(dir, "MacOS/fake"), join(box, "fake.swift")]);
  return join(dir, "MacOS/fake");
}
let officialExe;
/** 假官方存着的设置，和被读过几次。照 0.1.48 的规矩：token 只能申请配对，allow() 是用户在它窗口里点允许 */
export const official = { prefs: {}, reads: 0, key: "PAIRED-BRIDGE-KEY", pairs: [], allow: null };
const bridge = new WebSocketServer({ port: 0, host: "127.0.0.1" });
bridge.on("connection", (ws) =>
  ws.on("message", (d) => {
    const m = JSON.parse(d);
    const put = (v) => ws.send(JSON.stringify(v)),
      hello = () => {
        ws.paired = true;
        put({ t: "hello", version: "0.1.48", scope: "full", state: [] });
      };
    if (m.t === "hello") {
      if (m.key === official.key) hello();
      else {
        put({ t: "error", error: m.token ? "pair first: this app needs a key of its own" : "unknown key: pair again" });
        ws.close();
      }
    }
    if (m.t === "pair" && m.token === "tok") {
      official.pairs.push(m);
      official.allow = () => {
        put({ t: "paired", key: official.key, scope: m.scope });
        hello();
      };
    }
    if (ws.paired && m.cmd === "__prefs") {
      official.reads++;
      ws.send(
        JSON.stringify({ t: "reply", id: m.id, ok: true, value: { "c2ly-prefs": JSON.stringify(official.prefs) } }),
      );
    }
  }),
);
export async function openOfficial(home) {
  officialExe ??= fakeOfficial();
  const p = spawn(officialExe, { stdio: ["ignore", "pipe", "ignore"] });
  p.gone = new Promise((ok) => p.on("exit", ok));
  children.add(p);
  // 官方在启动完成后才写 bridge.json（Tauri 的 setup 里）。提前写的话，Urd 查到的 pid 还不像官方，会记住不再查
  await new Promise((ok, bad) => {
    const t = setTimeout(() => bad(new Error("假官方 20 秒没启动完")), 20_000);
    p.stdout.once("data", () => {
      clearTimeout(t);
      ok();
    });
    p.once("exit", () => {
      clearTimeout(t);
      bad(new Error("假官方没启动起来"));
    });
  });
  const d = join(home, "Library/Application Support", KERNEL);
  mkdirSync(d, { recursive: true });
  writeFileSync(
    join(d, "bridge.json"),
    JSON.stringify({ port: bridge.address().port, token: "tok", pid: p.pid, version: "0.1.48", bridge: 2 }),
  );
  return p;
}

// ---- 被测程序 ----
const control = new WebSocketServer({ port: 0, host: "127.0.0.1" });
export let page = null;
let calls = new Map(),
  seq = 0;
control.on("connection", (ws) => {
  page = ws;
  ws.on("message", (d) => {
    const r = JSON.parse(d),
      c = calls.get(r.id);
    calls.delete(r.id);
    r.error ? c?.bad(new Error(r.error)) : c?.ok(r.value);
  });
  ws.on("close", () => {
    if (page === ws) page = null;
    for (const c of calls.values()) c.bad(new Error("页面断开了"));
    calls.clear();
  });
});
/** 在页面里跑一段。页面 60 秒不回（多半是被系统挂起了）就报错，不会一直等下去 */
export const js = (code) =>
  new Promise((ok, bad) => {
    if (!page) return bad(new Error("页面还没连上"));
    const id = ++seq,
      t = setTimeout(() => {
        calls.delete(id);
        bad(new Error("页面 60 秒没有回应"));
      }, 60_000);
    calls.set(id, {
      ok: (v) => {
        clearTimeout(t);
        ok(v);
      },
      bad: (e) => {
        clearTimeout(t);
        bad(e);
      },
    });
    page.send(JSON.stringify({ id, js: code }));
  });
export const q = JSON.stringify;
export const click = (label) => until(`按钮「${label}」`, () => js(`app.click(${q(label)}); return true`));
export const sees = (re, ms) => until(`界面上的 ${re}`, async () => re.test(await js("return app.text()")), ms);
export const dialog = (re, ms) => until(`对话框 ${re}`, async () => re.test(await js("return app.dialog()")), ms);
export const noDialog = () => until("对话框关掉", async () => !(await js("return app.dialog()")));
export const prefs = () => js("return app.readParentPrefs()");
export async function screenshot(name, selector) {
  if (!shotDir) return;
  if (selector)
    await js(`document.querySelector(${q(selector)})?.scrollIntoView({ block: "center", behavior: "instant" })`);
  await delay(750);
  const { png } = await js("return await app.native.snapshot({ maxWidth: 1200 })");
  mkdirSync(shotDir, { recursive: true });
  writeFileSync(join(shotDir, `${name}.png`), Buffer.from(png, "base64"));
}
/** 失败时留下程序输出、现场和截图，CI 上传 */
async function keepFailure(name) {
  const dir = process.env.C2DESK_E2E_OUT;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}-app.log`), logs);
  // 页面那边：最近的核心事件、发件箱里没送出的、连接状态怎么变过来的；服务器那边：最近收到了什么
  const page = await js("return await app.scene()").catch((e) => ({ error: e.message }));
  const seen = servers.map((s) => ({
    name: s.name,
    connected: !!s.live,
    hellos: s.hellos.length,
    got: s.got.slice(-20).map((m) => JSON.stringify(m).slice(0, 300)),
  }));
  const file = join(dir, `${name}-scene.json`);
  writeFileSync(file, JSON.stringify({ page, servers: seen }, null, 2));
  console.log("现场：", file);
  const { png } = await js("return await app.native.snapshot({ maxWidth: 1200 })");
  writeFileSync(join(dir, `${name}-failed.png`), Buffer.from(png, "base64"));
}
export const online = (ms) =>
  until(
    "在线",
    () =>
      js(
        'return app.useConn.getState().running && !app.useConn.getState().busy && app.useC2.getState().status === "online"',
      ),
    ms,
  );
let child;
const appEnv = { ...process.env };
for (const k of ["NO_PROXY", "no_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]) delete appEnv[k];
/** Windows：WebView2 的进程不是子进程，主进程退了它们还要过一阵才退。等用这个数据目录的都退了再往下走 */
function webviewGone(home) {
  if (!win || !home) return;
  const dir = join(home, "webview").replace(/'/g, "''");
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `for ($i = 0; $i -lt 200; $i++) { if (-not (Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | ? { $_.CommandLine -like '*${dir}*' })) { exit 0 }; Start-Sleep -Milliseconds 150 }; exit 1`,
    ],
    { stdio: "ignore" },
  );
}
let childHome = "";
export async function open(home, { env, benchStartup = false } = {}) {
  childHome = home;
  mkdirSync(join(home, "Library/Application Support"), { recursive: true });
  mkdirSync(join(home, "../keys"), { recursive: true });
  child = spawn(binary, [], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...appEnv,
      ...env,
      HOME: home,
      CFFIXED_USER_HOME: home,
      C2DESK_TEST_KEYS: join(home, "../keys"),
      C2_KERNEL_ID: KERNEL,
      ...(win ? { WEBVIEW2_USER_DATA_FOLDER: join(home, "webview") } : {}),
      C2DESK_START: `tests/smoke/core-e2e.html?port=${control.address().port}${benchStartup ? "&benchStartup=1" : ""}`,
    },
  });
  children.add(child);
  child.out = "";
  for (const s of [child.stdout, child.stderr])
    s.on("data", (d) => {
      child.out += d;
      logs += d;
    });
  child.gone = new Promise((ok) => child.on("exit", ok));
  await until("页面连上", () => page, 30_000);
}
let logs = "";
export const pid = () => child.pid;
export const alive = () => child.exitCode === null && child.signalCode === null;
export const exitCode = () => child.exitCode;
export const output = () => child.out;
export async function shut(signal = "SIGTERM") {
  child.kill(signal);
  await child.gone;
  webviewGone(childHome);
  await until("页面断开", () => !page);
}
/** 临时 HOME 里每个文件都翻一遍 */
export function leaks(home, secrets) {
  const bad = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const b = readFileSync(p);
        for (const s of secrets) if (b.includes(s) || b.includes(Buffer.from(s, "utf16le"))) bad.push(`${p}: ${s}`);
      }
    }
  };
  walk(home);
  for (const s of secrets) if (logs.includes(s)) bad.push(`输出: ${s}`);
  return bad;
}
export const dataFile = (home, name) =>
  join(win ? process.env.APPDATA : join(home, "Library/Application Support"), "C2Refresh", name);
const corePrefsName = "core-prefs.io.urd.desktop.coretest.json";
/** Windows：这份配置不在临时文件夹里，第一次写之前留一份原样的，run() 结束时放回 */
let keptPrefs;
function keepRealPrefs() {
  if (!win || keptPrefs !== undefined) return;
  const file = dataFile("", corePrefsName);
  keptPrefs = existsSync(file) ? join(box, corePrefsName) : null;
  if (keptPrefs) copyFileSync(file, keptPrefs);
}
function restoreRealPrefs() {
  if (keptPrefs === undefined) return;
  const file = dataFile("", corePrefsName);
  if (keptPrefs) copyFileSync(keptPrefs, file);
  else rmSync(file, { force: true });
}
export const corePrefs = (home) => JSON.parse(readFileSync(dataFile(home, corePrefsName), "utf8"));

// ---- 已经登记好的账号，和服务器上的对话 ----
const privacy = /PRIVACY_VERSION = "([^"]+)"/.exec(
  readFileSync(new URL("../../src/core/privacy-text.ts", import.meta.url), "utf8"),
)[1];
/** 用全新的 HOME 打开程序，已经同意条款、登记过 s 这台服务器。返回 home。 */
export async function boot(name, s, prefs = {}, options) {
  const home = join(box, name, "home");
  mkdirSync(join(home, "Library/Application Support/C2Refresh"), { recursive: true });
  mkdirSync(join(home, "../keys"), { recursive: true });
  writeFileSync(join(home, "../keys/com.c2ly.cloud.device_key_e2e"), Buffer.alloc(32, 7).toString("base64"));
  keepRealPrefs();
  // root 为空时核心用「主目录\C2 Cloud」；Windows 上主目录换不了，指到临时文件夹
  const root = win ? join(home, "work") : "";
  if (root) mkdirSync(root, { recursive: true });
  writeFileSync(
    dataFile(home, corePrefsName),
    q({
      privacy,
      active: "c1",
      connected: true,
      autoConnect: true,
      folders: [],
      consent: "skip",
      place: "computer",
      autoMove: false,
      connections: [{ id: "c1", name: "测试", url: s.url, pin, root, profile: "e2e", joined: true }],
      ...prefs,
    }),
    { mode: 0o600 },
  );
  await open(home, options);
  await online();
  return home;
}

/** 只在实时里有、不进历史的事件 */
const LIVE = new Set(["delta", "thinking_delta", "status", "created", "accepted", "agent_text"]);
/** 两个已登录的助手，用不同的额度辨认当前账号。返回当前额度表，改它就是服务器上的额度变了，下一次 agents_get 回新的；默认 42 和 61。 */
export function serveAgents(s, used = { codex: 42, gemini: 61 }) {
  s.on.agents_get = () => {
    const at = Math.floor(Date.now() / 1000);
    const agent = (id) => ({
      id,
      signed_in: true,
      usage: { at, windows: [{ name: "five_hour", used_pct: used[id], resets_at: at + 3600 }] },
    });
    s.send({ t: "agents", state: { on: true, agents: Object.keys(used).map(agent) } });
  };
  return used;
}

/** 服务器上的对话：存事件、按页给历史、收消息。顺序和字段照真服务器，pageSize 是一页几条。 */
export function chats(s, { pageSize = 60 } = {}) {
  const all = new Map(),
    seen = new Set(),
    now = () => Math.floor(Date.now() / 1000);
  const c = {
    all,
    get: (id) => all.get(id),
    add(id, title, events = [], more = {}) {
      const at = now() - 3600;
      const v = {
        id,
        title,
        created_at: at,
        updated_at: at + all.size,
        running: false,
        on_computer: true,
        ...more,
        events: [],
      };
      for (const [kind, text] of events)
        v.events.push({
          id: v.events.length + 1,
          at: at + v.events.length,
          kind,
          text: typeof text === "string" ? text : q(text),
        });
      all.set(id, v);
      return v;
    },
    /** 一件事：该存的存，连着就推过去 */
    say(v, kind, value = "") {
      const text = typeof value === "string" ? value : q(value);
      if (!LIVE.has(kind)) v.events.push({ id: v.events.length + 1, at: now(), kind, text });
      if (kind === "status") v.running = text === "running";
      s.event(kind, text, v.id);
    },
    /** 一截一截地写一段回答；gap 是每截隔多少毫秒。cut 给了就只写到那里，不收尾。 */
    async write(v, text, { gap = 8, size = 4, from = 0, cut = text.length } = {}) {
      const a = [...text];
      for (let i = from; i < cut; i += size) {
        c.say(v, "delta", a.slice(i, Math.min(i + size, cut)).join(""));
        if (gap) await delay(gap);
      }
      if (cut >= a.length) c.say(v, "text", text);
    },
    done(v, more = {}) {
      c.say(v, "mark", `m-${v.events.length}`);
      c.say(v, "stats", { ms: 1200, requests: 1, input: 100, output: 50, context: 20_000, ...more });
      c.say(v, "status", "idle");
    },
    /** 收到一条新消息之后做什么 */
    reply: async () => {},
    /** 历史晚多久回（毫秒） */
    lag: () => 0,
  };
  Object.defineProperty(s, "sessions", { get: () => [...all.values()].map(({ events: _e, ...v }) => v) });
  s.on.chat_history = async (m) => {
    const v = all.get(m.session);
    if (!v) return;
    const ms = c.lag(m);
    if (ms) await delay(ms);
    const end = m.before ? m.before - 1 : v.events.length,
      from = Math.max(0, end - pageSize);
    s.send({
      t: "chat_history",
      session: v.id,
      events: v.events.slice(from, end),
      more: from > 0,
      ...(m.before ? { before: m.before } : {}),
    });
  };
  const start = (v, m, fresh) => {
    if (fresh) s.event("created", "", v.id);
    c.say(v, "status", "running");
    c.say(v, "user", m.text);
    void c.reply(v, m);
  };
  const fresh = (m) =>
    c.add(`00000000-0000-0000-0000-${String(all.size + 1).padStart(12, "0")}`, m.text.slice(0, 20), [], {
      folder: m.folder ?? undefined,
      updated_at: now(),
      ...(m.agent ? { agent: m.agent } : {}),
    });
  s.on.chat_send = (m) => {
    s.event("accepted", m.id);
    if (seen.has(m.id)) return; // 没收到确认会再发一次，同一个 id 只算一条
    seen.add(m.id);
    start(m.session ? all.get(m.session) : fresh(m), m, !m.session);
  };
  s.on.chat_rewind = (m) => {
    const old = all.get(m.session),
      v = fresh({ ...m, folder: old.folder });
    start(v, m, true);
  };
  return c;
}

/** 依次跑。chain：后面的场景接着前面的状态，一个失败就停；否则各跑各的。only：chain 时跑到名字含这个词的为止，否则只跑含这个词的。always：不管 only 都跑的那一个。 */
export async function run(name, tests, { chain = false, only = process.argv[3] ?? "", always = "" } = {}) {
  const failed = [];
  try {
    if (only && !tests.some(([t]) => t.includes(only))) throw new Error(`没有场景匹配「${only}」`);
    for (const [title, fn] of chain ? tests : tests.filter(([t]) => t.includes(only) || t === always)) {
      const t0 = Date.now();
      try {
        await fn();
        console.log(`✔ ${title}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
        if (chain && only && title.includes(only)) break;
      } catch (e) {
        failed.push(title);
        console.log(`✖ ${title}\n${e.stack}`);
        console.log("界面：", await js("return app.text().slice(0, 1500)").catch((x) => x.message));
        console.log("状态：", await js("return JSON.stringify(app.useConn.getState())").catch((x) => x.message));
        await keepFailure(`${name}${chain ? "" : failed.length}`).catch((x) => console.log("没留下现场：", x.message));
        if (chain) break;
      }
      if (!chain) await shut("SIGKILL").catch(() => {});
    }
  } finally {
    for (const c of children) c.kill("SIGKILL");
    await Promise.all([...children].map((c) => (c.exitCode === null && c.signalCode === null ? c.gone : null)));
    webviewGone(childHome);
    restoreRealPrefs();
    rmSync(box, { recursive: true, force: true });
  }
  process.exit(failed.length ? 1 : 0);
}
