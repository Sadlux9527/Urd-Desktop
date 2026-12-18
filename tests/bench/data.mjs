// 性能和长跑用的对话：固定种子，每次生成的一模一样，不用真实对话。
const WORDS =
  "先看一下这个文件的结构再决定怎么改比较稳妥这里的逻辑分成三步读取配置合并默认值最后写回磁盘如果中途失败就保留原来的内容不动另外要注意编码和换行符在两个系统上不一样测试也要覆盖到空文件和很大的文件".match(
    /.{2,5}/gu,
  );

/** mulberry32：够用的小随机数 */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function writer(seed) {
  const r = rng(seed),
    int = (a, b) => a + Math.floor(r() * (b - a + 1)),
    pick = (l) => l[int(0, l.length - 1)];
  const words = (n) => Array.from({ length: n }, () => pick(WORDS)).join("");
  const para = () => Array.from({ length: int(2, 4) }, () => words(int(4, 12))).join("，") + "。";
  const code = (n) =>
    "```ts\n" +
    Array.from(
      { length: n },
      (_, i) =>
        `${i % 5 ? "  " : ""}const value${i} = await load("${int(1, 999)}.json", { retry: ${int(1, 5)}, strict: ${r() > 0.5} }); // ${words(2)}`,
    ).join("\n") +
    "\n```";
  const table = (n) =>
    "| 文件 | 行数 | 说明 |\n| --- | ---: | --- |\n" +
    Array.from({ length: n }, () => `| \`src/${words(1)}.ts\` | ${int(10, 2000)} | ${words(4)} |`).join("\n");
  const list = (n) => Array.from({ length: n }, () => `- **${words(2)}**：${words(int(4, 10))}`).join("\n");
  const answer = () =>
    [para(), pick([() => code(int(6, 24)), () => table(int(3, 8)), () => list(int(3, 7)), para])(), para()].join(
      "\n\n",
    );
  const output = (n) =>
    Array.from({ length: n }, (_, i) => `${String(i + 1).padStart(5)}  ${words(3)} ${int(1000, 999999)} ok`).join("\n");
  return { int, words, para, code, table, list, answer, output };
}

/** 一轮 12 条：提问、思考、三次工具（一次输出很长）、两段回答 */
export function conversation(name, count, seed) {
  const w = writer(seed),
    all = [];
  for (let i = 1; all.length < count; i++) {
    all.push(
      ["user", `${name} 第 ${i} 问：${w.words(w.int(4, 20))}`],
      ["thinking", w.para()],
      ["tool_call", `fs_read({"path":"src/${w.words(1)}.ts"})`],
      ["tool_result", w.output(w.int(5, 30))],
      ["text", w.para()],
      ["tool_call", `exec({"command":"pnpm test ${i}"})`],
      ["tool_result", w.output(w.int(80, 200))],
      ["tool_call", `fs_edit({"path":"a.ts","old_text":"${w.words(6)}","new_text":"${w.words(6)}"})`],
      ["tool_result", "ok"],
      ["text", `${w.answer()}\n\n${name} 第 ${i} 答完。`],
      ["mark", `m-${i}`],
      ["stats", { ms: 30_000, requests: 4, input: 900, output: 700, cache_read: 40_000, context: 50_000 }],
    );
  }
  return all.slice(0, count);
}

/** 流式推的那一段：count 截，每截 size 个字 */
export function stream(count, size, seed) {
  const w = writer(seed),
    parts = [];
  for (let n = 0, i = 0; n < count * size; i++) {
    const t = [w.para, () => w.list(5), () => w.code(12), () => w.table(5)][i % 4]();
    parts.push(t);
    n += [...t].length + 2;
  }
  return [...parts.join("\n\n")].slice(0, count * size).join("");
}

/** 整段只有一个代码块：拆不出稳定块，流式时每批都整段解析、高亮、消毒（最坏的情况）。最后合上代码块再写一句结束语。 */
export function longCode(length, seed) {
  const w = writer(seed),
    end = "\n```\n\n测量回答结束。";
  let body = "```ts\n";
  for (let i = 0; body.length + end.length < length; i++)
    body += `${i % 5 ? "  " : ""}const value${i} = await load("${w.int(1, 999)}.json", { retry: ${w.int(1, 5)} }); // ${w.words(2)}\n`;
  return body.slice(0, length - end.length).replace(/\n$/, "") + end;
}

/** End between complete Markdown blocks so the closing render sees valid code and tables. */
export function longAnswer(length, seed) {
  const w = writer(seed),
    end = "\n\n测量回答结束。";
  let out = "";
  for (let i = 0; ; i++) {
    const block = [w.para, () => w.code(12), () => w.table(5), () => w.list(5)][i % 4]() + "\n\n";
    if (out.length + block.length + end.length > length) break;
    out += block;
  }
  return out + "字".repeat(length - out.length - end.length) + end;
}
