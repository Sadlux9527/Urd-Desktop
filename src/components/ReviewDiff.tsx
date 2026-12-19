import { memo, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { diffOf, type ActivityRecord, type DiffOp } from "../activity";
import { PAGE_SIZE, reviewRows, type ReviewLine } from "../diff-view";
import { keys } from "../paths";
import { anchorKey, emptyReview, patchReview, saveComment, sendComments, useReviews } from "../review-comments";
import { useC2 } from "../store";
import { useUiPrefs, type DiffLayout } from "../ui-prefs";
import { Delta } from "./Delta";
import { Caret, CheckIcon, CloseIcon, NoteIcon } from "./icons";

const useScope = () => useC2((s) => `${s.prefs.active}::${s.current ?? ""}`);

export function ReviewControls() {
  const wrap = useUiPrefs((u) => u.diffWrap),
    layout = useUiPrefs((u) => u.diffLayout);
  return (
    <>
      <select
        className="p-btn"
        aria-label="差异布局"
        value={layout}
        onChange={(e) => useUiPrefs.getState().setDiffLayout(e.target.value as DiffLayout)}
      >
        <option value="auto">自动</option>
        <option value="unified">单列</option>
        <option value="split">分栏</option>
      </select>
      <button
        type="button"
        className={"p-btn" + (wrap ? " is-on" : "")}
        aria-pressed={wrap}
        onClick={() => useUiPrefs.getState().setDiffWrap(!wrap)}
      >
        {wrap && <CheckIcon size={12} />}自动换行
      </button>
    </>
  );
}

export function ReviewCommentBar() {
  const scope = useScope();
  const comments = useReviews((s) => s[scope]?.comments),
    sending = useReviews((s) => s[scope]?.sending);
  const count = comments && Object.keys(comments).length;
  if (!count) return null;
  return (
    <div className="p-cmt-bar">
      <span>已写 {count} 条评论</span>
      <span className="grow" />
      <button type="button" className="p-btn" onClick={() => patchReview(scope, { comments: {}, draft: undefined })}>
        清空
      </button>
      <button
        type="button"
        className="p-btn primary"
        disabled={sending}
        onClick={() => sendComments(scope, useC2.getState().send)}
      >
        {sending ? "发送中…" : "一并发送给 Claude"}
      </button>
    </div>
  );
}

function CommentEditor({
  scope,
  id,
  file,
  row,
  partial,
  returnFocus,
}: {
  scope: string;
  id: string;
  file: string;
  row: ReviewLine;
  partial: boolean;
  returnFocus: () => void;
}) {
  const text = useReviews((s) => s[scope]?.draft?.text ?? "");
  const cancel = () => {
    patchReview(scope, { draft: undefined });
    returnFocus();
  };
  const save = () => {
    saveComment(scope, id, file, row, partial, text);
    returnFocus();
  };
  return (
    <div className="p-cmt-box">
      <textarea
        autoFocus
        rows={2}
        value={text}
        placeholder={`针对 ${file}:${row.line} 的修改意见…（Enter 保存，${keys("Cmd+Enter")} 立即发送全部评论）`}
        onChange={(e) => patchReview(scope, { draft: { key: id, text: e.target.value } })}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            cancel();
          }
          if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
            if (e.metaKey || e.ctrlKey) void sendComments(scope, useC2.getState().send);
          }
        }}
      />
      <div className="p-cmt-acts">
        <button type="button" className="p-btn" onClick={cancel}>
          取消
        </button>
        <button type="button" className="p-btn primary" onClick={save}>
          保存评论
        </button>
      </div>
    </div>
  );
}

const rowStyle = (row: number) => ({ "--split-row": row }) as CSSProperties;

export const ReviewDiff = memo(function ReviewDiff({
  file,
  compareKey,
  ops,
  annotatable = true,
  partial = false,
}: {
  file: string;
  compareKey: string;
  ops: DiffOp[];
  annotatable?: boolean;
  partial?: boolean;
}) {
  const scope = useScope();
  const wrap = useUiPrefs((u) => u.diffWrap),
    layout = useUiPrefs((u) => u.diffLayout);
  const comments = useReviews((s) =>
    annotatable ? (s[scope]?.comments ?? emptyReview.comments) : emptyReview.comments,
  );
  const editing = useReviews((s) => (annotatable ? s[scope]?.draft?.key : undefined));
  const editingRow = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState({ compareKey, ops, limit: PAGE_SIZE });
  if (page.compareKey !== compareKey || page.ops !== ops) setPage({ compareKey, ops, limit: PAGE_SIZE });
  const rows = useMemo(() => reviewRows(ops), [ops]);
  // DOM 按单列排序，按分栏行号分页才能让删增两侧同时出现。
  const visible = useMemo(() => rows.filter((r) => r.splitRow <= page.limit), [rows, page.limit]);
  const renderLine = (r: ReviewLine) => {
    const id = anchorKey(file, compareKey, r),
      existing = comments[id];
    const open = () => patchReview(scope, { draft: { key: id, text: existing?.text ?? "" } });
    const openByKey = (e: KeyboardEvent) => {
      if (e.target !== e.currentTarget || e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    };
    return (
      <div className={`p-diff-cell ${r.side}`} style={rowStyle(r.splitRow)} key={id}>
        <div
          ref={editing === id ? editingRow : undefined}
          className={
            "p-diff-row " + (r.op === "+" ? "add" : r.op === "-" ? "del" : "same") + (existing ? " has-cmt" : "")
          }
          title={annotatable ? "点击在这一行写审查评论" : undefined}
          role={annotatable ? "button" : undefined}
          tabIndex={annotatable ? 0 : undefined}
          onKeyDown={annotatable ? openByKey : undefined}
          onClick={
            annotatable
              ? () => {
                  if (getSelection()?.isCollapsed !== false) open();
                }
              : undefined
          }
        >
          <span className="ln">{r.oldLine}</span>
          <span className="ln">{r.newLine}</span>
          <span className="sg">{r.op}</span>
          <span className="tx">
            {r.text && r.parts
              ? r.parts.map((p, i) => (p.changed ? <mark key={i}>{p.text}</mark> : p.text))
              : r.text || " "}
          </span>
        </div>
        {editing === id ? (
          <CommentEditor
            scope={scope}
            id={id}
            file={file}
            row={r}
            partial={partial}
            returnFocus={() => editingRow.current?.focus()}
          />
        ) : (
          existing && (
            <div className="p-cmt-pill">
              <span role="button" tabIndex={0} onClick={open} onKeyDown={openByKey}>
                <NoteIcon size={12} /> {existing.text}
              </span>
              <button type="button" aria-label="删除评论" onClick={() => saveComment(scope, id, file, r, partial, "")}>
                <CloseIcon size={12} />
              </button>
            </div>
          )
        )}
      </div>
    );
  };
  return (
    <div
      className={`p-diff ${layout}` + (wrap ? " is-wrap" : "")}
      role="region"
      aria-label={`${file} 差异`}
      data-file={file}
    >
      <div className="p-diff-grid">
        {visible.map((r) =>
          r.kind === "line" ? (
            renderLine(r)
          ) : (
            <div key={`f-${r.splitRow}`} style={rowStyle(r.splitRow)} className="p-diff-fold">
              ⋯ 省略 {r.count} 行未改动 ⋯
            </div>
          ),
        )}
      </div>
      {rows.length > visible.length && (
        <button
          type="button"
          className="cloud-diff-more"
          onClick={() => setPage({ ...page, limit: page.limit + PAGE_SIZE })}
        >
          显示更多（剩余 {rows.length - visible.length} 行）
        </button>
      )}
    </div>
  );
});

export function ReviewCardHead({
  path,
  cloud,
  open,
  onToggle,
  children,
}: {
  path: string;
  cloud?: boolean;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const name = path || "（未知文件）";
  const caret = (
    <span className="p-caret">
      <Caret open={open} />
    </span>
  );
  const label = `切换 ${name} 的改动`;
  if (cloud)
    return (
      <button type="button" className="p-card-head" aria-label={label} aria-expanded={open} onClick={onToggle}>
        {caret}
        <span className="p-path" title={path}>
          {name}
        </span>
        {children}
      </button>
    );
  return (
    <div className="p-card-head">
      <button
        type="button"
        className="p-path"
        title="在文件标签中查看"
        onClick={() => {
          if (path) void useC2.getState().openPanelFile(path);
        }}
      >
        {name}
      </button>
      <button type="button" className="p-card-toggle" aria-label={label} aria-expanded={open} onClick={onToggle}>
        {caret}
        {children}
      </button>
    </div>
  );
}

type Edit = ActivityRecord & { cloud?: boolean; whole?: boolean; added?: number; removed?: number };
function counts(a: Edit) {
  if (!a.ok) return { added: 0, removed: 0 };
  if (a.cloud && (a.added != null || a.removed != null)) return { added: a.added ?? 0, removed: a.removed ?? 0 };
  return diffOf(a);
}

/** 只汇总次数和行数。局部替换可能缺少上下文，各次编辑仍然独立比对、撤销。 */
export function ReviewRecords<T extends Edit>({
  items,
  wanted,
  kind,
  actions,
}: {
  items: T[];
  wanted?: string;
  kind: (a: T) => string;
  actions: (a: T) => ReactNode;
}) {
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => {
    const files = new Map<string, T[]>();
    for (const a of items) {
      const key = a.path || `\0${a.id}`;
      if (!files.has(key)) files.set(key, []);
      files.get(key)!.push(a);
    }
    return [...files].map(([key, edits]) => {
      let added = 0,
        removed = 0;
      for (const a of edits) {
        const d = counts(a);
        added += d.added;
        removed += d.removed;
      }
      return { key, edits, added, removed };
    });
  }, [items]);
  const meta = (a: T) => (
    <>
      <span className="p-kind">{kind(a)}</span>
      {a.ok && <Delta {...counts(a)} />}
      <span className="p-time">
        {new Date(a.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
      </span>
    </>
  );
  return groups.map(({ key, edits, added, removed }, i) => {
    const first = edits[0],
      path = first.path ?? "",
      many = edits.length > 1;
    const open = Object.hasOwn(opened, key) ? opened[key] : wanted ? path === wanted : i === 0;
    return (
      <div key={key} className="p-card" data-path={path}>
        <ReviewCardHead
          path={path}
          cloud={first.cloud}
          open={open}
          onToggle={() => setOpened((m) => ({ ...m, [key]: !open }))}
        >
          {many ? (
            <>
              <span className="p-kind">{edits.length} 次编辑</span>
              <Delta added={added} removed={removed} />
            </>
          ) : (
            meta(first)
          )}
        </ReviewCardHead>
        {(open || !many) &&
          edits.map((a) => {
            const acts = actions(a);
            return (
              <div
                key={a.id}
                data-step={a.id}
                className={"p-review-edit" + (a.undone ? " is-undone" : "") + (!a.ok ? " is-err" : "")}
              >
                {many && <div className="p-edit-meta">{meta(a)}</div>}
                {acts && <div className="p-card-acts">{acts}</div>}
                {open && (
                  <div className="p-card-body">
                    {!a.ok ? (
                      <div className="p-err">{a.error || "执行失败"}</div>
                    ) : a.cloud && !a.old && !a.new ? (
                      <div className="p-muted">（这一步没有带上文件内容）</div>
                    ) : (
                      <ReviewDiff
                        compareKey={`${a.cloud ? "cloud" : "local"}:${a.id}`}
                        file={path}
                        ops={diffOf(a).ops}
                        partial={a.cloud ? !a.whole : a.tool === "fs_edit"}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}
      </div>
    );
  });
}
