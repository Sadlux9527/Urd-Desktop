// 主区、分屏各自的时间线等哪一次历史回包、多久算超时、断线时取消谁，以及自动往前翻停在哪个游标。
// 页面怎么拼、怎么画留在 store.ts 的 history 回包处理里。
import type { Timeline } from "../timeline";

export const HISTORY_TIMEOUT_MS = 12_000;

export type HistoryRequest = { before?: number; local: boolean; timer: number; failed(detail: string): void };

/** open：现在开着的时间线（主区、分屏）。两栏在同一游标上共用一次请求，只要还有一栏在等就留着超时。 */
export function createHistoryRequests(open: () => (Timeline | null)[]) {
  const pending = new WeakMap<Timeline, HistoryRequest>();
  // 数字：在这个游标上翻过一页没有进展，自动翻页不再请求它；null：往前翻失败过，等手动翻成功一次。
  const stalled = new WeakMap<Timeline, number | null>();

  const clear = (t: Timeline | null) => {
    if (!t) return;
    const request = pending.get(t);
    pending.delete(t);
    if (request && !open().some((o) => o && pending.get(o) === request)) clearTimeout(request.timer);
  };

  return {
    /** 发出一次请求，targets 里的时间线都等它；一个都没有时不计时（例如对话已经切走） */
    start(targets: (Timeline | null)[], before: number | undefined, local: boolean, failed: (detail: string) => void) {
      const waiting = targets.filter((t): t is Timeline => !!t);
      const request: HistoryRequest = { before, local, failed, timer: 0 };
      if (waiting.length) request.timer = window.setTimeout(() => failed("等待历史回包超时"), HISTORY_TIMEOUT_MS);
      for (const t of waiting) {
        clear(t);
        pending.set(t, request);
      }
      return request;
    },
    owns: (t: Timeline, request: HistoryRequest) => pending.get(t) === request,
    clear,
    /** 断线：只取消发给服务器的，本机读盘照常 */
    cancelRemote(detail: string) {
      for (const t of open()) {
        const request = t && pending.get(t);
        if (request && !request.local) request.failed(detail);
      }
    },
    /** 回包能不能拼到这条时间线上；能就结束等待 */
    finish(t: Timeline, before: number | undefined, next: number | undefined, more: boolean) {
      const request = pending.get(t);
      // 新的首页可能已经覆盖了等待中的游标；那一页再回来也不能拼接。
      if (request && (request.before ?? null) !== (before ?? null)) {
        if (before != null || (more && request.before === next)) return false;
      }
      clear(t);
      return true;
    },
    /** 自动往前翻能不能在 before 上再请求一次 */
    mayAuto: (t: Timeline, before: number) => {
      const at = stalled.get(t);
      return at !== null && at !== before;
    },
    /** 往前翻的一页回来了（还没 finish）：游标往前走了就解开；没走的这一格不再自动请求，失败过的仍等按钮 */
    olderArrived(t: Timeline, before: number, first: number | undefined) {
      if (pending.get(t)?.before !== before) return;
      if (first && first !== before) stalled.delete(t);
      else if (stalled.get(t) !== null) stalled.set(t, before);
    },
    olderFailed(t: Timeline) {
      stalled.set(t, null);
    },
  };
}
