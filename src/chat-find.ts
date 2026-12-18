import { splitMessage } from "./attach/format";
import { md } from "./markdown";
import type { Item } from "./timeline";

export type FindPart = { text: string; selector?: string; index?: number };
export type FindHit = { item: Item; row: number; step?: number; part: FindPart; occurrence: number };
export type FindRequest = { focus: number; seed?: { id: number; query: string } };
export type FindStep = { item: { id: number }; step: number; part: FindPart };
export type FindHostProps = { findRequest?: FindRequest; closeFind?: () => void };

const plain = /^[^\\`*_~<>&!#[\]|\r\n$]+$/;
// 页面上看不到的不算：代码块的按钮、公式给读屏用的那一份、本机图片的占位（图片读出来以后会换掉）
const skip = ".code-bar, .katex-mathml, .local-img";

function* textNodes(root: Node): Generator<Text> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return node instanceof Element
        ? node.matches(skip)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_SKIP
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) yield node as Text;
}

// 把 Markdown 在页面外渲染一遍再取字：标记符号和链接地址不算进去，跨行内样式的一句话也能整句找到。
export function markdownFindText(text: string, streaming = false): string {
  // 开头是空白、列表符号或数字的一行可能被当成列表、分隔线、代码块，符号不会画出来
  if (!text || (plain.test(text) && !/^[\s\d+=-]/.test(text))) return text;
  const template = document.createElement("template");
  template.innerHTML = md(text, streaming);
  return Array.from(textNodes(template.content), (node) => node.data).join("");
}

export const findPattern = (term: string) => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");

type Entry = Omit<FindHit, "item" | "row">;
type Source = [FindPart, step?: number];
const projections = new WeakMap<Item, Source[]>();

export function timelineFinder(term: string, steps?: (item: Extract<Item, { k: "steps" }>) => Iterable<Source>) {
  const pattern = findPattern(term);
  const cached = new WeakMap<Item, Entry[]>();
  // 正在输出的回答每个查询词只取一次，答完再重建，不跟着每段新字重算；改了查询词会取到最新的字。
  const inFlight = new Map<number, Entry[]>();
  function* sources(item: Item): Generator<Source> {
    switch (item.k) {
      case "user":
        yield [{ text: splitMessage(item.text).rest, selector: ".bubble" }];
        break;
      case "ai":
        yield [{ text: markdownFindText(item.text, item.streaming), selector: ".prose" }];
        break;
      case "note":
        yield [{ text: item.text }];
        break;
      case "resume":
        if (!item.canceled) yield [{ text: item.text }];
        break;
      case "guest":
        if (item.state === "done") yield [{ text: markdownFindText(item.text), selector: ".prose" }];
        break;
      case "file":
        yield [{ text: item.name, selector: ".cloud-file-name" }];
        yield [{ text: item.note, selector: ".cloud-file-note" }];
        break;
      case "card":
        if (item.kind === "plan")
          yield [{ text: markdownFindText(String(item.data?.plan ?? "")), selector: ".prose.plan" }];
        break;
      case "steps":
        if (steps) yield* steps(item);
        break;
    }
  }
  function entries(item: Item): Entry[] {
    if (item.k === "steps" && !steps) return [];
    const streaming = item.k === "ai" && item.streaming;
    const old = streaming ? inFlight.get(item.id) : cached.get(item);
    if (old) return old;
    let parts = projections.get(item);
    if (!parts) {
      parts = [...sources(item)];
      if (!streaming) projections.set(item, parts);
    }
    const found: Entry[] = [];
    for (const [part, step] of parts) {
      pattern.lastIndex = 0;
      for (let occurrence = 0; pattern.test(part.text); occurrence++) {
        found.push({ part, step, occurrence });
      }
    }
    if (streaming) inFlight.set(item.id, found);
    else {
      inFlight.delete(item.id);
      cached.set(item, found);
    }
    return found;
  }
  return (items: Item[]): FindHit[] => {
    const hits: FindHit[] = [];
    if (term)
      items.forEach((item, row) => {
        for (const entry of entries(item)) hits.push({ ...entry, item, row });
      });
    return hits;
  };
}

// 只动选中那一行里选中的那一栏。位置落在真实的文字节点上，命中跨了行内标签也一样。
export function matchRange(root: Element, term: string, occurrence: number): Range | undefined {
  const nodes = [...textNodes(root)];
  const text = nodes.map((node) => node.data).join("");
  const pattern = findPattern(term);
  let match = pattern.exec(text);
  while (match && occurrence-- > 0) match = pattern.exec(text);
  if (!match) return;
  const end = pattern.lastIndex;
  const range = document.createRange();
  let offset = 0;
  for (const node of nodes) {
    const next = offset + node.length;
    if (offset <= match.index && match.index < next) range.setStart(node, match.index - offset);
    if (end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
}

export function centerFindHit(box: HTMLElement, row: Element, range?: Range) {
  // 长输出和代码块在对话里还有自己的滚动区
  const rect = () => range?.getBoundingClientRect() ?? row.getBoundingClientRect();
  for (let el = range?.startContainer.parentElement; el && el !== box; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) continue;
    const style = getComputedStyle(el);
    const view = el.getBoundingClientRect(),
      hit = rect();
    const zoom = view.height / el.offsetHeight || 1;
    if (/auto|scroll/.test(style.overflowY))
      el.scrollTop += (hit.top + hit.bottom - view.top - view.bottom) / (2 * zoom);
    if (/auto|scroll/.test(style.overflowX) && (hit.left < view.left || hit.right > view.right)) {
      el.scrollLeft += (hit.left + hit.right - view.left - view.right) / (2 * zoom);
    }
  }
  const view = box.getBoundingClientRect(),
    hit = rect();
  const scale = view.height / box.offsetHeight || 1;
  box.scrollTop += (hit.top + hit.bottom - view.top - view.bottom) / (2 * scale);
}

/** 记下现在有哪些条目和步骤，返回一个函数：往前翻页以后，哪些命中是新翻出来的 */
export function olderHits(items: Item[]) {
  const ids = new Set(items.map((it) => it.id));
  const steps = new WeakSet<object>();
  for (const it of items) if (it.k === "steps") for (const s of it.steps) steps.add(s);
  return (now: Item[], hits: FindHit[]) => {
    // 原来的第一条可能被并掉或换了编号（timeline.ts 的 join），所以认「原来有的里面现在排最前的那条」
    const edge = now.findIndex((it) => ids.has(it.id));
    const above = (hit: FindHit) => edge < 0 || hit.row < edge;
    return hits.filter((hit) => {
      if (edge >= 0 && hit.row > edge) return false;
      if (hit.step === undefined || hit.item.k !== "steps") return above(hit);
      // 同一轮的步骤被分页切开的会并成一组，新翻出来的排在原有的前面
      const old = hit.item.steps.findIndex((s) => steps.has(s));
      return old < 0 ? above(hit) : hit.step < old;
    });
  };
}

/** 视口顶边往下第一行是第几个条目。rows 是消息列的全部子元素，前 leading 个不是条目，条目共 count 个 */
export function firstRowInView(box: HTMLElement, rows: ArrayLike<Element>, leading: number, count: number): number {
  const top = box.getBoundingClientRect().top;
  let lo = leading,
    hi = Math.min(rows.length, leading + count);
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].getBoundingClientRect().bottom > top) hi = mid;
    else lo = mid + 1;
  }
  return lo - leading;
}
