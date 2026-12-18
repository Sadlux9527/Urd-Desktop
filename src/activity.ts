// c2ly-activity 活动记录的 IndexedDB 持久化 + 行级 diff 算法 + 改动撤销辅助。
// 照原版 c2-frontend/panel.js 的记录结构，增加了跨刷新/重开持久化与容量上限裁剪（32 MB / 800 条）。

export interface ActivityRecord {
  id: string;
  tool: string;
  root?: string;
  path?: string;
  old?: string | null;
  new?: string;
  all?: boolean;
  ok?: boolean;
  cut?: boolean;
  error?: string;
  at: number; // ms
  conv?: string; // 归属会话 id（若记录产生时仅有唯一运行中会话，或事件自带 session）
  undone?: boolean;
  // 命令类（exec / job_output / job_kill / local_shell）
  command?: string;
  job?: number;
  running?: boolean;
  timed_out?: boolean;
  code?: number | null;
  stdout?: string;
  stderr?: string;
  truncated?: boolean;
}

export const isChangeRecord = (a: ActivityRecord) => a.tool === "fs_edit" || a.tool === "fs_write";

const DB_NAME = "c2-refresh-activity";
const STORE = "records";
const MAX_RECORDS = 800;
const MAX_BYTES = 32 * 1024 * 1024;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const st = db.createObjectStore(STORE, { keyPath: "id" });
          st.createIndex("at", "at");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function approxBytes(a: ActivityRecord): number {
  return (
    256 +
    (a.old ? a.old.length * 2 : 0) +
    (a.new ? a.new.length * 2 : 0) +
    (a.stdout ? a.stdout.length * 2 : 0) +
    (a.stderr ? a.stderr.length * 2 : 0) +
    (a.command ? a.command.length * 2 : 0)
  );
}

/** 裁剪超限的旧记录（保留最新的，控制条数与总大小）。 */
export function trimRecords(list: ActivityRecord[]): { kept: ActivityRecord[]; droppedIds: string[] } {
  const sorted = [...list].sort((a, b) => a.at - b.at);
  let bytes = sorted.reduce((s, r) => s + approxBytes(r), 0);
  const droppedIds: string[] = [];
  let start = 0;
  while (start < sorted.length && (sorted.length - start > MAX_RECORDS || bytes > MAX_BYTES)) {
    bytes -= approxBytes(sorted[start]);
    droppedIds.push(sorted[start].id);
    start++;
  }
  return { kept: sorted.slice(start), droppedIds };
}

export async function loadAllActivity(): Promise<ActivityRecord[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => {
        const arr = Array.isArray(req.result) ? (req.result as ActivityRecord[]) : [];
        arr.sort((a, b) => a.at - b.at);
        resolve(arr);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function putActivity(rec: ActivityRecord, dropIds: string[] = []): Promise<void> {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      const st = tx.objectStore(STORE);
      st.put(rec);
      for (const id of dropIds) st.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ---- 行级 diff（规则照搬 c2-frontend/panel.js） ----

export type DiffOp = [" " | "+" | "-", string];

export const splitLines = (s: string | null | undefined): string[] =>
  s == null || s === "" ? [] : String(s).replace(/\n$/, "").split("\n");

export function diffLines(a: string[], b: string[]): DiffOp[] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e);
  const y = b.slice(s, b.length - e);
  const mid: DiffOp[] = [];
  if (x.length * y.length > 2e6) {
    x.forEach((l) => mid.push(["-", l]));
    y.forEach((l) => mid.push(["+", l]));
  } else {
    const n = x.length,
      m = y.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      }
    }
    let i = 0,
      j = 0;
    while (i < n && j < m) {
      if (x[i] === y[j]) {
        mid.push([" ", x[i]]);
        i++;
        j++;
      } else if (L[i + 1][j] >= L[i][j + 1]) mid.push(["-", x[i++]]);
      else mid.push(["+", y[j++]]);
    }
    while (i < n) mid.push(["-", x[i++]]);
    while (j < m) mid.push(["+", y[j++]]);
  }
  return [...a.slice(0, s).map((l): DiffOp => [" ", l]), ...mid, ...a.slice(a.length - e).map((l): DiffOp => [" ", l])];
}

export interface LineDiff {
  ops: DiffOp[];
  added: number;
  removed: number;
}
// 每条改动的差异只算一次：写审查意见时每敲一个字整页都会重画
const diffs = new WeakMap<object, LineDiff>();
export function diffOf(a: { old?: string | null; new?: string }): LineDiff {
  let d = diffs.get(a);
  if (!d) {
    const ops = diffLines(splitLines(a.old), splitLines(a.new));
    diffs.set(
      a,
      (d = { ops, added: ops.filter((o) => o[0] === "+").length, removed: ops.filter((o) => o[0] === "-").length }),
    );
  }
  return d;
}

export type DiffRenderRow =
  | { kind: "line"; op: " " | "+" | "-"; text: string; oldLine: number | null; newLine: number | null }
  | { kind: "fold"; count: number };

/** 把 diff 操作转换成带新旧行号且折叠长未改段（两侧各留 3 行上下文）的渲染行。 */
export function buildDiffRows(ops: DiffOp[]): DiffRenderRow[] {
  let oLine = 1,
    nLine = 1;
  const numbered = ops.map(([op, text]) => {
    const row = {
      kind: "line" as const,
      op,
      text,
      oldLine: op === "+" ? null : oLine++,
      newLine: op === "-" ? null : nLine++,
    };
    return row;
  });

  const out: DiffRenderRow[] = [];
  for (let i = 0; i < numbered.length;) {
    if (numbered[i].op === " ") {
      let j = i;
      while (j < numbered.length && numbered[j].op === " ") j++;
      const keepHead = i === 0 ? 0 : 3;
      const keepTail = j === numbered.length ? 0 : 3;
      if (j - i > keepHead + keepTail + 1) {
        for (let k = i; k < i + keepHead; k++) out.push(numbered[k]);
        out.push({ kind: "fold", count: j - i - keepHead - keepTail });
        for (let k = j - keepTail; k < j; k++) out.push(numbered[k]);
      } else {
        for (let k = i; k < j; k++) out.push(numbered[k]);
      }
      i = j;
    } else {
      out.push(numbered[i++]);
    }
  }
  return out;
}

/** 首个发生改动的新文件行号（1-based），供 open_in_editor 定位。 */
export function changedLine(a: ActivityRecord): number {
  const o = splitLines(a.old);
  const n = splitLines(a.new);
  let i = 0;
  while (i < o.length && i < n.length && o[i] === n[i]) i++;
  return i + 1;
}

/** 单引号安全转义 shell 参数（用于 open -R -- <path>）。 */
