// 云端对话的改动和输出：Claude Code 自己的工具在容器里跑，没有设备上报，对话里的步骤就是记录。
// 这里从时间线的步骤（k: "cc"）算出面板要的记录，历史重放和直播一样；撤销交给服务器（cloud_undo，
// 它在步骤前留了副本）。规则照原版 panel.js 的 cloudStep / cloudStepDone / cloudUndo（c2-frontend-cloud）。
import { transport } from "../bridge";
import type { ActivityRecord } from "../activity";
import type { Item } from "../timeline";
import type { CloudStep } from "./steps";
import { newId } from "./files";

export interface CloudRecord extends ActivityRecord {
  cloud: true;
  conv: string;
  /** 步骤自己报的行数（多处编辑不带全文） */
  added?: number;
  removed?: number;
  /** Write：整个文件写一遍 */
  whole?: boolean;
  /** 没收到结束、这一轮已经停了 */
  halted?: boolean;
  /** 命令失败（非零退出） */
  bad?: boolean;
  /** 输出里没传过来的行数 */
  more?: number;
}

const EDIT = /^(Write|Edit|MultiEdit|NotebookEdit)$/;

function fromStep(st: CloudStep, conv: string, undone: Record<string, true>): CloudRecord | null {
  const base = {
    cloud: true as const,
    conv,
    id: st.id,
    at: st.at ?? Date.now(),
    ok: true,
    running: st.running,
    halted: !st.running && !st.done,
  };
  if (st.name === "Bash") {
    const stdout = st.text || "";
    return {
      ...base,
      tool: "exec",
      command: st.command || "",
      cut: true,
      ...(st.done ? { stdout, bad: st.err, more: Math.max(0, st.lines || 0) } : {}),
    };
  }
  if (!EDIT.test(st.name) || !st.path) return null;
  const r: CloudRecord = {
    ...base,
    tool: st.name === "Write" ? "fs_write" : "fs_edit",
    path: st.path,
    old: st.old ?? "",
    new: st.new ?? "",
    added: st.added,
    removed: st.removed,
    whole: st.name === "Write",
    undone: !!undone[`${conv}:${st.id}`],
  };
  if (st.done && st.err) {
    r.ok = false;
    r.error = st.text || st.summary || "";
  }
  return r;
}

/** 当前对话的云端记录，从旧到新。 */
export function cloudRecords(items: Item[], conv: string, undone: Record<string, true>): CloudRecord[] {
  const out: CloudRecord[] = [];
  for (const it of items) {
    if (it.k !== "steps") continue;
    for (const st of it.steps) {
      if (st.k !== "cc" || !st.id) continue;
      const r = fromStep(st, conv, undone);
      if (r) out.push(r);
    }
  }
  return out;
}

/** 面板重画只看这串：步骤的开始、结束、出错（流式字不算）。 */
export function cloudSignature(items: Item[]): string {
  let sig = "";
  for (const it of items) {
    if (it.k !== "steps") continue;
    for (const st of it.steps)
      if (st.k === "cc") sig += `${st.id}${st.running ? "r" : ""}${st.done ? "d" : ""}${st.err ? "e" : ""};`;
  }
  return sig;
}

export const isCloudChange = (a: CloudRecord) => a.tool === "fs_edit" || a.tool === "fs_write";
/** 可撤销：成功、没撤销、已经结束。 */
export const undoable = (a: CloudRecord) => isCloudChange(a) && !!a.ok && !a.undone && !a.running;

// ---- 撤销 ----
const waits = new Map<string, (err: string | null) => void>();
export const isUndoEvent = (kind: string) => kind === "undo_done" || kind === "undo_error";
export function onUndoAnswer(kind: string, text: string) {
  let v: any = {};
  try {
    v = JSON.parse(text);
  } catch {
    /* */
  }
  const w = waits.get(v?.id);
  if (w) {
    waits.delete(v.id);
    w(kind === "undo_done" ? null : String(v.error || ""));
  }
}

export function resetCloudUndo() {
  for (const done of waits.values()) done("已切换账号");
  waits.clear();
}

/** 让服务器把这一步之前的副本放回去。成功返回 null，否则是原因。 */
export function cloudUndo(conv: string, step: string): Promise<string | null> {
  const id = newId("u");
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waits.delete(id);
      resolve("服务器没有回应。");
    }, 30_000);
    waits.set(id, (e) => {
      clearTimeout(timer);
      resolve(e);
    });
    transport.invoke("control", { msg: { t: "cloud_undo", id, session: conv, step } }).catch((e) => {
      clearTimeout(timer);
      waits.delete(id);
      resolve(e instanceof Error ? e.message : String(e));
    });
  });
}

/** 同一个文件在这一步之后还活着的改动（撤销这一步会把它们一起撤掉）。 */
export const laterChanges = (all: CloudRecord[], a: CloudRecord) =>
  all.filter((x) => isCloudChange(x) && x.path === a.path && x.ok && !x.undone && x.at > a.at);
