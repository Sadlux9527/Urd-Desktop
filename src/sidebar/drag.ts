// 侧栏跨平台指针拖拽排序 hook（替代 HTML5 draggable，兼容 Windows WebView2 原生拖放）
// 独立管理拖拽状态、pointerup/pointercancel 区分与组件卸载清理。
import { useEffect, useRef, useState } from "react";

export type DragKind = "ws" | "conv";
export type DragState = { kind: DragKind; from: string; over: string; after: boolean } | null;

export function useSidebarDrag({
  manual,
  onDropWs,
  onDropConv,
}: {
  manual: boolean;
  onDropWs: (from: string, to: string, after: boolean) => void;
  onDropConv: (from: string, to: string, after: boolean) => void;
}) {
  const [dragState, setDragState] = useState<DragState>(null);
  const suppressClickUntil = useRef(0);
  const cleanupRef = useRef<(() => void) | null>(null);
  const dropWsRef = useRef(onDropWs);
  const dropConvRef = useRef(onDropConv);
  dropWsRef.current = onDropWs;
  dropConvRef.current = onDropConv;

  // 组件卸载（例如 Hover Peek 侧栏收起）时强制解除监听与 body 态
  useEffect(
    () => () => {
      cleanupRef.current?.();
    },
    [],
  );

  const hitAt = (kind: DragKind, x: number, y: number): { over: string; after: boolean } | null => {
    const attr = kind === "ws" ? "data-drag-ws" : "data-drag-conv";
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>(`[${attr}]`);
    if (!hit) return null;
    const over = hit.getAttribute(attr);
    if (!over) return null;
    const r = hit.getBoundingClientRect();
    return { over, after: y > r.top + r.height / 2 };
  };

  const startDrag = (kind: DragKind, from: string, e: React.PointerEvent) => {
    if (!manual || e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest(".day-acts, .conv-acts")) return;
    cleanupRef.current?.();

    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let latest: DragState = null;

    const cleanup = () => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onCancel);
      removeEventListener("keydown", onKeyDown);
      removeEventListener("blur", onCancel);
      document.body.classList.remove("c2-reordering");
      if (cleanupRef.current === cleanup) cleanupRef.current = null;
    };

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        active = true;
        document.body.classList.add("c2-reordering");
      }
      const hit = hitAt(kind, ev.clientX, ev.clientY);
      if (!hit) {
        if (latest) {
          latest = null;
          setDragState(null);
        }
        return;
      }
      if (!latest || latest.over !== hit.over || latest.after !== hit.after) {
        latest = { kind, from, over: hit.over, after: hit.after };
        setDragState(latest);
      }
    };

    const onUp = (ev: PointerEvent) => {
      cleanup();
      if (!active) return;
      suppressClickUntil.current = Date.now() + 200;
      const finalHit = hitAt(kind, ev.clientX, ev.clientY);
      if (finalHit && finalHit.over !== from) {
        if (kind === "ws") dropWsRef.current(from, finalHit.over, finalHit.after);
        else dropConvRef.current(from, finalHit.over, finalHit.after);
      }
      setDragState(null);
    };

    const onCancel = () => {
      cleanup();
      if (active) {
        suppressClickUntil.current = Date.now() + 200;
        setDragState(null);
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onCancel();
    };

    cleanupRef.current = cleanup;
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onCancel);
    addEventListener("keydown", onKeyDown);
    addEventListener("blur", onCancel);
  };

  const isClickSuppressed = () => Date.now() < suppressClickUntil.current;

  return { dragState, startDrag, isClickSuppressed };
}
