// Windows 上的 CPU 剖析：和 bench 同时跑，经 WebView2 的 CDP 在 bench 标出的段落里开 V8 CPU 剖析，每段存一个 .cpuprofile。
// bench 设了 BENCH_CPU=1 才会标段落（app.bench.profileMark），这边没挂上时那些标记什么都不做。
//
//   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"
//   node tests/bench/cpu-profile.mjs watch 9333 tmp/cpu        # 先开着（另一个窗口或后台）
//   $env:BENCH_CPU = "1"; node scripts/bench.mjs "阶段10 长回答" --binary=<不压缩的 coretest>
//   node tests/bench/cpu-profile.mjs summarize tmp/cpu         # 按段名汇总：自身时间、累计时间
//
// 把 watch 换成 trace：同样的段落里录浏览器的 timeline 事件（样式重算、排版、绘制各花多久、涉及多少元素），
// 存成 .trace.json，再用 summarize-trace 汇总。CPU 剖析里 (program) 和「第一个读样式 / 尺寸的 JS 函数」里藏着的就是这些。
//
// 函数名要可读，coretest 得用不压缩的前端构建（vite build --minify false）。
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [mode, ...rest] = process.argv.slice(2);
const tracing = mode === "trace";
if (mode === "watch" || tracing) await watch(Number(rest[0]), rest[1] ?? "tmp/cpu");
else if (mode === "summarize") summarize(rest[0] ?? "tmp/cpu", Number(rest[1] ?? 30));
else if (mode === "summarize-trace") summarizeTrace(rest[0] ?? "tmp/cpu");
else
  throw new Error(
    "node tests/bench/cpu-profile.mjs watch|trace <端口> [目录] | summarize [目录] [前几名] | summarize-trace [目录]",
  );

/** 一直等 bench 开出测试窗口，开一个挂一个，直到被结束 */
async function watch(port, out) {
  mkdirSync(out, { recursive: true });
  const seen = new Set();
  let n = readdirSync(out).filter((f) => f.endsWith(".cpuprofile")).length;
  for (;;) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`)
      .then((r) => r.json())
      .catch(() => null);
    const page = list?.find((t) => t.type === "page" && t.url.includes("core-e2e.html") && !seen.has(t.id));
    if (!page) {
      await delay(200);
      continue;
    }
    seen.add(page.id);
    await attach(page, out, () => ++n).catch((e) => console.error(`剖析连接出错：${e.message}`));
  }
}

function attach(page, out, next) {
  return new Promise((done, fail) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let seq = 0;
    const pending = new Map();
    let events = [],
      traced = null;
    const send = (method, params = {}) =>
      new Promise((ok, no) => {
        pending.set(++seq, { ok, no });
        ws.send(JSON.stringify({ id: seq, method, params }));
      });
    ws.onmessage = async (e) => {
      const m = JSON.parse(e.data);
      if (m.id) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) p?.no(new Error(`${m.error.message}`));
        else p?.ok(m.result);
        return;
      }
      if (m.method === "Tracing.dataCollected") events.push(...m.params.value);
      if (m.method === "Tracing.tracingComplete") traced?.();
      if (m.method !== "Runtime.bindingCalled" || m.params.name !== "__cdpMark") return;
      const { what, label } = JSON.parse(m.params.payload);
      try {
        if (tracing && what === "start") {
          events = [];
          await send("Tracing.start", {
            traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline"] },
          });
        } else if (tracing) {
          const done = new Promise((ok) => (traced = ok));
          await send("Tracing.end");
          await done;
          const file = join(out, `${String(next()).padStart(3, "0")}-${label}.trace.json`);
          writeFileSync(file, JSON.stringify(events));
          console.log(`存了 ${file}`);
        } else if (what === "start") await send("Profiler.start");
        else {
          const { profile } = await send("Profiler.stop");
          const file = join(out, `${String(next()).padStart(3, "0")}-${label}.cpuprofile`);
          writeFileSync(file, JSON.stringify(profile));
          console.log(`存了 ${file}`);
        }
      } finally {
        await send("Runtime.evaluate", { expression: "window.__cdpAck?.()", contextId: m.params.executionContextId });
      }
    };
    ws.onopen = async () => {
      try {
        await send("Profiler.enable");
        await send("Profiler.setSamplingInterval", { interval: 200 });
        await send("Runtime.enable");
        await send("Runtime.addBinding", { name: "__cdpMark" });
        console.log(`挂上了 ${page.url}`);
      } catch (e) {
        fail(e);
      }
    };
    ws.onclose = () => done();
    ws.onerror = () => {};
  });
}

/** 段名去掉编号，同名的几段加在一起再按段数平均 */
function summarize(dir, top) {
  const groups = new Map();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".cpuprofile"))) {
    const label = f.replace(/^\d+-/, "").replace(/\.cpuprofile$/, "");
    const g = groups.get(label) ?? { count: 0, wall: 0, self: new Map(), total: new Map() };
    addProfile(g, JSON.parse(readFileSync(join(dir, f), "utf8")));
    g.count++;
    groups.set(label, g);
  }
  const ms = (us, count) => (us / 1000 / count).toFixed(1);
  for (const [label, g] of groups) {
    console.log(`\n## ${label}（${g.count} 段，每段平均 ${ms(g.wall, g.count)} ms）`);
    for (const [title, map] of [
      ["自身时间", g.self],
      ["累计时间（含调用的）", g.total],
    ]) {
      console.log(`\n### ${title}，每段平均 ms`);
      for (const [k, v] of [...map].sort((a, b) => b[1] - a[1]).slice(0, top))
        console.log(`${ms(v, g.count).padStart(8)}  ${k}`);
    }
  }
}

/** 每种 timeline 事件的次数和总时长；样式重算涉及的元素数、排版涉及的对象数取中位数 */
function summarizeTrace(dir) {
  const groups = new Map();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".trace.json"))) {
    const label = f.replace(/^\d+-/, "").replace(/\.trace\.json$/, "");
    const g = groups.get(label) ?? { count: 0, wall: 0, by: new Map(), elements: [], dirty: [], total: [] };
    addTrace(g, JSON.parse(readFileSync(join(dir, f), "utf8")));
    groups.set(label, g);
  }
  const mid = (l) => (l.length ? [...l].sort((a, b) => a - b)[l.length >> 1] : "-");
  for (const [label, g] of groups) {
    console.log(`\n## ${label}（${g.count} 段，每段平均 ${(g.wall / 1000 / g.count).toFixed(0)} ms）`);
    console.log(
      `样式重算每次涉及元素中位数 ${mid(g.elements)}；排版每次脏对象中位数 ${mid(g.dirty)}、总对象中位数 ${mid(g.total)}`,
    );
    for (const [name, s] of [...g.by].sort((a, b) => b[1].us - a[1].us).slice(0, 15))
      console.log(
        `${(s.us / 1000 / g.count).toFixed(1).padStart(8)} ms  ${String(Math.round(s.n / g.count)).padStart(6)} 次  ${name}`,
      );
  }
}

/** 页面主线程：跑 FunctionCall 最多的那条 */
function mainThread(events) {
  const calls = new Map();
  for (const e of events) if (e.name === "FunctionCall") calls.set(e.tid, (calls.get(e.tid) ?? 0) + 1);
  return [...calls].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function addTrace(g, events) {
  const main = mainThread(events);
  const ts = events.filter((e) => e.ts).map((e) => e.ts);
  g.wall += Math.max(...ts) - Math.min(...ts);
  g.count++;
  for (const e of events) {
    if (e.tid !== main || e.ph !== "X" || !e.dur) continue;
    const s = g.by.get(e.name) ?? { n: 0, us: 0 };
    s.n++;
    s.us += e.dur;
    g.by.set(e.name, s);
    if (e.name === "UpdateLayoutTree" && e.args?.elementCount) g.elements.push(e.args.elementCount);
    const begin = e.name === "Layout" && e.args?.beginData;
    if (begin) {
      g.dirty.push(begin.dirtyObjects);
      g.total.push(begin.totalObjects);
    }
  }
}

function addProfile(g, p) {
  const nodes = new Map(p.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const key = (n) => {
    const f = n.callFrame;
    return `${f.functionName || "(匿名)"}  ${f.url ? `${basename(f.url.split("?")[0])}:${f.lineNumber + 1}` : ""}`.trim();
  };
  const selfUs = new Map();
  p.samples.forEach((id, i) => selfUs.set(id, (selfUs.get(id) ?? 0) + (p.timeDeltas[i] ?? 0)));
  g.wall += p.endTime - p.startTime;
  for (const [id, us] of selfUs) {
    const n = nodes.get(id);
    g.self.set(key(n), (g.self.get(key(n)) ?? 0) + us);
    // 累计：这个样本的每一层调用者各记一次（递归的同名函数只记一次）
    const seen = new Set();
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
      const k = key(nodes.get(cur));
      if (seen.has(k)) continue;
      seen.add(k);
      g.total.set(k, (g.total.get(k) ?? 0) + us);
    }
  }
}
