// 内置核心端到端：激活、重连、账号、接管、自动移动、搬服务器归并、备份、定时任务。场景按顺序接着跑。
// 用法（仅 macOS）：node tests/smoke/core-e2e.mjs <coretest 可执行文件> [跑到名字含这个词的场景为止]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as tcp } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  KERNEL,
  box,
  click,
  corePrefs,
  dataFile,
  dialog,
  js,
  leaks,
  noDialog,
  official,
  online,
  open,
  openOfficial,
  page,
  pin,
  prefs,
  q,
  run,
  screenshot,
  sees,
  server,
  sha,
  shut,
  until,
} from "./harness.mjs";

const long = (v) => "c2ly1." + Buffer.from(JSON.stringify(v)).toString("base64url");

// ---- 场景 ----
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const home1 = join(box, "one/home"),
  home2 = join(box, "two/home");
const A = await server("A"),
  B = await server("B"),
  C = await server("C");
const dead = await new Promise((ok) => {
  const t = tcp().listen(0, "127.0.0.1", () => {
    const { port } = t.address();
    t.close(() => ok(port));
  });
});

test("激活：同意条款前不连，乱填有提示，码属于另一台服务器就跟过去，上线", async () => {
  await open(home1);
  await dialog(/我已阅读并同意/);
  await screenshot("privacy");
  await delay(1500);
  assert.equal(A.hellos.length + B.hellos.length, 0);
  await click("我已阅读并同意");
  await dialog(/激活码或加入码/);
  await screenshot("activation");
  await js(`app.fill("激活码或加入码", "乱填的")`);
  await click("激活并连接");
  await dialog(/这不像激活码/);
  await js(`app.useTestHome(${q(A.url)}, ${q(pin)})`);
  A.refuse = () => `unknown device — this invite is for another server: ${long({ u: B.url, p: pin, c: "CODE-FOR-B" })}`;
  await js(`app.fill("激活码或加入码", "C2TS-TEST")`);
  await click("激活并连接");
  await until(
    "登记后转成设备身份连接",
    () => B.hellos.length >= 2 && B.hellos.at(-1).invite === undefined && B.live?.readyState === 1,
  );
  await online();
  assert.deepEqual([A.hellos[0]?.invite, B.hellos[0]?.invite], ["C2TS-TEST", "CODE-FOR-B"]);
  assert.equal(B.hellos[0].takeover, true);
  assert.equal(B.hellos[0].device_id, B.hellos[1].device_id);
  const c = (await until("记下已登记", async () => (await prefs()).connections[0].joined && (await prefs())))
    .connections[0];
  assert.deepEqual([c.url, c.joined], [B.url, true]);
  // 自动重连、断开再连都不再带码
  const registered = B.hellos.length;
  B.kick();
  await until("重连", () => B.hellos.length > registered && B.live?.readyState === 1);
  await online();
  await js("await app.conn.disconnect()");
  await js("await app.conn.connect()");
  await online();
  assert.ok(B.hellos.slice(1).every((h) => !h.invite));
  assert.deepEqual(leaks(home1, ["C2TS-TEST", "CODE-FOR", "c2ly1."]), []);
});

test("换登录码：确认后服务器收到请求，新码只在弹窗里，不落盘", async () => {
  const n = B.count("login_code_new");
  await js('app.useC2.getState().openSettings("account")');
  await click("换登录码…");
  await dialog(/旧码马上作废/);
  await click("换新码");
  await until("服务器收到换码请求", () => B.count("login_code_new") === n + 1);
  B.event("login_code", { code: "LOGIN-NEW-7Q", text: "new sign-in code" });
  await dialog(/LOGIN-NEW-7Q/);
  await click("完成");
  await noDialog();
  await js("app.useC2.getState().closeSettings()");
  assert.deepEqual(leaks(home1, ["LOGIN-NEW-7Q"]), []);
});

test("慢快照：发送立即有提示，超时仍能发送且不会补记快照", async () => {
  const work = join(home1, "slow-snapshot");
  mkdirSync(work);
  writeFileSync(join(work, "note.txt"), "快照基线");
  const baseline = await js(`return app.takeSnapshot(${q(work)}, { skipPrune: true })`);
  const repo = dataFile(home1, `snapshots/${baseline.projectId}.git`);
  const started = join(repo, "filter-started"),
    release = join(repo, "filter-release");
  // 让真实 git add 等待测试放行，不依赖机器本身的文件系统速度。
  execFileSync("/usr/bin/git", [
    "--git-dir",
    repo,
    "config",
    "filter.slow-test.clean",
    'touch "$GIT_DIR/filter-started"; while test ! -f "$GIT_DIR/filter-release"; do sleep 0.1; done; cat',
  ]);
  appendFileSync(join(repo, "info/attributes"), "note.txt filter=slow-test\n"); // 项目自己的 .gitattributes 快照不理会
  writeFileSync(join(work, "note.txt"), "触发慢快照");
  const count = B.count("chat_send");
  B.on.chat_send = (m) => B.event("accepted", m.id);
  try {
    await js(`app.useC2.getState().newChat(); app.useC2.getState().setPick({ folder: ${q(work)} });`);
    await until("输入框可用", () => js('return !!document.querySelector(".composer textarea")'));
    await js(`const input = document.querySelector('.composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '快照慢时也发出');
      input.dispatchEvent(new Event('input', { bubbles: true }));`);
    await until("点发送", () =>
      js(`const btn = document.querySelector('.composer .inline-send:not(:disabled)');
      if (!btn) return false;
      btn.click(); return true;`),
    );
    await sees(/正在准备发送/, 2500);
    await until("Git 正在扫描", () => existsSync(started), 4000);
    assert.equal(B.count("chat_send"), count);
    await until("慢快照时消息仍发出", () => B.count("chat_send") === count + 1, 8000);
    assert.equal(B.last("chat_send").text, "快照慢时也发出");
    await sees(/工作区快照超时/);
  } finally {
    writeFileSync(release, "");
    delete B.on.chat_send;
  }
  const followup = await js(`return app.takeSnapshot(${q(work)}, { skipPrune: true })`);
  const snapshots = await js(`return app.listSnapshots(${q(work)})`);
  assert.deepEqual(snapshots.map((x) => x.id).sort(), [baseline.id, followup.id].sort());
  await js('app.useC2.getState().setPick({ folder: "" }); app.useC2.getState().newChat();');
});

test("停连原因：逐个触发，停下不再试，中文说清楚，手动能连回来", async () => {
  for (const [said, zh] of [
    ["this device is disabled", /登录已失效。要继续用/],
    ["this account has been blocked", /被拦下了/],
    ["this account moved to another computer", /连接已停止。要继续在这台用/],
    ["this device was signed out", /已被退出登录/],
  ]) {
    B.refuse = () => said;
    B.kick();
    await dialog(zh);
    await click("知道了");
    await noDialog();
    const n = B.hellos.length;
    await delay(3500);
    assert.equal(B.hellos.length, n, `${said}：停下后还在连`);
    assert.equal((await prefs()).connected, false);
    await sees(zh);
    B.refuse = () => null;
    await click("连接");
    await online();
    assert.equal(B.hellos.at(-1).takeover, true);
  }
  // 被自己的另一台电脑接手（官方 0.1.52）：停下，仍是登录状态，下次打开照常连；点一下回到这台
  B.refuse = () => "this account was signed in on another computer; this one is signed out";
  B.kick();
  await dialog(/仍保持登录/);
  {
    const n = B.hellos.length;
    await delay(3500);
    assert.equal(B.hellos.length, n, "被接手后还在连");
  }
  assert.equal((await prefs()).connected, true);
  B.refuse = () => null;
  await click("在这台电脑继续");
  await online();
  assert.equal(B.hellos.at(-1).takeover, true);
  // 在另一台电脑上用着：不停，一直试，条上说明怎么办
  B.refuse = (h) =>
    h.takeover ? null : "this account is online on another computer; connect here by hand to sign it out there";
  B.kick();
  await sees(/两台都保持登录/);
  const n = B.hellos.length;
  await until("还在重试", () => B.hellos.length > n);
  await click("重新连接");
  await online();
  // 登记没了：要新的激活码。新码用新身份登记（旧身份可能已被停用，登记不回来）；被拒就换回原来的身份
  const id = B.hellos.at(-1).device_id;
  const before = (await prefs()).connections[0].profile;
  let registeredAgain = false;
  B.refuse = (h) => {
    if (h.invite === "CODE-AGAIN") {
      registeredAgain = true;
      return null;
    }
    if (h.invite) return "unknown device — already used on 2026-11-02, by employee Ann";
    return registeredAgain ? null : "unknown device — an invite is required to register";
  };
  B.kick();
  await dialog(/登记已失效/);
  await js(`app.fill("激活码或加入码", ${q(long({ u: B.url, p: pin, c: "CODE-OLD" }))})`);
  await click("激活并连接");
  await dialog(/2026-11-02 已经被 ID「Ann」用过.*已换回这台电脑原来的身份/s);
  assert.notEqual(B.hellos.at(-1).device_id, id, "带新码要用新身份登记");
  {
    const c = (await prefs()).connections[0];
    assert.deepEqual([c.profile, "prevProfile" in c], [before, false]);
  }
  await js(`app.fill("激活码或加入码", ${q(long({ u: B.url, p: pin, c: "CODE-AGAIN" }))})`);
  await click("激活并连接");
  await until(
    "重新登记后用新设备身份连接",
    () => registeredAgain && !B.hellos.at(-1)?.invite && B.live?.readyState === 1,
  );
  await online();
  const fresh = B.hellos.at(-1).device_id;
  assert.notEqual(fresh, id);
  assert.equal(B.hellos.findLast((h) => h.invite === "CODE-AGAIN").device_id, fresh);
  {
    const c = (await prefs()).connections[0];
    assert.notEqual(c.profile, before);
    assert.equal("prevProfile" in c, false);
  }
  // 之后自动重连一直用新身份
  {
    const n = B.hellos.length;
    B.kick();
    await until("重连", () => B.hellos.length > n && B.live?.readyState === 1);
    await online();
  }
  assert.equal(B.hellos.at(-1).device_id, fresh);
  B.refuse = () => null;
  assert.deepEqual(leaks(home1, ["CODE-AGAIN", "CODE-OLD"]), []);
});

test("换地址：新地址连上就换过去；连不上三次换回来", async () => {
  B.send({ t: "endpoint", url: C.url, pin });
  await until("记下新地址", async () => (await prefs()).connections[0].prevUrl === B.url);
  await js("await app.conn.disconnect()");
  await js("await app.conn.connect()");
  await online();
  assert.equal(C.hellos.length, 1);
  const c = await until("丢掉旧地址", async () => {
    const x = (await prefs()).connections[0];
    return !x.prevUrl && x;
  });
  assert.deepEqual([c.url, "newFails" in c], [C.url, false]);
  C.send({ t: "endpoint", url: `wss://127.0.0.1:${dead}`, pin });
  await until("记下坏地址", async () => (await prefs()).connections[0].prevUrl === C.url);
  await js("await app.conn.disconnect()");
  await js("await app.conn.connect()");
  await until("用旧地址连回来", () => C.hellos.length === 2, 40_000);
  await online();
  const back = (await prefs()).connections[0];
  assert.deepEqual([back.url, "prevUrl" in back, "newFails" in back], [C.url, false, false]);
});

test("代理：连不上三次停下并打开连接设置，密码不落盘，清空后直连", async () => {
  await js(`await app.conn.saveLink({ proxy: "http://bob:PROXY-SECRET@127.0.0.1:${dead}" })`);
  await dialog(/代理连不上，已停止连接/, 40_000);
  await click("知道了");
  await noDialog();
  await until(
    "连接设置加载",
    async () => (await js('return document.getElementById("core-proxy")?.value')) === `http://bob@127.0.0.1:${dead}`,
  );
  await screenshot("connection", "#core-proxy");
  assert.deepEqual(leaks(home1, ["PROXY-SECRET"]), []);
  assert.ok(
    readdirSync(join(home1, "../keys")).some((f) => readFileSync(join(home1, "../keys", f), "utf8") === "PROXY-SECRET"),
    "密码应在凭据库里",
  );
  await js('await app.conn.saveLink({ proxy: "" }); await app.conn.connect(); app.useC2.getState().closeSettings()');
  await online();
});

test("账号：加错了切回原来的；加成功后来回切换，各用各的身份", async () => {
  const first = C.hellos.at(-1).device_id;
  A.refuse = () => "unknown device — no such invite";
  await js('app.conn.askKey("add")');
  await dialog(/添加账号/);
  await js(`app.fill("激活码或加入码", ${q(long({ u: A.url, p: pin, c: "CODE-BAD" }))})`);
  await click("添加并连接");
  await dialog(/没有这个激活码.*已切回原来的账号/s);
  await click("知道了");
  await online();
  assert.equal((await prefs()).connections.length, 1);
  assert.equal(C.hellos.at(-1).device_id, first);
  A.refuse = () => null;
  await js('app.conn.askKey("add")');
  await dialog(/添加账号/);
  await js(`app.fill("激活码或加入码", ${q(long({ u: A.url, p: pin, c: "CODE-TWO" }))})`);
  await click("添加并连接");
  await until(
    "新账号用登记的设备身份连到 A",
    () => A.hellos.at(-2)?.invite === "CODE-TWO" && !A.hellos.at(-1)?.invite && A.live?.readyState === 1,
  );
  await online();
  const two = (await prefs()).active,
    second = A.hellos.at(-1).device_id;
  assert.notEqual(second, first);
  for (let i = 0; i < 2; i++) {
    await js('await app.conn.switchTo("c1")');
    await online();
    assert.equal(C.hellos.at(-1).device_id, first);
    await until("C 的用量", async () => (await js("return app.useC2.getState().usage?.me")) === "me-C");
    await js(`await app.conn.switchTo(${q(two)})`);
    await online();
    assert.equal(A.hellos.at(-1).device_id, second);
    await until("A 的用量", async () => (await js("return app.useC2.getState().usage?.me")) === "me-A");
  }
  // Claude Code 设置和长期指令按账号存在服务器上：页面开着切账号，也要换成新账号的
  const win = () =>
    js(`const row = [...document.querySelectorAll('.set-pane select')].find((x) => [...x.options].some((o) => o.value === '750000'));
    return row ? { v: row.value, off: row.disabled } : null`);
  const cc = new Map([
    [A, { autoCompactWindow: 200000 }],
    [C, { autoCompactWindow: 300000 }],
  ]);
  for (const [s, values] of cc) {
    s.on.settings_get = () => s.send({ t: "settings", values });
    s.on.settings_set = (m) => {
      Object.assign(values, m.values);
      s.send({ t: "settings", values });
    };
    s.on.instructions_get = () => s.send({ t: "instructions", text: `指令-${s.name}` });
  }
  const pick = (v) =>
    js(`const el = [...document.querySelectorAll('.set-pane select')].find((x) => [...x.options].some((o) => o.value === '750000'));
    el.value = ${q(v)}; el.dispatchEvent(new Event('change', { bubbles: true }));`);
  await js('app.useC2.getState().openSettings("claude")');
  await until("A 的压缩阈值", async () => (await win())?.v === "200000");
  await js('await app.conn.switchTo("c1")');
  await online();
  await until("C 的压缩阈值", async () => (await win())?.v === "300000");
  await pick("400000");
  await until("存到 C", async () => cc.get(C).autoCompactWindow === 400000 && (await win())?.v === "400000");
  assert.equal(C.last("settings_set").values.autoCompactWindow, 400000);
  assert.equal(cc.get(A).autoCompactWindow, 200000);
  // 别处改了，重新打开就是新的
  cc.get(C).autoCompactWindow = 500000;
  await js("app.useC2.getState().closeSettings()");
  await until("设置关掉", async () => !(await win()));
  await js('app.useC2.getState().openSettings("claude")');
  await until("读到别处改的", async () => (await win())?.v === "500000");
  // 服务器不收：下拉框放开，值不变
  C.on.settings_set = () => C.event("error", "could not save the settings");
  await pick("100000");
  await until("拒绝后放开", async () => {
    const x = await win();
    return x?.v === "500000" && !x.off;
  });
  // 圆环的 100% 是自动压缩的触发点：阈值减 33k；没设是 150k；关掉自动压缩按 1M
  const ring = (want) =>
    until(`圆环 ${want}`, async () => (await js(`return document.querySelector('.meter-ring')?.textContent`)) === want);
  const save = (values) => js(`app.useC2.getState().saveCCSettings(${q(values)})`);
  C.on.settings_set = (m) => {
    Object.assign(cc.get(C), m.values);
    C.send({ t: "settings", values: cc.get(C) });
  };
  await js('app.useC2.getState().closeSettings(); app.useC2.setState({ error: "", context: 233000 })');
  await ring("50%"); // 500k
  await save({ autoCompactWindow: 300000 });
  await ring("87%");
  await js(`document.querySelector('.meter-ring').click()`);
  await sees(/233k \/ 267k[\s\S]*离自动压缩还有\s*34k[\s\S]*阈值选的是 300k/);
  await screenshot("context-ring");
  await js(`document.querySelector('.meter-ring').click()`);
  await save({ autoCompactWindow: null });
  await ring("100%");
  await save({ autoCompactEnabled: false });
  await ring("23%");
  await js("app.useC2.setState({ context: 0 })");
  // 不开设置页，重连后也会读
  const asked = C.count("settings_get");
  C.kick();
  await until("重连后读设置", () => C.count("settings_get") > asked);
  await online();
  await js('app.useC2.getState().openSettings("instructions")');
  const inst = (name) =>
    until(
      `${name} 的长期指令`,
      async () => (await js(`return document.querySelector('.set-pane .set-textarea')?.value`)) === `指令-${name}`,
    );
  await inst("C");
  await js(`await app.conn.switchTo(${q(two)})`);
  await online();
  await inst("A");
  for (const s of cc.keys()) for (const t of ["settings_get", "settings_set", "instructions_get"]) delete s.on[t];
  await js("app.useC2.getState().closeSettings()");
  await js('await app.conn.switchTo("c1")');
  await online();
  await js(`await app.conn.removeAccount(${q(two)})`);
  assert.deepEqual(
    (await prefs()).connections.map((c) => c.id),
    ["c1"],
  );
});

test("官方被打开就让开；拒绝接管不抢；同意后等它退出再连", async () => {
  let o = await openOfficial(home1);
  await sees(/官方 C2 Cloud 开着/);
  await until("断开", () => C.live === null || C.live.readyState !== 1);
  let n = C.hellos.length;
  await delay(4000);
  assert.equal(C.hellos.length, n, "让开后还在连");
  assert.equal(o.exitCode ?? o.signalCode, null, "不该动官方");
  // 官方先开着，再开 Urd：先问
  await shut();
  await open(home1);
  await dialog(/由 Urd 接管/);
  await click("先不接管");
  await sees(/官方 C2 Cloud 开着/);
  await delay(4000);
  assert.equal(C.hellos.length, n, "拒绝后还在连");
  assert.equal(o.exitCode ?? o.signalCode, null);
  // 核心自己也守着：界面绕过去直接 start 也不行
  await assert.rejects(js('await app.invoke("start")'), /退出官方/);
  await click("退出官方并接管");
  await online();
  await o.gone;
  assert.equal(C.hellos.length, n + 1);
  // 官方自己退出：只去掉提示，不抢连
  o = await openOfficial(home1);
  await sees(/官方 C2 Cloud 开着/);
  n = C.hellos.length;
  o.kill();
  await o.gone;
  await sees(/已断开。/, 15_000);
  await delay(2000);
  assert.equal(C.hellos.length, n);
  await click("连接");
  await online();
});

test("自动移动：写到一半被杀、落盘后丢确认，重开后都能对上，一份不多一份不少", async () => {
  const id = "00000000-0000-0000-0000-00000000000a",
    dir = join(home1, "Library/Application Support/com.c2ly.cloud/conversations/me-C");
  const pack = Buffer.from(
    `C2CONV1\n${JSON.stringify({ id, title: "旧对话", updated_at: 1000, created_at: 900, events: 1 })}\n[900,"user","你好"]\n${"x".repeat(900_000)}\n`,
  );
  const all = () => (existsSync(dir) ? readdirSync(dir) : []);
  const row = { id, title: "旧对话", created_at: 900, updated_at: 1000, running: false };
  // 只有一个对话，在「最近 20 个」里；这里看搬运本身，留在云端的个数设成 0
  await js("await app.writeParentPrefs({ keepRecent: 0 })");
  C.sessions = [row];
  C.usage = { move_min: 5 };
  let stall = true,
    lost = true,
    stored = [];
  C.on.conv_move = (m) =>
    C.event("conv_ready", { session: m.session, digest: sha(pack), size: pack.length }, m.session);
  C.on.conv_get = (m) => {
    if (stall && m.offset) return; // 第二块不给，停在写了一半
    const b = pack.subarray(m.offset, m.offset + 400_000);
    C.event(
      "conv_data",
      {
        session: m.session,
        offset: m.offset,
        data: b.toString("base64"),
        sum: sha(b),
        last: m.offset + b.length >= pack.length,
      },
      m.session,
    );
  };
  C.on.conv_stored = (m) => {
    stored.push(m.digest);
    if (m.digest !== sha(pack)) return C.event("conv_error", { session: m.session, error: "not the same" }, m.session);
    if (lost) return; // 收到了，回答丢了
    C.sessions = [];
    C.event("conv_cleared", { session: m.session }, m.session);
  };
  C.kick();
  await until("重连", () => C.live?.readyState === 1 && C.count("conv_get") >= 2, 40_000);
  assert.deepEqual(all(), [`${id}.part`]);
  await shut("SIGKILL");
  stall = false;
  await open(home1);
  await online();
  await until("重来并落盘", () => stored.length === 1, 40_000);
  assert.equal(stored[0], sha(pack));
  assert.deepEqual(all(), [`${id}.c2conv`]);
  assert.equal(C.sessions.length, 1, "没确认前服务器那份还在");
  await shut("SIGKILL");
  lost = false;
  const movesBefore = C.count("conv_move");
  await open(home1);
  await online();
  // 列表反复推送时，对账仍应按时执行。重复确认是幂等的。
  const flood = setInterval(() => C.send({ t: "chat_sessions", sessions: C.sessions }), 750);
  try {
    await until("重开后核对", () => stored.length >= 2 && C.sessions.length === 0, 30_000);
  } finally {
    clearInterval(flood);
  }
  assert.ok(stored.every((d) => d === sha(pack)));
  assert.equal(C.count("conv_move"), movesBefore, "落盘之后不应重新下载");
  assert.equal(sha(readFileSync(join(dir, `${id}.c2conv`))), sha(pack));
  await until("列表里是本机的", async () => {
    const l = await js("return app.useC2.getState().sessions");
    return l.length === 1 && l[0].id === id && l[0].local;
  });
  const gets = C.count("conv_move");
  await delay(3000);
  assert.equal(C.count("conv_move"), gets);
  // 服务器那份更新：本机的让位
  C.sessions = [{ ...row, updated_at: Math.floor(Date.now() / 1000) }];
  C.on.conv_stored = (m) => C.event("conv_error", { session: m.session, error: "changed since" }, m.session);
  C.kick();
  await until("删掉本机旧的", () => all().length === 0, 40_000);
  C.sessions = [];
  C.usage = {};
});

// 官方 8099b15：真核心把 usage.former 原样交给界面，界面调真的 conv_adopt 在磁盘上改名
test("账号搬过服务器：旧 ID 下的本机对话归到现在的账号，已有的不覆盖", async () => {
  const base = join(home1, "Library/Application Support/com.c2ly.cloud/conversations");
  const old = join(base, "m-0123456789ab"),
    now = join(base, "me-C");
  const pack = (id, text) =>
    Buffer.from(
      `C2CONV1\n${JSON.stringify({ id, title: text, updated_at: 1000, created_at: 900, events: 1 })}\n[900,"user",${q(text)}]\n`,
    );
  const moved = "00000000-0000-0000-0000-00000000000b",
    taken = "00000000-0000-0000-0000-00000000000c";
  mkdirSync(old, { recursive: true });
  mkdirSync(now, { recursive: true });
  writeFileSync(join(old, `${moved}.c2conv`), pack(moved, "旧服务器的对话"));
  writeFileSync(join(old, `${taken}.c2conv`), pack(taken, "旧服务器的同名"));
  writeFileSync(join(now, `${taken}.c2conv`), pack(taken, "本来就在"));
  C.usage = { former: ["m-0123456789ab"] };
  C.kick();
  await online();
  await until("归到现在的账号", () => existsSync(join(now, `${moved}.c2conv`)), 20_000);
  assert.equal(sha(readFileSync(join(now, `${moved}.c2conv`))), sha(pack(moved, "旧服务器的对话")));
  assert.equal(sha(readFileSync(join(now, `${taken}.c2conv`))), sha(pack(taken, "本来就在")), "同名的不该被盖掉");
  assert.deepEqual(readdirSync(old), [`${taken}.c2conv`], "没搬的留在原处");
  await until("列表里是本机的", async () =>
    (await js("return app.useC2.getState().sessions")).some(
      (c) => c.id === moved && c.local && c.title === "旧服务器的对话",
    ),
  );
  for (const id of [moved, taken]) await js(`await app.invoke("conv_remove", { account: "me-C", id: ${q(id)} })`);
  C.usage = {};
});

test("每日备份：一天一次，只留几份，断在半路不留残件，能原样送回去", async () => {
  const dir = join(box, "backups");
  mkdirSync(dir);
  for (const d of ["20261101", "20261102"]) writeFileSync(join(dir, `c2-backup-${d}-000000.tgz`), d);
  const data = Buffer.from(Array.from({ length: 1_200_000 }, (_, i) => (i * 7919) % 251)),
    name = "c2-backup-20261203-101500.tgz";
  let whole = true;
  C.on.local_backup = () => {
    for (let o = 0, n = 0; o < data.length; o += 400_000, n++) {
      if (!whole && n === 2) return C.event("lbackup_error", "the server is busy (memory)");
      C.event("lbackup_chunk", {
        name,
        seq: n,
        data: data.subarray(o, o + 400_000).toString("base64"),
        last: o + 400_000 >= data.length,
      });
    }
  };
  await js(`await app.writeParentPrefs({ backupDir: ${q(dir)}, backupKeep: 2 })`);
  whole = false;
  C.kick();
  await until("备份失败", () => js("return app.backup.useLocalBackup.getState().error"), 30_000);
  await until("残件清掉", () => readdirSync(dir).length === 2);
  whole = true;
  C.kick();
  await until("备份完成", () => C.last("local_backup_done"), 30_000);
  assert.deepEqual([C.last("local_backup_done").name, C.last("local_backup_done").size], [name, data.length]);
  assert.equal(sha(readFileSync(join(dir, name))), sha(data));
  await until("只留两份", () => q(readdirSync(dir).sort()) === q(["c2-backup-20261102-000000.tgz", name]));
  const n = C.count("local_backup");
  C.kick();
  await online();
  await delay(5000);
  assert.equal(C.count("local_backup"), n, "同一天又备份了");
  const parts = [];
  C.on.local_restore_chunk = (m) => {
    parts.push(m);
    if (m.last) C.event("lrestore_done", { restored: 3, present: 1 });
  };
  await js('app.useC2.getState().openSettings("cloud")');
  await sees(/2026-12-03 10:15/);
  await screenshot("backup", '[aria-label="从 2026-12-03 10:15 的备份恢复"]');
  await js(`document.querySelector('[aria-label="从 2026-12-03 10:15 的备份恢复"]').click()`);
  await dialog(/从这份备份恢复/);
  await click("恢复");
  await sees(/已恢复 3 个对话，1 个本来就在/);
  assert.deepEqual(
    parts.map((p) => p.seq),
    parts.map((_, i) => i),
  );
  assert.equal(sha(Buffer.concat(parts.map((p) => Buffer.from(p.data, "base64")))), sha(data));
  await js("app.useC2.getState().closeSettings()");
});

test("定时任务：到点发一次，刷新后不重复", async () => {
  C.on.chat_send = (m) => {
    C.event("accepted", m.id);
    C.event("started", "", "00000000-0000-0000-0000-00000000000b");
  };
  const now = new Date(),
    at = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  await js(
    `await app.auto.editSchedules(() => [{ id: "s1", n: "日报", v: "写一份日报", folder: "", at: ${q(at)}, days: "daily", on: true, last: "" }])`,
  );
  // 服务器 C 收到的每一条：挂了能看出是重复发还是没发
  const sends = () => C.got.filter((m) => m.t === "chat_send").map((m) => `${m.id} ${m.text}`);
  try {
    await until("到点触发", () => sends().length > 0, 50_000);
  } catch (e) {
    const task = corePrefs(home1)?.schedules?.find((s) => s.id === "s1");
    e.message += `；服务器 C 收到 ${sends().length} 条，计划 ${at}，当前 ${new Date().toTimeString()}，上次 ${task?.last}，状态 ${task?.run?.state}，原因 ${task?.run?.note}`;
    throw e;
  }
  assert.equal(sends().length, 1, `服务器 C 收到：${sends().join(" / ")}`);
  assert.equal(C.last("chat_send").text, "写一份日报");
  assert.match(corePrefs(home1).schedules[0].last, /^\d{4}-\d\d-\d\d$/);
  const previous = page;
  await js("setTimeout(() => location.reload(), 50)");
  await until("刷新回来", () => page && page !== previous);
  await online();
  await delay(35_000);
  assert.equal(sends().length, 1, `刷新后重复触发：${sends().join(" / ")}`);
  await js('app.useC2.getState().openSettings("schedules")');
  await sees(/新建定时任务/);
  await screenshot("schedules");
  await js("app.useC2.getState().closeSettings()");
});

test("从官方导入：先导入再请它退出，设置逐项一致，MCP 以官方为准，激活码不带过来", async () => {
  await shut();
  const exact = {
    consent: "exec",
    denyAsk: true,
    writesInFolder: true,
    net: false,
    hooks: true,
    askFirst: true,
    filesPlace: "pc",
    editor: "cursor",
    snippets: [{ n: "问好", v: "你好" }],
    lastFolder: "/tmp",
    model: "",
    effort: "",
    autoMove: false,
    pinned: ["x1"],
    backupKeep: 5,
    schedules: [
      { id: "s9", n: "周报", v: "写周报", folder: "", at: "03:00", days: "weekdays", on: false, last: "2026-11-30" },
    ],
    autoConnect: true,
    wait: 30,
  };
  official.prefs = {
    ...exact,
    active: "c2",
    connected: true,
    folders: ["/tmp"],
    proxy: "",
    me: { c2: "me-B" },
    backupDir: "",
    keepRunning: false,
    exportWork: false,
    connections: [
      {
        id: "c2",
        name: "老账号",
        url: B.url,
        pin,
        root: "",
        profile: "old",
        joined: true,
        invites: ["IMPORT-SECRET-1"],
        inviteText: "IMPORT-SECRET-2",
      },
    ],
    mcp: [
      { name: "keep", command: "/bin/echo", args: [], env: { TOKEN: "IMPORTED-MCP-SECRET" } },
      { name: "dropped", command: "/bin/echo", args: [], env: {} },
    ],
  };
  // 官方在用的身份；这边已经删过一个 MCP、自己加过一个
  mkdirSync(join(home2, "../keys"), { recursive: true });
  const seed = Buffer.alloc(32, 9);
  writeFileSync(join(home2, "../keys/com.c2ly.cloud.device_key_old"), seed.toString("base64"));
  mkdirSync(join(home2, "Library/Application Support/C2Refresh"), { recursive: true });
  writeFileSync(
    dataFile(home2, "mcp.json"),
    q({
      servers: [{ name: "mine", command: "/bin/echo", args: [], env: { TOKEN: "LEGACY-MCP-SECRET" } }],
      gone: ["dropped"],
    }),
  );
  const o = await openOfficial(home2),
    n = B.hellos.length;
  await open(home2);
  await click("我已阅读并同意");
  await dialog(/会先把官方里的账号/);
  assert.equal(official.reads, 0);
  assert.equal(o.exitCode ?? o.signalCode, null);
  await click("导入并接管");
  await sees(/请在 C2 Cloud 的窗口里点「允许」/);
  await until("申请配对", () => official.allow);
  assert.equal(o.exitCode ?? o.signalCode, null, "还没允许就动了官方");
  official.allow();
  await dialog(/千万别勾「删除应用数据」/);
  await click("知道了");
  await online();
  await o.gone;
  assert.deepEqual(official.pairs, [{ t: "pair", token: "tok", name: "Urd Desktop", scope: "full" }]);
  assert.equal(readFileSync(join(home2, "../keys", `com.c2desktop.app.bridge.${KERNEL}`), "utf8"), official.key);
  assert.equal(B.hellos.length, n + 1);
  assert.equal(B.hellos.at(-1).invite, undefined);
  const p = corePrefs(home2);
  for (const k of Object.keys(exact)) assert.deepEqual(p[k], exact[k], k);
  assert.deepEqual([p.active, p.connections[0].profile, p.folders, p.me], ["c2", "old", ["/tmp"], { c2: "me-B" }]);
  assert.deepEqual((await js("return app.useC2.getState().prefs.mcp.map((m) => m.name)")).sort(), ["dropped", "keep"]);
  assert.deepEqual(leaks(home2, [official.key, "IMPORT-SECRET", "IMPORTED-MCP-SECRET", "LEGACY-MCP-SECRET"]), []);
  const mcpFile = JSON.parse(readFileSync(dataFile(home2, "mcp.json"), "utf8"));
  assert.equal(typeof mcpFile.sealedV1, "string");
  // 之后以这边的为准：官方那份变了也不跟
  official.prefs.consent = "all";
  await shut();
  await open(home2);
  await online();
  assert.equal((await prefs()).consent, "exec");
  assert.equal(official.reads, 1);
  await until("加密的 MCP 配置已读回", async () => {
    const mcp = await js("return app.useC2.getState().prefs.mcp");
    return (
      mcp.some((m) => m.name === "keep" && m.env.TOKEN === "IMPORTED-MCP-SECRET") &&
      mcp.some((m) => m.name === "dropped") &&
      !mcp.some((m) => m.name === "mine")
    );
  });
});

await run("core", tests, { chain: true });
