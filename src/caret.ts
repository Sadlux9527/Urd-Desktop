// 光标滑动（DSH features/caret）：原生光标只有颜色能改、不能过渡，所以把它压成透明，
// 自己画一根，每次换位置用 80ms 滑过去。位置靠一个隐藏的镜像 div 量（同样字体、宽度、换行规则，
// 光标前的字 + 一个 span，span 的第一个矩形就是光标所在）。
// 量不出来、输入法正在组字、选中了一段：都交还原生光标，宁可不滑也不能没光标。
import { motionReduced } from "./motion";

const MIRRORED = [
  "direction",
  "font-family",
  "font-size",
  "font-size-adjust",
  "font-stretch",
  "font-style",
  "font-variant",
  "font-weight",
  "font-feature-settings",
  "font-variation-settings",
  "font-kerning",
  "letter-spacing",
  "word-spacing",
  "line-height",
  "text-align",
  "text-indent",
  "text-transform",
  "tab-size",
  "white-space",
  "word-break",
  "overflow-wrap",
  "hyphens",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
];

/**
 * 给一个 textarea 接上画出来的光标。父元素要是定位容器（.input-box 是）。
 * queue：程序改了值或光标（不发事件）以后叫一声；dispose：拆掉。
 */
export function attachCaret(ta: HTMLTextAreaElement) {
  const host = ta.parentElement;
  if (!host) return { queue: () => {}, dispose: () => {} };
  const bar = document.createElement("div");
  bar.className = "caret-bar";
  bar.setAttribute("aria-hidden", "true");
  host.appendChild(bar);
  let shown = false,
    queued = 0,
    composing = false,
    endKeyed = false;
  let cache = { key: "", spot: null as null | { dx: number; dy: number; h: number } };
  // 复用隐藏镜像 div 与已拷贝样式，避免每次击键都 createElement / appendChild / 25×setProperty / remove
  let mirror: HTMLDivElement | null = null;
  let mirrorMark: HTMLSpanElement | null = null;
  let styleDirty = true;
  let cachedStyleKey = "";
  let cachedPadX = 0;
  let cachedLineH = 0;

  const ensureMirror = () => {
    if (!mirror) {
      mirror = document.createElement("div");
      mirror.style.cssText =
        "position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none;margin:0;border:0;box-sizing:content-box;height:auto;overflow:hidden";
      mirrorMark = document.createElement("span");
      document.body.appendChild(mirror);
    }
    return mirror;
  };

  const release = () => {
    ta.classList.remove("caret-drawn");
    bar.classList.remove("on");
    shown = false;
  };

  const measure = () => {
    const at = ta.selectionEnd;
    const m = ensureMirror();
    if (styleDirty) {
      const cs = getComputedStyle(ta);
      cachedPadX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      cachedLineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
      const copied = MIRRORED.map((n) => cs.getPropertyValue(n));
      MIRRORED.forEach((n, i) => m.style.setProperty(n, copied[i]));
      cachedStyleKey = copied.join("\u0000");
      styleDirty = false;
    }
    const width = Math.max(0, ta.clientWidth - cachedPadX);
    const key = `${endKeyed}\u0000${at}\u0000${width}\u0000${ta.value}\u0000${cachedStyleKey}`;
    if (cache.key !== key) {
      m.style.width = width + "px";
      m.textContent = ta.value.slice(0, at);
      mirrorMark!.textContent = ta.value.slice(at) || "​";
      m.appendChild(mirrorMark!);
      const mr = m.getBoundingClientRect();
      let r: DOMRect | undefined = mirrorMark!.getClientRects()[0];
      let edge = r?.left;
      // End 键停在软换行处：画在上一行末尾（WebKit 也是这样画）
      const before = m.firstChild;
      if (endKeyed && r && before instanceof Text && at > 0 && ta.value[at - 1] !== "\n") {
        const p = document.createRange();
        p.setStart(before, at - 1);
        p.setEnd(before, at);
        const rs = p.getClientRects(),
          last = rs[rs.length - 1];
        if (last && last.top < r.top - 1) {
          r = last;
          edge = last.right;
        }
      }
      let h = r?.height ?? 0;
      if (!(h > 0)) h = cachedLineH;
      cache = { key, spot: r && edge !== undefined ? { dx: edge - mr.left, dy: r.top - mr.top, h } : null };
    }
    return cache.spot;
  };

  const sync = () => {
    queued = 0;
    const focused = document.activeElement === ta;
    if (!focused || composing || ta.disabled || ta.readOnly || motionReduced()) {
      release();
      return;
    }
    if (ta.selectionStart !== ta.selectionEnd) {
      bar.classList.remove("on");
      shown = false;
      return;
    }
    if (!ta.classList.contains("caret-drawn")) {
      // 接管前读原生光标颜色；auto 就跟字色
      const cs = getComputedStyle(ta);
      const c = cs.caretColor === "auto" || cs.caretColor === "rgba(0, 0, 0, 0)" ? cs.color : cs.caretColor;
      bar.style.setProperty("--caret-color", c);
    }
    const spot = measure();
    if (!spot) {
      release();
      return;
    }
    const tr = ta.getBoundingClientRect(),
      hr = host.getBoundingClientRect();
    const top = spot.dy - ta.scrollTop;
    // 先在输入框的 CSS 坐标内裁剪，再换算到光标容器的坐标。
    const t = Math.max(top, 0),
      b = Math.min(top + spot.h, ta.clientHeight);
    if (b - t < 1) {
      bar.classList.remove("on");
      shown = false;
      return;
    }
    const hostScaleX = hr.width / host.offsetWidth || 1;
    const hostScaleY = hr.height / host.offsetHeight || 1;
    const taScaleX = tr.width / ta.offsetWidth || 1;
    const taScaleY = tr.height / ta.offsetHeight || 1;
    const left = tr.left + (ta.clientLeft + spot.dx - ta.scrollLeft) * taScaleX;
    const visibleTop = tr.top + (ta.clientTop + t) * taScaleY;
    const x = Math.round((left - hr.left) / hostScaleX - host.clientLeft + host.scrollLeft);
    const y = Math.round((visibleTop - hr.top) / hostScaleY - host.clientTop + host.scrollTop);
    const height = ((b - t) * taScaleY) / hostScaleY;
    ta.classList.add("caret-drawn");
    const fresh = !shown;
    // 刚出现的那一帧直接到位，不从上次的地方滑过来
    if (fresh) bar.style.transitionProperty = "none";
    bar.style.transform = `translate(${x}px, ${y}px)`;
    bar.style.height = height + "px";
    if (fresh) {
      bar.classList.add("on");
      shown = true;
      requestAnimationFrame(() => {
        bar.style.transitionProperty = "";
      });
    }
    // 每次移动重开闪烁：别让人在暗的半拍里以为光标没跟上
    for (const a of bar.getAnimations())
      if (a instanceof CSSAnimation && a.animationName === "caret-blink") a.currentTime = 0;
  };

  const queue = () => {
    if (!queued) queued = requestAnimationFrame(sync);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Shift" || e.key === "Control" || e.key === "Meta" || e.key === "Alt") return;
    endKeyed = e.key === "End" && !e.shiftKey;
  };
  const onInput = () => {
    endKeyed = false;
    queue();
  };
  const onDown = () => {
    endKeyed = false;
  };
  const onCompStart = () => {
    composing = true;
    release();
  };
  const onCompEnd = () => {
    composing = false;
    queue();
  };
  const ro = new ResizeObserver(() => {
    styleDirty = true;
    queue();
  });
  ro.observe(ta);
  ta.addEventListener("focus", queue);
  ta.addEventListener("blur", queue);
  ta.addEventListener("keydown", onKey);
  ta.addEventListener("input", onInput);
  ta.addEventListener("scroll", queue);
  ta.addEventListener("pointerdown", onDown);
  ta.addEventListener("compositionstart", onCompStart);
  ta.addEventListener("compositionend", onCompEnd);
  ta.addEventListener("keyup", queue);
  ta.addEventListener("click", queue);
  ta.addEventListener("selectionchange", queue);
  document.addEventListener("selectionchange", queue);
  // 主题、动效设置变了：data-* 在根节点上
  const mo = new MutationObserver(() => {
    styleDirty = true;
    release();
    queue();
  });
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-motion", "data-theme", "class", "style"],
  });
  queue();
  const dispose = () => {
    cancelAnimationFrame(queued);
    ro.disconnect();
    mo.disconnect();
    ta.removeEventListener("focus", queue);
    ta.removeEventListener("blur", queue);
    ta.removeEventListener("keydown", onKey);
    ta.removeEventListener("input", onInput);
    ta.removeEventListener("scroll", queue);
    ta.removeEventListener("pointerdown", onDown);
    ta.removeEventListener("compositionstart", onCompStart);
    ta.removeEventListener("compositionend", onCompEnd);
    ta.removeEventListener("keyup", queue);
    ta.removeEventListener("click", queue);
    ta.removeEventListener("selectionchange", queue);
    document.removeEventListener("selectionchange", queue);
    release();
    bar.remove();
    mirror?.remove();
    mirror = null;
    mirrorMark = null;
  };
  return { queue, dispose };
}
