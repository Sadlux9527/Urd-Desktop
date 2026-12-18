// C2 Cloud 设置：「订阅」页（到期日、套餐、续费、购买记录）和「支持」页（工单）。状态在 cloud/billing.ts。
import { useEffect, useRef, type FormEvent, type KeyboardEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { useC2 } from "../store";
import {
  closeTicket,
  getSub,
  getTickets,
  leaveThread,
  newTicket,
  openInvoice,
  openTicket,
  renew,
  replyTicket,
  useBilling,
  type Order,
  type Thread,
  type Ticket,
} from "../cloud/billing";
import { serverText } from "../cloud/settings";
import { ChevronLeftIcon } from "./icons";
import { SettingRow as Row } from "./settings/SettingRow";
import { day, when } from "./settings/dates";
import { ask } from "./ui";
import { WaitDots } from "./WaitDots";

// ---- 订阅 ----
const orderInfo = (o: Order) =>
  [
    o.paid_at ? day(o.paid_at) : "",
    o.test ? "TEST" : "",
    o.state === "held"
      ? "已付款，待处理"
      : o.state === "review"
        ? "已付款，等待人工开通（工作日 12 小时内）"
        : o.end
          ? `到 ${day(o.end)}`
          : "",
  ]
    .filter(Boolean)
    .join(" · ");

export function SubscriptionTab() {
  const {
    sub: s,
    busy,
    note,
    noteErr,
    noTickets,
  } = useBilling(
    useShallow((b) => ({
      sub: b.sub,
      busy: b.subBusy,
      note: b.note,
      noteErr: b.noteErr,
      noTickets: !!b.tickets && !b.tickets.on,
    })),
  );
  useEffect(() => {
    getSub();
  }, []);
  const tip =
    note &&
    (noteErr ? (
      <div className="p-err" role="alert" data-cloud="sub-note">
        {note}
      </div>
    ) : (
      <div className="set-ok" role="status" data-cloud="sub-note">
        {note}
      </div>
    ));

  if (!s) {
    return (
      <div className="set-pane" data-cloud="subscription">
        {tip || (
          <p className="set-d">
            <WaitDots />
          </p>
        )}
        {noteErr && (
          <div className="set-actions">
            <button type="button" className="p-btn" onClick={getSub}>
              重新读取
            </button>
          </div>
        )}
      </div>
    );
  }
  const p = s.plan;
  return (
    <div className="set-pane" data-cloud="subscription">
      <Row title="到期日" desc="法国时间当天结束">
        <span className="cs-val" data-cloud="sub-end">
          {s.ends_on ? (
            <>
              <b>{s.ends_on}</b> ·{" "}
              <span className={s.days_left > 0 ? undefined : "cs-bad"}>
                {s.days_left > 0 ? `还剩 ${s.days_left} 天` : "已到期"}
              </span>
            </>
          ) : (
            "没有到期日"
          )}
        </span>
      </Row>
      {p && (
        <Row title="当前套餐" desc="容器配置：内存、处理器和硬盘">
          <span className="cs-val" data-cloud="sub-plan">
            <b>{p.name || p.tier}</b> · {p.cpus} vCPU · {p.mem_gb} GB RAM · {p.disk_gb} GB
          </span>
        </Row>
      )}
      {p && s.can_upgrade && (
        <Row
          title="升级套餐"
          desc="在网站上换成更大的配置（更多内存、CPU 和空间）。大套餐付款后人工开通，开通后容器直接变大，文件都在。"
        >
          <button type="button" className="p-btn" disabled={!!busy} data-cloud="upgrade" onClick={() => renew(true)}>
            {busy === "upgrade" ? "正在打开…" : "升级套餐"}
          </button>
        </Row>
      )}
      <Row
        title="续费"
        desc={
          s.can_renew
            ? "在网站上付款，月数直接加到这个账号，不需要激活码。"
            : `${serverText(String(s.why_not || ""))} 有激活码（卡密）的话，可以在「账号与用量」里兑换。`.trim()
        }
      >
        {s.can_renew ? (
          <button type="button" className="primary" disabled={!!busy} data-cloud="renew" onClick={() => renew(false)}>
            {busy === "renew" ? "正在打开…" : "续费"}
          </button>
        ) : (
          <button
            type="button"
            className="p-btn"
            data-cloud="to-card"
            onClick={() => useC2.getState().openSettings("account")}
          >
            去兑换激活码
          </button>
        )}
      </Row>
      {tip}
      <h3>购买记录</h3>
      {!s.orders.length ? (
        <p className="p-empty">这个账号还没有在网站上续费过。</p>
      ) : (
        <>
          <div className="mcp-list">
            {s.orders.map((o, i) => (
              <div className="mcp-card" key={o.invoice || i} data-cloud="order">
                <div className="mcp-info">
                  <b>
                    {o.plan} · {o.months} 个月 · {o.price}
                  </b>
                  <span className="set-d">{orderInfo(o)}</span>
                </div>
                {o.invoice && (
                  <button type="button" className="p-btn" disabled={!!busy} onClick={() => openInvoice(o.invoice!)}>
                    {busy === o.invoice ? "正在打开…" : `发票 ${o.invoice}`}
                  </button>
                )}
              </div>
            ))}
          </div>
          <p className="set-d">用激活码开通或续费的购买，发票在购买时的邮件里。</p>
        </>
      )}
      {noTickets && (
        <p className="set-d">
          服务器还没开通工单，所以没有「支持」页，开通后会自动出现。需要帮助可以发邮件到 support@c2ly.com。
        </p>
      )}
    </div>
  );
}

// ---- 支持 ----
/** 多行框里 Cmd+Enter 发送（Enter 换行） */
const sendKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
  e.preventDefault();
  e.currentTarget.form?.requestSubmit();
};

function TkError() {
  const err = useBilling((b) => b.tkErr);
  useEffect(() => () => useBilling.setState({ tkErr: "" }), []);
  return err ? (
    <div className="p-err" role="alert" id="tk-err" data-cloud="tk-error">
      {err}
    </div>
  ) : null;
}

function NewTicket() {
  const { subject, text, busy } = useBilling(useShallow((b) => ({ subject: b.subject, text: b.text, busy: b.tkBusy })));
  const subjRef = useRef<HTMLInputElement>(null),
    textRef = useRef<HTMLTextAreaElement>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!subject.trim() || !text.trim()) {
      useBilling.setState({ tkErr: "请填写主题和内容。" });
      (subject.trim() ? textRef : subjRef).current?.focus();
      return;
    }
    newTicket();
  };
  return (
    <form className="tk-form" noValidate onSubmit={submit} data-cloud="tk-new">
      <label htmlFor="tk-subject">主题</label>
      <input
        id="tk-subject"
        name="subject"
        ref={subjRef}
        className="set-input"
        maxLength={120}
        required
        autoComplete="off"
        value={subject}
        readOnly={busy === "new"}
        onChange={(e) => useBilling.setState({ subject: e.target.value })}
      />
      <label htmlFor="tk-text">内容</label>
      <textarea
        id="tk-text"
        name="text"
        ref={textRef}
        className="set-textarea"
        rows={5}
        maxLength={4000}
        required
        value={text}
        readOnly={busy === "new"}
        placeholder="发生了什么？请尽量写清楚步骤和看到的提示。"
        onKeyDown={sendKey}
        onChange={(e) => useBilling.setState({ text: e.target.value })}
      />
      <div className="set-actions">
        <button type="submit" className="primary" disabled={!!busy}>
          {busy === "new" ? "正在发送…" : "发送"}
        </button>
      </div>
    </form>
  );
}

const ticketInfo = (x: Ticket) =>
  `${x.state === "closed" ? "已关闭" : x.last_by === "support" ? "已回复" : "等待回复"} · ${when(x.updated_at)}`;

function ThreadView({ v }: { v: Thread }) {
  const { reply, busy, more } = useBilling(
    useShallow((b) => ({
      reply: b.reply,
      busy: b.tkBusy,
      more: (b.tickets?.tickets || []).find((x) => x.id === v.ticket.id)?.unread || 0,
    })),
  );
  const box = useRef<HTMLTextAreaElement>(null);
  const id = v.ticket.id,
    closed = v.ticket.state === "closed";
  return (
    <>
      <div className="set-actions">
        <button type="button" className="p-btn" onClick={leaveThread} data-cloud="tk-back">
          <ChevronLeftIcon size={12} /> 返回
        </button>
        {more > 0 && (
          <button type="button" className="p-btn" disabled={!!busy} onClick={() => openTicket(id)}>
            {more} 条新回复，点这里看
          </button>
        )}
      </div>
      <h3>{v.ticket.subject}</h3>
      <ol className="tk-msgs" aria-label="往来消息">
        {v.msgs.map((m, i) => (
          <li key={i} className={m.by === "support" ? "support" : "me"} data-cloud="tk-msg">
            <div className="set-d">
              {m.by === "support" ? "支持" : "我"} · {when(m.at)}
            </div>
            <div className="tk-text">{m.text}</div>
          </li>
        ))}
      </ol>
      <TkError />
      {closed ? (
        <p className="set-d">这个工单已关闭。还有问题请新建一个。</p>
      ) : (
        <form
          className="tk-form"
          noValidate
          data-cloud="tk-reply"
          onSubmit={(e) => {
            e.preventDefault();
            if (reply.trim()) replyTicket(id);
            else box.current?.focus();
          }}
        >
          <label htmlFor="tk-reply">补充或回复</label>
          <textarea
            id="tk-reply"
            name="reply"
            ref={box}
            className="set-textarea"
            rows={4}
            maxLength={4000}
            value={reply}
            readOnly={busy === "reply"}
            onKeyDown={sendKey}
            onChange={(e) => useBilling.setState({ reply: e.target.value })}
          />
          <div className="set-actions">
            <button type="submit" className="primary" disabled={!!busy || !reply.trim()}>
              {busy === "reply" ? "正在发送…" : "回复"}
            </button>
            <button
              type="button"
              className="p-btn"
              disabled={!!busy}
              data-cloud="tk-close"
              onClick={async () => {
                if (await ask({ title: "关闭这个工单？", body: "关闭后不能再回复。", ok: "关闭工单", danger: true }))
                  closeTicket(id);
              }}
            >
              {busy === "close" ? "处理中…" : "关闭工单"}
            </button>
          </div>
        </form>
      )}
    </>
  );
}

export function SupportTab() {
  const { list, thread, busy } = useBilling(useShallow((b) => ({ list: b.tickets, thread: b.thread, busy: b.tkBusy })));
  const online = useC2((s) => s.conn === "ready" && s.status === "online");
  useEffect(() => {
    getTickets();
  }, []);
  if (!list) {
    return (
      <div className="set-pane" data-cloud="support">
        <p className="set-d">{online ? <WaitDots /> : "还没连上服务器。急事可以发邮件到 support@c2ly.com。"}</p>
      </div>
    );
  }
  if (thread)
    return (
      <div className="set-pane" data-cloud="support">
        <ThreadView key={thread.ticket.id} v={thread} />
      </div>
    );
  return (
    <div className="set-pane" data-cloud="support">
      <TkError />
      <p className="set-d">遇到问题写在这里，我们的回复会出现在这一页。</p>
      <NewTicket />
      <h3>我的工单</h3>
      {!list.tickets.length ? (
        <p className="p-empty">还没有工单。</p>
      ) : (
        <div className="mcp-list">
          {list.tickets.map((x) => (
            <div className="mcp-card" key={x.id} data-cloud="ticket">
              <div className="mcp-info">
                <b>{x.subject}</b>
                <span className="set-d">
                  {ticketInfo(x)}
                  {!!x.unread && (
                    <>
                      {" "}
                      · <span className="tk-new">{x.unread} 条新回复</span>
                    </>
                  )}
                </span>
              </div>
              <button
                type="button"
                className="p-btn"
                disabled={!!busy}
                aria-label={`打开工单：${x.subject}`}
                onClick={() => openTicket(x.id)}
              >
                打开
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
