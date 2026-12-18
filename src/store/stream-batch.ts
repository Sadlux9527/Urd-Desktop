import type { Timeline } from "../timeline";

type TextDelta = "delta" | "thinking_delta";

export function createStreamBatch({
  timeline,
  sync,
  trackActivity = false,
}: {
  timeline: () => Timeline | null;
  sync: (kind: string, at: number) => void;
  trackActivity?: boolean;
}) {
  let frame = 0;
  let delta = "",
    thinking = "";
  let dirty = false;
  let lastKind = "",
    lastAt = 0;

  function cancelFrame() {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }
  function clearPending() {
    delta = "";
    thinking = "";
    dirty = false;
    lastKind = "";
    lastAt = 0;
  }
  function flush() {
    cancelFrame();
    if (!delta && !thinking && !dirty) return;
    const d = delta,
      th = thinking,
      kind = lastKind,
      at = lastAt;
    clearPending();
    const tl = timeline();
    if (!tl) return;
    tl.removeStarting();
    if (th) tl.apply("thinking_delta", th);
    if (d) tl.apply("delta", d);
    sync(kind, at);
  }
  function schedule(kind: TextDelta | "agent_text") {
    if (trackActivity) {
      lastKind = kind;
      lastAt = Date.now();
    }
    if (!frame) frame = requestAnimationFrame(flush);
  }

  return {
    get lastKind() {
      return lastKind;
    },
    get lastAt() {
      return lastAt;
    },
    flush,
    reset() {
      cancelFrame();
      clearPending();
    },
    enqueue(kind: TextDelta, text: string) {
      // A change of kind is an ordering boundary even within the same frame.
      if (kind === "delta") {
        if (thinking) flush();
        delta += text ?? "";
      } else {
        if (delta) flush();
        thinking += text ?? "";
      }
      schedule(kind);
    },
    flushText() {
      if (delta || thinking) flush();
    },
    queueAgentSync() {
      dirty = true;
      schedule("agent_text");
    },
  };
}
