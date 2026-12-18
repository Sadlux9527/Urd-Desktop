// 提问与计划卡片（按 DSH question-card.css 改版：14px 圆角、顶部灰底标题带、分隔线列表选项、统一底栏）。
import { memo, useState } from "react";
import { said, type Item } from "../timeline";
import { useC2 } from "../store";
import { md } from "../markdown";
import { ProseHtml } from "./AnswerBody";
import { CheckIcon, PlanIcon } from "./icons";
import { useArrive } from "./Motion";
import { DiffView } from "./Cloud";

type Card = Extract<Item, { k: "card" }>;

export const CardView = memo(function CardView({ item }: { item: Card }) {
  const answer = useC2((s) => s.answer);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const done = !!item.answer || !!item.expired;
  const arrive = useArrive();
  const send = async (a: unknown) => {
    setBusy(true);
    setErr("");
    try {
      await answer(item.session, String(item.data.id), a);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  const state = item.answer ? said(item.answer) : item.expired ? "这个问题已失效（本轮已结束）" : "";
  const tone = item.answer
    ? item.answer.approve === false || item.answer.stopped || item.answer.skipped
      ? "no"
      : "yes"
    : "no";
  return (
    <div className={"qcard" + arrive + (done ? " done" : "") + (busy && !done ? " sending" : "")}>
      {item.kind === "question" ? (
        <Question data={item.data} answer={item.answer} disabled={done || busy} send={send} />
      ) : item.kind === "approve" ? (
        <Approve data={item.data} disabled={done || busy} send={send} />
      ) : (
        <Plan data={item.data} disabled={done || busy} send={send} />
      )}
      {err && (
        <div className="qfoot">
          <div className="qstate no">{err}</div>
        </div>
      )}
      {state && (
        <div className="qfoot">
          <div className={"qstate " + tone}>
            {tone === "yes" && <CheckIcon size={13} />}
            {tone === "yes" && " "}
            {state}
          </div>
        </div>
      )}
    </div>
  );
});

function Question({
  data,
  answer,
  disabled,
  send,
}: {
  data: any;
  answer?: any;
  disabled: boolean;
  send: (a: unknown) => void;
}) {
  const qs: any[] = data.questions || [];
  const chosen = answer?.answers as Record<string, string> | undefined;
  const [picks, setPicks] = useState<string[][]>(() => qs.map(() => []));
  const [others, setOthers] = useState<string[]>(() => qs.map(() => ""));
  const single = qs.length === 1 && !qs[0].multiSelect;
  const collect = (p = picks, o = others) => {
    const answers: Record<string, string> = {};
    qs.forEach((q, i) => {
      const parts = [...p[i]];
      if (o[i].trim()) parts.push(o[i].trim());
      if (parts.length) answers[q.question] = parts.join(", ");
    });
    return { answers };
  };
  const ready = qs.some((_, i) => picks[i].length || others[i].trim());
  return (
    <>
      {qs.map((q, i) => (
        <div key={i} className="q">
          <div className="qhead">
            {q.header && <span className="qh">{q.header}</span>}
            <h2 className="qt">
              {q.question}
              {q.multiSelect ? "（可多选）" : ""}
            </h2>
          </div>
          <div className="opts" role={q.multiSelect ? "group" : "radiogroup"}>
            {q.options.map((o: any) => {
              const value = chosen?.[q.question] ?? "";
              const recorded = q.options.some((option: any) => option.label === value) ? [value] : value.split(", ");
              const on = answer ? recorded.includes(o.label) : picks[i].includes(o.label);
              return (
                <button
                  key={o.label}
                  type="button"
                  role={q.multiSelect ? "checkbox" : "radio"}
                  aria-checked={on}
                  className={"opt" + (on ? " on" : "")}
                  disabled={disabled}
                  onClick={() => {
                    const np = picks.map((x) => [...x]);
                    if (q.multiSelect) np[i] = on ? np[i].filter((x) => x !== o.label) : [...np[i], o.label];
                    else np[i] = [o.label];
                    const no = others.slice();
                    if (!q.multiSelect) no[i] = "";
                    setPicks(np);
                    setOthers(no);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    // 选中以后再按一次才提交；按住不放时重复发的那几下不算
                    if (single && e.key === "Enter" && on && !e.repeat) {
                      e.preventDefault();
                      send(collect());
                    }
                  }}
                >
                  <span
                    className={"qmark" + (q.multiSelect ? " box" : " radio") + (on ? " on" : "")}
                    aria-hidden="true"
                  />
                  <span className="opt-copy">
                    <b>{o.label}</b>
                    {o.description && <small>{o.description}</small>}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="qother-wrap">
            <input
              className="qother"
              placeholder="其他回答（可选）"
              disabled={disabled}
              value={others[i]}
              onChange={(e) => {
                const no = others.slice();
                no[i] = e.target.value;
                setOthers(no);
                if (!q.multiSelect && e.target.value.trim()) {
                  const np = picks.slice();
                  np[i] = [];
                  setPicks(np);
                }
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter" && ready) send(collect());
              }}
            />
          </div>
        </div>
      ))}
      {!disabled && (
        <div className="qfoot qrow">
          <button type="button" className="primary" disabled={!ready} onClick={() => send(collect())}>
            提交
          </button>
          <button type="button" className="ghost" onClick={() => send({ skipped: true })}>
            不回答
          </button>
          <span className="hint">也可以直接在下方输入框回复</span>
        </div>
      )}
    </>
  );
}

/** C2 Cloud 打开「先问我」时：云端要做一步，允许了才动手。 */
function Approve({ data, disabled, send }: { data: any; disabled: boolean; send: (a: unknown) => void }) {
  const input =
    data.input == null ? "" : typeof data.input === "string" ? data.input : JSON.stringify(data.input, null, 2);
  return (
    <>
      <div className="qhead">
        <h2 className="qt">Claude 想执行这个操作</h2>
      </div>
      <div className="qact">
        {data.title && <div className="qact-title">{data.title}</div>}
        {data.command && <pre>$ {data.command}</pre>}
        {typeof data.new === "string" && (
          <DiffView before={typeof data.old === "string" ? data.old : ""} after={data.new} />
        )}
        {input && <pre>{input}</pre>}
      </div>
      {!disabled && (
        <div className="qfoot qrow">
          <button type="button" className="primary" onClick={() => send({ approve: true })}>
            允许
          </button>
          <button type="button" className="ghost" onClick={() => send({ approve: false })}>
            拒绝
          </button>
          <span className="hint">也可以直接输入消息，告诉它怎么做</span>
        </div>
      )}
    </>
  );
}

function Plan({ data, disabled, send }: { data: any; disabled: boolean; send: (a: unknown) => void }) {
  const [fb, setFb] = useState<string | null>(null);
  return (
    <>
      <div className="qhead">
        <PlanIcon size={15} className="qhead-ic" />
        <h2 className="qt">Claude 的计划</h2>
      </div>
      <ProseHtml className="prose plan" html={md(data.plan || "")} />
      {!disabled && fb === null && (
        <div className="qfoot qrow">
          <button type="button" className="primary" onClick={() => send({ approve: true })}>
            批准并执行
          </button>
          <button type="button" className="ghost" onClick={() => setFb("")}>
            提修改意见
          </button>
        </div>
      )}
      {!disabled && fb !== null && (
        <div className="qfoot fb">
          <textarea
            rows={2}
            autoFocus
            placeholder="哪里要改？（也可以留空，让 Claude 重新想）"
            value={fb}
            onChange={(e) => setFb(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                send({ approve: false, feedback: fb.trim() });
              }
            }}
          />
          <div className="qrow">
            <button type="button" className="primary" onClick={() => send({ approve: false, feedback: fb.trim() })}>
              发回修改
            </button>
            <button type="button" className="ghost" onClick={() => setFb(null)}>
              取消
            </button>
          </div>
        </div>
      )}
    </>
  );
}
