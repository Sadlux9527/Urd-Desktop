// 项目资料的关键词检索（计划阶段 3）。不做向量，不引库：标题加正文，BM25 打分。
// 中文按字切，再加相邻两字（单字太泛，两字词才有区分度）；英文、数字按词切，统一小写。
// 索引在内存里，按资料文件分组，原文件变了只重建那一份。

export interface Doc {
  sid: string; // 资料文件 id
  n: number; // 第几块
  title: string; // 块标题：第 3 页、某个小标题
  text: string;
  source: string; // 文件名，显示用
  path: string; // 原文件路径
}
export interface Hit {
  doc: Doc;
  score: number;
  rel: number;
}

const CJK = /[㐀-鿿豈-﫿]/;
const UNI_W = 0.3; // 单字的权重
const K1 = 1.2,
  B = 0.75;

/** 切词。单字以 1 个字符表示，两字、英文词都至少 2 个字符，互不冲突。 */
export function tokenize(s: string): string[] {
  const out: string[] = [];
  const t = s.toLowerCase();
  let run = "";
  const flushCjk = () => {
    for (let i = 0; i < run.length; i++) {
      out.push(run[i]);
      if (i + 1 < run.length) out.push(run[i] + run[i + 1]);
    }
    run = "";
  };
  let word = "";
  const flushWord = () => {
    if (word.length >= 2 || /^\d$/.test(word)) out.push(word);
    word = "";
  };
  for (const ch of t) {
    if (CJK.test(ch)) {
      flushWord();
      run += ch;
    } else if (/[a-z0-9_]/.test(ch)) {
      flushCjk();
      word += ch;
    } else {
      flushCjk();
      flushWord();
    }
  }
  flushCjk();
  flushWord();
  return out;
}

const weight = (tok: string) => (tok.length === 1 && CJK.test(tok) ? UNI_W : 1);

interface Entry {
  doc: Doc;
  tf: Map<string, number>;
  len: number;
}

export class Index {
  private bySource = new Map<string, Entry[]>();
  private df = new Map<string, number>();
  private total = 0;
  private lenSum = 0;

  get size() {
    return this.total;
  }
  has(sid: string) {
    return this.bySource.has(sid);
  }

  /** 换掉一份资料的全部块。 */
  setSource(sid: string, docs: Doc[]) {
    this.removeSource(sid);
    const list: Entry[] = docs.map((doc) => {
      const tf = new Map<string, number>();
      const toks = [...tokenize(doc.title), ...tokenize(doc.title), ...tokenize(doc.text)]; // 标题算两遍
      for (const k of toks) tf.set(k, (tf.get(k) ?? 0) + 1);
      for (const k of tf.keys()) this.df.set(k, (this.df.get(k) ?? 0) + 1);
      this.total++;
      this.lenSum += toks.length;
      return { doc, tf, len: toks.length };
    });
    this.bySource.set(sid, list);
  }

  removeSource(sid: string) {
    const list = this.bySource.get(sid);
    if (!list) return;
    for (const e of list) {
      for (const k of e.tf.keys()) {
        const n = (this.df.get(k) ?? 1) - 1;
        if (n > 0) this.df.set(k, n);
        else this.df.delete(k);
      }
      this.total--;
      this.lenSum -= e.len;
    }
    this.bySource.delete(sid);
  }

  /**
   * 最相关的 k 块。rel 是相对分（0–1，按「每个查询词都命中一次」的分数归一），
   * 低于 minRel 的不要；只命中单字、没有命中任何两字词或英文词的也不要（单字太泛）。
   */
  search(q: string, k = 4, minRel = 0.18): Hit[] {
    const qt = [...new Set(tokenize(q))];
    if (!qt.length || !this.total) return [];
    const avg = this.lenSum / this.total;
    const idf = (tok: string) => {
      const n = this.df.get(tok) ?? 0;
      return Math.log(1 + (this.total - n + 0.5) / (n + 0.5));
    };
    // 归一用的满分：每个查询词在一篇平均长度的文档里出现一次
    const full = qt.reduce((s, tok) => s + weight(tok) * Math.log(1 + (this.total + 0.5) / 1.5), 0);
    const hits: Hit[] = [];
    for (const list of this.bySource.values()) {
      for (const e of list) {
        let score = 0,
          strong = false;
        for (const tok of qt) {
          const f = e.tf.get(tok);
          if (!f) continue;
          if (weight(tok) === 1) strong = true;
          score += (weight(tok) * idf(tok) * (f * (K1 + 1))) / (f + K1 * (1 - B + (B * e.len) / avg));
        }
        if (!strong || score <= 0) continue;
        const rel = Math.min(1, score / full);
        if (rel >= minRel) hits.push({ doc: e.doc, score, rel });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, k);
  }
}

// ---- 切块：把提取好的文字按段落拼成不超过 max 字的块 ----

export function pack(text: string, max = 1500): string[] {
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (let p of paras) {
    while (p.length > max) {
      // 一段就超长：硬切
      if (cur) {
        out.push(cur);
        cur = "";
      }
      out.push(p.slice(0, max));
      p = p.slice(max);
    }
    if (cur && cur.length + p.length + 2 > max) {
      out.push(cur);
      cur = "";
    }
    cur = cur ? cur + "\n\n" + p : p;
  }
  if (cur) out.push(cur);
  return out;
}
