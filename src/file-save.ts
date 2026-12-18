// 文件窗格编辑保存。使用原生 fs.write 原子覆盖，避免用户登录 shell 配置影响保存。
import { transport } from "./bridge";
import * as native from "./native";
import { joinPath } from "./paths";

/** 保存前发现文件在编辑期间被改过（多半是 Claude 改的）。current 是现在磁盘上的内容。 */
export class SaveConflict extends Error {
  constructor(public current: string) {
    super("文件在你编辑期间被改过");
  }
}

/**
 * 把 text 写进 root/rel。base 是开始编辑时读到的内容：磁盘上现在的内容和它不同就抛 SaveConflict，
 * force=true 时不比，直接覆盖。写完按字节数核对一遍。
 */
export async function saveFile(root: string, rel: string, text: string, base: string, force = false): Promise<void> {
  if (!force) {
    const now = await transport.invoke<string>("read_text", { root, rel });
    if (now !== base) throw new SaveConflict(now);
  }
  const bytes = new TextEncoder().encode(text).length;
  const r = await native.call<{ length: number }>("fs.write", { path: joinPath(root, rel), text });
  if (r.length !== bytes) throw new Error(`写完核对大小不一致（应为 ${bytes} 字节，实际 ${r.length}）`);
}

// ---- 没保存的草稿：存在 sessionStorage，切到别的文件、关掉面板、Cmd+R 都不丢 ----
const DRAFT_KEY = "c2-file-drafts";
export interface FileDraft {
  base: string;
  text: string;
}
type DraftMap = Record<string, FileDraft>;
const dkey = (root: string, rel: string) => `${root}\n${rel}`;
function readDrafts(): DraftMap {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "{}") || {};
  } catch {
    return {};
  }
}
function writeDrafts(m: DraftMap) {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(m));
  } catch {
    /* 太大存不下就只留在内存里 */
  }
}
const memDrafts: DraftMap = readDrafts();
export function getDraft(root: string, rel: string): FileDraft | null {
  return memDrafts[dkey(root, rel)] || null;
}
export function setDraft(root: string, rel: string, d: FileDraft | null) {
  const k = dkey(root, rel);
  if (d) memDrafts[k] = d;
  else delete memDrafts[k];
  writeDrafts(memDrafts);
}
export function draftRels(root: string): Set<string> {
  const pre = `${root}\n`;
  return new Set(
    Object.keys(memDrafts)
      .filter((k) => k.startsWith(pre))
      .map((k) => k.slice(pre.length)),
  );
}
