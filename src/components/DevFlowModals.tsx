// 能力 D 弹窗：旁路提问 /btw（Cmd+;）与跨会话引用/发消息。
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useC2 } from "../store";
import { baseName } from "../paths";
import { CloseIcon } from "./icons";
import { Segments, composing } from "./ui";
import { displayTitle, listTitle } from "../title";

export function BtwReturnBar() {
  const back = useC2((s) => s.btwReturnSession);
  const { finishBtw } = useC2.getState();
  if (!back) return null;
  return (
    <div className="btw-bar" role="status">
      <span>当前是临时旁路提问（/btw），问完后可一键归档并回到原对话。</span>
      <button type="button" className="p-btn primary" onClick={finishBtw}>
        归档并回到原对话
      </button>
    </div>
  );
}

export function BtwModal() {
  const open = useC2((s) => s.btwOpen);
  const { setBtwOpen, startBtw } = useC2.getState();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQ("");
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !composing(e)) {
        e.preventDefault();
        setBtwOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setBtwOpen]);

  if (!open) return null;

  const submit = async () => {
    if (!q.trim() || busy) return;
    setBusy(true);
    try {
      await startBtw(q);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="set-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setBtwOpen(false);
      }}
    >
      <div className="df-modal" role="dialog" aria-modal="true" aria-label="旁路提问 /btw">
        <div className="set-top">
          <h2>旁路提问（/btw）</h2>
          <button type="button" className="ghost icon" onClick={() => setBtwOpen(false)} aria-label="关闭">
            <CloseIcon />
          </button>
        </div>
        <div className="df-body">
          <div className="df-warn">
            说明：C2
            没有共享上下文的原生旁路，此处会附带当前对话的精简摘要开启一个临时对话提问（会多消耗一次额度）；问完可一键归档并回到原对话，不打断当前主线。
          </div>
          <textarea
            autoFocus
            rows={4}
            className="set-textarea"
            value={q}
            placeholder="顺便问一句，例如：刚才那个正则在空字符串时会怎样？"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="df-acts">
            <button type="button" className="ghost" onClick={() => setBtwOpen(false)}>
              取消
            </button>
            <button type="button" className="primary" disabled={busy || !q.trim()} onClick={submit}>
              {busy ? "正在打开临时对话…" : "发送旁路提问"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function CrossSessionModal() {
  const { mode, sessions, current } = useC2(
    useShallow((s) => ({
      mode: s.crossOpen,
      sessions: s.sessions,
      current: s.current,
    })),
  );
  const { setCrossOpen, fetchSessionDigest, insertDraft, sendToSession, localNote } = useC2.getState();
  const [targetId, setTargetId] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // 第几次打开：发起引用后关掉又打开，晚到的摘要也不要
  const openings = useRef(0);
  const open = !!mode;

  const others = sessions.filter((c) => c.id !== current && !c.archived).sort((a, b) => b.updated_at - a.updated_at);

  // 只在从关到开时清：「引用」「发消息」之间切换不动写了一半的消息
  useEffect(() => {
    if (!open) return;
    openings.current++;
    setErr("");
    setMsg("");
    setTargetId(others[0]?.id || "");
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !composing(e)) {
        e.preventDefault();
        setCrossOpen(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]); // 依赖故意没列全

  if (!mode) return null;

  const target = others.find((c) => c.id === targetId);

  const runRef = async () => {
    if (!targetId || busy) return;
    setBusy(true);
    setErr("");
    const from = useC2.getState();
    const opening = openings.current;
    // 弹窗关过、换了账号或对话：结果和报错都不要了
    const stale = () => {
      const now = useC2.getState();
      return (
        !now.crossOpen ||
        openings.current !== opening ||
        now.prefs.active !== from.prefs.active ||
        now.current !== from.current
      );
    };
    try {
      const digest = await fetchSessionDigest(targetId);
      if (stale()) return;
      const title = displayTitle(target?.title, targetId);
      insertDraft(`\n<referenced-session title="${title}">\n${digest}\n</referenced-session>\n`);
      setCrossOpen(null);
      localNote(`已将对话「${listTitle(target?.title, targetId)}」的摘要附入输入框`);
    } catch (e: any) {
      if (!stale()) setErr(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const runSend = async () => {
    if (!targetId || !msg.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      await sendToSession(targetId, msg);
      setCrossOpen(null);
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="set-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setCrossOpen(null);
      }}
    >
      <div className="df-modal" role="dialog" aria-modal="true" aria-label="跨对话协作">
        <div className="set-top">
          <h2>跨对话协作</h2>
          <button type="button" className="ghost icon" onClick={() => setCrossOpen(null)} aria-label="关闭">
            <CloseIcon />
          </button>
        </div>
        <div className="df-body">
          <Segments<"ref" | "send">
            small
            label="跨对话方式"
            value={mode}
            onChange={(m) => setCrossOpen(m)}
            options={[
              { value: "ref", label: "引用其他对话到输入框" },
              { value: "send", label: "向其他对话发消息" },
            ]}
          />
          {!others.length ? (
            <div className="p-empty">没有其他活跃对话可供选择。</div>
          ) : (
            <>
              <div className="df-list" role="listbox" aria-label="选择目标对话">
                {others.slice(0, 20).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    aria-selected={c.id === targetId}
                    className={"df-item" + (c.id === targetId ? " on" : "")}
                    onClick={() => setTargetId(c.id)}
                  >
                    <span className="df-item-title">{listTitle(c.title)}</span>
                    <span className="df-item-sub">{baseName(c.folder || "")}</span>
                  </button>
                ))}
              </div>
              {mode === "send" && (
                <textarea
                  rows={3}
                  className="set-textarea"
                  value={msg}
                  placeholder={`发送给「${listTitle(target?.title, "目标对话")}」的消息内容…`}
                  onChange={(e) => setMsg(e.target.value)}
                />
              )}
              {err && <div className="p-err">{err}</div>}
              <div className="df-acts">
                <button type="button" className="ghost" onClick={() => setCrossOpen(null)}>
                  取消
                </button>
                {mode === "ref" ? (
                  <button type="button" className="primary" disabled={busy || !targetId} onClick={runRef}>
                    {busy ? "读取记录中…" : "附入当前输入框"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !targetId || !msg.trim()}
                    onClick={runSend}
                  >
                    {busy ? "发送中…" : "发送到该对话"}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
