import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useC2 } from "../../store";

// ---- 4. 长期指令（/memory） ----
export function InstructionsTab() {
  const { instructions, instSaving, instNotice, status } = useC2(
    useShallow((s) => ({
      instructions: s.instructions,
      instSaving: s.instSaving,
      instNotice: s.instNotice,
      status: s.status,
    })),
  );
  const { fetchInstructions, saveInstructions } = useC2.getState();
  const [draft, setDraft] = useState(instructions ?? "");

  useEffect(() => {
    if (instructions === null && (!status || status === "online")) fetchInstructions();
  }, [instructions, status, fetchInstructions]);
  useEffect(() => {
    if (instructions !== null) setDraft(instructions);
  }, [instructions]);

  if (instructions === null)
    return (
      <div className="set-pane">
        <p className="p-empty">正在读取长期指令…</p>
      </div>
    );

  return (
    <div className="set-pane">
      <h3>长期指令（全局 CLAUDE.md）</h3>
      <p className="set-d">每次对话都会带上这里写的内容，保存在服务器上。</p>
      <textarea
        className="set-textarea"
        rows={14}
        value={draft}
        placeholder="写下你的长期规则，例如代码风格、语言偏好、常用约束…"
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="set-actions">
        <button type="button" className="primary" disabled={instSaving} onClick={() => saveInstructions(draft)}>
          {instSaving ? "保存中…" : "保存指令"}
        </button>
        {instNotice && <span className="set-ok">{instNotice}</span>}
      </div>
    </div>
  );
}
