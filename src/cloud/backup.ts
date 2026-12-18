// C2 Cloud：把账号数据导出成一个 .tgz，或把以前导出的文件导回来（对应原版 app.js 的 exportMine / importMine）。
// 导出：control {t:"export_mine", work} → 一串 export_chunk {name, seq, data, last}，边收边写进「下载」文件夹。
// 导入：control {t:"import_chunk", id, seq, data, last}，一块 512 KB，答了 import_part 再发下一块，最后答 import_done。
// 谁来做：原版只在自己点了导出时才收 export_chunk（它的 ex.busy），不会写两份；import_done 到了它只是多要一次对话列表。
// 导出的文件里是全部对话：内容不进日志（store.ts 在写日志之前就交到这里）。
import { create } from "zustand";
import { control, transport } from "../bridge";
import * as native from "../native";
import { onReconnect } from "./files";
import { serverText } from "./settings";
import { fileSize, readPart } from "./upload";

interface Backup {
  ex: { state: "" | "busy" | "done" | "bad"; got: number; path: string; error: string };
  im: { state: "" | "busy" | "done" | "bad"; pct: number; lines: string[]; error: string };
}
const EMPTY: Backup = {
  ex: { state: "", got: 0, path: "", error: "" },
  im: { state: "", pct: 0, lines: [], error: "" },
};
export const useBackup = create<Backup>(() => ({ ...EMPTY }));
const setEx = (p: Partial<Backup["ex"]>) => useBackup.setState((s) => ({ ex: { ...s.ex, ...p } }));
const setIm = (p: Partial<Backup["im"]>) => useBackup.setState((s) => ({ im: { ...s.im, ...p } }));
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NO_ANSWER = "服务器没有回应（连接可能断了），请稍后再试一次。";

// ---- 导出 ----
/** 打包要时间，第一块多等一会儿 */
const FIRST_WAIT = 10 * 60_000,
  NEXT_WAIT = 2 * 60_000;
interface ExRun {
  id: string;
  next: number;
  begun: boolean;
  timer: number;
  chain: Promise<void>;
}
let ex: ExRun | null = null;

function exWait(r: ExRun, ms: number) {
  clearTimeout(r.timer);
  r.timer = window.setTimeout(() => exEnd(r, NO_ANSWER), ms);
}
/** 没导成：写了一半的文件让 C2 删掉 */
function exEnd(r: ExRun, error: string) {
  if (ex !== r) return;
  ex = null;
  clearTimeout(r.timer);
  r.chain = r.chain
    .then(() => (r.begun ? transport.invoke("download_end", { id: r.id, ok: false }) : undefined))
    .then(
      () => {},
      () => {},
    );
  if (error) setEx({ state: "bad", error });
}
export function startExport(work: boolean) {
  if (ex) return;
  const r: ExRun = { id: "x" + Date.now().toString(36), next: 0, begun: false, timer: 0, chain: Promise.resolve() };
  ex = r;
  setEx({ state: "busy", got: 0, path: "", error: "" });
  exWait(r, FIRST_WAIT);
  control({ t: "export_mine", work }).catch((e) => exEnd(r, serverText(msgOf(e))));
}
function onChunk(v: { name: string; seq: number; data: string; last?: boolean }) {
  const r = ex;
  if (!r || v.seq < r.next || (r.next === 0 && v.seq > 0)) return; // 上一次没收完的，或者重复的
  if (v.seq > r.next) {
    exEnd(r, "导出的数据中间少了一段，请再导出一次。");
    return;
  }
  r.next++;
  exWait(r, NEXT_WAIT);
  r.chain = r.chain
    .then(async () => {
      if (ex !== r) return;
      if (v.seq === 0) {
        await transport.invoke("download_begin", { id: r.id, name: v.name || "c2-export.tgz" });
        r.begun = true;
      }
      await transport.invoke("download_write", { id: r.id, data: v.data });
      if (ex !== r) return;
      setEx({ got: useBackup.getState().ex.got + Math.floor((v.data.length * 3) / 4) });
      if (!v.last) return;
      clearTimeout(r.timer);
      const path = await transport.invoke<string>("download_end", { id: r.id, ok: true });
      r.begun = false;
      if (ex !== r) return;
      ex = null;
      setEx({ state: "done", path: String(path || "") });
    })
    .catch((e) => exEnd(r, msgOf(e)));
}
export function showExport() {
  const { path } = useBackup.getState().ex;
  transport.invoke("download_show", { path }).catch((e) => setEx({ error: `打不开文件夹：${msgOf(e)}` }));
}

// ---- 导入 ----
const PART_WAIT = 60_000,
  LAST_WAIT = 15 * 60_000;
interface ImRun {
  id: string;
  seq: number;
  last: boolean;
  answer: ((e?: Error) => void) | null;
}
let im: ImRun | null = null;
/** 断了线但最后一块已经发出去的那次：结果迟到了也要显示 */
let imLate = false;

/** 选一个导出文件。取消返回 null；不是 .tgz 写明原因。 */
export async function pickImport(): Promise<string | null> {
  if (im) return null;
  let path = "";
  try {
    const r = await native.pickFiles({ multiple: false, title: "选择以前导出的文件（.tgz）" });
    if (r.status === "picked") path = r.paths[0] || "";
    else if (r.status === "unavailable") path = (await transport.invoke<string[]>("pick_files"))?.[0] || "";
  } catch (e) {
    setIm({ state: "bad", error: msgOf(e) });
    return null;
  }
  if (!path) return null;
  if (!/\.(tgz|gz)$/i.test(path)) {
    setIm({ state: "bad", error: "这不是导出文件（应为 .tgz）。" });
    return null;
  }
  return path;
}

export async function startImport(path: string) {
  if (im) return;
  const r: ImRun = { id: "i" + Date.now().toString(36), seq: 0, last: false, answer: null };
  im = r;
  imLate = false;
  setIm({ state: "busy", pct: 0, lines: [], error: "" });
  try {
    const size = await fileSize(path);
    if (!size) throw new Error("这个文件是空的。");
    for (let offset = 0; ; r.seq++) {
      const bytes = await readPart({ path }, offset);
      if (im !== r) return;
      if (!bytes.length) throw new Error("文件读到一半没有了（传的时候被改过？）");
      r.last = offset + bytes.length >= size;
      await new Promise<void>((ok, no) => {
        const timer = window.setTimeout(
          () => {
            imLate = r.last;
            no(new Error(NO_ANSWER));
          },
          r.last ? LAST_WAIT : PART_WAIT,
        );
        r.answer = (e) => {
          clearTimeout(timer);
          r.answer = null;
          if (e) no(e);
          else ok();
        };
        control({ t: "import_chunk", id: r.id, seq: r.seq, data: native.bytesToB64(bytes), last: r.last }).catch((e) =>
          r.answer?.(new Error(msgOf(e))),
        );
      });
      if (im !== r) return;
      offset += bytes.length;
      if (r.last) return; // import_done 已经把结果写好
      setIm({ pct: Math.min(99, Math.round((100 * offset) / size)) });
    }
  } catch (e) {
    if (im === r) setIm({ state: "bad", error: "导入失败：" + serverText(msgOf(e)) });
  } finally {
    if (im === r) im = null;
  }
}

function onDone(v: any) {
  const lines = [
    `已导入：新增 ${Number(v.restored) || 0} 个对话（${Number(v.present) || 0} 个原来就有），${Number(v.account?.memory) || 0} 个记忆文件。`,
  ];
  if (Array.isArray(v.kept) && v.kept.length) lines.push(`保留了你现有的：${v.kept.join("、")}。`);
  if (v.work?.error) lines.push(`工作文件没有导入：${serverText(String(v.work.error))}`);
  else if (v.work?.bytes) lines.push("工作文件已补上（同名的保留你现有的）。");
  setIm({ state: "done", pct: 100, lines, error: "" });
  control({ t: "chat_list" }).catch(() => {});
}

// ---- 收消息、断线、换账号 ----
export const isBackup = (kind: unknown) =>
  typeof kind === "string" && /^(export_(chunk|error)|import_(part|done|error))$/.test(kind);
export function onBackup(kind: string, text: string) {
  if (kind === "export_error") {
    if (ex) exEnd(ex, serverText(text || "出错了"));
    return;
  }
  let v: any = {};
  try {
    v = JSON.parse(text) || {};
  } catch {
    if (kind === "import_error") v = { error: text };
  }
  switch (kind) {
    case "export_chunk":
      onChunk(v);
      return;
    case "import_part":
      if (im && v.id === im.id && v.seq === im.seq && !im.last) im.answer?.();
      return;
    case "import_done":
      if (!im?.last && !imLate) return; // 在原版里导的
      imLate = false;
      onDone(v);
      im?.answer?.();
      return;
    case "import_error":
      if (im && (!v.id || v.id === im.id)) im.answer?.(new Error(String(v.error || "出错了")));
      return;
  }
}
// 服务器只发给当时那条连接，断了就接不上
onReconnect(() => {
  if (ex) exEnd(ex, "连接断了一次，没导完，请再导出一次。");
  if (im) {
    imLate = im.last;
    im.answer?.(
      new Error(
        im.last
          ? "连接断了一次，不知道导完没有。再导一次也没关系，已有的不会改。"
          : "连接断了一次，没传完，请再导入一次。",
      ),
    );
  }
});
export function resetBackup() {
  if (ex) exEnd(ex, "");
  const r = im;
  im = null;
  imLate = false;
  r?.answer?.();
  useBackup.setState({ ...EMPTY });
}
