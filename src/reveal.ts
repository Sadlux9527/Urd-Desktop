// 流式回答逐字淡入，照 DSH features/chat-reveal：每个新到的字从全透明走 8 档到本色，用时 --dsh-claude-duration-stream-fade（240ms）。
// 用 CSS Custom Highlight API 上色，不拆 DOM、不加 span。md() 每来一段就整段重写 innerHTML，所以字的位置按
// 「这块回答拼起来的全文」里的下标记，每次重写后重新走一遍文本节点。样式在 styles.css 的 ::highlight(c2-tok-N)。
import { motionMs } from "./motion";

const STEPS = 8;
const PREFIX = "c2-tok-";
/** 第一次见到这块回答时，字数在这以内才算「回答刚开头」从头淡入；更多的是打开对话时已经写了一半的，直接显示 */
const FIRST_SIGHT = 200;
/** 一次来太多字（粘贴大段代码之类）不淡入，直接显示 */
const BURST = 2048;

type Entry = { node: Text; start: number };
type Run = { el: HTMLElement; start: number; len: number; bornAt: number };

const seen = new WeakMap<HTMLElement, string>(); // 上次看到的全文
const snaps = new WeakMap<HTMLElement, Entry[]>(); // 上次走出来的文本节点表
let runs: Run[] = [];
let cursor = 0; // 下一个字最早从什么时候开始淡入：所有批次排在同一条时钟上，后到的字不会比先到的更亮
let frame = 0;
const highlights: (Highlight | null)[] = new Array(STEPS).fill(null);

const supported = () => typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";
const reduced = () => document.documentElement.dataset.motion === "reduced";
const fadeMs = () => motionMs("--dsh-claude-duration-stream-fade", 240);

function walk(el: HTMLElement) {
  const out: Entry[] = [];
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0;
  for (let n = tw.nextNode() as Text | null; n; n = tw.nextNode() as Text | null) {
    out.push({ node: n, start: at });
    at += n.data.length;
  }
  return { entries: out, length: at };
}

/** 下标落在哪个文本节点里（二分） */
function entryAt(list: Entry[], at: number) {
  let lo = 0,
    hi = list.length - 1,
    found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].start <= at) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

function clear() {
  for (let s = 0; s < STEPS; s++)
    if (highlights[s]) {
      CSS.highlights.delete(PREFIX + s);
      highlights[s] = null;
    }
}

// 字的颜色：::highlight 里的 currentColor 不可靠，把所在元素自己的颜色写到 --rv-color 上（链接、代码、加粗颜色各不相同）
// 按帧先统一读 getComputedStyle 再统一写 style，避免读写交替引起多次样式重算
const colored = new WeakSet<Element>();
function flushColors(els: Set<Element>) {
  if (!els.size) return;
  const pairs: [HTMLElement, string][] = [];
  for (const el of els) {
    colored.add(el);
    pairs.push([el as HTMLElement, getComputedStyle(el).color]);
  }
  for (const [el, c] of pairs) el.style?.setProperty("--rv-color", c);
}

function paint(now: number) {
  frame = 0;
  const fade = fadeMs();
  const buckets: StaticRange[][] = Array.from({ length: STEPS }, () => []);
  const pending: { step: number; node: Text; s: number; e: number }[] = [];
  const last: (number | null)[] = new Array(STEPS).fill(null); // 每档最后一段在 pending 里的下标
  const kept: Run[] = [];
  const needColor = new Set<Element>();
  for (const r of runs) {
    const age = now - r.bornAt;
    if (age >= fade || !r.el.isConnected) continue;
    kept.push(r);
    const list = snaps.get(r.el);
    if (!list) continue;
    const i = entryAt(list, r.start);
    if (i < 0) continue;
    const { node, start } = list[i];
    const s = r.start - start;
    const e = Math.min(node.data.length, s + r.len);
    if (s >= e) continue;
    const step = age <= 0 ? 0 : Math.min(STEPS - 1, Math.floor((age / fade) * STEPS));
    const pe = node.parentElement;
    if (pe && !colored.has(pe)) needColor.add(pe);
    // 同一节点里挨着、又在同一档的字并成一段
    const li = last[step];
    const prev = li === null ? null : pending[li];
    if (prev && prev.node === node && prev.e === s) {
      prev.e = e;
      continue;
    }
    last[step] = pending.push({ step, node, s, e }) - 1;
  }
  flushColors(needColor);
  runs = kept;
  for (const p of pending)
    buckets[p.step].push(
      new StaticRange({ startContainer: p.node, startOffset: p.s, endContainer: p.node, endOffset: p.e }),
    );
  for (let s = 0; s < STEPS; s++) {
    if (!buckets[s].length) {
      if (highlights[s]) {
        CSS.highlights.delete(PREFIX + s);
        highlights[s] = null;
      }
      continue;
    }
    let h = highlights[s];
    if (!h) {
      h = new Highlight();
      highlights[s] = h;
      CSS.highlights.set(PREFIX + s, h);
    } else h.clear();
    for (const r of buckets[s]) h.add(r);
  }
  if (runs.length) frame = requestAnimationFrame(paint);
  else clear();
}

/**
 * 新旧全文对齐。md() 每次整段重新渲染，小改动很常见：**粗体**、`代码`、标题井号收尾后标记字符从正文里消失。
 * 从头逐字比，遇到不同就试「旧文删了 1–8 个字」或「新文插了 1–8 个字」能不能接上；接不上就把后面当成重写。
 * fresh：新文里新出现的字段；move：旧下标 → 新下标（对不上返回 -1）。
 */
function align(a: string, b: string) {
  const K = 4; // 接上要连续对上几个字
  const map = new Int32Array(a.length).fill(-1);
  const fresh: [number, number][] = [];
  let i = 0,
    j = 0;
  // 纯追加是最常见的：先走掉公共前缀
  while (i < a.length && j < b.length) {
    if (a.charCodeAt(i) === b.charCodeAt(j)) {
      map[i++] = j++;
      continue;
    }
    let hit = false;
    for (let d = 1; d <= 8 && !hit; d++) {
      const md = Math.min(K, a.length - i - d, b.length - j);
      const mi = Math.min(K, a.length - i, b.length - j - d);
      if (md > 0 && a.substr(i + d, md) === b.substr(j, md)) {
        i += d;
        hit = true;
      } else if (mi > 0 && a.substr(i, mi) === b.substr(j + d, mi)) {
        fresh.push([j, j + d]);
        j += d;
        hit = true;
      }
    }
    if (!hit) break;
  }
  if (j < b.length) {
    // 剩下的：旧文也还剩很多就是整块重写，只淡入多出来的那部分，免得已经看过的字又闪一遍
    const rest = a.length - i;
    fresh.push([rest > 64 ? Math.max(j, b.length - Math.max(0, b.length - a.length)) : j, b.length]);
  }
  return { fresh, move: (k: number) => (k < map.length ? map[k] : -1) };
}

/**
 * 流式长代码块把还在长的那一段（from）开头 cut 个字定成新的一段（to，刚挂上）：那些字里还在淡入的跟到 to 上接着淡入，
 * from 从 cut 起重新计数，下一次 revealScan(from) 看到的就只是后面新长出来的字。cut 落在换行后，不会把一个字劈开。
 * from 还没扫过（打开对话时代码已经写了一大段）：现在显示的都算看过了，不再淡入。
 * 一批来了好几行时，cut 会落在这批新字中间：定下来的那段开头是上次看到的字，后面那些新字在那段里淡入。
 * 要在 revealScan(from) 之前调，淡入的先后才和字的先后一样。
 */
export function revealHandOff(from: HTMLElement, to: HTMLElement, cut: number) {
  const old = seen.get(from);
  seen.set(from, old === undefined ? from.textContent || "" : old.slice(cut));
  let moved = false;
  for (const r of runs) {
    if (r.el !== from) continue;
    if (r.start < cut) {
      r.el = to;
      moved = true;
    } else r.start -= cut;
  }
  if (old !== undefined && cut > old.length) {
    seen.set(to, old);
    revealScan(to, true);
  } else if (moved) snaps.set(to, walk(to).entries);
}

/**
 * 这块回答的 DOM 刚被改写过（AiMsg 的 useLayoutEffect 里调，浏览器还没画）：量出新长出来的字，排进淡入队列，
 * 并立刻画一帧，让新字在第一帧就是透明的。
 */
export function revealScan(el: HTMLElement | null, live: boolean) {
  if (!el) return;
  if (!live || !supported() || reduced()) {
    if (runs.some((r) => r.el === el)) {
      runs = runs.filter((r) => r.el !== el);
      paint(performance.now());
    }
    seen.delete(el);
    snaps.delete(el);
    return;
  }
  const { entries, length } = walk(el);
  snaps.set(el, entries);
  const full = el.textContent || "";
  let old = seen.get(el);
  seen.set(el, full);
  if (old === undefined) {
    if (length > FIRST_SIGHT) return;
    old = "";
  }
  if (old === full) return;
  const { fresh, move } = align(old, full);
  // 还在淡入的字搬到重写后的新位置；对不上的（被删掉的星号、反引号之类）丢掉
  runs = runs.filter((r) => {
    if (r.el !== el) return true;
    const to = move(r.start);
    if (to < 0) return false;
    r.start = to;
    return true;
  });
  const n = fresh.reduce((a, [s, e]) => a + e - s, 0);
  if (n <= 0 || n > BURST) {
    if (runs.length) paint(performance.now());
    return;
  }

  // 按字拆（代理对算一个字），一批字依次错开 ≤ 4.8ms 起步，扫过去；每个字最多等一个淡入时长
  const fade = fadeMs();
  const chars: [number, number][] = [];
  for (const [s, e] of fresh) {
    for (let i = s; i < e;) {
      const c = full.charCodeAt(i);
      const len = c >= 0xd800 && c <= 0xdbff && i + 1 < e ? 2 : 1;
      if (!/\s/.test(full[i])) chars.push([i, len]);
      i += len;
    }
  }
  const now = performance.now();
  const stagger = chars.length <= 1 ? 0 : Math.min(Math.min(8, Math.max(1, fade / 50)), fade / (chars.length - 1));
  const latest = now + fade;
  let t = Math.max(now, cursor);
  for (const [start, len] of chars) {
    runs.push({ el, start, len, bornAt: Math.min(t, latest) });
    t += stagger;
  }
  cursor = Math.min(t, latest);
  if (frame) cancelAnimationFrame(frame);
  paint(now);
}
