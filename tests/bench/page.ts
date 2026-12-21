// 性能测试的页面一侧：在真界面里量时间。由 tests/smoke/core-e2e.ts 挂到 app.bench。
// WebKit 的 performance.now() 只精确到 1 毫秒，所以短的事情都重复很多次取平均。
import { useC2 } from "../../src/store";
import { Timeline } from "../../src/timeline";
import { useUiPrefs } from "../../src/ui-prefs";

/** 排在当前任务和它的微任务（React 的同步更新）之后，不等计时器 */
const tick = () =>
  new Promise<void>((ok) => {
    const c = new MessageChannel();
    c.port1.onmessage = () => {
      c.port1.close();
      ok();
    };
    c.port2.postMessage(0);
  });
const frame = () => new Promise<void>((ok) => requestAnimationFrame(() => void tick().then(ok)));
/** 让浏览器把欠着的样式和排版算完 */
const layout = () => document.querySelector(".chat")?.scrollHeight ?? document.body.offsetHeight;

/** 启动：界面第一帧、对话列表出来，都是绝对时间，外面减去启动进程那一刻 */
const boot = { frame: 0, list: 0, typed: 0, send: 0, typedNav: 0, sendNav: 0, visible: true };
const root = document.getElementById("root");
if (root) {
  const mo = new MutationObserver(() => {
    if (!boot.frame && root.firstElementChild) {
      boot.frame = -1;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          boot.frame = Date.now();
        }),
      );
    }
    if (!boot.list && root.querySelector(".conv")) boot.list = Date.now();
  });
  mo.observe(root, { childList: true, subtree: true });
}

// Record before the harness WebSocket connects. The send probe leaves a real draft in the composer.
if (new URLSearchParams(location.search).has("benchStartup")) {
  const mo = new MutationObserver(check);
  const off = useC2.subscribe(() => void tick().then(check));
  function check() {
    const el = document.querySelector<HTMLTextAreaElement>(".primary-pane .composer textarea");
    if (!el || el.disabled || el.readOnly) return;
    if (!boot.typed) {
      type("a");
      if (el.value !== "a" || !el.offsetHeight) return;
      boot.typed = Date.now();
      boot.typedNav = performance.now();
      boot.visible = !document.hidden;
    }
    const st = useC2.getState();
    if (st.status !== "online" || st.conn !== "ready") return;
    // Auto-connect can switch the draft scope after the first composer mounts.
    if (el.value !== "a") {
      type("a");
      void tick().then(check);
    }
    if (document.querySelector(".primary-pane .inline-send:not(:disabled)")) {
      boot.send = Date.now();
      boot.sendNav = performance.now();
      mo.disconnect();
      off();
    }
  }
  mo.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
}

const row = (title: string) => {
  const el = [...document.querySelectorAll<HTMLElement>(".conv")].find(
    (x) => x.querySelector(".t")?.textContent === title,
  );
  if (!el) throw new Error(`侧栏里没有「${title}」`);
  return el;
};
const press = (el: HTMLElement) => {
  const at = { bubbles: true, button: 0, pointerId: 1, isPrimary: true };
  el.dispatchEvent(new PointerEvent("pointerdown", at));
  el.dispatchEvent(new PointerEvent("pointerup", at));
  el.click();
};

/** 从点击到这个对话的最后一段出现并排好版 */
async function open(title: string, last: string, quota?: number) {
  const el = row(title);
  if (quota !== undefined) return timeToAnswer(() => press(el), last, quota);
  const t = performance.now();
  press(el);
  for (;;) {
    const ai = document.querySelector(".chat .col")?.querySelectorAll(".m.ai .prose");
    if (ai?.length && ai[ai.length - 1].textContent!.includes(last)) break;
    if (performance.now() - t > 30_000) throw new Error(`「${title}」30 秒没打开`);
    await tick();
  }
  layout();
  return performance.now() - t;
}

/** 分叉提交和切助手要等服务器回包，页面有变化时才检查。 */
async function timeToAnswer(act: () => void, last: string, quota?: number) {
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout>;
  const mo = new MutationObserver(check);
  let done: () => void;
  function check() {
    const item = useC2.getState().items.at(-1);
    if (item?.k !== "ai" || !item.text.includes(last)) return;
    if (quota !== undefined && document.querySelector<HTMLProgressElement>(".agent-quota progress")?.value !== quota)
      return;
    const ai = document.querySelectorAll(".primary-pane .chat .m.ai .prose");
    if (ai[ai.length - 1]?.textContent?.includes(last)) done();
  }
  try {
    await new Promise<void>((resolve, reject) => {
      done = resolve;
      timer = setTimeout(() => reject(new Error(`没等到「${last}」或对应额度`)), 30_000);
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["value"],
      });
      act();
      check();
    });
    layout();
    return performance.now() - start;
  } finally {
    mo.disconnect();
    clearTimeout(timer!);
  }
}

/** 一次操作到下一帧画完 */
async function respond(act: () => void) {
  const t = performance.now();
  act();
  await frame();
  layout();
  return performance.now() - t;
}

async function traceResponse(act: () => void, selector?: string, opening?: boolean) {
  const clock = () => performance.now() - t;
  const t = performance.now(),
    hidden = document.hidden;
  const matches = () => selector && (opening ? document.querySelector(selector) : !document.querySelector(selector));
  let dom: number | null = null;
  const mo = new MutationObserver(() => {
    if (dom !== null || !matches()) return;
    dom = clock();
  });
  if (selector) mo.observe(document.body, { childList: true, subtree: true });
  act();
  const dispatch = clock();
  const channel = tick().then(clock);
  // This is the same scheduler as the legacy probe: core-e2e substitutes a timer when hidden.
  const raf = await new Promise<number>((ok) => requestAnimationFrame(() => ok(clock())));
  const task = await tick().then(clock);
  layout();
  const total = clock();
  // First lazy mount can happen after the legacy next-frame sample; measure it separately.
  while (selector && dom === null && clock() < 5000) await frame();
  mo.disconnect();
  const panel = opening && selector ? document.querySelector(selector) : null;
  const animations = panel
    ? [panel, panel.parentElement!].flatMap((el) => {
        const style = getComputedStyle(el);
        return style.animationName === "none"
          ? []
          : style.animationDuration.split(",").map((d) => parseFloat(d) * (d.endsWith("ms") ? 1 : 1000));
      })
    : [];
  const assets = performance
    .getEntriesByType("resource")
    .filter((r) => r.startTime >= t)
    .map((r) => ({ name: r.name.split("/").pop(), start: r.startTime - t, end: r.startTime + r.duration - t }));
  return { hidden, dispatch, channel: await channel, raf, task, total, dom, animations, assets };
}
const key = (k: string) =>
  window.dispatchEvent(new KeyboardEvent("keydown", { key: k, metaKey: true, bubbles: true, cancelable: true }));
/** 往输入框里放字。pane 为 split 时放进右侧分屏的输入框 */
function type(text: string, pane: "main" | "split" = "main") {
  const el = document.querySelector<HTMLTextAreaElement>(
    pane === "main" ? ".primary-pane .composer textarea" : ".split-dock textarea",
  )!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * 超过 50 毫秒的帧（Long Animation Frames，Chromium 才有，WebKit 返回 null）。每帧拆成三段：
 * before：渲染前的脚本和任务（包括事件进来、React 提交）；render：rAF 和 ResizeObserver 回调；
 * layout：样式、排版、绘制准备。脚本按来源汇总，看得出时间花在事件、帧回调还是别处。
 */
type LoafRow = {
  start: number;
  duration: number;
  blocking: number;
  before: number;
  render: number;
  layout: number;
  scripts: { key: string; duration: number }[];
};
function watchLoaf() {
  const rows: LoafRow[] = [];
  const ok =
    typeof PerformanceObserver !== "undefined" &&
    PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame");
  const take = (list: any[]) => {
    for (const e of list) {
      const end = e.startTime + e.duration;
      rows.push({
        start: e.startTime,
        duration: e.duration,
        blocking: e.blockingDuration ?? 0,
        before: (e.renderStart || end) - e.startTime,
        render: e.renderStart ? (e.styleAndLayoutStart || end) - e.renderStart : 0,
        layout: e.styleAndLayoutStart ? end - e.styleAndLayoutStart : 0,
        scripts: (e.scripts ?? []).map((s: any) => ({
          key: `${s.invokerType} ${String(s.invoker).slice(0, 80)}`,
          duration: s.duration,
        })),
      });
    }
  };
  const po = ok ? new PerformanceObserver((l) => take(l.getEntries())) : null;
  po?.observe({ type: "long-animation-frame" });
  return () => {
    if (po) {
      take(po.takeRecords());
      po.disconnect();
    }
    return ok ? rows : null;
  };
}
function loafSummary(rows: LoafRow[] | null, from = -Infinity, to = Infinity) {
  if (!rows) return null;
  const l = rows.filter((r) => r.start >= from && r.start < to);
  const sum = (f: (r: LoafRow) => number) => Math.round(l.reduce((a, r) => a + f(r), 0));
  const by = new Map<string, number>();
  for (const r of l) for (const s of r.scripts) by.set(s.key, (by.get(s.key) ?? 0) + s.duration);
  return {
    count: l.length,
    total: sum((r) => r.duration),
    max: Math.round(Math.max(0, ...l.map((r) => r.duration))),
    blocking: sum((r) => r.blocking),
    before: sum((r) => r.before),
    render: sum((r) => r.render),
    layout: sum((r) => r.layout),
    scripts: [...by]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k, v]) => [k, Math.round(v)]),
  };
}

type Phase = "delta" | "text" | "stats";
function measureStream(pane: "main" | "split", session: string) {
  const field = pane === "main" ? "items" : "splitItems",
    selector = pane === "main" ? ".chat" : ".split-chat";
  const now = () => performance.now();
  const stopLoaf = watchLoaf();
  let firstAt = Infinity,
    textAt = Infinity;
  let active = true,
    phase: Phase | undefined,
    phaseAt = 0,
    last = 0,
    visible = !document.hidden;
  const updates: { phase: Phase; work: number; layout: number }[] = [],
    intervals: number[] = [];
  const timeline: Record<Phase, number[]> = { delta: [], text: [], stats: [] };
  const ended: { phase: Phase; work: number; frame: number }[] = [];
  const apply = Timeline.prototype.apply;
  Timeline.prototype.apply = function (kind, ...args) {
    if (this.session !== session || (kind !== "delta" && kind !== "text" && kind !== "stats"))
      return apply.call(this, kind, ...args);
    phase = kind;
    phaseAt = now();
    if (kind === "delta" && firstAt === Infinity) firstAt = phaseAt;
    if (kind === "text" && textAt === Infinity) textAt = phaseAt;
    try {
      return apply.call(this, kind, ...args);
    } finally {
      timeline[kind].push(now() - phaseAt);
    }
  };
  const pending = new Set<Promise<void>>();
  const off = useC2.subscribe((s, p) => {
    if (!phase || (s[field] === p[field] && (pane !== "main" || s.stats === p.stats))) return;
    const k = phase,
      start = phaseAt;
    phase = undefined;
    const done = tick().then(async () => {
      const t = now();
      void document.querySelector(selector)?.scrollHeight;
      const work = now() - start;
      updates.push({ phase: k, work, layout: now() - t });
      if (k !== "delta") {
        await frame();
        ended.push({ phase: k, work, frame: now() - start });
      }
    });
    pending.add(done);
    void done.finally(() => pending.delete(done));
  });
  const loop = (t: number) => {
    if (!active) return;
    visible &&= !document.hidden;
    if (last && phaseAt && !timeline.text.length) intervals.push(t - last);
    last = t;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return async () => {
    active = false;
    await Promise.all(pending);
    off();
    Timeline.prototype.apply = apply;
    const loafs = stopLoaf();
    return {
      visible,
      updates,
      intervals,
      timeline,
      ended,
      loaf: { stream: loafSummary(loafs, firstAt, textAt), finish: loafSummary(loafs, textAt) },
    };
  };
}
let finishMeasure: ReturnType<typeof measureStream>;

/** 流式：每次刷新占主线程多久（从数据进 store 到排完版），加上窗口看得见时的帧间隔 */
let stopStream: (() => { updates: number; work: number; intervals: number[]; visible: boolean }) | null = null;
function watchStream() {
  let updates = 0,
    work = 0,
    busy = false,
    on = true,
    visible = !document.hidden;
  const intervals: number[] = [];
  const off = useC2.subscribe((s, p) => {
    if (s.items === p.items || busy) return;
    busy = true;
    const t = performance.now();
    void tick().then(() => {
      layout();
      work += performance.now() - t;
      updates++;
      busy = false;
    });
  });
  let last = 0;
  const loop = (t: number) => {
    if (!on) return;
    if (last) intervals.push(t - last);
    last = t;
    if (document.hidden) visible = false;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  stopStream = () => {
    on = false;
    off();
    return { updates, work, intervals: visible ? intervals : [], visible };
  };
}

/** 双流共用一个渲染线程。同一批只量一次排版，分别统计收到的更新。 */
function watchSplit() {
  let main = 0,
    split = 0,
    updates = 0,
    work = 0,
    last = 0,
    visible = !document.hidden;
  let pending: Promise<void> | undefined,
    finished = false;
  const intervals: number[] = [];
  const loop = (t: number) => {
    if (finished) return;
    if (last) intervals.push(t - last);
    last = t;
    visible &&= !document.hidden;
    requestAnimationFrame(loop);
  };
  const off = useC2.subscribe((s, p) => {
    if (s.items === p.items && s.splitItems === p.splitItems) return;
    if (!main && !split) requestAnimationFrame(loop);
    if (s.items !== p.items) main++;
    if (s.splitItems !== p.splitItems) split++;
    if (!pending) {
      const t = performance.now();
      pending = tick().then(() => {
        layout();
        void document.querySelector(".split-chat")?.scrollHeight;
        work += performance.now() - t;
        updates++;
        pending = undefined;
      });
    }
    if ([s.items.at(-1), s.splitItems.at(-1)].every((it) => it?.k === "ai" && !it.streaming && it.turnStats)) {
      off();
      finished = true;
    }
  });
  return async () => {
    if (!finished) throw new Error("双流未收尾");
    await pending;
    return { updates, work, main, split, intervals: visible ? intervals : [] };
  };
}
let finishSplit: ReturnType<typeof watchSplit>;

/**
 * 在某个窗格的输入框里连续打字。work：放字到 React 更新和排版做完（不等帧，窗口看不见也有效）；
 * ms：到下一帧排完版；mutations：这期间两个消息列表的 DOM 改了几次
 */
async function typeSeries(pane: "main" | "split", times: number) {
  const lists = [...document.querySelectorAll(".primary-pane .chat, .split-chat")];
  let mutations = 0;
  const mo = new MutationObserver((l) => {
    mutations += l.length;
  });
  for (const el of lists) mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true });
  const ms: number[] = [],
    work: number[] = [];
  const settle = () => {
    layout();
    void document.querySelector(".split-chat")?.scrollHeight;
  };
  try {
    for (let i = 0; i < times; i++) {
      const t = performance.now();
      type("字".repeat(i + 1), pane);
      await tick();
      settle();
      work.push(performance.now() - t);
      await frame();
      settle();
      ms.push(performance.now() - t);
      await new Promise((ok) => setTimeout(ok, 60));
    }
  } finally {
    mo.disconnect();
  }
  return { ms, work, mutations };
}

/**
 * CPU 剖析的开始和结束（tests/bench/cpu-profile.mjs 从外面经 CDP 挂上 __cdpMark）。
 * 等外面真的开好、存好剖析再往下走；没挂就什么都不做。
 */
async function profileMark(what: "start" | "stop", label = "") {
  const w = window as unknown as Record<string, ((s?: string) => void) | undefined>;
  const mark = w["__cdpMark"];
  if (!mark) return;
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`剖析脚本没有回应：${what}`)), 10_000);
    w["__cdpAck"] = () => {
      clearTimeout(timer);
      ok();
    };
    mark(JSON.stringify({ what, label }));
  });
}

/**
 * 发一条消息：从点发送到飞行替身落地消失。替身没出现（窗口看不见、减弱动效）flew 为假，只量到自己那条出现。
 * 量这段时间里的帧间隔和长帧。
 */
async function sendFlight(text: string) {
  type(text);
  const start = performance.now();
  let btn: HTMLButtonElement | null = null;
  while (!(btn = document.querySelector<HTMLButtonElement>(".primary-pane .composer .inline-send:not(:disabled)"))) {
    if (performance.now() - start > 5000) throw new Error("发送按钮点不了");
    await tick();
  }
  const stopLoaf = watchLoaf(),
    intervals: number[] = [],
    visible = !document.hidden;
  let on = true,
    last = 0;
  const loop = (t: number) => {
    if (!on) return;
    if (last) intervals.push(t - last);
    last = t;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  const users = () => [...document.querySelectorAll(".chat .m.user .bubble")];
  const before = users().length,
    t0 = performance.now();
  btn.click();
  let seen = false,
    bubble = 0;
  for (;;) {
    const at = performance.now() - t0;
    if (!bubble && users().length > before) bubble = at;
    if (document.querySelector(".send-ghost")) seen = true;
    else if (seen || (bubble && at - bubble > 600)) break;
    if (at > 10_000) throw new Error("10 秒没等到自己那条消息");
    await frame();
  }
  const ms = performance.now() - t0;
  on = false;
  const loaf = loafSummary(stopLoaf(), t0);
  return { flew: seen, bubble, ms, intervals, loaf, visible: visible && !document.hidden, length: text.length };
}

export const bench = {
  boot,
  open,
  timeToAnswer,
  respond,
  traceResponse,
  key,
  type,
  press,
  row,
  watchStream,
  sendFlight,
  /** 逐字渐显开关（设置里的那一项） */
  setReveal: (on: boolean) => useUiPrefs.getState().setChatReveal(on),
  /** 轮次刻度开关（顶栏菜单里的那一项） */
  setTurnNav: (on: boolean) => useUiPrefs.getState().setShowTurnNav(on),
  profileMark,
  measureStream: (pane: "main" | "split", session: string) => {
    finishMeasure = measureStream(pane, session);
  },
  finishMeasure: () => finishMeasure(),
  watchSplit: () => {
    finishSplit = watchSplit();
  },
  finishSplit: () => finishSplit(),
  typeSeries,
  stopStream: () => stopStream!(),
  visible: () => !document.hidden,
  /** 每组对话都展开，侧栏里真的有几百行 */
  expand() {
    for (const b of document.querySelectorAll<HTMLElement>('.conv-more[aria-expanded="false"]')) b.click();
    return document.querySelectorAll(".conv").length;
  },
};
