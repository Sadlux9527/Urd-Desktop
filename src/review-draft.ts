import { buildDiffRows, diffOf, type ActivityRecord } from "./activity";
import { SEND_LIMIT } from "./attach/extract";
import { splitMessage } from "./attach/format";
import { editsIn, KIND, relOf, type ShownFile, type TurnFound } from "./turn-files";

const TOTAL = 18000,
  PER_FILE = 4000;
const short = (text: string) => (text.length > 1500 ? text.slice(0, 1496) + "…已截断" : text);

interface ReviewInput {
  ask: string;
  files: ShownFile[];
  diffs: ReadonlyMap<string, ReviewDiff>;
  report: string | null;
}

interface ReviewDiff {
  text: string;
  omitted: number;
  records: boolean;
}

export function buildReviewDraft({ ask, files, diffs, report }: ReviewInput) {
  const request = splitMessage(ask).rest.trim() || "（只有附件，没有文字说明）";
  const head = `请复核这一轮的改动，检查是否满足需求、是否引入回归。\n\n需求：\n${short(request)}\n\n本轮改动：\n`;
  const tail = `\n\n本轮自检：\n${short(report || "没跑自检")}\n\n请逐行列出问题，严重程度三选一，使用相对路径和行号：\n- [严重|建议|提示] \`path:line\` — 问题\n片段没有行号时可以只写 \`path\`，在问题里引用原文。\n没有问题就回复「没发现问题」。`;
  let body = "";
  for (const [i, file] of files.entries()) {
    const diff = diffs.get(file.path);
    const path = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
    const note = diff?.omitted
      ? `（省略 ${diff.omitted} 行）`
      : !file.lines
        ? diff?.records
          ? "（编辑记录已截断）"
          : "（二进制文件）"
        : "";
    let entry = `${KIND[file.status]} ${path}${note}\n`;
    if (diff?.records && diff.text) entry += "没有快照，下面是 Claude 这一轮的编辑记录，不是净改动。\n";
    if (diff?.text) entry += diff.text + "\n";
    // 清单本身也可能很长，给剩余文件计数、结尾指令和输入框发送时的点名留位置。
    if (head.length + body.length + entry.length + tail.length > SEND_LIMIT - 100) {
      body += `另省略 ${files.length - i} 个文件`;
      break;
    }
    body += entry;
  }
  return head + body + tail;
}

function hunks(change: { old?: string | null; new?: string; tool?: string; all?: boolean }) {
  let old = 1,
    next = 1,
    start = true;
  const lines: string[] = [];
  for (const row of buildDiffRows(diffOf(change).ops)) {
    if (row.kind === "fold") {
      old += row.count;
      next += row.count;
      start = true;
      continue;
    }
    if (start)
      lines.push(
        change.tool === "fs_edit"
          ? `@@ 局部编辑（没有整文件行号${change.all ? "，全部替换" : ""}）@@`
          : `@@ -${old} +${next} @@`,
      );
    start = false;
    lines.push(row.op + row.text);
    if (row.op !== "+") old++;
    if (row.op !== "-") next++;
  }
  return lines.join("\n");
}

export async function reviewDiffs(turn: TurnFound & { folder: string; session: string }, activities: ActivityRecord[]) {
  const { folder, files, range } = turn;
  const diffs = new Map<string, ReviewDiff>();
  const read = range ? (await import("./rewind/turn")).turnFileText : null;
  const edits = range ? [] : editsIn(activities, turn).filter((a) => !a.undone);
  let left = TOTAL;
  for (const file of files) {
    const result = { text: "", omitted: file.lines ? file.lines[0] + file.lines[1] : 0, records: !range };
    diffs.set(file.path, result);
    if (!file.lines || !left) continue;
    let diff: string;
    if (range && read) {
      const change = await read(folder, range, file).catch(() => null);
      if (!change) continue;
      diff = hunks(change);
    } else {
      const changes = edits.filter((a) => relOf(a, folder) === file.path);
      if (!changes.length) continue;
      diff = changes.map(hunks).join("\n");
    }
    const limit = Math.min(left, PER_FILE);
    const end = diff.length > limit ? Math.max(0, diff.lastIndexOf("\n", limit)) : diff.length;
    result.text = diff.slice(0, end);
    const rest = diff.slice(end).replace(/^\n/, "").replace(/\n$/, "");
    result.omitted = rest ? rest.split("\n").length : 0;
    left -= result.text.length;
  }
  return diffs;
}
