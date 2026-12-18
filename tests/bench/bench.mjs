// 性能和内存基准。一般用 pnpm bench 跑，它会先构建。也可以：
// node tests/bench/bench.mjs <coretest 可执行文件> [只跑名字含这个词的项]
// 在真程序里量，数据由固定种子生成。毫秒数只和同一台机器、同一种窗口状态（前台 / 看不见）的基准比。
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { boot, chats, js, online, open, pid, q, run, serveAgents, server, shut, until } from "../smoke/harness.mjs";
import { conversation, stream } from "./data.mjs";
import { footprint, watchWebkit } from "./procs.mjs";
import {
  beginProfile,
  beginResponseProfile,
  diagnoseInteractions,
  endResponseProfile,
  longStreams,
  sending,
  setWindow,
  splitTyping,
  startup,
} from "./mac-cases.mjs";

const root = join(import.meta.dirname, "../.."),
  out = process.env.BENCH_OUT ?? join(root, "tmp/bench"),
  baseFile = join(import.meta.dirname, "baseline.json");
const mac = process.platform === "darwin";
// 量的时候别让屏幕睡了，帧率会变。Windows 上没有对应的命令，跑的时候自己留意别锁屏
if (mac) spawn("caffeinate", ["-d", "-i", "-w", String(process.pid)], { stdio: "ignore" });

const TIERS = [300, 1200, 4800],
  COPIES = 5,
  TALKS = 600;
const median = (l) => {
  const s = [...l].sort((a, b) => a - b),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const tests = [],
  results = {},
  details = {};
const test = (name, fn) => tests.push([name, fn]);
/** 记一个数。base：和基准比，不超过 1.25 倍（很小的数允许多 2 毫秒） */
const note = (name, value, { unit = "毫秒", base = true } = {}) => {
  results[name] = { value: Math.round(value * 100) / 100, unit, base };
  console.log(`  ${name}：${results[name].value} ${unit}`);
};
const over = [];
const limit = (what, value, max, unit = "") => {
  if (value > max) {
    over.push(`${what}：${value.toFixed(2)}${unit}，上限 ${Math.round(max * 100) / 100}${unit}`);
    console.log(`  ✖ 超标 ${over.at(-1)}`);
  }
};

let visible = null,
  dpr = null;
/** 一轮测量里窗口状态不能变 */
async function same() {
  const v = await js("return app.bench.visible()");
  dpr ??= await js("return devicePixelRatio");
  if (visible !== null && v !== visible)
    throw new Error(v ? "窗口中途变成看得见了，这次的数字不能用" : "窗口中途被挡住或锁屏了，这次的数字不能用");
  visible = v;
}

const title = (n, i) => `${n} 条 ${i}`;
/** 600 个对话，其中每档 5 个长对话，另外 20 个给内存测试来回切 */
async function world(name) {
  const s = await server(name),
    c = chats(s, { pageSize: Infinity });
  const folder = (i) => `/项目 ${String(i).padStart(2, "0")}`;
  for (let i = 0; i < TALKS - TIERS.length * COPIES - 20; i++)
    c.add(`t-${i}`, `对话 ${i}`, conversation(`对话 ${i}`, 12, i), { folder: folder(i % 20) });
  for (let i = 0; i < 20; i++)
    c.add(`m-${i}`, `来回 ${i}`, conversation(`来回 ${i}`, 300, 5000 + i), { folder: "/来回切" });
  for (const n of TIERS)
    for (let i = 0; i < COPIES; i++)
      c.add(`l-${n}-${i}`, title(n, i), conversation(title(n, i), n, n + i), { folder: "/长对话" });
  return { s, c };
}
const last = (v) => `${v.title} 第 ${v.events.filter((e) => e.kind === "user").length} 答完`;
const openTalk = (v) => js(`return app.bench.open(${q(v.title)}, ${q(last(v))})`);
const expand = (count = TALKS) => until("列表齐了", async () => (await js("return app.bench.expand()")) >= count);

test("启动", async () => {
  const { s } = await world("boot"),
    frames = [],
    lists = [];
  const home = await boot("boot", s);
  await expand();
  await shut();
  for (let i = 0; i < 5; i++) {
    await delay(800);
    const t = Date.now();
    await open(home);
    await online();
    await same();
    const b = await until("列表出来", async () => {
      const x = await js("return app.bench.boot");
      return x.frame > 0 && x.list > 0 && x;
    });
    frames.push(b.frame - t);
    lists.push(b.list - t);
    if (i < 4) await shut();
  }
  note("启动到第一帧", median(frames));
  note("启动到对话列表出来", median(lists));
});

test("点开对话、操作响应、流式输出", async () => {
  const { c, s } = await world("talk");
  await boot("talk", s);
  await setWindow();
  await expand();
  await same();
  const of = (n) => Array.from({ length: COPIES }, (_, i) => c.get(`l-${n}-${i}`)),
    idle = () => delay(400);
  const times = {};
  // 先热一遍身：第一次点开要编译脚本、建字体缓存，不算在哪一档头上
  await openTalk(c.get("t-1"));
  await idle();
  for (let i = 0; i < COPIES; i++)
    for (const n of TIERS) {
      (times[`点开 ${n} 条的对话，没有缓存`] ??= []).push(await openTalk(of(n)[i]));
      await idle();
    }
  for (let r = 0; r < 2; r++)
    for (let i = 0; i < COPIES; i++)
      for (const n of TIERS) {
        (times[`点开 ${n} 条的对话，有缓存`] ??= []).push(await openTalk(of(n)[i]));
        await idle();
      }
  for (const [k, l] of Object.entries(times)) note(k, median(l));
  await same();

  await openTalk(of(1200)[0]);
  await idle();
  // 同一个快捷键轮流打开和关闭，两种快慢不同，分开取中位数
  const acts = [
    [["输入框打一个字"], 'app.bench.type("打字".repeat(i + 1))', 30],
    [["打开设置", "关闭设置"], 'app.bench.key(",")', 30, ".set-modal"],
    [["打开搜索", "关闭搜索"], 'app.bench.key("k")', 30, ".spal-dialog"],
  ];
  const inp = [],
    trace = process.env.BENCH_LEGACY_TRACE;
  const profile = trace && process.env.BENCH_PROFILE;
  if (trace) details.legacyResponse = {};
  for (const [names, act, times, selector] of acts) {
    const shot = trace
      ? `app.bench.traceResponse(() => { ${act} }, ${q(selector)}, i % 2 === 0)`
      : `app.bench.respond(() => { ${act} })`;
    const all = await js(`const l = [];
      for (let i = 0; i < ${times}; i++) {
        ${profile ? beginResponseProfile : ""}
        const r = await ${shot};
        ${profile ? endResponseProfile : ""}
        l.push(r); await new Promise((ok) => setTimeout(ok, 120));
      } return l`);
    names.forEach((name, k) => {
      const rows = all.filter((_, i) => i % names.length === k);
      if (trace) details.legacyResponse[name] = rows;
      const l = trace ? rows.map((r) => r.total) : rows;
      note(`${name}，到下一帧`, median(l));
      inp.push(...l);
    });
  }
  // 照 INP 的算法：每 50 次操作忽略最慢的一次（偶尔会碰上一次完整的垃圾回收），剩下最慢的不超过 200 毫秒
  inp.sort((a, b) => b - a);
  console.log(`  ${inp.length} 次操作里最慢的三次：${inp.slice(0, 3).map(Math.round).join("、")} 毫秒`);
  const score = inp[Math.floor(inp.length / 50)];
  if (trace) {
    const noop = [];
    for (let i = 0; i < 12; i++) noop.push(await js("return app.bench.traceResponse(() => {})"));
    details.legacyScheduler = noop;
    details.legacyInp = score;
  }
  limit("操作响应（INP）", score, 200, " 毫秒");
  await js('app.bench.type("")');
  await same();
  if (trace === "inp") return;
  if (trace === "hotspots") details.legacyStream = [];

  const text = stream(1000, 6, 42),
    got = Object.fromEntries(TIERS.map((n) => [n, { work: [], gap: [], slow: [] }]));
  for (let i = 0; i < 3; i++)
    for (const n of TIERS) {
      if (trace === "hotspots" && n !== 4800) continue;
      const v = of(n)[i];
      await openTalk(v);
      await idle();
      c.say(v, "status", "running");
      c.say(v, "user", "流式");
      await delay(200);
      if (trace === "hotspots") {
        await js(`app.bench.measureStream("main", ${q(v.id)}); ${beginProfile}`);
        await c.write(v, text, { size: 6, gap: 6 });
        c.done(v);
        await until("stats 到齐", () => js("return !!app.useC2.getState().items.at(-1)?.turnStats"));
        const r = await js(
          "const r = await app.bench.finishMeasure(); delete window.__benchSpan; return { ...r, spans: window.__spanRows };",
        );
        details.legacyStream.push(r);
        const deltas = r.updates.filter((v) => v.phase === "delta");
        console.log(
          `  4800 条重预热剖析 #${i + 1}：${median(deltas.map((v) => v.work))} ms 中位数，${deltas.length} 次刷新`,
        );
        continue;
      }
      await js("app.bench.watchStream()");
      await c.write(v, text, { size: 6, gap: 6 });
      await delay(200);
      const r = await js("return app.bench.stopStream()");
      c.done(v);
      await idle();
      got[n].work.push(r.work / r.updates);
      if (r.visible) {
        const m = median(r.intervals);
        got[n].gap.push(m);
        got[n].slow.push((r.intervals.filter((x) => x > 1.5 * m).length / r.intervals.length) * 100);
      }
    }
  await same();
  if (trace === "hotspots") return;
  for (const n of TIERS) note(`流式，${n} 条，每次刷新占主线程`, median(got[n].work));
  limit("流式，每次刷新占主线程，1200 条是 300 条的几倍", median(got[1200].work) / median(got[300].work), 2, " 倍");
  if (visible) {
    for (const n of TIERS) {
      note(`流式，${n} 条，帧间隔`, median(got[n].gap));
      note(`流式，${n} 条，掉帧的比例`, median(got[n].slow), { unit: "%", base: false });
    }
    limit("流式，帧间隔，1200 条是 300 条的几倍", median(got[1200].gap) / median(got[300].gap), 2, " 倍");
  } else console.log("  窗口看不见，没量帧间隔");
});

test("阶段10 长回答和长历史", async () => {
  details.streams = await longStreams({ world, openTalk, expand, median, same });
  const history = {};
  for (const [scenario, rows] of Object.entries(details.streams)) {
    if (!rows.every((r) => r.visible)) console.log(`  ${scenario}：窗口看不见，没有有效绘制帧间隔`);
    for (const k of ["work", "workP95", "gap", "type", "textWork", "statsWork", "finishFrame"]) {
      const l = rows.map((r) => r.summary[k]).filter((x) => x != null);
      if (l.length) {
        console.log(
          `  ${scenario} / ${k} ${Math.min(...l).toFixed(1)}–${Math.max(...l).toFixed(1)} ms，${l.length} 次`,
        );
        if (/^history/.test(scenario)) (history[scenario] ??= {})[k] = median(l);
      }
    }
  }
  for (const metric of ["work", "gap"]) {
    if (history["history-300"]?.[metric] && history["history-1200"]?.[metric] != null)
      limit(
        `阶段10 流式 ${metric}，1200/300`,
        history["history-1200"][metric] / history["history-300"][metric],
        2,
        " 倍",
      );
  }
});

test("阶段10 分屏打字", async () => {
  details.splitTyping = await splitTyping({ world, openTalk, expand, median, same });
  for (const [label, rows] of Object.entries(details.splitTyping)) {
    const range = (k) => {
      const l = rows.map((r) => r.summary[k]);
      return `${Math.min(...l).toFixed(1)}–${Math.max(...l).toFixed(1)} ms，中位 ${median(l).toFixed(1)}`;
    };
    console.log(
      `  ${label} / 每字主线程 ${range("work")}；到下一帧 ${range("frame")}；列表 DOM 改动 ${rows.map((r) => r.mutations).join("、")}`,
    );
  }
});

test("阶段10 启动", async () => {
  details.startup = await startup({ median, same });
  for (const name of ["typed", "send", "typedNav", "sendNav"]) {
    const l = details.startup.map((r) => r[name]);
    console.log(`  ${name}：${median(l)} ms [${Math.min(...l)}, ${Math.max(...l)}]，${l.length} 次`);
  }
});

test("阶段10 响应分解", async () => {
  details.interactions = await diagnoseInteractions({ world, openTalk, expand, median, same });
  for (const { inp, medians } of details.interactions) {
    console.log(`  INP：${inp} ms；分解：${JSON.stringify(medians)}`);
    if (visible) limit("阶段10 前台操作响应（INP）", inp, 200, " 毫秒");
  }
});

test("多助手切换和分屏并发输出", async () => {
  const { s, c } = await world("agents");
  const used = serveAgents(s);
  const a = c.get("m-0"),
    b = c.get("m-1");
  a.agent = "codex";
  b.agent = "gemini";
  await boot("agents", s);
  await setWindow();
  await expand();
  await same();
  const switchTo = (v) => js(`return app.bench.open(${q(v.title)}, ${q(last(v))}, ${used[v.agent]})`);
  await switchTo(b);
  await switchTo(a);
  const times = [];
  for (let i = 0; i < 10; i++) times.push(await switchTo(i % 2 ? a : b));
  note("600 个对话，切换助手到历史和额度出现", median(times));
  await js(`app.useC2.getState().openSplit(${q(b.id)})`);
  await until("右侧打开第二个助手", () =>
    js(`return app.chat.rows('.split-chat').some(([, t]) => t.includes(${q(last(b))}))`),
  );
  for (const v of [a, b]) {
    c.say(v, "status", "running");
    c.say(v, "user", "继续");
  }
  await until("两边都显示提问", () =>
    js(`return ['.primary-pane .chat', '.split-chat'].every((pane) =>
    app.chat.rows(pane).filter(([who]) => who === '问').at(-1)?.[1] === '继续')`),
  );
  const answers = [a, b].map((v, i) => stream(500, 6, 40 + i) + "\n\n" + v.title + "完成");
  await js("app.bench.watchSplit()");
  await Promise.all([a, b].map((v, i) => c.write(v, answers[i], { size: 6, gap: 6 })));
  c.done(a);
  c.done(b);
  // 计时中只看最后一条的状态，核对页面内容放到停表后。
  await until("两栏都收到完整正文和统计", () =>
    js(`
    const { items, splitItems } = app.useC2.getState();
    return [items, splitItems].every((rows, i) => {
      const item = rows.at(-1);
      return item?.k === 'ai' && !item.streaming && item.turnStats && item.text.length === ${q(answers.map((t) => t.length))}[i];
    })`),
  );
  const r = await js("return await app.bench.finishSplit()");
  await until("两个窗格各自显示完整回答", () =>
    js(`
    const end = (pane) => app.chat.rows(pane).filter(([who]) => who === '答').at(-1)?.[1];
    return end('.primary-pane .chat')?.endsWith(${q(a.title + "完成")}) && end('.split-chat')?.endsWith(${q(b.title + "完成")})`),
  );
  await same();
  if (!r.updates || !r.main || !r.split) throw new Error("主窗格或分屏没有更新样本");
  details.split = r;
  note("分屏同时输出，每批从更新到双栏排版完成", r.work / r.updates);
  if (r.intervals.length)
    note("分屏同时输出，帧间隔 P95", r.intervals.sort((a, b) => a - b)[Math.ceil(r.intervals.length * 0.95) - 1]);
  else console.log("  分屏输出期间窗口不可见或无完整帧，未测帧间隔 P95");
});

test("长对话分叉", async () => {
  const s = await server("fork"),
    c = chats(s, { pageSize: Infinity });
  const v = c.add("long", "长对话", conversation("长对话", 1200, 13));
  await boot("fork", s);
  await setWindow();
  await expand(1);
  await same();
  await openTalk(v);
  const times = [];
  for (let i = 0; i <= 10; i++) {
    const ms = await js(`
      const fork = [...document.querySelectorAll('.chat [aria-label="分叉"]:enabled')].at(-1);
      const ms = await app.bench.respond(() => fork.click());
      const bar = document.querySelector('.rewindbar');
      if (!bar?.offsetHeight || !bar.textContent.includes('接着这条回答')) throw new Error('分叉提示没有出现');
      const cancel = [...bar.querySelectorAll('button')].find((b) => b.textContent.trim() === '取消');
      await app.bench.respond(() => cancel.click());
      if (document.querySelector('.rewindbar')) throw new Error('分叉提示没有收起');
      return ms;`);
    if (i) times.push(ms);
  }
  note("1200 条对话，点分叉到下一帧", median(times));

  // 假服务器立即回第一条正文，测提交、创建、切换和排版，不把模型思考时间混进来。
  const submissions = [];
  c.reply = (branch, m) => {
    c.say(branch, "text", "已收到" + m.text);
    c.done(branch);
  };
  for (let i = 0; i <= 5; i++) {
    if (i) {
      const histories = s.count("chat_history");
      await js("app.bench.expand()");
      await openTalk(v);
      await until(
        "原对话历史已刷新",
        () =>
          s.count("chat_history") > histories &&
          js(
            `const st = app.useC2.getState(); return st.current === ${q(v.id)} && !st.loading && !st.sessions.some(x => x.running)`,
          ),
      );
    }
    const text = `分支第${i}次`;
    await js(`[...document.querySelectorAll('.chat [aria-label="分叉"]:enabled')].at(-1).click()`);
    await until("进入分叉", () => js('return !!document.querySelector(".rewindbar")'));
    await js(`app.chat.type(${q(text)})`);
    await until("可以发送分叉", () => js('return !!document.querySelector(".primary-pane .inline-send:enabled")'));
    const ms = await js(`return app.bench.timeToAnswer(() => app.chat.submit(), ${q("已收到" + text)})`);
    const m = s.last("chat_rewind");
    if (m?.session !== v.id || m.text !== text || m.at !== v.events.findLast((e) => e.kind === "mark").text)
      throw new Error("没有从长对话最后一轮分叉");
    if (i) submissions.push(ms);
  }
  await same();
  note("1200 条对话，提交分叉到新对话首答排版完成", median(submissions));
});

test("阶段10 发送", async () => {
  details.sending = await sending({ world, openTalk, expand, median, same });
});

test("内存", async () => {
  // 进程内存靠 macOS 的 footprint；Windows 版还没做
  if (!mac) {
    console.log("  Windows 上还没有内存这一项，跳过");
    return;
  }
  const { s, c } = await world("mem"),
    fresh = watchWebkit();
  await boot("mem", s);
  await expand();
  await same();
  const pids = [pid(), ...fresh()],
    used = [],
    rounds = 10;
  if (pids.length < 2) throw new Error("没找到网页进程");
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < 20; i++) {
      await openTalk(c.get(`m-${i}`));
      await delay(60);
    }
    const mb = footprint(pids);
    if (mb === null) throw new Error("没读到测试进程内存");
    used.push(mb);
  }
  await same();
  console.log(`  每轮之后：${used.map((x) => x.toFixed(0)).join("、")} MB（${pids.length} 个进程）`);
  // 原基准是在广播内存压力后量的，不能和自然占用比。
  note("来回切 10 轮之后的内存（不主动回收）", median(used.slice(-3)), { unit: "MB" });
  // 后 5 轮的涨幅只记数、不设线：不主动回收时这 30 秒里 WebKit 的缓存一直在攒，
  // 0.4.2 和现在同样涨 11%～12%，量不出泄漏。泄漏交给长跑（pnpm soak）判，见 docs/决策/0028-bench的内存只记数.md
  const late = used.slice(5),
    avg = (l) => l.reduce((a, b) => a + b) / l.length;
  note("后 5 轮内存涨幅（不主动回收）", (avg(late.slice(-2)) / avg(late.slice(0, 2)) - 1) * 100, {
    unit: "%",
    base: false,
  });
});

test("和基准比", async () => {
  if (visible === null) throw new Error("前面什么都没量到");
  const sys = (...a) => execFileSync(a[0], a.slice(1), { encoding: "utf8" }).trim();
  // Windows：屏幕缩放改变要画的像素数，不同缩放的数字不能比
  const host = mac
    ? `${sys("sysctl", "-n", "hw.model")}，${sys("sysctl", "-n", "machdep.cpu.brand_string")}，macOS ${sys("sw_vers", "-productVersion")}`
    : `${cpus()[0].model.trim()}，Windows ${release()}，缩放 ${dpr}`;
  const machine = `${host}，${visible ? "窗口在前台" : "窗口看不见"}`;
  const all = existsSync(baseFile) ? JSON.parse(readFileSync(baseFile, "utf8")) : {},
    base = all[machine];
  mkdirSync(out, { recursive: true });
  const record = {
    at: new Date().toISOString(),
    commit: sys("git", "-C", root, "rev-parse", "--short", "HEAD"),
    machine,
    results,
    details,
  };
  writeFileSync(join(out, `${record.at.replace(/[:.]/g, "-")}.json`), JSON.stringify(record, null, 2));
  if (process.env.C2DESK_BENCH_SAVE) {
    if (over.length) throw new Error(`有项目超标，不存成基准：\n${over.join("\n")}`);
    const { machine: _, details: _details, ...keep } = record;
    all[machine] = { ...keep, results: { ...base?.results, ...results } };
    writeFileSync(baseFile, JSON.stringify(all, null, 2) + "\n");
    console.log(`  已存成基准：${machine}`);
    return;
  }
  if (!base) console.log(`  还没有这种情况的基准：${machine}。确认数字正常后用 pnpm bench --save 存一份`);
  else
    for (const [name, r] of Object.entries(results)) {
      if (!r.base) continue;
      const b = base.results[name];
      if (!b) {
        console.log(`  ${name}：同机基准缺失，只记录本次测量`);
        continue;
      }
      console.log(`  ${name}：${r.value} ${r.unit}，基准 ${b.value}，${(r.value / b.value).toFixed(2)} 倍`);
      limit(name, r.value, Math.max(b.value * 1.25, b.value + 2), ` ${r.unit}`);
    }
  if (over.length) throw new Error(`超标 ${over.length} 项：\n${over.join("\n")}`);
});

const only = process.argv[3];
// The startup and interaction diagnostics are opt-in; the long streams are also part of the normal bench.
await run("bench", only ? tests : tests.filter(([name]) => !name.startsWith("阶段10") || name.includes("长回答")), {
  always: "和基准比",
});
