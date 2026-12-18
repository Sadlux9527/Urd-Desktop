// 一轮改了哪些文件：有快照就比快照，没有就从 Claude 的编辑记录里凑。
import { diffOf, isChangeRecord, type ActivityRecord } from "./activity";
import type { Item } from "./timeline";
import type { TurnFile } from "./rewind/types";

type TurnUser = Pick<Extract<Item, { k: "user" }>, "mark" | "eventId" | "at">;

export function turnKeyAt(user: TurnUser, occurrence: number): string {
  if (!user.mark && user.mark !== null) {
    return user.eventId != null ? `e:${user.eventId}` : `t:${Math.floor(user.at)}`;
  }
  return `m:${user.mark ?? "__start__"}${occurrence > 1 ? `#${occurrence}` : ""}`;
}

/** 中途停止可能沿用上一轮的 mark。查历史轮时传入所在时间线，按同一 mark 的出现次序区分。 */
export function turnKeyOf(user: TurnUser, items: readonly Item[]): string {
  if (!user.mark && user.mark !== null) return turnKeyAt(user, 1);
  let n = 1;
  for (let i = items.lastIndexOf(user as Item) - 1; i >= 0; i--) {
    const prev = items[i];
    if (prev.k !== "user") continue;
    if (prev.mark !== user.mark) break;
    n++;
  }
  return turnKeyAt(user, n);
}

export function latestTurnOf(items: readonly Item[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    const user = items[i];
    if (user.k === "user") return { turnKey: turnKeyOf(user, items), turnAt: user.at };
  }
  return null;
}

/** doubt：和编辑记录对不上，可能是你自己或另一个对话改的 */
export type ShownFile = TurnFile & { doubt?: boolean };
/** 一轮从哪条消息开始，前后两条消息的时间（秒） */
export interface TurnSpan {
  user: Extract<Item, { k: "user" }>;
  turnKey: string;
  prevAt?: number;
  nextAt?: number;
}
export interface TurnFound {
  files: ShownFile[];
  /** 这一轮前后的两份快照；没有就是从编辑记录凑的，不含命令改的 */
  range?: { from: string; to: string };
  /** 编辑记录从哪到哪算这一轮（毫秒） */
  startMs: number;
  endMs: number;
}
/** 改动页只看这一轮。open：要展开的那个文件；seq：同一个文件再点一次也滚过去 */
export interface TurnView extends TurnFound {
  session: string;
  folder: string;
  title: string;
  open: string;
  seq: number;
}

export const KIND = { M: "修改", A: "新建", D: "删除", R: "改名" } as const;

export const relOf = (a: ActivityRecord, folder: string) => {
  const p = (a.path ?? "").replace(/^\.\//, "");
  return p.startsWith(`${folder}/`) ? p.slice(folder.length + 1) : p;
};

/** 这个对话在一段时间里成功的编辑。几个对话一起跑时记录上没写是谁的，也算进来 */
export const editsIn = (
  all: ActivityRecord[],
  q: { folder: string; session: string; startMs: number; endMs: number },
) =>
  all.filter(
    (a) =>
      isChangeRecord(a) &&
      a.ok &&
      a.path &&
      (!a.root || a.root === q.folder) &&
      (!a.conv || a.conv === q.session) &&
      a.at >= q.startMs &&
      a.at < q.endMs,
  );

export function filesFromEdits(edits: ActivityRecord[], folder: string): TurnFile[] {
  const by = new Map<string, TurnFile>();
  for (const a of edits) {
    if (a.undone) continue;
    const path = relOf(a, folder),
      f = by.get(path) ?? { path, status: a.tool === "fs_write" && a.old == null ? "A" : "M", lines: [0, 0] };
    const d = a.cut ? null : diffOf(a);
    by.set(path, { ...f, lines: f.lines && d ? [f.lines[0] + d.added, f.lines[1] + d.removed] : null });
  }
  return [...by.values()];
}

/** 只读和直接编辑的工具；用过别的（命令、子任务、其他扩展）就说不准哪些文件是它动的 */
const PLAIN =
  /^(read|read_bytes|glob|grep|ls|edit|write|multiedit|todowrite|websearch|web_search|webfetch|askuserquestion|ask_user|exitplanmode|present_plan|fs_(read|list|glob|search|edit|write))$/i;
export function ranOthers(items: Item[], user: Item): boolean {
  for (let i = items.indexOf(user) + 1; i > 0 && i < items.length && items[i].k !== "user"; i++) {
    const it = items[i];
    if (
      it.k === "steps" &&
      it.steps.some(
        (s) => s.k === "agent" || s.k === "cc" || (s.k === "tool" && !PLAIN.test(s.name.split("__").pop()!)),
      )
    )
      return true;
  }
  return false;
}

/** 标出可能不是这一轮改的：编辑记录里没有，而且这一轮没跑过命令，或者另一个对话这时候正改它 */
export function markDoubt(
  files: TurnFile[],
  all: ActivityRecord[],
  q: { folder: string; session: string; startMs: number; endMs: number },
  ran: boolean,
): ShownFile[] {
  const mine = new Set(editsIn(all, q).map((a) => relOf(a, q.folder)));
  const theirs = new Set(
    all
      .filter(
        (a) =>
          isChangeRecord(a) &&
          a.ok &&
          a.conv &&
          a.conv !== q.session &&
          (!a.root || a.root === q.folder) &&
          a.at >= q.startMs &&
          a.at < q.endMs,
      )
      .map((a) => relOf(a, q.folder)),
  );
  return files.map((f) => ({ ...f, doubt: (!mine.has(f.path) && (!ran || theirs.has(f.path))) || undefined }));
}
