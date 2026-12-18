// 每天把对话备份到这台电脑（对应原版 app.js 的 local_backup）：服务器一块一块发来，写进选好的文件夹，
// 只留最近几份；也能拿一份送回去，把已经不在的对话放回来。回包是 lbackup_* / lrestore_* 事件，store 收到后交给这里。
import { create } from "zustand";
import { control, readParentPrefs, transport, writeParentPrefs } from "../bridge";
import { isOnline } from "../cloud/files";
import { serverText } from "../cloud/settings";

const { invoke } = transport;
const CHUNK = 512 * 1024;
/** 这么久没收到下一块，就当断在半路了 */
const QUIET = 5 * 60_000;

export interface BackupFile {
  name: string;
  size: number;
  at?: number;
}
interface LB {
  busy: boolean;
  restoring: boolean;
  error: string;
  done: string;
  list: BackupFile[];
}
const EMPTY: LB = { busy: false, restoring: false, error: "", done: "", list: [] };
export const useLocalBackup = create<LB>(() => ({ ...EMPTY }));
const set = useLocalBackup.setState,
  get = useLocalBackup.getState;
const why = (e: unknown) => serverText(e instanceof Error ? e.message : String(e));

export const backupPrefs = () => {
  const p = readParentPrefs() || {};
  return {
    dir: String(p.backupDir || ""),
    keep: Math.max(1, Math.min(30, Math.round(Number(p.backupKeep)) || 7)),
    day: String(p.backupDay || ""),
  };
};
export const today = () => new Date().toISOString().slice(0, 10).replace(/-/g, "");
/** 备份文件名里的时间：c2-backup-20261203-101500.tgz */
export const backupWhen = (name: string) =>
  name
    .match(/(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/)
    ?.slice(1)
    .reduce((s, x, i) => s + ["", "-", "-", " ", ":"][i] + x, "") || name;

let version = 0;
let chain: Promise<unknown> = Promise.resolve();
let part: { dir: string; name: string } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const backupLive = (job: number) => job === version && get().busy;
const restoreLive = (job: number) => job === version && get().restoring;
const fail = (job: number, e: unknown) => {
  if (!backupLive(job)) return;
  clearTimeout(timer);
  if (part) invoke("backup_remove", { ...part, part: true }).catch(() => {});
  part = null;
  set({ busy: false, error: why(e) });
};
const watch = (job: number) => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (backupLive(job)) fail(job, "服务器没有把备份发完，稍后会再试。");
    else if (restoreLive(job))
      set({ restoring: false, error: "服务器没有回应，不确定有没有恢复完。可以再恢复一次，不会重复。" });
  }, QUIET);
};

export async function listBackups() {
  const { dir } = backupPrefs();
  const job = version;
  const list = dir ? await invoke<BackupFile[]>("backup_list", { dir }).catch(() => []) : [];
  if (job === version && dir === backupPrefs().dir) set({ list });
}

/** 一天一次；force 是用户点的 */
export async function backup(force = false) {
  const { dir, day } = backupPrefs();
  if (!dir || !isOnline() || get().busy || get().restoring || (!force && day === today())) return;
  const job = ++version;
  chain = Promise.resolve();
  part = null;
  set({ busy: true, error: "", done: "" });
  watch(job);
  try {
    await control({ t: "local_backup" });
  } catch (e) {
    fail(job, e);
  }
}

async function finished(job: number, name: string, size: number) {
  if (!backupLive(job)) return;
  clearTimeout(timer);
  part = null;
  await writeParentPrefs({ backupDay: today() });
  if (!backupLive(job)) return;
  if (name) {
    const { dir, keep } = backupPrefs();
    const all = await invoke<BackupFile[]>("backup_list", { dir }).catch(() => []);
    for (const b of all.slice(keep)) {
      if (!backupLive(job)) return;
      await invoke("backup_remove", { dir, name: b.name, part: false }).catch(() => {});
    }
    if (!backupLive(job)) return;
    control({ t: "local_backup_done", name, size }).catch(() => {});
  }
  set({ busy: false, done: name ? "已备份。" : "没有要备份的对话。" });
  await listBackups();
}

/** 只放回现在已经不存在的对话 */
export async function restore(name: string) {
  const { dir } = backupPrefs();
  if (get().busy || get().restoring) return;
  const job = ++version;
  set({ restoring: true, error: "", done: "" });
  const id = "r" + Date.now().toString(36) + "-" + job;
  try {
    for (let offset = 0, seq = 0; ; offset += CHUNK, seq++) {
      const [data, last] = await invoke<[string, boolean]>("backup_read", { dir, name, offset, len: CHUNK });
      if (!restoreLive(job)) return;
      await control({ t: "local_restore_chunk", id, seq, data, last });
      if (!restoreLive(job) || last) break;
    }
    if (restoreLive(job)) watch(job);
  } catch (e) {
    if (restoreLive(job)) set({ restoring: false, error: why(e) });
  }
}

export const isLocalBackup = (kind: unknown) => typeof kind === "string" && /^(lbackup|lrestore)_/.test(kind);
export function onLocalBackup(kind: string, text: string) {
  const job = version;
  if (kind.startsWith("lbackup_") && !backupLive(job)) return;
  if (kind.startsWith("lrestore_") && !restoreLive(job)) return;
  if (kind === "lbackup_chunk") {
    let c: any;
    try {
      c = JSON.parse(text);
    } catch {
      return;
    }
    if (!get().busy) return; // 已经放弃的那一份
    const { dir } = backupPrefs();
    const at = { dir, name: String(c.name) };
    watch(job);
    chain = chain
      .then(async () => {
        if (!backupLive(job)) return;
        part = at;
        await invoke("backup_append", { ...at, data: c.data, first: c.seq === 0 });
        if (backupLive(job) && c.last) await finished(job, at.name, await invoke<number>("backup_finish", at));
      })
      .catch((e) => fail(job, e));
  } else if (kind === "lbackup_empty") void finished(job, "", 0).catch((e) => fail(job, e));
  else if (kind === "lbackup_error") fail(job, text);
  else if (kind === "lrestore_error") {
    clearTimeout(timer);
    set({ restoring: false, error: serverText(text) });
  } else if (kind === "lrestore_done") {
    clearTimeout(timer);
    let r: any = {};
    try {
      r = JSON.parse(text);
    } catch {
      /* 没带数目 */
    }
    set({ restoring: false, done: `已恢复 ${r.restored ?? 0} 个对话，${r.present ?? 0} 个本来就在。` });
    control({ t: "chat_list" }).catch(() => {});
  }
}
export function resetLocalBackup() {
  version++;
  clearTimeout(timer);
  if (part) invoke("backup_remove", { ...part, part: true }).catch(() => {});
  part = null;
  set({ ...EMPTY });
}
