import { setTimeout as delay } from "node:timers/promises";
import { boot, js, q, server, shut, until } from "../smoke/harness.mjs";
import { longAnswer, longCode, stream } from "./data.mjs";

/** 只在 BENCH_STREAM_CASE 点名时才跑的对照：渐显关掉的同一份长回答，和整段只有一个代码块的回答 */
const EXTRA = [
  ["answer-20000-main-noreveal", () => longAnswer(20000, 42), false],
  ["code-20000-main", () => longCode(20000, 42), true],
  ["code-20000-main-noreveal", () => longCode(20000, 42), false],
];

export const beginProfile = `window.__spanRows = {}; window.__benchSpan = (name, start) => {
  const t = typeof start === "number" ? start : performance.now();
  try { if (typeof start === "function") return start(); }
  finally { (window.__spanRows[name] ??= []).push(performance.now() - t); }
};`;
export const endProfile = "delete window.__benchSpan; return window.__spanRows";
export const beginResponseProfile = `${beginProfile}
  const imports = [];
  window.__benchImport = async (name, load) => {
    const t = performance.now(), module = await load();
    imports.push({ name, ms: performance.now() - t }); return module;
  };`;
export const endResponseProfile = `delete window.__benchSpan; delete window.__benchImport; r.spans = window.__spanRows; r.imports = imports;`;

export async function setWindow() {
  const mode = process.env.BENCH_WINDOW;
  if (!mode) return;
  if (mode !== "visible" && mode !== "hidden") throw new Error("BENCH_WINDOW: visible | hidden");
  await js(mode === "visible" ? "await app.focusMain()" : "await app.hideMain()");
  await until(`测试窗口 ${mode}`, () => js(`return app.bench.visible() === ${mode === "visible"}`));
}

/** BENCH_TURN_NAV=off 时确认轮次刻度真的不在页面上，不然量出来的还是开着的数字 */
async function checkTurnNav() {
  const marks = await js(
    'return document.querySelector(".turn-rail") ? document.querySelectorAll(".turn-rail-mark").length : -1',
  );
  if (process.env.BENCH_TURN_NAV === "off" && marks !== -1) throw new Error("轮次刻度没关掉");
  console.log(`  轮次刻度：${marks === -1 ? "关" : `开，${marks} 个刻度`}`);
}

export async function longStreams({ world, openTalk, expand, median, same }) {
  const { s, c } = await world("long-streams");
  const ids = [];
  for (const n of [20000, 50000])
    for (const pane of ["main", "split"])
      for (let i = 0; i < 3; i++) ids.push([`answer-${n}-${pane}-${i}`, `长回答 ${n} ${pane} ${i}`]);
  for (const [label] of EXTRA) for (let i = 0; i < 3; i++) ids.push([`${label}-${i}`, `对照 ${label} ${i}`]);
  for (const [id, title] of ids) {
    const v = c.add(
      id,
      title,
      [
        ["user", "准备"],
        ["text", "准备好了"],
        ["stats", { ms: 1 }],
      ],
      { folder: "/长回答" },
    );
    v.ready = "准备好了";
  }
  await boot("long-streams", s);
  await setWindow();
  await same();
  // The existing world has 600 talks; the added entries must be visible as well.
  await expand();
  await until("长回答都在侧栏", () => js(`return app.bench.expand() >= ${600 + ids.length}`));
  // BENCH_TURN_NAV=off：关掉轮次刻度再量，看它在长历史每批里占多少
  if (process.env.BENCH_TURN_NAV === "off") await js("app.bench.setTurnNav(false)");
  // BENCH_REVEAL=off：长历史、普通长回答都关掉逐字渐显再量（EXTRA 里的对照项照旧自己定）
  if (process.env.BENCH_REVEAL === "off") await js("app.bench.setReveal(false)");
  const warm = c.get("t-1");
  await openTalk(warm);
  const all = {};
  const profiling = !!process.env.BENCH_PROFILE;
  // BENCH_CPU=1：每段流式前后叫外面的 CPU 剖析脚本（tests/bench/cpu-profile.mjs）开、存剖析
  const cpu = !!process.env.BENCH_CPU;
  const only = process.env.BENCH_STREAM_CASE ?? (profiling || cpu ? "history-4800" : "");
  const selected = (label) => !only || only.split(",").includes(label);
  const measure = async (v, pane, label, text, size, profile = false) => {
    if (pane === "split") {
      await js(`app.useC2.getState().openSplit(${q(v.id)})`);
      await until("分屏历史画完", () =>
        js(
          'return document.querySelector(".split-chat .prose")?.textContent.includes("准备好了") && !app.useC2.getState().splitLoading',
        ),
      );
    } else if (v.ready) await js(`return app.bench.open(${q(v.title)}, ${q(v.ready)})`);
    else await openTalk(v);
    if (label.startsWith("history") && !all[label]) await checkTurnNav();
    c.say(v, "status", "running");
    c.say(v, "user", "流式测量");
    const field = pane === "main" ? "items" : "splitItems";
    await until("本轮开始", () => js(`return app.useC2.getState().${field}.at(-1)?.text === "流式测量"`));
    if (cpu) await js(`await app.bench.profileMark("start", ${q(label)})`);
    await js(`app.bench.measureStream(${q(pane)}, ${q(v.id)}); ${profile ? beginProfile : ""}`);
    const typing = label.startsWith("history")
      ? (async () => {
          await until("输出已经开始", () => js('return !!document.querySelector(".chat .streaming")'));
          const r = await js('return app.bench.traceResponse(() => app.bench.type("字"))');
          if (!(await js('return document.querySelector(".primary-pane .composer textarea").value === "字"')))
            throw new Error("输入没有显示");
          await js('app.bench.type("")');
          return r;
        })()
      : null;
    await c.write(v, text, { size, gap: 6 });
    c.done(v);
    await until("正文和 stats 到齐", () =>
      js(`const st = app.useC2.getState(), item = st.${field}.at(-1);
      return item?.k === "ai" && !item.streaming && item.text.length === ${text.length} &&
        !!item.turnStats && [...document.querySelectorAll(${q(pane === "main" ? ".chat .m.ai .prose" : ".split-chat .m.ai .prose")})].at(-1)?.textContent.length > 0`),
    );
    const r = await js("return await app.bench.finishMeasure()");
    if (cpu) await js(`await app.bench.profileMark("stop", ${q(label)})`);
    const type = await typing;
    if (
      v.ready &&
      !(await js(
        `return [...document.querySelectorAll(${q(pane === "main" ? ".chat .m.ai:not(.streaming) .prose" : ".split-chat .m.ai:not(.streaming) .prose")})].at(-1)?.textContent.includes("测量回答结束。")`,
      ))
    ) {
      throw new Error("收尾正文没有画完");
    }
    if (profile) r.spans = await js(endProfile);
    await same();
    const work = r.updates
      .filter((u) => u.phase === "delta")
      .map((u) => u.work)
      .sort((a, b) => a - b);
    if (!work.length || !r.ended.length || !r.timeline.stats.length)
      throw new Error(`没有完整的流式/收尾样本：${label}`);
    const gaps = r.visible ? [...r.intervals].sort((a, b) => a - b) : [];
    const summary = {
      work: work.reduce((a, b) => a + b, 0) / work.length,
      workP95: work[Math.ceil(work.length * 0.95) - 1],
      gap: r.visible && r.intervals.length ? median(r.intervals) : null,
      driverGap: r.intervals.length ? median(r.intervals) : null,
      type: type?.total,
      // 帧间隔 P95 和掉帧比例（超过中位数 1.5 倍的帧占多少），只在窗口看得见时有
      gapP95: gaps.length ? gaps[Math.ceil(gaps.length * 0.95) - 1] : null,
      slow: gaps.length
        ? Math.round((gaps.filter((x) => x > 1.5 * median(gaps)).length / gaps.length) * 1000) / 10
        : null,
      longFrames: r.loaf?.stream?.count ?? null,
      longFrameMs: r.loaf?.stream?.total ?? null,
      textWork: r.ended.find((u) => u.phase === "text")?.work,
      statsWork: r.ended.find((u) => u.phase === "stats")?.work,
      finishFrame: Math.max(...r.ended.map((u) => u.frame)),
    };
    (all[label] ??= []).push({ ...r, summary, type });
    console.log(`  ${label} #${all[label].length} ${JSON.stringify(summary)}`);
    if (pane === "split") await js("app.useC2.getState().closeSplit()");
  };
  const short = stream(1000, 6, 42);
  for (let i = 0; i < 3; i++)
    for (const n of [300, 1200, 4800]) {
      const label = `history-${n}`;
      if (selected(label)) await measure(c.get(`l-${n}-${i}`), "main", label, short, 6, profiling);
    }
  for (const n of [20000, 50000])
    for (const pane of ["main", "split"])
      for (let i = 0; i < 3; i++) {
        const label = `answer-${n}-${pane}`;
        if (selected(label))
          await measure(c.get(`answer-${n}-${pane}-${i}`), pane, label, longAnswer(n, 42), 50, profiling);
      }
  for (const [label, text, reveal] of EXTRA) {
    if (!only.split(",").includes(label)) continue;
    await js(`app.bench.setReveal(${reveal})`);
    for (let i = 0; i < 3; i++) await measure(c.get(`${label}-${i}`), "main", label, text(), 50, profiling);
    await js("app.bench.setReveal(true)");
  }
  return all;
}

/**
 * 发消息：短的和长的（粘贴一大段代码）各发 5 次，量飞行动画期间的帧间隔和长帧。
 * 在 1200 条历史的对话里发，另在 12 条的短对话里发短消息对照：看发送那一下的卡顿跟不跟着历史变长。
 */
export async function sending({ world, openTalk, expand, median, same }) {
  const { c, s } = await world("sending");
  await boot("sending", s);
  await setWindow();
  if (process.env.BENCH_TURN_NAV === "off") await js("app.bench.setTurnNav(false)");
  await expand();
  await same();
  const short = "帮我看一下这个函数为什么会慢";
  const long = Array.from(
    { length: 80 },
    (_, i) => `  const value${i} = await load("${i}.json", { retry: 3 }); // 第 ${i} 行`,
  ).join("\n");
  const cases = [
    ["short-12", "t-1", short],
    ["short-1200", "l-1200-0", short],
    ["long-1200", "l-1200-0", long],
  ];
  const all = {};
  const cpu = !!process.env.BENCH_CPU;
  for (let i = 0; i < 6; i++)
    for (const [label, id, text] of cases) {
      const v = c.get(id);
      // 发过消息以后最后一段不再是「第 N 答完」，不能用 openTalk 等
      await js(`app.chat.pick(${q(v.title)})`);
      await until("对话打开了", () =>
        js(`const st = app.useC2.getState(); return st.current === ${q(v.id)} && !st.loading && st.items.length > 0`),
      );
      await delay(300);
      if (!i && label === "short-1200") await checkTurnNav();
      // 热身那次不剖析
      const cpuMark = (what) => (cpu && i ? js(`await app.bench.profileMark("${what}", ${q(`send-${label}`)})`) : null);
      await cpuMark("start");
      const r = await js(`return await app.bench.sendFlight(${q(text)})`);
      await cpuMark("stop");
      // 发出去之前会去掉首尾空白
      await until("服务器收到这条", () => s.last("chat_send")?.text === text.trim()).catch((e) => {
        throw new Error(
          `${e.message}：最后收到 ${JSON.stringify(s.got.slice(-3)).slice(0, 600)}；这次 ${JSON.stringify(r).slice(0, 300)}`,
        );
      });
      c.done(v);
      await until("这一轮结束", () =>
        js("return !app.useC2.getState().sessions.find((x) => x.id === app.useC2.getState().current)?.running"),
      );
      await delay(300);
      if (!i) continue; // 第一次是热身
      const gaps = [...r.intervals].sort((a, b) => a - b);
      const summary = {
        flew: r.flew,
        bubble: Math.round(r.bubble),
        ms: Math.round(r.ms),
        gap: gaps.length ? median(gaps) : null,
        gapMax: gaps.at(-1) ?? null,
        longFrames: r.loaf?.count ?? null,
        longFrameMs: r.loaf?.total ?? null,
      };
      (all[label] ??= []).push({ ...r, summary });
      console.log(`  发送 ${label}（${text.length} 字）#${all[label].length} ${JSON.stringify(summary)}`);
    }
  await same();
  return all;
}

export async function startup({ same }) {
  const s = await server("startup"),
    all = [];
  for (let i = 0; i < 5; i++) {
    const t = Date.now();
    await boot(`startup-${i}`, s, {}, { benchStartup: true });
    const r = await until("能输入也能发送", async () => {
      const b = await js("return app.bench.boot");
      return b.typed && b.send && b;
    }).catch(async (e) => {
      const state = await js(`return { boot: app.bench.boot, conn: app.useC2.getState().conn,
        draft: document.querySelector(".primary-pane .composer textarea")?.value,
        disabled: document.querySelector(".primary-pane .inline-send")?.disabled }`);
      throw new Error(`${e.message}: ${JSON.stringify(state)}`);
    });
    await same();
    all.push({ typed: r.typed - t, send: r.send - t, typedNav: r.typedNav, sendNav: r.sendNav, visible: r.visible });
    await shut();
  }
  return all;
}

export async function diagnoseInteractions({ world, openTalk, expand, median, same }) {
  const all = [],
    profile = process.env.BENCH_PROFILE;
  for (let j = 0; j < 3; j++) {
    const { c, s } = await world(`inp-${j}`);
    await boot(`inp-${j}`, s);
    await setWindow();
    await expand();
    await same();
    await openTalk(c.get("l-1200-0"));
    const scheduler = [];
    for (let i = 0; i < 12; i++) scheduler.push(await js("return app.bench.traceResponse(() => {})"));
    const raw = { type: [], settingsOpen: [], settingsClose: [], searchOpen: [], searchClose: [] };
    for (const [name, act, selector] of [
      ["type", "", ""],
      ["settings", ",", ".set-modal"],
      ["search", "k", ".spal-dialog"],
    ]) {
      for (let i = 0; i < 30; i++) {
        const opening = i % 2 === 0;
        const action = selector ? `app.bench.key(${q(act)})` : `app.bench.type(${q("字".repeat(i + 1))})`;
        const r = await js(`${profile ? beginResponseProfile : ""}
          const r = await app.bench.traceResponse(() => ${action}, ${selector ? q(selector) : "undefined"}, ${opening});
          ${profile ? endResponseProfile : ""} return r;`);
        raw[selector ? name + (opening ? "Open" : "Close") : name].push(r);
        await delay(120);
      }
    }
    await same();
    const stats = Object.fromEntries(
      Object.entries(raw).map(([k, rows]) => {
        const l = rows.filter((r, i) => i || k === "type");
        const spans = {
          dispatch: l.map((r) => r.dispatch),
          channel: l.map((r) => r.channel),
          frameWait: l.map((r) => r.raf - r.dispatch),
          afterFrame: l.map((r) => r.task - r.raf),
          layout: l.map((r) => r.total - r.task),
          total: l.map((r) => r.total),
          dom: l.flatMap((r) => (r.dom === null ? [] : [r.dom])),
          animation: l.map((r) => Math.max(0, ...r.animations)),
        };
        return [
          k,
          Object.fromEntries(
            Object.entries(spans).map(([part, values]) => [part, values.length ? median(values) : null]),
          ),
        ];
      }),
    );
    const times = Object.values(raw)
      .flat()
      .map((r) => r.total)
      .sort((a, b) => b - a);
    all.push({ inp: times[Math.floor(times.length / 50)], raw, medians: stats, scheduler });
    await shut();
  }
  return all;
}

/**
 * 分屏打字：右栏开着长历史时，在右栏输入框打字要多久、两个消息列表有没有被改动。
 * 同一份数据下比右栏短历史、右栏长历史和左栏打字三种情况；每种开三次、各打 30 个字。
 */
export async function splitTyping({ world, openTalk, expand, median, same }) {
  const { c, s } = await world("split-typing");
  await boot("split-typing", s);
  await setWindow();
  await expand();
  await same();
  const lastOf = (v) => `${v.title} 第 ${v.events.filter((e) => e.kind === "user").length} 答完`;
  const openSplit = async (v) => {
    await js(`app.useC2.getState().openSplit(${q(v.id)})`);
    await until("分屏历史画完", () =>
      js(
        `return [...document.querySelectorAll(".split-chat .m.ai .prose")].at(-1)?.textContent.includes(${q(lastOf(v))}) && !app.useC2.getState().splitLoading`,
      ),
    );
  };
  const cases = [
    ["split-short", "t-1"],
    ["split-4800", "l-4800-1"],
    ["main-with-split-4800", "l-4800-1"],
  ];
  const all = {};
  for (let i = 0; i < 3; i++)
    for (const [label, splitId] of cases) {
      await openTalk(c.get(`l-4800-${i === 0 ? 0 : 2}`));
      await openSplit(c.get(splitId));
      const pane = label.startsWith("main") ? "main" : "split";
      const other = pane === "main" ? "split" : "main";
      await js(`app.bench.type("另一栏的草稿", ${q(other)})`);
      const r = await js(`return app.bench.typeSeries(${q(pane)}, 30)`);
      const shown =
        await js(`return [document.querySelector(${q(pane === "main" ? ".primary-pane .composer textarea" : ".split-dock textarea")}).value,
      document.querySelector(${q(other === "main" ? ".primary-pane .composer textarea" : ".split-dock textarea")}).value]`);
      if (shown[0] !== "字".repeat(30) || shown[1] !== "另一栏的草稿")
        throw new Error(`${label}：输入框显示不对 ${JSON.stringify(shown)}`);
      await js(`app.bench.type("", "main"); app.bench.type("", "split")`);
      await same();
      const p95 = (l) => [...l].sort((a, b) => a - b)[Math.ceil(l.length * 0.95) - 1];
      const summary = {
        work: median(r.work),
        workP95: p95(r.work),
        frame: median(r.ms),
        frameP95: p95(r.ms),
        mutations: r.mutations,
      };
      (all[label] ??= []).push({ ...r, summary });
      console.log(`  ${label} #${all[label].length} ${JSON.stringify(summary)}`);
      await js("app.useC2.getState().closeSplit()");
    }
  return all;
}
