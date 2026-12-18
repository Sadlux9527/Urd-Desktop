import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { splitMessage } from "../attach/format";
import { dismissReturnNote, useOutbox } from "../cloud/send";
import { onSchedules, schedules } from "../core/auto";
import { runText } from "../core/schedule";
import { deriveInboxItems, inboxSource, openInboxChat, toggleInbox, useInbox, type Blocking } from "../inbox";
import { useInboxCards } from "../inbox-cards";
import * as native from "../native";
import { keys } from "../paths";
import { formatFailurePrompt, useSelfCheck } from "../selfcheck";
import { useC2 } from "../store";
import { displayTitle } from "../title";
import { CardView } from "./Cards";
import { Ask } from "./Consent";
import { InboxIcon } from "./icons";
import { Popover } from "./ui";

function WaitingCard({ session }: { session: string }) {
  const card = useInboxCards((s) => s.pendingCards[session]);
  return card ? <CardView key={card.id} item={card} /> : null;
}

function BlockingRow({ item }: { item: Blocking }) {
  const open = () => openInboxChat(item.session, item.key);
  if (item.kind === "consent") return <Ask c={item.consent} />;
  if (item.kind === "waiting") {
    const type = item.chat.waiting === "plan" ? "计划" : item.chat.waiting === "approve" ? "审批" : "提问";
    return (
      <>
        <button type="button" className="inbox-link" onClick={open}>
          <span>{type}</span> {displayTitle(item.chat.title)}
        </button>
        <WaitingCard session={item.chat.id} />
      </>
    );
  }
  if (item.kind === "schedule")
    return (
      <>
        <div>
          定时任务 · {item.name} · {runText[item.run.state]}
        </div>
        {item.run.note && <div className="inbox-detail">{item.run.note}</div>}
        <div className="inbox-actions">
          {item.session ? (
            <button type="button" className="act" onClick={open}>
              打开对话
            </button>
          ) : (
            <button
              type="button"
              className="act"
              onClick={() => {
                useInbox.setState({ open: false });
                useC2.getState().openSettings("schedules");
              }}
            >
              查看定时任务
            </button>
          )}
          <button
            type="button"
            className="act"
            onClick={() => useInbox.setState((s) => ({ dismissed: new Set(s.dismissed).add(item.key) }))}
          >
            忽略
          </button>
        </div>
      </>
    );
  if (item.kind === "check") {
    const { report } = item;
    return (
      <>
        <div>自检失败 · {report.folder}</div>
        <div className="inbox-actions">
          {item.session ? (
            <>
              <button type="button" className="act" onClick={open}>
                去对话
              </button>
              <button
                type="button"
                className="act"
                onClick={() => {
                  open();
                  useC2.getState().insertDraft(formatFailurePrompt(report));
                }}
              >
                填入修复提示
              </button>
            </>
          ) : (
            <button
              type="button"
              className="act"
              onClick={() => {
                useInbox.setState({ open: false });
                void native
                  .call("ws.reveal", { path: report.folder })
                  .catch((e) => useC2.setState({ error: `打开文件夹失败：${e}` }));
              }}
            >
              打开文件夹
            </button>
          )}
          <button
            type="button"
            className="act"
            onClick={() => useInbox.setState((s) => ({ dismissed: new Set(s.dismissed).add(report.id) }))}
          >
            忽略
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      <div>
        {item.kind === "held" ? "暂存" : "已退回"} · {item.title}
      </div>
      <div className="inbox-detail">
        {item.kind === "held" ? splitMessage(item.entry.typed).rest || "（附件）" : item.lines.join("\n")}
      </div>
      <div className="inbox-actions">
        <button type="button" className="act" onClick={open}>
          打开对话
        </button>
        {item.kind === "held" ? (
          <button
            type="button"
            className="act"
            disabled={item.entry.sending}
            onClick={() => {
              open();
              useC2.getState().takeBackSend(item.entry.id);
            }}
          >
            取回
          </button>
        ) : (
          <button type="button" className="act" onClick={() => dismissReturnNote(item.scope)}>
            知道了
          </button>
        )}
      </div>
    </>
  );
}

export function InboxButton() {
  const anchor = useRef<HTMLButtonElement>(null),
    target = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const source = useC2(useShallow(inboxSource)),
    outbox = useOutbox(),
    { reports } = useSelfCheck();
  const { open, dismissed, focus, focusSeq } = useInbox(
    useShallow((s) => ({
      open: s.open,
      dismissed: s.dismissed,
      focus: s.focus,
      focusSeq: s.focusSeq,
    })),
  );
  const tasks = useSyncExternalStore(onSchedules, schedules);
  const { blocking, unread } = useMemo(
    () => deriveInboxItems(source, outbox, reports, dismissed, tasks),
    [source, outbox, reports, dismissed, tasks],
  );
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => {
      (target.current?.querySelector<HTMLButtonElement>("button:enabled") ?? panel.current)?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [open, focus, focusSeq]);
  const markRead = () => {
    const unreadSessions = { ...source.unreadSessions };
    for (const chat of unread) delete unreadSessions[chat.id];
    useC2.setState({ unreadSessions });
  };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="ghost icon inbox-btn"
        aria-label="需要我"
        aria-expanded={open}
        title={keys("需要我 · ⌘I")}
        onClick={toggleInbox}
      >
        <InboxIcon />
        {blocking.length > 0 && <span>{blocking.length}</span>}
      </button>
      <Popover
        open={open}
        anchor={anchor}
        onClose={() => useInbox.setState({ open: false })}
        side="below-right"
        className="inbox-pop"
      >
        {open && (
          <section ref={panel} tabIndex={-1} aria-label="需要我">
            {!blocking.length && !unread.length && <div className="inbox-heading">没有待处理的事项或未读对话</div>}
            {blocking.length > 0 && <div className="inbox-heading">需要你处理</div>}
            {blocking.map((item) => (
              <div key={item.key} className="inbox-row" ref={item.key === focus ? target : undefined}>
                <BlockingRow item={item} />
              </div>
            ))}
            {unread.length > 0 && (
              <>
                <div className="inbox-heading">
                  已完成未读
                  <button type="button" className="act" onClick={markRead}>
                    全部标为已读
                  </button>
                </div>
                {unread.map((chat) => (
                  <button type="button" key={chat.id} className="inbox-link" onClick={() => openInboxChat(chat.id)}>
                    {displayTitle(chat.title)}
                  </button>
                ))}
              </>
            )}
          </section>
        )}
      </Popover>
    </>
  );
}
