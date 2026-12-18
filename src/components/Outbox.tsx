// 输入框上方：发出去了、对话里还没出现的消息，现在到哪一步。正常情况一秒内就出现了，这里什么都不显示。
import { useShallow } from "zustand/react/shallow";
import { splitMessage } from "../attach/format";
import { sendScope, useOutbox, whereOf, type Waiting } from "../cloud/send";
import { useC2 } from "../store";

function stage(u: Waiting, online: boolean) {
  if (u.held) return "没连上服务器，连上后自动发出";
  if (u.accepted) return whereOf(u) && !u.rewind ? "服务器已收到，等 Claude 开始处理" : "服务器已收到，正在建新对话";
  if (!online) return "连接断了，连上后自动重发";
  return u.msg.images?.length ? "正在送出图片和文字" : "正在送出，服务器还没回话";
}

/** session：哪个对话；首页是 null */
export function Outbox({ session }: { session: string | null }) {
  const account = useC2((s) => s.prefs.active),
    online = useC2((s) => s.status === "online");
  const rows = useOutbox(
    useShallow((s) =>
      s.list.filter((u) => u.shown && u.from !== "other" && u.account === account && whereOf(u) === session),
    ),
  );
  const notes = useOutbox((s) => (session === null ? s.returnNotes[sendScope(account, session)] : undefined));
  return (
    <div className="outbox" role="status">
      {notes?.map((line, i) => (
        <div className="note err" key={i}>
          {line}
        </div>
      ))}
      {rows.map((u) => (
        <div key={u.id} className="outbox-row">
          <span className="outbox-text">{splitMessage(u.typed).rest || "（附件）"}</span>
          <span className="outbox-stage">{stage(u, online)}</span>
          {u.held && !u.sending && u.from === "main" && (
            <button
              type="button"
              className="act"
              onClick={() => useC2.getState().takeBackSend(u.id)}
              title="先不发，放回输入框"
            >
              取回
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
