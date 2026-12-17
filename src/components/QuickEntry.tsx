import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

export function QuickEntry() {
  const bar = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const focus = () => input.current?.focus();
    window.addEventListener("focus", focus);
    let lastHeight = 0;
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(bar.current!.getBoundingClientRect().height);
      if (!height || height === lastHeight) return;
      lastHeight = height;
      void invoke("quick_entry_resize", { height });
    });
    observer.observe(bar.current!);
    return () => {
      observer.disconnect();
      window.removeEventListener("focus", focus);
    };
  }, []);

  async function submit(field: HTMLTextAreaElement) {
    if (busy || !field.value.trim()) return;
    setBusy(true);
    setError("");
    try {
      await invoke("quick_entry_submit", { text: field.value });
      field.value = "";
      field.style.height = "";
    } catch {
      setError("没能填入草稿，请再试一次");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="quick-entry" ref={bar}>
      <textarea ref={input} aria-label="快速输入" autoFocus rows={1} readOnly={busy}
        placeholder="想在新对话里聊什么？"
        onInput={({ currentTarget: field }) => {
          if (CSS.supports("field-sizing", "content")) return;
          field.style.height = "auto";
          field.style.height = `${field.scrollHeight}px`;
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            void invoke("quick_entry_hide");
          } else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void submit(e.currentTarget);
          }
        }} />
      <div className="quick-hint">
        <strong>Urd</strong>
        <span>{error || "Enter 填入新对话草稿 · Shift+Enter 换行 · Esc 隐藏"}</span>
      </div>
    </div>
  );
}
