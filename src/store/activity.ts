import { isChangeRecord, loadAllActivity, putActivity, trimRecords, type ActivityRecord } from "../activity";
import { folderOf } from "./selectors";
import type { SetC2, GetC2 } from "./types";

// 核心发的编辑记录不带对话号（设备请求里就没有）。服务器的 tool_call 事件带对话号和路径，记下来，
// 编辑记录到时按「同一工具、同一路径、先到先配」认出是谁改的：服务器一次只发一个设备请求。
const EDIT_CALL = /^(?:[\w-]+__)*(fs_edit|fs_write)\(/;
const PATH_ARG = /"path"\s*:\s*"((?:[^"\\]|\\.)*)"/;
const CALL_TTL = 10 * 60_000;
let calls: { session: string; tool: string; path: string; at: number }[] = [];

export function noteToolCall(session: string, text: string) {
  const tool = text.match(EDIT_CALL)?.[1],
    raw = tool && text.match(PATH_ARG)?.[1];
  if (!tool || raw == null) return;
  let path: string;
  try {
    path = JSON.parse(`"${raw}"`);
  } catch {
    return;
  }
  const now = Date.now();
  calls = [...calls.filter((c) => now - c.at < CALL_TTL).slice(-49), { session, tool, path, at: now }];
}

/** 先配还在跑的对话：没改成的调用不会有编辑记录，留在这里，对话停了以后不能再认领别人的编辑 */
function takeCall(tool: string, path: string | undefined, running: Set<string>): string | undefined {
  const now = Date.now();
  calls = calls.filter((c) => now - c.at < CALL_TTL);
  const same = (c: (typeof calls)[number]) => c.tool === tool && c.path === path;
  let i = calls.findIndex((c) => same(c) && running.has(c.session));
  if (i < 0) i = calls.findIndex(same);
  if (i < 0) return undefined;
  const [c] = calls.splice(i, 1);
  return c.session;
}

/** 切账号时清掉：另一个账号的对话号配不上这边的记录 */
export function forgetToolCalls() {
  calls = [];
}

export function bindActivity(set: SetC2, get: GetC2) {
  let actSeq = 0;
  // 启动时从同源 IndexedDB 恢复持久化活动记录
  loadAllActivity()
    .then((loaded) => {
      if (!loaded.length) return;
      set((s) => {
        const byId = new Map<string, ActivityRecord>();
        for (const r of loaded) byId.set(r.id, r);
        for (const r of s.activities) byId.set(r.id, r);
        const { kept } = trimRecords([...byId.values()]);
        return { activities: kept };
      });
    })
    .catch(() => {});

  const appendActivity = (raw: Omit<ActivityRecord, "id"> & { id?: string }) => {
    const s = get();
    const running = s.sessions.filter((c) => c.running);
    const called = isChangeRecord(raw as ActivityRecord)
      ? takeCall(raw.tool, raw.path, new Set(running.map((c) => c.id)))
      : undefined;
    const rec: ActivityRecord = {
      ...raw,
      id: raw.id || `act-${Date.now()}-${++actSeq}`,
      at: raw.at || Date.now(),
      conv: raw.conv || called || (running.length === 1 ? running[0].id : undefined),
    };
    const { kept, droppedIds } = trimRecords([...s.activities, rec]);
    const recFolder = rec.root || folderOf(s);
    const curFolder = folderOf(s);
    const isSame = !curFolder || recFolder === curFolder;
    const isCh = isChangeRecord(rec);
    const unseen = { ...s.unseen };
    if (isSame) {
      const shown = s.panelOpen && s.panelTabs.includes(s.panelTab) ? s.panelTab : "";
      if (isCh && shown !== "changes") unseen.changes++;
      if (!isCh && shown !== "output") unseen.output++;
    }
    set({ activities: kept, unseen });
    putActivity(rec, droppedIds).catch(() => {});
  };
  return appendActivity;
}
