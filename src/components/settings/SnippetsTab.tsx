import { useRef, useState } from "react";
import { useC2, type Snippet } from "../../store";

// ---- 6. 提示片段（;name） ----
export function SnippetsTab() {
  const snippets = useC2((s) => s.prefs.snippets);
  const { saveSnippets } = useC2.getState();
  const [name, setName] = useState("");
  const [val, setVal] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setEditing(null);
    setName("");
    setVal("");
  };

  const startEdit = (sn: Snippet) => {
    setEditing(sn.n);
    setName(sn.n);
    setVal(sn.v);
    nameRef.current?.focus();
    nameRef.current?.scrollIntoView({ block: "nearest" });
  };

  const remove = (n: string) => {
    saveSnippets(snippets.filter((x) => x.n !== n));
    if (editing === n) reset();
  };

  const save = () => {
    const n = name.trim();
    const v = val.trim();
    if (!n || !v) return;
    if (editing !== null) {
      const next: Snippet[] = [];
      let placed = false;
      for (const x of snippets) {
        if (x.n === editing) {
          next.push({ n, v });
          placed = true;
        } else if (x.n !== n) {
          next.push(x);
        }
      }
      if (!placed) next.push({ n, v });
      saveSnippets(next);
    } else {
      saveSnippets([...snippets.filter((x) => x.n !== n), { n, v }]);
    }
    reset();
  };

  const trimmed = name.trim();
  const clash = trimmed !== "" && trimmed !== editing && snippets.some((x) => x.n === trimmed);
  const saveLabel = clash ? "覆盖片段" : editing !== null ? "保存修改" : "保存片段";

  return (
    <div className="set-pane">
      <h3>
        提示片段（在输入框打 <code>;名称</code> 插入）
      </h3>
      <div className="snip-add">
        <input
          ref={nameRef}
          type="text"
          className="set-input"
          placeholder="简短名称，同名会覆盖"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <textarea
          className="set-textarea"
          rows={3}
          placeholder="片段正文内容…"
          value={val}
          onChange={(e) => setVal(e.target.value)}
        />
        <div className="set-actions">
          <button type="button" className="p-btn primary" disabled={!trimmed || !val.trim()} onClick={save}>
            {saveLabel}
          </button>
          {editing !== null && (
            <button type="button" className="p-btn" onClick={reset}>
              取消
            </button>
          )}
        </div>
      </div>
      {snippets.length ? (
        <div className="mcp-list">
          {snippets.map((sn) => (
            <div key={sn.n} className="mcp-card" data-editing={editing === sn.n || undefined}>
              <div className="mcp-info">
                <b>;{sn.n}</b>
                <span className="set-d">{sn.v}</span>
              </div>
              <div className="mcp-acts">
                <button type="button" className="p-btn" onClick={() => startEdit(sn)}>
                  编辑
                </button>
                <button type="button" className="p-btn danger" onClick={() => remove(sn.n)}>
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="p-empty">还没有保存任何片段。</div>
      )}
    </div>
  );
}
