// PDF：一页一页往下排，只画看得见的和上下各一屏，离远了放掉位图。上面盖一层透明的字，能选中复制。
import { memo, useEffect, useRef, useState } from "react";
import { TextLayer, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { loadPdf } from "../../nativeDoc";
import { NoView, type ViewProps } from "./load";

type Watch = (el: Element, fn: (near: boolean) => void) => () => void;

export default function PdfView({ path, rel, size, rev }: ViewProps) {
  const [got, setGot] = useState<{ seq: number; doc?: PDFDocumentProxy; ratio: number; err?: string }>({
    seq: 0,
    ratio: 1,
  });
  const seq = useRef(0);
  const docs = useRef(new Map<number, PDFDocumentProxy>());
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState(1);
  const [watch, setWatch] = useState<Watch>();

  useEffect(() => {
    const id = ++seq.current;
    let dead = false;
    void (async () => {
      let doc: PDFDocumentProxy | undefined;
      try {
        doc = await loadPdf(path);
        if (dead) return;
        const vp = (await doc.getPage(1)).getViewport({ scale: 1 });
        if (dead) return;
        docs.current.set(id, doc);
        setGot({ seq: id, doc, ratio: vp.width / vp.height });
        doc = undefined; // 已交给显示这份文档的页面
      } catch (e) {
        if (!dead) setGot({ seq: id, ratio: 1, err: e instanceof Error ? e.message : String(e) });
      } finally {
        void doc?.loadingTask.destroy().catch(() => {});
      }
    })();
    return () => {
      dead = true;
    };
  }, [path, rev]);
  useEffect(() => {
    // 等旧 Page 的 effect 取消渲染和文字层，再销毁被换下的文档。
    for (const [id, doc] of docs.current)
      if (id < got.seq) {
        docs.current.delete(id);
        void doc.loadingTask.destroy().catch(() => {});
      }
  }, [got.seq]);
  useEffect(
    () => () => {
      const old = [...docs.current.values()];
      docs.current.clear();
      queueMicrotask(() => {
        for (const doc of old) void doc.loadingTask.destroy().catch(() => {});
      });
    },
    [],
  );

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fns = new Map<Element, (near: boolean) => void>();
    const io = new IntersectionObserver(
      (list) => {
        for (const e of list) fns.get(e.target)?.(e.isIntersecting);
      },
      { root: el, rootMargin: "100% 0px" },
    );
    setWatch(() => (page: Element, fn: (near: boolean) => void) => {
      fns.set(page, fn);
      io.observe(page);
      return () => {
        fns.delete(page);
        io.unobserve(page);
      };
    });
    const measure = () => setWidth(el.querySelector(".fv-page")?.clientWidth ?? 0);
    measure();
    // 拖宽面板时先跟着缩放，停下来再按新宽度重画
    let t = 0;
    const ro = new ResizeObserver(() => {
      clearTimeout(t);
      t = window.setTimeout(measure, 150);
    });
    ro.observe(el);
    return () => {
      io.disconnect();
      ro.disconnect();
      clearTimeout(t);
    };
  }, [!!got.doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const count = got.doc?.numPages ?? 0;
  const onScroll = () => {
    const el = box.current;
    if (!el || !count) return;
    const mid = el.scrollTop + el.clientHeight / 2,
      list = el.children;
    let lo = 0,
      hi = list.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if ((list[m] as HTMLElement).offsetTop <= mid) lo = m;
      else hi = m - 1;
    }
    setAt(el.scrollTop + el.clientHeight >= el.scrollHeight - 2 ? count : lo + 1);
  };
  useEffect(() => {
    const raf = requestAnimationFrame(onScroll);
    return () => cancelAnimationFrame(raf);
  }, [got.doc]); // eslint-disable-line react-hooks/exhaustive-deps
  if (got.err) return <NoView rel={rel} size={size} why={got.err} />;
  if (!got.doc) return <div className="p-empty">读取中…</div>;
  return (
    <>
      <div className="fv-scroll fv-pdf" ref={box} onScroll={onScroll} tabIndex={0} aria-label={rel}>
        {Array.from({ length: count }, (_, i) => (
          <Page key={`${got.seq}:${i}`} doc={got.doc!} no={i + 1} width={width} ratio={got.ratio} watch={watch} />
        ))}
      </div>
      <div className="fv-foot">
        {Math.min(at, count)} / {count}
      </div>
    </>
  );
}

const Page = memo(function Page({
  doc,
  no,
  width,
  ratio,
  watch,
}: {
  doc: PDFDocumentProxy;
  no: number;
  width: number;
  ratio: number;
  watch?: Watch;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [own, setOwn] = useState(0); // 这一页自己的宽高比，画过才知道，没画过先按第一页的
  useEffect(() => watch?.(el.current!, setNear), [watch]);
  useEffect(() => {
    const host = el.current!;
    if (!near || !width) return;
    let dead = false,
      task: RenderTask | undefined,
      layer: TextLayer | undefined;
    void (async () => {
      const pg = await doc.getPage(no);
      if (dead) return;
      const base = pg.getViewport({ scale: 1 }),
        scale = width / base.width;
      setOwn(base.width / base.height);
      const canvas = document.createElement("canvas"),
        vp = pg.getViewport({ scale: scale * Math.min(window.devicePixelRatio || 1, 2) });
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      task = pg.render({ canvas, viewport: vp, background: "#ffffff" });
      await task.promise;
      if (dead) return;
      const text = document.createElement("div");
      text.className = "textLayer";
      text.style.setProperty("--total-scale-factor", String(scale));
      layer = new TextLayer({
        textContentSource: pg.streamTextContent(),
        container: text,
        viewport: pg.getViewport({ scale }),
      });
      // 重画时选中的字还在旧的那层上：两层一起换
      await layer.render();
      if (!dead) host.replaceChildren(canvas, text);
    })().catch(() => {
      if (!dead) host.textContent = "这一页显示不出来";
    });
    return () => {
      dead = true;
      task?.cancel();
      layer?.cancel();
    };
  }, [near, doc, no, width]);
  useEffect(() => {
    if (near) return;
    const host = el.current!,
      c = host.querySelector("canvas");
    if (c) c.width = c.height = 0; // 早点放掉位图内存
    host.replaceChildren();
  }, [near]);
  return (
    <div
      ref={el}
      className="fv-page"
      role="group"
      aria-label={`第 ${no} 页`}
      style={{ aspectRatio: String(own || ratio) }}
    />
  );
});
