// 文件窗格里的编辑器：纯文本 textarea + 行号，⌘S 保存，没保存的改动留草稿（见 file-save.ts）。
// 不做语法高亮编辑：要高亮得换成 CodeMirror 一类，改小东西用不着；大改动按「用编辑器打开」。
import { useEffect, useMemo, useRef, useState } from "react";
import { SaveConflict, getDraft, saveFile, setDraft } from "../file-save";
import { ChevronLeftIcon } from "./icons";
import { ask } from "./ui";
import { keys } from "../paths";

const toLF = (s: string) => s.replace(/\r\n/g, "\n");

export function FileEditor({
  root,
  rel,
  base,
  onBack,
  onSaved,
  onDone,
}: {
  root: string;
  rel: string;
  /** 打开时磁盘上的原文（CRLF 原样保留） */
  base: string;
  onBack: () => void;
  /** 保存成功，raw 是写进磁盘的内容 */
  onSaved: (raw: string) => void;
  /** 退出编辑回到只读查看 */
  onDone: () => void;
}) {
  // 有草稿就接着草稿改，冲突检查也按草稿当初的原文来比
  const [orig, setOrig] = useState(() => getDraft(root, rel)?.base ?? base);
  const [text, setText] = useState(() => getDraft(root, rel)?.text ?? toLF(base));
  const [status, setStatus] = useState<{
    kind: "saving" | "saved" | "error" | "conflict";
    msg?: string;
    current?: string;
  } | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const liveText = useRef(text);
  const gutRef = useRef<HTMLPreElement>(null);

  const crlf = orig.includes("\r\n");
  const dirty = text !== toLF(orig);
  const indent = useMemo(() => (/^\t/m.test(orig) ? "\t" : "  "), [orig]);
  const lineCount = useMemo(() => text.split("\n").length, [text]);
  const gutter = useMemo(() => Array.from({ length: lineCount }, (_, i) => i + 1).join("\n"), [lineCount]);

  useEffect(() => {
    setDraft(root, rel, dirty ? { base: orig, text } : null);
  }, [root, rel, orig, text, dirty]);
  useEffect(() => {
    taRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (status?.kind !== "saved") return;
    const t = setTimeout(() => setStatus((s) => (s?.kind === "saved" ? null : s)), 2000);
    return () => clearTimeout(t);
  }, [status]);

  const save = async (force = false) => {
    if (status?.kind === "saving") return;
    const raw = crlf ? text.replace(/\n/g, "\r\n") : text;
    setStatus({ kind: "saving" });
    try {
      await saveFile(root, rel, raw, orig, force);
      setOrig(raw);
      const latest = liveText.current;
      setDraft(root, rel, latest === text ? null : { base: raw, text: crlf ? latest.replace(/\n/g, "\r\n") : latest });
      onSaved(raw);
      setStatus({ kind: "saved" });
    } catch (e: any) {
      if (e instanceof SaveConflict) setStatus({ kind: "conflict", current: e.current });
      else setStatus({ kind: "error", msg: e?.message || String(e) });
    }
  };

  const loadDisk = async (current: string) => {
    if (
      dirty &&
      !(await ask({ title: "载入磁盘上的新版本？", body: "你在这里的改动会丢掉。", ok: "载入", danger: true }))
    )
      return;
    setOrig(current);
    setText(toLF(current));
    onSaved(current);
    setStatus(null);
  };

  const finish = async () => {
    if (dirty && !(await ask({ title: "放弃没保存的修改？", body: rel, ok: "放弃", danger: true }))) return;
    setDraft(root, rel, null);
    onDone();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // 输入法选字时不抢键
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (dirty) save();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (!dirty) onDone();
      else e.currentTarget.blur(); // 有改动时只让出焦点，键盘用户能离开 textarea
      return;
    }
    if (e.key === "Tab" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      // execCommand 插入能进浏览器自己的撤销栈，⌘Z 照常撤销
      if (!document.execCommand("insertText", false, indent)) {
        const ta = e.currentTarget,
          s = ta.selectionStart;
        setText(ta.value.slice(0, s) + indent + ta.value.slice(ta.selectionEnd));
        requestAnimationFrame(() => ta.setSelectionRange(s + indent.length, s + indent.length));
      }
    }
  };

  const syncGutter = () => {
    if (gutRef.current && taRef.current) gutRef.current.scrollTop = taRef.current.scrollTop;
  };

  return (
    <div className="p-fileview">
      <div className="p-toolbar">
        <button type="button" className="p-btn" onClick={onBack} title={dirty ? "改动会留作草稿" : undefined}>
          <ChevronLeftIcon size={12} /> 返回
        </button>
        <span className="p-path" title={rel}>
          {rel}
        </span>
        <span className="grow" />
        <span className={"p-edit-state" + (dirty ? " is-dirty" : "")} aria-live="polite">
          {status?.kind === "saving" ? "保存中…" : status?.kind === "saved" ? "已保存" : dirty ? "未保存" : ""}
        </span>
        <button type="button" className="p-btn" onClick={finish}>
          {dirty ? "放弃修改" : "完成"}
        </button>
        <button
          type="button"
          className="p-btn primary"
          disabled={!dirty || status?.kind === "saving"}
          onClick={() => save()}
          title={keys("⌘S")}
        >
          保存
        </button>
      </div>
      {status?.kind === "conflict" && (
        <div className="p-edit-bar is-warn" role="alert">
          <span>这个文件在你编辑期间被改过（可能是 Claude 改的）。</span>
          <span className="grow" />
          <button type="button" className="p-btn" onClick={() => loadDisk(status.current ?? "")}>
            载入新版本
          </button>
          <button type="button" className="p-btn danger" onClick={() => save(true)}>
            仍然覆盖
          </button>
        </div>
      )}
      {status?.kind === "error" && (
        <div className="p-edit-bar is-err" role="alert">
          <span>保存失败：{status.msg}</span>
          <span className="grow" />
          <button type="button" className="p-btn" onClick={() => setStatus(null)}>
            知道了
          </button>
        </div>
      )}
      <div className="p-edit">
        <pre className="p-edit-gutter" ref={gutRef} aria-hidden="true">
          {gutter}
        </pre>
        <textarea
          ref={taRef}
          className="p-edit-area"
          value={text}
          onChange={(e) => {
            liveText.current = e.target.value;
            setText(e.target.value);
          }}
          onKeyDown={onKeyDown}
          onScroll={syncGutter}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label={`编辑 ${rel}`}
        />
      </div>
    </div>
  );
}
