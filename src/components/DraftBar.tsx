// 内存草稿的提示（src/edit-drafts.ts）：编辑框下面一行「未保存」和「放弃修改」；页签上的点
import type { EditDraft } from "../edit-drafts";

export function DraftBar({ draft }: { draft: Pick<EditDraft<unknown>, "dirty" | "serverChanged" | "discard"> }) {
  if (!draft.dirty) return null;
  return (
    <div className="draft-bar">
      <span className="draft-state">未保存</span>
      {draft.serverChanged && <span className="draft-warn">服务器上的内容已经变了</span>}
      <button type="button" className="p-btn" onClick={draft.discard}>
        放弃修改
      </button>
    </div>
  );
}

export const DraftDot = () => <span className="set-nav-dot" role="img" aria-label="有未保存的修改" />;
