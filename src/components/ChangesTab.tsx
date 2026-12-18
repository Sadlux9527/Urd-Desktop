// 右侧面板的「改动」页：整个对话改过的文件，或者只看某一轮。点一行写审查意见，攒着一起发。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { changedLine, diffOf, type ActivityRecord } from "../activity";
import { isPopout } from "../popout-link";
import { turnFileText } from "../rewind/turn";
import { isSelfCheckEnabled, setSelfCheckEnabled, useSelfCheck } from "../selfcheck";
import { useC2 } from "../store";
import { KIND, editsIn, type ShownFile, type TurnView } from "../turn-files";
import { ReviewCommentBar, ReviewControls, ReviewDiff, ReviewRecords } from "./ReviewDiff";
import { RunCheck } from "./RunCheck";
import { DOUBT, Delta } from "./Delta";
import { EDITOR_NAME } from "./FileView";
import { Caret, ChevronLeftIcon } from "./icons";
import { ask } from "./ui";

export const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function Card({
  path,
  kind,
  delta,
  open,
  onToggle,
  acts,
  children,
}: {
  path: string;
  kind: string;
  delta: ReactNode;
  open: boolean;
  onToggle: () => void;
  acts?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="p-card" data-path={path}>
      <div className="p-card-head" onClick={onToggle}>
        <span className="p-caret">
          <Caret open={open} />
        </span>
        <button
          type="button"
          className="p-path"
          title="在文件标签中查看"
          onClick={(e) => {
            e.stopPropagation();
            if (path) void useC2.getState().openPanelFile(path);
          }}
        >
          {path || "（未知文件）"}
        </button>
        <span className="p-kind">{kind}</span>
        {delta}
      </div>
      {acts && <div className="p-card-acts">{acts}</div>}
      {open && <div className="p-card-body">{children}</div>}
    </div>
  );
}

const EditorBtn = ({ path, line }: { path: string; line: number }) => {
  const editor = useC2((s) => s.prefs.editor || "vscode"),
    name = EDITOR_NAME[editor] || editor;
  return (
    <button
      type="button"
      className="p-btn"
      title={`用 ${name} 打开`}
      onClick={() => useC2.getState().openInEditor(path, line)}
    >
      {name}
    </button>
  );
};

export function ChangesTab({ items, root }: { items: ActivityRecord[]; root: string }) {
  if (!root) return <div className="p-empty">当前对话没有关联项目文件夹。</div>;
  return (
    <>
      {!isPopout && <CheckToolbar key={root} folder={root} />}
      <Changes items={items} />
    </>
  );
}

function CheckToolbar({ folder }: { folder: string }) {
  useSelfCheck();
  return (
    <div className="p-toolbar p-review-tools">
      <label className="pv-sc-toggle">
        <input
          type="checkbox"
          checked={isSelfCheckEnabled(folder)}
          onChange={(e) => setSelfCheckEnabled(folder, e.target.checked)}
        />
        改后自检
      </label>
      <RunCheck folder={folder} />
    </div>
  );
}

function Changes({ items }: { items: ActivityRecord[] }) {
  const turn = useC2((s) => s.panelTurn);
  const { setPanelTab } = useC2.getState();
  if (turn) return <TurnChangesView key={`${turn.session}\n${turn.startMs}`} turn={turn} items={items} />;
  if (!items.length)
    return (
      <div className="p-empty">
        Claude 改过的文件会列在这里。
        <div className="p-empty-acts">
          <button type="button" className="p-btn" onClick={() => setPanelTab("files")}>
            看文件
          </button>
          <button type="button" className="p-btn" onClick={() => setPanelTab("terminal")}>
            开终端
          </button>
        </div>
      </div>
    );
  return <Records items={items} />;
}

/** 编辑记录，新的在前 */
function Records({
  items,
  open: wanted,
  inTurn = false,
}: {
  items: ActivityRecord[];
  open?: string;
  inTurn?: boolean;
}) {
  const { undoChange, undoAllChanges } = useC2.getState();
  const live = useMemo(() => items.filter((a) => a.ok && !a.undone && !a.cut), [items]);
  const showToolbar = !inTurn || live.length > 1;
  return (
    <div className="p-stack">
      {showToolbar && (
        <div className="p-toolbar p-review-tools">
          <span className="p-muted">{live.length > 1 ? `${live.length} 处改动可撤销` : `${items.length} 处改动`}</span>
          <span className="grow" />
          {!inTurn && <ReviewControls />}
          {live.length > 1 && (
            <button
              type="button"
              className="p-btn danger"
              onClick={async () => {
                if (
                  await ask({
                    title: `撤销全部 ${live.length} 处改动？`,
                    body: "会按从新到旧的顺序逐条恢复文件，遇到冲突会自动停下。",
                    ok: "全部撤销",
                    danger: true,
                  })
                ) {
                  await undoAllChanges(live.map((a) => a.id));
                }
              }}
            >
              全部撤销
            </button>
          )}
        </div>
      )}
      <ReviewRecords
        items={items}
        wanted={wanted}
        kind={(a) =>
          a.undone ? "已撤销" : !a.ok ? "失败" : a.tool === "fs_edit" ? "编辑" : a.old == null ? "新建" : "改写"
        }
        actions={(a) =>
          a.ok && (
            <>
              <EditorBtn path={a.path ?? ""} line={a.old != null ? changedLine(a) : 1} />
              {!a.undone && !a.cut && (
                <button type="button" className="p-btn" onClick={() => undoChange(a.id)}>
                  撤销
                </button>
              )}
            </>
          )
        }
      />
      <ReviewCommentBar />
    </div>
  );
}

/** 只看一轮 */
function TurnChangesView({ turn, items }: { turn: TurnView; items: ActivityRecord[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setOpened((m) => ({ ...m, [turn.open]: true }));
    [...box.current!.querySelectorAll<HTMLElement>("[data-path]")]
      .find((x) => x.dataset.path === turn.open)
      ?.scrollIntoView({ block: "nearest" });
  }, [turn.open, turn.seq]);
  const mine = useMemo(() => (turn.range ? [] : editsIn(items, turn)), [items, turn]);
  return (
    <div className="p-stack" ref={box}>
      <div className="p-toolbar p-review-tools">
        <button type="button" className="p-btn" onClick={() => useC2.getState().showTurn(null)}>
          <ChevronLeftIcon size={12} /> 整个对话
        </button>
        <span className="p-muted p-turn" title={turn.title}>
          只看这一轮：{turn.title}
        </span>
        <span className="grow" />
        <ReviewControls />
      </div>
      {!turn.range ? (
        <Records items={mine} open={turn.open} inTurn />
      ) : (
        <>
          {turn.files.map((f) => {
            const isOpen = !!opened[f.path];
            return (
              <Card
                key={f.path}
                path={f.path}
                kind={KIND[f.status]}
                open={isOpen}
                onToggle={() => setOpened((m) => ({ ...m, [f.path]: !isOpen }))}
                delta={f.lines && <Delta added={f.lines[0]} removed={f.lines[1]} />}
                acts={
                  (f.oldPath || f.doubt) && (
                    <span className="p-muted">
                      {[f.oldPath && `原来叫 ${f.oldPath}`, f.doubt && DOUBT].filter(Boolean).join("，")}
                    </span>
                  )
                }
              >
                {isOpen && <TurnFileDiff key={`${turn.range!.from}:${turn.range!.to}`} turn={turn} file={f} />}
              </Card>
            );
          })}
          <ReviewCommentBar />
        </>
      )}
    </div>
  );
}

function TurnFileDiff({ turn, file }: { turn: TurnView; file: ShownFile }) {
  const [got, setGot] = useState<Awaited<ReturnType<typeof turnFileText>> | { err: string }>();
  const { folder, range } = turn;
  useEffect(() => {
    let on = true;
    turnFileText(folder, range!, file).then(
      (r) => {
        if (on) setGot(r);
      },
      (e) => {
        if (on) setGot({ err: e?.message || String(e) });
      },
    );
    return () => {
      on = false;
    };
  }, [folder, range, file]);
  if (got === undefined) return <div className="p-empty">读取中…</div>;
  if (!got) return <div className="p-empty">{file.lines ? "文件太大，没法在这里比。" : "不是文本，没法逐行比。"}</div>;
  if ("err" in got) return <div className="p-err">{got.err}</div>;
  return <ReviewDiff compareKey={`turn:${range!.from}:${range!.to}`} file={file.path} ops={diffOf(got).ops} />;
}
