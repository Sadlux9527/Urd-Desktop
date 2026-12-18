// 对话主流程端到端：真程序 + 本机假服务器。每个场景用自己的 HOME 和服务器，可以单独跑。
// 用法（仅 macOS）：node tests/smoke/chat-e2e.mjs <coretest 可执行文件> [只跑名字含这个词的场景]
// 服务器的回答照真实协议写；真服务器改了协议这里发现不了，发版前仍要用真账号收发一次。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  box,
  boot,
  chats,
  click,
  dialog,
  exitCode,
  js,
  noDialog,
  online,
  open,
  q,
  run,
  sees,
  serveAgents,
  server,
  shut,
  until,
} from "./harness.mjs";

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const rows = (sel) => js(`return app.chat.rows(${q(sel ?? ".chat")})`);
const steps = (sel) => js(`return app.chat.steps(${q(sel ?? ".chat")})`);
const said = async (sel) => (await rows(sel)).filter(([who]) => who === "问" || who === "答").map(([, t]) => t);
const pick = (title) =>
  until(`点开「${title}」`, async () => {
    await js(`app.chat.pick(${q(title)})`);
    return true;
  });
const shows = (text, sel, ms) =>
  until(`界面上有「${text}」`, async () => (await said(sel)).some((t) => t.includes(text)), ms);
/** 回答显示出来不等于这一轮做完：服务器上没有还在跑的，界面上也没有「正在写」，才能切会话或断线 */
const settled = () =>
  until("这一轮真正结束", () =>
    js(`
  const st = app.useC2.getState(), current = st.sessions.find((v) => v.id === st.current);
  const last = st.items.at(-1);
  return current && !current.running && last?.k === 'ai' && !last.streaming && !!last.turnStats
    && !document.querySelector(".chat .working, .chat .streaming")`),
  );
const send = async (text, pane = ".primary-pane") => {
  await until("打字", async () => {
    await js(`app.chat.type(${q(text)}, ${q(pane)})`);
    return true;
  });
  await until("点发送", async () => {
    await js(`app.chat.submit(${q(pane)})`);
    return true;
  });
};
/** 文件夹、服务器、对话、打开程序 */
async function scene(name, { folder = false, prefs = {}, ...opt } = {}) {
  const s = await server(name),
    c = chats(s, opt),
    work = join(box, name, "home/work");
  if (folder) mkdirSync(work, { recursive: true });
  return { s, c, work, start: () => boot(name, s, folder ? { folders: [work], lastFolder: work, ...prefs } : prefs) };
}
/** 滚到顶，点「加载更早的内容」，看原来那条还在不在原处 */
async function older(page, sel = ".chat") {
  const before = await js(`
    const el = app.chat.box(${q(sel)}); el.scrollTop = 0; el.dispatchEvent(new Event('scroll'));
    await new Promise((ok) => setTimeout(ok, 300));
    const mark = [...el.querySelectorAll('.m.user')].find((x) => x.getBoundingClientRect().top > el.getBoundingClientRect().top);
    window.__mark = mark; return { text: mark.querySelector('.bubble').textContent, top: mark.getBoundingClientRect().top, rows: app.chat.rows(${q(sel)}).length }`);
  await js(`document.querySelector(${q(`${sel} .more`)}).click()`);
  await until(`第 ${page} 页`, async () => (await rows(sel)).length > before.rows);
  await delay(400);
  const after = await js(
    'return { text: window.__mark.isConnected && window.__mark.querySelector(".bubble").textContent, top: window.__mark.getBoundingClientRect().top }',
  );
  assert.equal(after.text, before.text, "原来那条还在，没有整列重建");
  assert.ok(
    Math.abs(after.top - before.top) < 12,
    `翻第 ${page} 页时画面跳了 ${Math.round(after.top - before.top)} 像素`,
  );
}
const turns = (n, name = "") =>
  Array.from({ length: n }, (_, i) => [
    ["user", `${name}第 ${i + 1} 问`],
    ["tool_call", `exec({"command":"echo ${i + 1}"})`],
    ["tool_result", `输出 ${i + 1}`],
    ["text", `${name}第 ${i + 1} 答。\n\n${"这是一段要占几行的回答。".repeat(1 + ((i * 7) % 12))}`],
    ["mark", `m-${i + 1}`],
    ["stats", { ms: 1000, output: 9, context: 9000 }],
  ]).flat();

test("发一条消息：边写边显示，工具真的在这台电脑上跑，重新打开内容一致", async () => {
  const { s, c, work, start } = await scene("send", { folder: true });
  const home = await start();
  const answer =
    "已经写好了。\n\n- 文件名是 **hello.txt**\n- 里面有一行字\n\n```sh\ncat hello.txt\n```\n\n还要改什么，直接说。";
  let go;
  const half = new Promise((ok) => {
    go = ok;
  });
  c.reply = async (v) => {
    for (const t of ["先写", "文件，", "再看一眼"]) {
      c.say(v, "thinking_delta", t);
      await delay(20);
    }
    c.say(v, "thinking", "先写文件，再看一眼");
    c.say(v, "tool_call", 'exec({"command":"echo 你好 > hello.txt; cat hello.txt"})');
    const r = await s.call("exec", { command: "echo 你好 > hello.txt; cat hello.txt" }, work);
    c.say(v, "tool_result", r.result?.stdout ?? q(r));
    await c.write(v, answer, { cut: 20 });
    await half;
    await c.write(v, answer, { from: 20 });
    c.done(v);
  };
  await send("写一个 hello.txt");
  await shows("已经写好了");
  const now = await said();
  assert.equal(now[0], "写一个 hello.txt");
  assert.ok(!now[1].includes("直接说"), "还没写完的部分不该出现");
  assert.equal(await js('return !!document.querySelector(".chat .m.ai.streaming")'), true);
  go();
  await shows("还要改什么，直接说。");
  await until("这一轮结束", () => js('return !document.querySelector(".chat .working, .chat .streaming")'));
  assert.equal(s.last("chat_send").folder, work);
  assert.equal(readFileSync(join(work, "hello.txt"), "utf8"), "你好\n");
  const seen = {
    rows: await rows(),
    steps: await steps(),
    bullets: await js('return document.querySelectorAll(".chat .prose li").length'),
  };
  assert.equal(seen.rows.length, 3);
  assert.equal(seen.bullets, 2);
  assert.deepEqual(
    seen.steps.map(([, out]) => out),
    ["先写文件，再看一眼", "你好"],
  );
  await shut();
  await open(home);
  await online();
  await pick("写一个 hello.txt");
  await shows("直接说");
  assert.deepEqual(
    {
      rows: await rows(),
      steps: await steps(),
      bullets: await js('return document.querySelectorAll(".chat .prose li").length'),
    },
    seen,
  );
});

test("授权卡：拒绝后文件没有生成；允许后内容正确", async () => {
  const { s, c, work, start } = await scene("consent", { folder: true, prefs: { consent: "all" } });
  c.add(
    "c-1",
    "写文件",
    [
      ["user", "写"],
      ["text", "好"],
    ],
    { folder: work, running: true },
  );
  await start();
  await pick("写文件");
  const file = join(work, "note.txt");
  const no = s.call("fs_write", { path: "note.txt", text: "不该有" }, work);
  await sees(/Claude 想要写入文件[\s\S]*note\.txt/);
  assert.equal(existsSync(file), false);
  await click("拒绝");
  assert.ok((await no).error, "服务器应收到拒绝");
  assert.equal(existsSync(file), false);
  await until("卡片收起", () => js('return !document.querySelector(".ask")'));
  const yes = s.call("fs_write", { path: "note.txt", text: "第一行\n第二行\n" }, work);
  await sees(/Claude 想要写入文件/);
  assert.equal(existsSync(file), false);
  await click("允许");
  assert.equal((await yes).error, undefined);
  assert.equal(readFileSync(file, "utf8"), "第一行\n第二行\n");
});

test("回答到一半断网：重连后接着收，不重复也不缺字", async () => {
  const { s, c, start } = await scene("drop");
  const one = "第一段已经收完。",
    two = "第二段写到一半就断了，重连以后要接着写完，一个字都不能少。",
    three = "第三段是重连以后才写的。";
  let go;
  const back = new Promise((ok) => {
    go = ok;
  });
  c.reply = async (v) => {
    c.say(v, "tool_call", 'fs_read({"path":"a.txt"})');
    c.say(v, "tool_result", "甲");
    await c.write(v, one);
    await c.write(v, two, { cut: 8 });
    await until("半段到了界面上", () => said().then((t) => t.some((x) => x.includes("第二段写到"))));
    s.kick();
    // 断着的时候服务器照样往下做
    await c.write(v, two, { from: 8, gap: 0 });
    c.say(v, "tool_call", 'fs_read({"path":"b.txt"})');
    c.say(v, "tool_result", "乙");
    await back;
    await c.write(v, three);
    c.done(v);
  };
  await start();
  await send("说三段");
  await until("重连", () => s.hellos.length === 2 && s.live);
  await online();
  await shows(two);
  go();
  await shows(three);
  await until("这一轮结束", () => js('return !document.querySelector(".chat .working, .chat .streaming")'));
  assert.deepEqual(await said(), ["说三段", one, two, three]);
  assert.deepEqual(
    (await steps()).map(([, out]) => out),
    ["甲", "乙"],
  );
  assert.equal(s.count("chat_send"), 1, "同一条消息只发一次");
});

test("消息没送到：连接假死时看得到还在送，重连中写的等连上自动发，都只到一次", async () => {
  const { s, c, start } = await scene("lost");
  c.reply = async (v) => {
    await c.write(v, `收到第 ${s.got.filter((m) => m.t === "chat_send").length} 条`);
    c.done(v);
  };
  await start();
  await send("第一条");
  await shows("收到第 1 条");
  // 对面不读也不回，连接看着还在
  s.live.pause();
  await send("假死时发的");
  await sees(/假死时发的\s+.*(服务器还没回话|连上后自动重发)/, 5000);
  await shows("收到第 2 条", undefined, 30_000);
  assert.equal(s.hellos.length, 2, "查出断线后重连了");
  // 服务器暂时不让登录，核心一直在试
  s.refuse = () => "this device already has an active session";
  s.kick();
  await until("掉线", () => js('return app.useC2.getState().status !== "online"'));
  await send("重连中写的");
  await sees(/重连中写的\s+.*连上后自动发出/);
  assert.equal(s.count("chat_send"), 2);
  s.refuse = () => null;
  await shows("收到第 3 条", undefined, 30_000);
  assert.deepEqual(
    s.got.filter((m) => m.t === "chat_send").map((m) => m.text),
    ["第一条", "假死时发的", "重连中写的"],
  );
  assert.deepEqual(
    (await said()).filter((t) => !t.startsWith("收到")),
    ["第一条", "假死时发的", "重连中写的"],
  );
  assert.equal(await js('return document.querySelectorAll(".outbox-row").length'), 0);
});

test("往上翻三页：滚动位置不跳，顺序正确，切在一轮中间的结果接得上", async () => {
  const { c, start } = await scene("older", { pageSize: 40 }); // 一轮 6 条，每一页都切在一轮中间
  const v = c.add("c-1", "长对话", turns(24));
  await start();
  await pick("长对话");
  await shows("第 24 答");
  for (let page = 1; page <= 3; page++) await older(page);
  assert.equal(await js('return !!document.querySelector(".chat .more")'), false, "已经到头");
  const want = Array.from({ length: 24 }, (_, i) => [`第 ${i + 1} 问`, `第 ${i + 1} 答。`]).flat();
  assert.deepEqual(
    (await said()).map((t) => t.replace(/ ?这是一段.*/, "")),
    want,
  );
  assert.deepEqual(
    (await steps()).map(([, out]) => out),
    Array.from({ length: 24 }, (_, i) => `输出 ${i + 1}`),
  );
  assert.deepEqual(
    (await rows()).filter(([who]) => who === "提示"),
    [],
  );
  assert.equal(v.events.length, 144);
});

test("分屏那一栏往上翻：滚动位置也不跳", async () => {
  const { c, start } = await scene("older-split", { pageSize: 40 });
  c.add("c-a", "左边", turns(1));
  c.add("c-b", "右边", turns(16));
  await start();
  await pick("左边");
  await js(`app.chat.key('\\\\', { metaKey: true })`);
  await shows("第 16 答", ".split-chat");
  for (let page = 1; page <= 2; page++) await older(page, ".split-chat");
  assert.equal((await said(".split-chat")).length, 32);
});

test("存在这台电脑上的长对话：每页 400 条，切在工具调用和结果之间也接得上", async () => {
  const { s, start } = await scene("local");
  const id = "00000000-0000-0000-0000-00000000000c",
    events = turns(150); // 900 条，第一页从第 501 条开始，正好是一条结果
  assert.deepEqual([events[499][0], events[500][0]], ["tool_call", "tool_result"]);
  const dir = join(box, "local/home/Library/Application Support/com.c2ly.cloud/conversations/me-local");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${id}.c2conv`),
    `C2CONV1\n${q({ id, title: "本机长对话", updated_at: 2000, created_at: 900, events: events.length })}\n` +
      events.map(([kind, v], i) => q([1000 + i, kind, typeof v === "string" ? v : q(v)])).join("\n") +
      "\n",
  );
  await start();
  await pick("本机长对话");
  await shows("第 150 答");
  for (let page = 1; page <= 2; page++) await older(page);
  assert.equal((await said()).length, 300);
  assert.deepEqual(
    (await steps()).map(([, out]) => out),
    Array.from({ length: 150 }, (_, i) => `输出 ${i + 1}`),
  );
  assert.deepEqual(
    (await rows()).filter(([who, t]) => who === "提示" && !t.startsWith("这个对话保存在这台电脑上")),
    [],
  );
  assert.deepEqual(
    s.got.filter((m) => m.t === "chat_history"),
    [],
    "本机的对话不问服务器",
  );
});

test("左右分屏：两个对话同时收消息，不串", async () => {
  const { s, c, start } = await scene("split");
  const a = c.add("c-a", "左边", turns(2, "左")),
    b = c.add("c-b", "右边", turns(2, "右"));
  await start();
  await pick("左边");
  await shows("左第 2 答");
  await js(`app.chat.key('\\\\', { metaKey: true })`);
  await shows("右第 2 答", ".split-chat");
  const text = {
    [a.id]: "左边的新回答，一共很多个字，慢慢写出来。",
    [b.id]: "右边的另一段回答，同样很长，也是慢慢写出来。",
  };
  c.reply = async (v) => {
    c.say(v, "tool_call", `fs_read({"path":"${v.id}"})`);
    await delay(30);
    c.say(v, "tool_result", `结果 ${v.id}`);
    await c.write(v, text[v.id], { size: 2, gap: 15 });
    c.done(v);
  };
  await send("问左边");
  await send("问右边", ".secondary-pane");
  await shows(text[a.id]);
  await shows(text[b.id], ".split-chat");
  assert.deepEqual(
    s.got.filter((m) => m.t === "chat_send").map((m) => [m.session, m.text]),
    [
      [a.id, "问左边"],
      [b.id, "问右边"],
    ],
  );
  assert.deepEqual((await said()).slice(-2), ["问左边", text[a.id]]);
  assert.deepEqual((await said(".split-chat")).slice(-2), ["问右边", text[b.id]]);
  assert.ok(!(await rows()).flat().some((t) => t.includes("右")), "右边的内容跑到了左边");
  assert.ok(!(await rows(".split-chat")).flat().some((t) => t.includes("左")), "左边的内容跑到了右边");
  assert.equal((await steps()).at(-1)[1], `结果 ${a.id}`);
  assert.equal((await steps(".split-chat")).at(-1)[1], `结果 ${b.id}`);
});

test("关主窗口时保护本机对话：取消后还能继续，确认后正常退出", async () => {
  const { s, c, start } = await scene("exit-guard");
  const v = c.add("00000000-0000-0000-0000-00000000000a", "本机对话", [], { running: true });
  await start();
  await pick("本机对话");
  await until("本机对话运行中", () =>
    js('return !!app.useC2.getState().sessions.find((x) => x.title === "本机对话" && x.running)'),
  );
  const close = () => js("void app.closeMain(); return true");
  await close();
  await dialog(/1 个本机对话还在运行/);
  await click("取消");
  await noDialog();
  c.say(v, "text", "仍在回答");
  await shows("仍在回答");
  assert.ok(s.live);
  await close();
  await dialog(/1 个本机对话还在运行/);
  await js(`app.click('退出')`).catch((e) => {
    if (e.message !== "页面断开了") throw e;
  });
  await until("程序正常退出", () => exitCode() === 0);
});

test("分叉：从中间一轮接着说，断线重连后原对话和分支各自保留", async () => {
  const { s, c, start } = await scene("fork");
  const old = c.add("c-source", "原对话", turns(3));
  c.reply = async (v) => {
    await c.write(v, "分支的回答");
    c.done(v);
  };
  await start();
  await pick(old.title);
  await shows("第 3 答");
  const original = await said();
  await until("第二轮可以分叉", () =>
    js(`const buttons = document.querySelectorAll('.chat [aria-label="分叉"]:enabled');
    if (buttons.length !== 3) return false;
    buttons[1].click(); return true;`),
  );
  await sees(/接着这条回答往下说/);
  await send("接着第二轮");
  const m = await until("服务器收到分叉", () => s.last("chat_rewind"));
  assert.deepEqual([m.session, m.at, m.text], [old.id, "m-2", "接着第二轮"]);
  await shows("分支的回答");
  await settled();
  // 分叉出来的新对话说明从哪来，点「回到原对话」能看到原来那三轮
  await sees(/从「原对话」分出来的，前面的内容在原对话里。/);
  await until("点回到原对话", async () =>
    js(`const b = [...document.querySelectorAll('.chat button')].find((x) => x.textContent.trim() === '回到原对话' || x.getAttribute('aria-label') === '回到原对话');
    if (!b) return false; b.click(); return true`),
  );
  await shows("第 3 答");
  assert.deepEqual(await said(), original);
  await pick("接着第二轮");
  await shows("分支的回答");
  await settled();
  s.kick();
  await until("重连", () => s.hellos.length === 2 && s.live);
  await online();
  await pick(old.title);
  await shows("第 3 答");
  assert.deepEqual(await said(), original);
  await pick("接着第二轮");
  await shows("分支的回答");
  assert.deepEqual(await said(), ["接着第二轮", "分支的回答"]);
  assert.equal(s.count("chat_rewind"), 1);
  assert.equal(s.count("chat_send"), 0);
});

test("多助手：切换 ChatGPT 和 Gemini，重连后额度、历史和发送目标跟着对话走", async () => {
  const { s, c, start } = await scene("agents");
  const a = c.add("c-gpt", "整理资料", turns(1, "甲"), { agent: "codex" });
  const b = c.add("c-gem", "核对资料", turns(1, "乙"), { agent: "gemini" });
  const used = serveAgents(s);
  // 做完一轮这个助手的额度涨 5 点；界面要在收尾后重新问才看得到
  c.reply = async (v) => {
    await c.write(v, v === a ? "整理好了" : "核对好了");
    used[v.agent] += 5;
    c.done(v);
  };
  const quota = (name, pct) =>
    until(`${name} 额度 ${pct}%`, () =>
      js(`return document.querySelector('.agent-quota .quota-empty')?.textContent.includes(${q(name)})
      && document.querySelector('.agent-quota progress')?.value === ${pct}`),
    );
  const choose = async (v, name, pct) => {
    const before = s.count("agents_get");
    await pick(v.title);
    await until(`切到 ${name} 之后查额度`, () => s.count("agents_get") > before);
    await quota(name, pct);
  };
  await start();
  await choose(a, "ChatGPT", 42);
  await shows("甲第 1 答");
  const historyA = await said();
  const asked = s.count("agents_get");
  await send("整理一下");
  await shows("整理好了");
  await settled();
  await quota("ChatGPT", 47);
  assert.ok(s.count("agents_get") > asked, "做完一轮要重新问额度");
  await choose(b, "Gemini", 61);
  await shows("乙第 1 答");
  const historyB = await said(),
    beforeReconnect = s.count("agents_get");
  s.kick();
  used.gemini = 63;
  await until("重连", () => s.hellos.length === 2 && s.live);
  await online();
  await quota("Gemini", 63);
  assert.ok(s.count("agents_get") > beforeReconnect, "重连后仍在原对话就能看到新额度");
  const askedB = s.count("agents_get");
  await send("核对一下");
  await shows("核对好了");
  await settled();
  await quota("Gemini", 68);
  assert.ok(s.count("agents_get") > askedB, "重连后做完一轮也要重新问额度");
  await choose(a, "ChatGPT", 47);
  await shows("整理好了");
  assert.deepEqual(await said(), [...historyA, "整理一下", "整理好了"]);
  await choose(b, "Gemini", 68);
  await shows("核对好了");
  assert.deepEqual(await said(), [...historyB, "核对一下", "核对好了"]);
  assert.deepEqual(
    s.got.filter((m) => m.t === "chat_send").map((m) => [m.session, m.text]),
    [
      [a.id, "整理一下"],
      [b.id, "核对一下"],
    ],
  );
});

test("新对话选 ChatGPT：从选助手开始，重连后接着发，新对话带 agent、之后按 session 走", async () => {
  const { s, c, start } = await scene("agent-new");
  serveAgents(s);
  c.reply = async (v, m) => {
    await c.write(v, m.session ? "接着答完了" : "新对话答完了");
    c.done(v);
  };
  await start();
  await until("点助手按钮", () =>
    js(`const b = document.querySelector('.agentchip[title^="新对话用"]');
    if (!b) return false; b.click(); return true`),
  );
  await until("选 ChatGPT", () =>
    js(`const i = [...document.querySelectorAll('[role="menuitemradio"]')].find((x) => x.textContent.trim().startsWith('ChatGPT'));
    if (!i) return false; i.click(); return true`),
  );
  await until("按钮换成 ChatGPT", () =>
    js(`return document.querySelector('.agentchip[title^="新对话用"]')?.textContent.trim() === 'ChatGPT'`),
  );
  await send("新建一个整理任务");
  await shows("新对话答完了");
  await settled();
  const first = s.last("chat_send"),
    id = [...c.all.keys()][0];
  assert.equal(first.agent, "codex");
  assert.ok(!first.session, "新对话还没有 session");
  await until("额度是 ChatGPT 的", () =>
    js(`return document.querySelector('.agent-quota .quota-empty')?.textContent.includes('ChatGPT')`),
  );
  s.kick();
  await until("重连", () => s.hellos.length === 2 && s.live);
  await online();
  await until("还在这个对话里", async () => (await said()).includes("新对话答完了"));
  await send("接着整理");
  await shows("接着答完了");
  await settled();
  const next = s.last("chat_send");
  assert.equal(s.count("chat_send"), 2);
  assert.equal(next.session, id);
  assert.ok(!("agent" in next) || !next.agent, "已有的对话按 session 走，不再带 agent");
  assert.equal(c.all.size, 1, "没有因为重连多出对话");
  assert.deepEqual(await said(), ["新建一个整理任务", "新对话答完了", "接着整理", "接着答完了"]);
});

test("从一条消息重来：之后的文件改动按选择保留或撤回，原对话不动", async () => {
  const { s, c, work, start } = await scene("rewind", { folder: true });
  writeFileSync(join(work, "a.txt"), "原来的\n");
  const put = async (v, path, text) => {
    c.say(v, "tool_call", `fs_write(${q({ path, text })})`);
    const r = await s.call("fs_write", { path, text }, work);
    assert.equal(r.error, undefined);
    c.say(v, "tool_result", "ok");
  };
  c.reply = async (v, m) => {
    if (m.text === "第一步") await put(v, "a.txt", "第一步改的\n");
    if (m.text === "第二步") {
      await put(v, "a.txt", "第二步改的\n");
      await put(v, "b.txt", "新文件\n");
    }
    await c.write(v, `做完了${m.text}`);
    c.done(v);
  };
  const idle = () =>
    until("这一轮结束", () =>
      js(
        'return !document.querySelector(".chat .working, .chat .streaming") && !app.useC2.getState().sessions.some((x) => x.running)',
      ),
    );
  await start();
  await send("第一步");
  await shows("做完了第一步");
  await idle();
  await send("第二步");
  await shows("做完了第二步");
  await idle();
  const old = c.all.get(s.got.filter((m) => m.t === "chat_send").at(-1).session),
    count = old.events.length;
  const files = () => [readFileSync(join(work, "a.txt"), "utf8"), existsSync(join(work, "b.txt"))];
  const again = async (text, restore) => {
    await pick("第一步");
    await shows("做完了第二步");
    await js(
      `[...document.querySelectorAll('.chat .m.user')].find((x) => x.querySelector('.bubble').textContent === '第二步').querySelector('[aria-label="从这里重来"]').click()`,
    );
    await until("消息放进输入框", () =>
      js(`return document.querySelector('.primary-pane .composer textarea')?.value === '第二步'`),
    );
    if (restore)
      await until("勾上恢复快照", () =>
        js(
          `const box = [...document.querySelectorAll('.rwcheck')].find((x) => x.textContent.includes('恢复工作区快照'))?.querySelector('input'); if (box && !box.checked) box.click(); return !!box?.checked`,
        ),
      );
    await send(text);
    if (restore) {
      await dialog(/b\.txt/);
      await click("恢复并重来");
    }
    const m = await until("服务器收到重来", () => s.last("chat_rewind")?.text === text && s.last("chat_rewind"));
    assert.equal(m.session, old.id);
    assert.equal(m.at, old.events.filter((e) => e.kind === "mark")[0].text, "从第一步结束的地方接");
    await shows(`做完了${text}`);
    await idle();
    assert.deepEqual(await said(), [text, `做完了${text}`]);
  };
  await again("换个说法，文件留着", false);
  assert.deepEqual(files(), ["第二步改的\n", true]);
  await again("换个说法，文件撤回", true);
  assert.deepEqual(files(), ["第一步改的\n", false]);
  await pick("第一步");
  await shows("做完了第二步");
  assert.equal(old.events.length, count);
});

test("重跑这一轮：只重跑保留文件，选恢复则先恢复文件再重发", async () => {
  const { s, c, work, start } = await scene("rerun-files", { folder: true });
  const original = c.add("00000000-0000-0000-0000-00000000000a", "原对话", [], { folder: work });
  const files = () => [readFileSync(join(work, "a.txt"), "utf8"), existsSync(join(work, "b.txt"))];
  writeFileSync(join(work, "a.txt"), "原来的\n");
  const rewound = [];
  c.reply = async (v, m) => {
    if (m.t === "chat_rewind") rewound.push({ m, files: files() });
    else {
      const r = await s.call("exec", { command: "echo 改过的 > a.txt; echo 新文件 > b.txt" }, work);
      assert.equal(r.error, undefined, q(r));
    }
    c.say(v, "text", "改好了");
    c.done(v);
  };
  const idle = () => until("这一轮结束", () => js("return !app.useC2.getState().sessions.some((x) => x.running)"));
  await start();
  await pick(original.title);
  await send("改两个文件");
  await shows("改好了");
  await idle();
  const rerun = async (label, count) => {
    await js(`document.querySelector('[aria-label="重跑这一轮"]').click()`);
    await dialog(/涉及 2 项文件变化/);
    await click(label);
    const item = await until("服务器收到重跑", () => rewound[count - 1]);
    assert.equal(item.m.text, "改两个文件");
    assert.equal(item.m.session, original.id);
    await shows("改好了");
    await idle();
    return item.files;
  };
  assert.deepEqual(await rerun("只重跑", 1), ["改过的\n", true]);
  await pick(original.title);
  await until("切回原对话", () => js(`return app.useC2.getState().current === ${q(original.id)}`));
  await shows("改好了");
  assert.deepEqual(await rerun("恢复文件再重跑", 2), ["原来的\n", false]);
  assert.deepEqual(files(), ["原来的\n", false]);
});

test("回答末尾列出这一轮改了哪些文件：编辑的、命令新建删除改名的都算，没改就不显示", async () => {
  const { s, c, work, start } = await scene("turn-files", { folder: true });
  writeFileSync(join(work, "a.txt"), "一\n二\n三\n");
  writeFileSync(join(work, "旧.txt"), "要删的\n");
  writeFileSync(join(work, "原名.txt"), "内容不变\n".repeat(9));
  const tool = async (v, name, args) => {
    c.say(v, "tool_call", `${name}(${q(args)})`);
    const r = await s.call(name, args, work);
    assert.equal(r.error, undefined, q(r));
    c.say(v, "tool_result", "ok");
  };
  c.reply = async (v, m) => {
    if (m.text === "整理") {
      await tool(v, "fs_edit", { path: "a.txt", old_text: "二\n", new_text: "改过\n加一行\n" });
      await tool(v, "exec", { command: "echo 新的 > 新.txt; rm 旧.txt; mv 原名.txt 新名.txt" });
    }
    if (m.text === "再改") await tool(v, "exec", { command: "echo 又一行 >> a.txt" });
    await c.write(v, `做完了${m.text}`);
    c.done(v);
  };
  await start();
  for (const t of ["整理", "问一句", "再改"]) {
    await send(t);
    await shows(`做完了${t}`);
    await until("这一轮结束", () => js("return !app.useC2.getState().sessions.some((x) => x.running)"));
  }
  // 滚到看得见才去比快照，前两轮已经滚出窗口了，一轮一轮滚回来看
  const sums = () =>
    js(`const all = [...document.querySelectorAll('.chat .m.ai')];
    for (const x of all) { x.scrollIntoView({ block: 'center' }); await new Promise((ok) => setTimeout(ok, 200)); }
    return all.map((x) => x.querySelector('.turn-files-sum')?.textContent ?? '')`);
  await until(
    "三轮各是各的",
    async () => q(await sums()) === q(["改了 4 个文件+3−2", "", "改了 1 个文件+1"]),
    20_000,
  ).catch(async (e) => {
    throw new Error(`${e.message}：${q(await sums())}`);
  });
  await js(`document.querySelector('.chat .m.ai').scrollIntoView({ block: 'center' })`);
  await js(`document.querySelector('.turn-files-sum').click()`);
  const list = await until("清单", async () => {
    const l = await js(`return [...document.querySelectorAll('.turn-files-list button')].map((x) => x.textContent)`);
    return l.length && l;
  });
  assert.deepEqual(list.sort(), ["a.txt修改+2−1", "原名.txt → 新名.txt改名", "新.txt新建+1", "旧.txt删除−1"].sort());
  await js(
    `[...document.querySelectorAll('.turn-files-list button')].find((x) => x.textContent.startsWith('a.txt')).click()`,
  );
  await until("只看这一轮的差别", async () =>
    /加一行/.test(await js(`return document.querySelector('.rpanel .p-diff')?.textContent ?? ''`)),
  );
  assert.ok(!/又一行/.test(await js(`return document.querySelector('.rpanel').textContent`)), "混进了后面一轮的改动");
});

test("连续切换 20 次：停在最后点的那个，内容是它自己的", async () => {
  const { c, start } = await scene("switch");
  const names = Array.from({ length: 20 }, (_, i) => `对话${i + 1}号`);
  names.forEach((n, i) => c.add(`c-${i}`, n, turns(3, n), { folder: `/项目${Math.floor(i / 4)}` }));
  // 回得有快有慢，先点的常常后到
  let k = 0;
  c.lag = () => [180, 20, 90, 5, 240, 60][k++ % 6];
  await start();
  await until("列表齐了", () => js('return document.querySelectorAll(".conv").length >= 20'));
  for (const n of names) {
    await js(`app.chat.pick(${q(n)})`);
    await delay(25);
  }
  const last = names.at(-1);
  await shows(`${last}第 3 答`);
  await delay(800);
  assert.equal(await js('return document.querySelector(".conv.cur .t").textContent'), last);
  assert.equal((await said()).length, 6);
  assert.ok((await said()).every((t) => t.startsWith(last)));
});

await run("chat", tests);
