// 长跑：一直流式收回答、断线、切换对话，看内存、崩溃和漏掉的消息。一般用 pnpm soak 跑，它会先构建。也可以：
// node tests/soak/soak.mjs <coretest 可执行文件> [分钟数，默认 60]
// 操作顺序由固定种子决定，SOAK_SEED=数字 换一种；SOAK_ONLY=看着它回答 只做这一种操作。每分钟记一行到 tmp/soak/<开始时间>/memory.csv。
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { conversation, rng, writer } from "../bench/data.mjs";
import { breakdown, kind, objects, watchWebkit } from "../bench/procs.mjs";
import {
  alive,
  boot,
  box,
  chats,
  js,
  online,
  output,
  pid,
  q,
  run,
  serveAgents,
  server,
  until,
} from "../smoke/harness.mjs";

spawn("caffeinate", ["-d", "-i", "-w", String(process.pid)], { stdio: "ignore" });
const minutes = Number(process.argv[3] ?? 60),
  seed = Number(process.env.SOAK_SEED ?? 1);
const TALKS = 40,
  START = 204,
  FULL = 300; // 对话从 204 条开始，长到 300 条就换一个新的，总量不变，内存才有得比
const r = rng(seed),
  int = (a, b) => a + Math.floor(r() * (b - a + 1)),
  pick = (l) => l[int(0, l.length - 1)],
  w = writer(seed);
const out = join(
  process.env.C2DESK_E2E_OUT ?? join(import.meta.dirname, "../../tmp/soak"),
  new Date().toISOString().replace(/[:.]/g, "-"),
);
const median = (l) => [...l].sort((a, b) => a - b)[l.length >> 1];

async function soak() {
  mkdirSync(out, { recursive: true });
  const csv = join(out, "memory.csv");
  writeFileSync(
    csv,
    "分钟,内存MB,其中主进程MB,窗口看得见,操作次数,断线次数,收到的回答,问题,另有可回收MB,页面进程MB,页面图形MB,页面WebKit内部MB,页面JS MB,GPU进程MB,网络进程MB,DOM节点\n",
  );
  const s = await server("soak"),
    c = chats(s, { pageSize: 400 }),
    talks = [];
  let made = 0;
  serveAgents(s);
  const projects = Array.from({ length: 8 }, (_, i) => {
    const folder = join(box, "soak/home", `项目 ${i}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "readme.md"), `# 项目 ${i} 的内容\n`);
    return folder;
  });
  const link = "[项目说明](readme.md)";
  const add = (slot) => {
    const name = `长跑 ${++made}`,
      events = conversation(name, START, seed * 1000 + made);
    events.findLast(([kind]) => kind === "text")[1] += "\n\n" + link;
    const agent = [undefined, "codex", "gemini"][slot % 3];
    const v = c.add(`s-${made}`, name, events, { folder: projects[slot % projects.length], agent });
    v.slot = slot;
    v.turns = [];
    talks.push(v);
    return v;
  };
  for (let i = 0; i < TALKS; i++) add(i);

  // ---- 服务器怎么回答：思考、一段、一次工具、再一段。kick 给了就写到一半断线，断着的时候照样往下写 ----
  let asked = 0,
    answered = 0,
    drops = 0;
  const plan = new Map();
  c.reply = async (v, m) => {
    const t = plan.get(m.text),
      write = async (text) => {
        const cut = t.kick === text ? int(1, text.length - 1) : text.length;
        await c.write(v, text, { size: 5, gap: 4, cut });
        if (cut < text.length) {
          s.kick();
          drops++;
          await c.write(v, text, { size: 5, gap: 1, from: cut - (cut % 5) });
        }
      };
    c.say(v, "thinking_delta", "想一想");
    c.say(v, "thinking", "想一想");
    await write(t.first);
    c.say(v, "tool_call", `exec({"command":"echo ${t.n}"})`);
    await delay(int(5, 60));
    c.say(v, "tool_result", w.output(int(5, 120)));
    await write(t.second);
    c.done(v);
    answered++;
    t.end();
  };

  // ---- 人怎么操作 ----
  const said = () =>
    js('return app.chat.rows(".chat").filter(([who]) => who === "问" || who === "答").map(([, t]) => t)');
  const open = (v) =>
    until(`点开「${v.title}」`, async () => {
      await js(`app.chat.pick(${q(v.title)})`);
      return true;
    });
  const ask = async (v, { kick = false } = {}) => {
    const n = asked + 1,
      t = {
        n,
        text: `提问 ${n} 号`,
        first: `${n} 号的第一段，${w.words(int(5, 60))}。`,
        second: `${w.answer()}\n\n${link}\n\n${n} 号答完。`,
      };
    t.done = new Promise((ok) => {
      t.end = ok;
    });
    if (kick) t.kick = pick([t.first, t.second]);
    await until("打字", async () => {
      await js(`app.chat.type(${q(t.text)})`);
      return true;
    });
    plan.set(t.text, t);
    try {
      await until("点发送", async () => {
        await js("app.chat.submit()");
        return true;
      });
      asked++;
      v.turns.push(t);
    } catch (e) {
      plan.delete(t.text);
      throw e;
    }
    return t;
  };
  /** 这个对话最近几轮：每一句正好出现一次，顺序也对 */
  const check = async (v) => {
    const turns = v.turns.slice(-5);
    if (!turns.length) return;
    const want = turns.flatMap((t) => [`问 ${t.n}`, `一 ${t.n}`, `完 ${t.n}`]);
    /** 认出是哪一句：提问和第一段要一字不差，第二段带格式，看结尾的编号 */
    const which = (x) => {
      const n = /^提问 (\d+) 号$/.exec(x)?.[1];
      if (n) return `问 ${n}`;
      const end = /(?<!\d)(\d+) 号答完。$/.exec(x)?.[1];
      if (end) return `完 ${end}`;
      const t = v.turns.find((y) => y.first === x);
      if (t) return `一 ${t.n}`;
      return /\d+ 号/.test(x) ? `对不上：${x.slice(0, 30)}…（${x.length} 字）` : "";
    };
    let got;
    const same = async () => {
      got = (await said()).map(which).filter(Boolean).slice(-want.length);
      return q(got) === q(want) && !(await js('return !!document.querySelector(".chat .working, .chat .streaming")'));
    };
    await until("内容齐了", same, 30_000).catch(() => {
      throw new Error(`「${v.title}」的内容不对，或者没有停下来\n应该是 ${want.join("、")}\n实际是 ${got.join("、")}`);
    });
  };
  const fresh = () => pick(talks);
  const closeFiles = async () => {
    await js(
      `[...document.querySelectorAll('.p-fileview .fv-bar button')].find((b) => b.textContent.trim() === '返回')?.click()`,
    );
    await until("关闭文件", () => js('return !document.querySelector(".p-fileview")'));
    await js(`document.querySelector('.rpanel-head [aria-label="收起侧栏"]')?.click()`);
    await until("收起文件侧栏", () => js('return !document.querySelector(".rpanel-head")?.offsetHeight'));
  };
  const acts = {
    async 换助手看项目文件() {
      const first = pick(talks.filter((v) => v.agent === "codex"));
      const second = pick(talks.filter((v) => v.agent === "gemini" && v.folder !== first.folder));
      let failure;
      try {
        for (const v of [first, second]) {
          await open(v);
          const pct = v === first ? 42 : 61;
          await until(`${v.title} 的额度和文件链接`, () =>
            js(`
            const active = document.querySelector('.conv.cur .t')?.textContent;
            return active === ${q(v.title)} && document.querySelector('.agent-quota progress')?.value === ${pct}
              && [...document.querySelectorAll('.chat .prose a')].some((a) => a.textContent === '项目说明')`),
          );
          // 保持上一份文件打开，切对话本身应该清掉它。
          await until("切换项目后旧预览消失", () => js('return !document.querySelector(".p-fileview")'));
          if (v === second)
            await until("文件侧栏切到新项目", () =>
              js(`return document.querySelector('.p-where[title]')?.title === ${q(v.folder)}`),
            );
          await js(
            `[...document.querySelectorAll('.chat .prose a')].findLast((a) => a.textContent === '项目说明').click()`,
          );
          const expected = `项目 ${projects.indexOf(v.folder)} 的内容`;
          await until(`预览${expected}`, () =>
            js(`return document.querySelector('.p-fileview')?.textContent.includes(${q(expected)})`),
          );
          await check(v);
        }
      } catch (e) {
        failure = e;
        throw e;
      } finally {
        if (alive())
          await closeFiles().catch((e) => {
            if (!failure) throw e;
            console.error("文件预览清理也失败了", e.message);
          });
      }
    },
    async 看着它回答() {
      const v = fresh();
      await open(v);
      const t = await ask(v);
      await t.done;
      await check(v);
    },
    async 回答到一半断线() {
      const v = fresh();
      await open(v);
      const t = await ask(v, { kick: true });
      await t.done;
      await online(60_000);
      await check(v);
    },
    async 回答时切走再回来() {
      const v = fresh();
      await open(v);
      const t = await ask(v, { kick: r() < 0.3 });
      await until("服务器收到了", () => s.got.some((m) => m.t === "chat_send" && m.text === t.text), 60_000);
      for (let i = int(1, 6); i > 0; i--) {
        await open(fresh());
        await delay(int(10, 300));
      }
      await t.done;
      await online(60_000);
      await open(v);
      await check(v);
    },
    async 连着切换() {
      let v;
      for (let i = 0; i < 12; i++) {
        v = fresh();
        await open(v);
        await delay(int(5, 60));
      }
      await check(v);
    },
  };
  const order = process.env.SOAK_ONLY?.split(",") ?? [
    "看着它回答",
    "看着它回答",
    "回答到一半断线",
    "回答时切走再回来",
    "连着切换",
    "换助手看项目文件",
  ];

  const webkit = watchWebkit();
  await boot("soak", s);
  if (process.env.SOAK_HIDE) {
    await js("await app.hideMain()");
    await until("窗口藏起", () => js("return document.hidden"));
  }
  await until("列表齐了", async () => (await js("return app.bench.expand()")) >= TALKS);
  await js("window.__soak = true");
  const procs = [pid(), ...webkit()].map((p) => ({ pid: p, kind: kind(p) })),
    rows = [],
    bad = [],
    t0 = Date.now(),
    end = t0 + minutes * 60_000;
  const page = procs.find((p) => p.kind === "页面");
  if (!page) throw new Error("没找到网页进程");
  console.log(`  测试程序 PID ${pid()}；采样为自然占用，不触发 WebKit 内存回收`);
  const sample = async () => {
    const visible = await js("return app.bench.visible()"),
      dom = await js('return document.getElementsByTagName("*").length');
    const by = {};
    for (const p of procs) {
      const b = breakdown(p.pid);
      if (!b) throw new Error("有进程没了");
      // 同类进程可能不止一个（比如两个页面进程），加在一起
      const t = (by[p.kind] ??= { total: 0, free: 0, graphics: 0, webkit: 0, js: 0 });
      for (const k in t) t[k] += b[k];
    }
    const all = Object.values(by),
      mb = all.reduce((s, b) => s + b.total, 0),
      free = all.reduce((s, b) => s + b.free, 0);
    const pg = by["页面"] ?? { total: 0, graphics: 0, webkit: 0, js: 0 };
    const row = { min: (Date.now() - t0) / 60_000, mb, visible };
    rows.push(row);
    const f = (x) => (x ?? 0).toFixed(1);
    appendFileSync(
      csv,
      [
        row.min.toFixed(1),
        f(mb),
        f(by.main.total),
        visible ? "是" : "否",
        n,
        drops,
        answered,
        bad.length,
        f(free),
        f(pg.total),
        f(pg.graphics),
        f(pg.webkit),
        f(pg.js),
        f(by.GPU?.total),
        f(by["网络"]?.total),
        dom,
      ].join(",") + "\n",
    );
    if (rows.length % 5 === 1)
      console.log(
        `  ${row.min.toFixed(0)} 分钟：${mb.toFixed(0)} MB（主进程 ${by.main.total.toFixed(0)}，页面图形 ${pg.graphics.toFixed(0)}、WebKit 内部 ${pg.webkit.toFixed(0)}、JS ${pg.js.toFixed(0)}，DOM ${dom}），操作 ${n} 次，断线 ${drops} 次，收到 ${answered} 个回答${bad.length ? `，${bad.length} 个问题` : ""}`,
      );
  };
  const completed = {};
  let n = 0,
    next = t0;
  while (Date.now() < end && bad.length < 5) {
    if (Date.now() >= next) {
      await sample();
      next += 60_000;
    }
    const name = pick(order);
    try {
      await acts[name]();
      completed[name] = (completed[name] ?? 0) + 1;
    } catch (e) {
      if (!alive()) throw new Error(`程序退出了，第 ${n} 次操作「${name}」\n${output().slice(-3000)}`);
      if (!(await js("return window.__soak === true").catch(() => false)))
        throw new Error(`页面重新加载过，多半是网页进程崩了，第 ${n} 次操作「${name}」：${e.message}`);
      bad.push(`第 ${n} 次操作「${name}」：${e.message}`);
      console.log(`  ✖ ${bad.at(-1)}`);
      await online(60_000);
    }
    n++;
    // 写满的换成新的
    const full = talks.filter((v) => v.events.length >= FULL && !v.running);
    if (full.length) {
      for (const v of full) {
        talks.splice(talks.indexOf(v), 1);
        c.all.delete(v.id);
        add(v.slot);
      }
      s.send({ t: "chat_sessions", sessions: s.sessions });
      await until("列表换好了", async () => {
        await js("return app.bench.expand()");
        return js(
          `const l = [...document.querySelectorAll('.conv .t')].map((x) => x.textContent); return ${q(talks.map((v) => v.title))}.every((t) => l.includes(t))`,
        );
      });
    }
  }
  await sample();
  if (page) {
    const o = objects(page.pid);
    console.log(
      o
        ? `  页面进程里的对象：${Object.entries(o)
            .map(([k, v]) => `${k} ${v}`)
            .join("，")}`
        : "  数不了页面进程里的对象（heap 没权限）",
    );
    if (o) writeFileSync(join(out, "objects.json"), JSON.stringify(o, null, 2));
  }

  console.log(`  分项完成次数 ${q(completed)}，轮换对话 ${made - TALKS} 个`);
  const sends = s.got.filter((m) => m.t === "chat_send"),
    once = new Set(sends.map((m) => m.id));
  if (once.size !== asked) bad.push(`发了 ${asked} 条消息，服务器收到 ${once.size} 条`);
  // 窗口看得见和看不见时内存不一样，只比多的那种。前四分之一是热身
  const vis = rows.filter((x) => x.visible).length * 2 >= rows.length,
    l = rows.filter((x) => x.visible === vis).map((x) => x.mb),
    k = Math.floor(l.length / 4);
  if (k >= 3) {
    const early = median(l.slice(k, 2 * k)),
      late = median(l.slice(-k)),
      up = (late / early - 1) * 100;
    console.log(
      `  内存：第二个四分之一 ${early.toFixed(0)} MB，最后四分之一 ${late.toFixed(0)} MB，${up >= 0 ? "涨" : "降"}了 ${Math.abs(up).toFixed(1)}%`,
    );
    if (up > 10) bad.push(`内存涨了 ${up.toFixed(1)}%，上限 10%`);
  } else console.log("  时间太短，没比内存");
  console.log(`  操作 ${n} 次，断线 ${drops} 次，收到 ${answered} 个回答。内存曲线在 ${csv}`);
  if (bad.length) throw new Error(`${bad.length} 个问题：\n${bad.join("\n")}`);
}

await run("soak", [[`长跑 ${minutes} 分钟`, soak]], { only: "" });
