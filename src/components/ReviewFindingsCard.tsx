import { memo } from "react";
import { pickReply, replyFor } from "../cloud/agents";
import { parseReviewFindings, type ReviewFinding } from "../devflow";
import { useDrafts } from "../drafts";
import { useC2 } from "../store";
import { folderOf } from "../store/selectors";

export const ReviewFindingsCard = memo(function ReviewFindingsCard({
  text,
  session,
}: {
  text: string;
  session: string | null;
}) {
  const findings = parseReviewFindings(text);
  if (!findings.length) return null;
  const locate = (f: ReviewFinding) => {
    const s = useC2.getState();
    const file = f.file.replaceAll("\\", "/");
    if (session === s.current) return void s.openPanelFile(file, f.line);
    if (!session || session !== s.splitSession) return;
    const root = s.sessions.find((c) => c.id === session)?.folder;
    if (!root) return s.localNoteFor(session, "当前对话没有关联项目文件夹，无法打开文件。", "warn");
    if (s.current && root === folderOf(s)) void s.openPanelFile(file, f.line);
    else void s.openInEditor(file, f.line, { root, session });
  };
  const fix = (f: ReviewFinding) => {
    const s = useC2.getState();
    const draft = `请修复 \`${f.file}:${f.line}\` 的问题：${f.message}\n`;
    if (session && replyFor(session))
      pickReply(session, null, s.sessions.find((c) => c.id === session)?.agent || "claude");
    if (session === s.current) s.insertDraft(draft);
    else if (session && session === s.splitSession)
      useDrafts.getState().setText(`${s.prefs.active}::${session}`, (prev) => prev + draft);
  };
  return (
    <div className="review-card" role="region" aria-label="代码审查结果卡片">
      <div className="review-head">
        <span>代码审查条目 · {findings.length} 处</span>
        <span className="p-muted">点击路径在右侧面板定位到对应行</span>
      </div>
      <div className="review-list">
        {findings.map((f, i) => (
          <div key={i} className="review-row">
            <span className={"review-sev " + f.severity}>{f.severityLabel}</span>
            <div className="review-copy">
              <button type="button" className="review-loc" title="打开文件并定位到该行" onClick={() => locate(f)}>
                {f.file}:{f.line}
              </button>
              <span className="review-msg">{f.message}</span>
            </div>
            <button type="button" className="p-btn" title="把这条修复指令填入输入框" onClick={() => fix(f)}>
              修复
            </button>
          </div>
        ))}
      </div>
    </div>
  );
});
