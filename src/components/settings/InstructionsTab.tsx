import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useEditDraft } from "../../edit-drafts";
import { useC2 } from "../../store";
import { hasBashHint } from "../../windows-bash-hint";
import { DraftBar } from "../DraftBar";

// ---- 4. 长期指令（/memory） ----
export function InstructionsTab() {
  const { instructions, instSaving, instNotice, status, account } = useC2(
    useShallow((s) => ({
      instructions: s.instructions,
      instSaving: s.instSaving,
      instNotice: s.instNotice,
      status: s.status,
      account: s.prefs.active,
    })),
  );
  const { fetchInstructions, saveInstructions } = useC2.getState();
  // 改到一半切页签、关设置、切账号都还在（内存草稿，按账号分开）
  const draft = useEditDraft(instructions === null ? null : `${account}::inst`, instructions);
  const text = draft.value ?? "";

  useEffect(() => {
    if (instructions === null && (!status || status === "online")) fetchInstructions();
  }, [instructions, status, fetchInstructions]);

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
      {hasBashHint(instructions) && (
        <p className="set-d">
          「Windows 上跑命令」那段是 Urd 在 Windows 上自动加的，让 Claude 用 Git Bash
          跑命令，少出引号和中文乱码的错。不需要可以删掉，在这台电脑上删了就不会再加。
        </p>
      )}
      <textarea
        className="set-textarea"
        rows={14}
        value={text}
        placeholder="写下你的长期规则，例如代码风格、语言偏好、常用约束…"
        onChange={(e) => draft.set(e.target.value)}
      />
      <DraftBar draft={draft} />
      <div className="set-actions">
        <button type="button" className="primary" disabled={instSaving} onClick={() => saveInstructions(text)}>
          {instSaving ? "保存中…" : "保存指令"}
        </button>
        {instNotice && <span className="set-ok">{instNotice}</span>}
      </div>
    </div>
  );
}
