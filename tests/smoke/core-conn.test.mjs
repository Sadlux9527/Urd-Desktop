// 内置核心的判断逻辑：激活码、停连原因、换地址、从官方导入、定时任务。不联网、不碰核心。
import assert from "node:assert/strict";
import { test } from "node:test";
import { translateServerText } from "../../src/cloud/server-text.ts";
import {
  HOME_SERVER,
  inviteWhy,
  isCardKey,
  movedInvite,
  parseInvite,
  parseKey,
  whyText,
} from "../../src/core/invite.ts";
import { LOST_WHY, onEndpoint, onStatus, PROXY_WHY } from "../../src/core/conn-state.ts";
import { importOfficial } from "../../src/core/official.ts";
import { nextRun, scheduleDue } from "../../src/core/schedule.ts";

const long = (v) => "c2ly1." + Buffer.from(JSON.stringify(v)).toString("base64url");
const A = { u: "wss://a.test:1", p: "aa", c: "CODE-A" },
  B = { u: "wss://b.test:2", p: "bb", a: "wss://b.test/link", c: "CODE-B" };
const rec = (o = {}) => ({ id: "c1", name: "甲", url: A.u, pin: A.p, profile: "", joined: true, ...o });
const rejected = (why) => `error|server rejected the device: ${why}`;

test("四种激活码都认得，乱填的不认", () => {
  assert.deepEqual(parseInvite(" abcd-12ef "), { ...HOME_SERVER, c: "ABCD-12EF" });
  assert.deepEqual(parseInvite("abcd12ef"), { ...HOME_SERVER, c: "ABCD-12EF" });
  assert.deepEqual(parseInvite(long(B).replace(/(.{20})/g, "$1\n")), B); // 邮件里折了行
  assert.equal(parseKey("ABCD-EFGH-1234-5678").card, true);
  assert.equal(parseKey(long(A)).card, false);
  assert.equal(isCardKey(long(A)), false);
  for (const bad of ["", "你好", "abc", "c2ly1.坏的", long({ u: "http://x", c: "x" }), long({ u: A.u })])
    assert.equal(parseKey(bad), null, bad);
});

test("码属于另一台服务器：跟过去一次，指回自己的不跟", () => {
  const detail = `unknown device — this invite is for another server: ${long(B)}`;
  assert.deepEqual(movedInvite(detail, A.u), B);
  assert.equal(movedInvite(detail, B.u), null);
  const step = onStatus(rejected(detail), rec({ joined: undefined }), 0);
  assert.equal(step.act, "again");
  assert.deepEqual(step.patch, { url: B.u, pin: B.p, alt: B.a });
  assert.equal(step.invite.c, "CODE-B");
});

test("激活码没被接受：每种原因都有中文说法", () => {
  for (const [said, zh] of [
    ["already used on 2026-11-02, by employee Ann", /2026-11-02 已经被 ID「Ann」用过/],
    ["already used on 2026-11-02", /2026-11-02 已经用过/],
    ["this code was replaced by a newer one", /换成新码了/],
    ["no such invite", /没有这个激活码/],
    ["this invite expired on 2026-11-02 without being used", /2026-11-02 已过期/],
    ["something new", /没有接受这个激活码/],
  ]) {
    const why = inviteWhy(`unknown device — ${said}`);
    assert.match(why, zh);
    const step = onStatus(rejected(`unknown device — ${said}`), rec({ joined: undefined }), 0);
    assert.deepEqual([step.act, step.open, step.forget, step.why], ["stop", "key", true, why]);
  }
});

test("再试也没用的几种停下并说清原因", () => {
  for (const [said, zh] of [
    ["this device is disabled", /登录已失效。要继续用/],
    ["this account has been blocked on this computer", /被拦下了/],
    ["this employee moved to another computer", /连接已停止。要继续在这台用.*重新激活当前账号/],
    ["this device was signed out", /已被退出登录/],
    ["this computer was blocked: the account's own computer connected; ask your administrator", /这台电脑被拦下了/],
    ["protocol mismatch: server 3, client 2", /版本对不上.*更新 Urd/],
  ]) {
    const step = onStatus(rejected(said), rec(), 0);
    assert.equal(step.act, "stop", said);
    assert.match(step.tell, zh);
  }
  const lost = onStatus(rejected("unknown device — an invite is required to register"), rec(), 0);
  assert.deepEqual([lost.act, lost.open, lost.why, lost.patch], ["stop", "key", LOST_WHY, { needInvite: true }]);
});

// 上游 0.1.52：一个账号两台电脑都保持登录，轮流在线。被另一台接手的这台没被登出
test("被自己另一台电脑接手：停下但仍算登录，下次打开照常连，可以一键回到这台", () => {
  const step = onStatus(rejected("this account was signed in on another computer; this one is signed out"), rec(), 0);
  assert.equal(step.act, "stop");
  assert.equal(step.back, true);
  assert.match(step.why, /另一台电脑上用了.*仍保持登录/);
  assert.equal(step.tell, undefined); // 不弹「已停止连接」，换成能一键回来的那个
  assert.equal(step.open, undefined);
  assert.equal(step.patch, undefined); // 不动登记状态，不要激活码
  // 只是自动重连被拒（另一台正在线）：照旧显示原因、继续试
  const busy = onStatus(
    rejected("this account is online on another computer; connect here by hand to sign it out there"),
    rec(),
    0,
  );
  assert.equal(busy.act, undefined);
  assert.match(busy.why, /点「连接」就换到这台.*两台都保持登录/);
});

test("网断了一直重试；代理连不上三次才停；连上就清零", () => {
  const net = onStatus("error|the server could not be reached", rec(), 0);
  assert.equal(net.act, undefined);
  assert.match(net.why, /会自动重试/);
  let fails = 0,
    step;
  for (const act of [undefined, undefined, "stop"]) {
    step = onStatus("error|the proxy refused the connection (407)", rec(), fails);
    assert.equal(step.act, act);
    fails = step.proxyFails;
  }
  assert.deepEqual([step.tell, step.open], [PROXY_WHY, "conn"]);
  assert.equal(onStatus("online", rec(), 2).proxyFails, 0);
});

test("刚加的账号没成功就去掉，切回原来的；成功了就转正", () => {
  const added = rec({ id: "c9", joined: undefined, from: "c1", joinName: "乙" });
  assert.equal(onStatus(rejected("unknown device — no such invite"), added, 0).act, "drop");
  const on = onStatus("online", added, 0);
  assert.equal(on.patch.joined, true);
  assert.ok("from" in on.patch && on.patch.from === undefined && "joinName" in on.patch);
  assert.equal(on.forget, true);
});

test("已登记账号本次带登录码被拒：停止重试、清码并提示整理后的原因", () => {
  const step = onStatus(rejected("unknown device — no such invite"), rec(), 0, true);
  assert.deepEqual([step.act, step.open, step.forget], ["stop", "key", true]);
  assert.match(step.why, /没有这个激活码/);
  assert.doesNotMatch(step.why, /unknown device|c2ly1\./);
});

// 换电脑再换回来：这台的旧身份已被停用，重新激活要用新身份登记（对照官方 b389cc6 app.js:3340、:442）
test("重新激活用新身份：登记成功就丢掉旧身份，被拒就换回旧身份并说明原因", () => {
  const trying = rec({ profile: "p2", prevProfile: "" });
  const on = onStatus("online", trying, 0, true);
  assert.ok("prevProfile" in on.patch && on.patch.prevProfile === undefined);
  assert.equal("profile" in on.patch, false);
  const no = onStatus(rejected("unknown device — already used on 2026-11-02"), trying, 0, true);
  assert.deepEqual([no.act, no.open, no.forget], ["stop", "key", true]);
  assert.deepEqual(no.patch, { profile: "", prevProfile: undefined });
  assert.match(no.why, /2026-11-02 已经用过.*已换回这台电脑原来的身份/);
  // 码属于另一台服务器：带着新身份跟过去，不换回
  const moved = onStatus(rejected(`unknown device — this invite is for another server: ${long(B)}`), trying, 0, true);
  assert.equal(moved.act, "again");
  assert.equal("profile" in moved.patch, false);
});

test("带码遇到跨服务器重定向仍按原流程跟过去", () => {
  const detail = `unknown device — this invite is for another server: ${long(B)}`;
  const step = onStatus(rejected(detail), rec(), 0, true);
  assert.equal(step.act, "again");
  assert.equal(step.invite.c, B.c);
});

test("换地址：新地址成功后丢掉旧的，失败三次换回旧的", () => {
  const next = onEndpoint({ url: B.u, pin: B.p, alt: B.a }, rec());
  assert.deepEqual(next, { url: B.u, pin: B.p, alt: B.a, prevUrl: A.u, prevPin: A.p });
  assert.equal(onEndpoint({ url: A.u, pin: A.p }, rec()), null);
  assert.equal(onEndpoint({ url: "http://x" }, rec()), null);
  // 核心自己用旧地址重连上的，不算新地址成功
  assert.ok(!("prevUrl" in onStatus("online", rec(next), 0).patch));
  let c = rec({ ...next, newFails: 0 });
  assert.ok("prevUrl" in onStatus("online", c, 0).patch);
  for (const n of [1, 2]) {
    const s = onStatus("error|the server could not be reached", c, 0);
    assert.deepEqual([s.patch, s.act], [{ newFails: n }, undefined]);
    c = { ...c, ...s.patch };
  }
  const back = onStatus("error|connection timed out", c, 0);
  assert.equal(back.act, "again");
  assert.deepEqual([back.patch.url, back.patch.pin], [A.u, A.p]);
});

test("连不上的原因是中文", () => {
  assert.match(whyText("server refused login: this device is disabled"), /登录已失效/);
  assert.match(whyText("server refused login: this account is online on another computer"), /点「连接」就换到这台/);
  assert.match(whyText("the server could not prove who it is: its certificate is not the pinned one"), /证书对不上/);
  assert.equal(whyText(""), "");
});

test("从官方导入：逐项带过来，激活码剔掉，使用官方值", () => {
  const official = {
    active: "c2",
    connected: true,
    autoConnect: false,
    wait: 30,
    proxy: " http://u:PW@h:1 ",
    connections: [
      { id: "c1", name: "甲", url: A.u, pin: A.p, invite: "SECRET1", invites: ["SECRET2"] },
      {
        id: "c2",
        name: "乙",
        url: B.u,
        pin: B.p,
        alt: B.a,
        root: "/w",
        profile: "p2",
        joined: true,
        inviteText: "SECRET3",
      },
      {
        id: "c3",
        name: "换身份换到一半",
        url: A.u,
        pin: A.p,
        profile: "new",
        prevProfile: "old",
        pending: "SECRET4",
        joined: true,
      },
      { id: "c4", name: "没登记成功", url: A.u, pin: A.p, profile: "p4", from: "c1" },
    ],
    folders: ["/a", "/b"],
    consent: "exec",
    denyAsk: true,
    writesInFolder: true,
    net: false,
    hooks: true,
    keepRunning: true,
    askFirst: true,
    place: "cloud",
    filesPlace: "pc",
    exportWork: true,
    desktop: true,
    editor: "cursor",
    snippets: [{ n: "问好", v: "你好" }],
    lastFolder: "/b",
    model: "m",
    effort: "high",
    me: { c2: "me2", gone: "x" },
    autoMove: false,
    pinned: ["x1"],
    backupDir: "/bk",
    backupKeep: 99,
    backupDay: "20261201",
    schedules: [
      { id: "s1", n: "日报", v: "写日报", folder: "/a", at: "09:30", days: "weekdays", on: true, last: "2026-12-02" },
    ],
    mcp: [{ name: "one", command: "x" }],
  };
  const { prefs, proxy, mcp } = importOfficial(official);
  assert.ok(!/SECRET|PW/.test(JSON.stringify(prefs)));
  assert.equal(proxy, "http://u:PW@h:1");
  assert.deepEqual(mcp, official.mcp);
  for (const k of [
    "active",
    "connected",
    "autoConnect",
    "wait",
    "consent",
    "denyAsk",
    "writesInFolder",
    "net",
    "hooks",
    "keepRunning",
    "askFirst",
    "filesPlace",
    "exportWork",
    "desktop",
    "editor",
    "snippets",
    "lastFolder",
    "model",
    "effort",
    "autoMove",
    "pinned",
    "backupDir",
    "backupDay",
    "schedules",
  ]) {
    assert.deepEqual(prefs[k], official[k], k);
  }
  assert.equal(prefs.place, undefined); // 官方 0.1.49 起不记云端还是本机
  assert.equal(prefs.backupKeep, 30);
  assert.deepEqual(prefs.me, { c2: "me2" });
  assert.deepEqual(prefs.folders, ["/a", "/b", "/w"]);
  assert.deepEqual(
    prefs.connections.map((c) => [c.id, c.profile, c.joined]),
    [
      ["c1", "", true],
      ["c2", "p2", true],
      ["c3", "old", true],
    ],
  );
});

test("定时任务：到点两小时内跑一次，工作日、关掉的、今天跑过的不跑", () => {
  const s = { id: "s", n: "x", v: "做事", at: "09:00", days: "weekdays", on: true, last: "" };
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m); // 2026-12-03 是周四
  assert.equal(scheduleDue(s, at(3, 8, 59)), false);
  assert.equal(scheduleDue(s, at(3, 9)), true);
  assert.equal(scheduleDue(s, at(3, 10, 59)), true);
  assert.equal(scheduleDue(s, at(3, 11)), false);
  assert.equal(scheduleDue(s, at(5, 9)), false);
  assert.equal(scheduleDue({ ...s, days: "daily" }, at(5, 9)), true);
  assert.equal(scheduleDue({ ...s, last: "2026-12-03" }, at(3, 9)), false);
  assert.equal(scheduleDue({ ...s, last: "2026-12-02" }, at(3, 9)), true);
  for (const off of [{ on: false }, { v: " " }, { at: "" }])
    assert.equal(scheduleDue({ ...s, ...off }, at(3, 9)), false);
});

// 原话抄自 c2-cloud-client c4f1b6e docs/limits-errors.md
test("文档里列出的对话和并发错误都有中文", () => {
  for (const said of [
    "the message is too long (400 KB at most); send the text as a file",
    "at most 6 images per message",
    "images must be PNG, JPEG, GIF or WebP",
    "an image is larger than 5 MB; send a smaller one",
    "unknown model name",
    "3 conversations are already working (your limit); wait for one or stop it first",
    "the model or effort can change once Claude has finished this turn",
    "this conversation is working on another of your computers; stop it there first",
    "no such conversation",
    "this device has used its 24 h budget ($5 of $5)",
    "the server is busy (memory); try again in a moment",
    "Claude is no longer waiting for this answer",
    "too many messages are waiting for the update to finish; send this again in a moment",
    "busy: the same request is still running; try again when it ends",
    "device already has an active session",
    "signature verification failed (this server needs C2 Cloud 0.1.47 or later)",
  ])
    assert.match(translateServerText(said), /[一-鿿]/, said);
});

// 原话抄自 c2-cloud-client 00a1c85 docs/limits-errors.md「使用规则」
test("使用规则的每种原因都翻成各自的中文，不落到「公司禁用词」", () => {
  for (const [why, zh] of [
    ["asking to get around Claude's safety rules", "试图绕过安全规则"],
    ["sexual content", "色情内容"],
    ["model distillation or collecting training data", "模型蒸馏或采集训练数据"],
    ["relaying or sharing the account", "中转或共享账号"],
    ["conversations started in bulk by a script", "脚本批量开对话"],
    ["a word the company does not allow", "公司禁用词"],
  ]) {
    const warned = translateServerText(
      `this message was blocked: it breaks the company's usage rules (${why}). Warning 1 of 3: at 3 your use is paused`,
    );
    assert.match(warned, new RegExp(`（${zh}）.*警告 1/3`), warned);
    const paused = translateServerText(`your use is paused for breaking the company's usage rules (${why})`);
    assert.match(paused, new RegExp(`（${zh}）`), paused);
  }
  assert.match(
    translateServerText("too many new conversations in an hour; wait before starting another"),
    /一小时内新开的对话太多/,
  );
});

test("定时任务的下次运行时间：和到点的规则一致", () => {
  const s = { id: "s", n: "x", v: "做事", at: "09:00", days: "weekdays", on: true, last: "" };
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m); // 2026-12-03 是周四，12-05、12-06 是周末
  const when = (task, now) => nextRun(task, now)?.getTime() ?? null;
  assert.equal(when(s, at(3, 8)), at(3, 9).getTime()); // 今天还没到点
  assert.equal(when(s, at(3, 10)), at(3, 9).getTime()); // 错过两小时内，马上补跑的就是今天这次
  assert.equal(when({ ...s, last: "2026-12-03" }, at(3, 8)), at(4, 9).getTime()); // 今天已经跑过（立即运行过）
  assert.equal(when(s, at(3, 12)), at(4, 9).getTime()); // 今天错过太久
  assert.equal(when(s, at(4, 12)), at(7, 9).getTime()); // 周五过了点，下一次是周一
  assert.equal(when({ ...s, days: "daily" }, at(4, 12)), at(5, 9).getTime());
  for (const off of [{ on: false }, { v: " " }, { at: "" }]) assert.equal(when({ ...s, ...off }, at(3, 8)), null);
});

for (const [said, chinese] of [
  ["nothing answers on port 3000 in your cloud computer", "云端电脑的 3000 端口没有服务响应。"],
  ["your cloud computer is not running", "云端电脑没有运行：先开一个云端对话或终端，再转发端口。"],
  [
    "too many connections are open through forwarded ports",
    "通过端口转发同时打开的连接太多（上限 32 条），先关掉一些页面。",
  ],
  ["ports below 1024 are not forwarded", "不能转发低于 1024 的云端端口。"],
  ["forwarding ports is turned off on this server", "这台服务器已关闭端口转发。"],
  ["the server did not answer", "服务器没有回应，请稍后再试。"],
  ["the connection to the server was lost", "与服务器的连接已断开。"],
  ["port 3000 is not free on this computer (Address already in use)", "本机的 3000 端口已被占用。"],
]) {
  test(`端口转发报错翻译：${said}`, () => {
    assert.equal(translateServerText(`port_forward: ${said}`), chinese);
  });
}

// 其他助手（官方 c2-cloud-client f858fc3 docs/chat.md 第 8 节）：名字照原样，不从前一句里吞字
test("其他助手的报错：名字照原样翻，前面别的句子不算进名字", () => {
  assert.equal(
    translateServerText("ChatGPT (Codex) is not offered on this server"),
    "这台服务器没有开放 ChatGPT (Codex)。",
  );
  assert.equal(
    translateServerText("Gemini is not signed in: open the app to sign in"),
    "Gemini 还没有登录：到设置 → 云端与登录里登录。",
  );
  assert.equal(
    translateServerText("chat_send: ChatGPT (Codex) is not signed in: x"),
    "ChatGPT (Codex) 还没有登录：到设置 → 云端与登录里登录。",
  );
  assert.equal(
    translateServerText("this is only available in a conversation with Claude"),
    "这个操作只有 Claude 的对话能用。",
  );
  const other = "Failed. Foo is not signed in";
  assert.equal(translateServerText(other), other);
});
