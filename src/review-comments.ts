import { create } from "zustand";
import type { ReviewLine } from "./diff-view";
import type { C2State } from "./store/types";

export const anchorKey = (file: string, compareKey: string, row: Pick<ReviewLine, "side" | "line">) =>
  `${file}\0${compareKey}\0${row.side}\0${row.line}`;

interface Comment {
  file: string;
  line: number;
  side: ReviewLine["side"];
  fragment?: string;
  text: string;
}
interface Review {
  comments: Record<string, Comment>;
  draft?: { key: string; text: string };
  sending?: boolean;
}
export const emptyReview: Review = { comments: {} };
export const useReviews = create<Record<string, Review>>(() => ({}));

export function patchReview(scope: string, patch: Partial<Review>) {
  useReviews.setState((s) => ({ [scope]: { ...(s[scope] ?? emptyReview), ...patch } }));
}

export function forgetReviewSession(id: string) {
  const suffix = `::${id}`;
  useReviews.setState((s) => Object.fromEntries(Object.entries(s).filter(([key]) => !key.endsWith(suffix))), true);
}

export function saveComment(scope: string, key: string, file: string, row: ReviewLine, partial: boolean, text: string) {
  const review = useReviews.getState()[scope];
  const comments = { ...review?.comments };
  if (text.trim())
    comments[key] = {
      file,
      line: row.line,
      side: row.side,
      text: text.trim(),
      fragment: partial ? Array.from(row.text.slice(0, 160)).slice(0, 80).join("") : undefined,
    };
  else delete comments[key];
  patchReview(scope, { comments, draft: review?.draft?.key === key ? undefined : review?.draft });
}

function formatComment(c: Comment) {
  if (c.fragment !== undefined)
    return `- \`${c.file}\`（这次编辑片段里的第 ${c.line} 行：\`${c.fragment}\`）— ${c.text}`;
  const old = c.side === "old" ? `（改动前第 ${c.line} 行）` : "";
  return `- \`${c.file}:${c.line}\`${old} — ${c.text}`;
}

export async function sendComments(scope: string, send: C2State["send"]) {
  const review = useReviews.getState()[scope];
  if (!review || review.sending) return;
  const all = Object.values(review.comments);
  if (!all.length) return;
  patchReview(scope, { sending: true });
  try {
    await send("请按以下文件行审查意见修改：\n\n" + all.map(formatComment).join("\n"), []);
    // 只清掉发出的版本，等待期间新写或改过的意见保留。
    const current = useReviews.getState()[scope];
    if (!current) return;
    const comments = { ...current.comments };
    for (const [key, c] of Object.entries(review.comments)) if (comments[key] === c) delete comments[key];
    patchReview(scope, { comments });
  } catch {
    /* store 已提示 */
  } finally {
    if (useReviews.getState()[scope]) patchReview(scope, { sending: false });
  }
}
