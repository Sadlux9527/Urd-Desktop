import { WaitDots } from "../WaitDots";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode, isEmbedded } from "../../bridge";
import { useC2 } from "../../store";
import { CoreAccounts, CoreNet } from "../CoreConn";
import { LimitResets } from "../Cloud";
import { expiryLeft } from "../../cloud/resets";

// ---- 7. 账号与用量（/cost） ----
const fmtTok = (n = 0) =>
  n >= 1_000_000 ? (n / 1_000_000).toFixed(2) + "M" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
const fmtUsd = (n = 0) => "$" + Number(n || 0).toFixed(2);

// 日期显示照原版 accountTab()（c2-frontend/app.js:2572）。
const fmtDay = (d: Date) => d.toLocaleDateString(undefined, { year: "numeric", month: "2-digit", day: "2-digit" });
const fmtWhen = (sec: number) =>
  new Date(sec * 1000).toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

function CopyBtn({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="sp-copy"
      onClick={() =>
        navigator.clipboard
          .writeText(text)
          .then(() => {
            setOk(true);
            setTimeout(() => setOk(false), 1500);
          })
          .catch(() => {})
      }
    >
      {ok ? "已复制" : "复制"}
    </button>
  );
}

export function AccountTab() {
  const { accountInfo, usage, member, cardNotice, acctAsk } = useC2(
    useShallow((s) => ({
      accountInfo: s.accountInfo,
      usage: s.usage,
      member: s.member,
      cardNotice: s.cardNotice,
      acctAsk: s.acctAsk,
    })),
  );
  const { fetchAccountInfo, askAdmin, redeemCard, redeemMonth } = useC2.getState();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchAccountInfo();
  }, [fetchAccountInfo]);

  const a = accountInfo;
  // 订阅套餐：subscription 首字母大写，再按 tier 加 20x / 5x（同原版）。
  const plan = a?.subscription
    ? String(a.subscription).replace(/^./, (c) => c.toUpperCase()) +
      (/max_20x/i.test(a.tier || "") ? " 20x" : /max_5x/i.test(a.tier || "") ? " 5x" : "")
    : "";
  const loginLeft =
    a?.logged_in && a.login_expires_at ? Math.floor((a.login_expires_at * 1000 - Date.now()) / 86400000) : null;

  // 5 小时一列：新服务器才报（0.1.61 的 five_hours），没有就不显示
  const spans: [string, any][] = usage
    ? ([
        ["5 小时", usage.five_hours],
        ["24 小时", usage.today],
        ["7 天", usage.week],
        ["30 天", usage.month],
      ].filter(([, s]) => !!s) as [string, any][])
    : [];
  const hit = (s: any) => {
    const a = (s?.input || 0) + (s?.cache_write || 0) + (s?.cache_read || 0);
    return a ? Math.round((100 * (s.cache_read || 0)) / a) + "%" : "—";
  };

  return (
    <div className="set-pane">
      <h3>账号</h3>
      {isCoreMode && <CoreAccounts />}
      <div className="sp-sec">
        {!isCoreMode && (
          <div className="sp-row">
            <span className="sp-k">账号名</span>
            <span className="sp-v">{member || "—"}</span>
          </div>
        )}
        {usage?.label && (
          <div className="sp-row">
            <span className="sp-k">员工编号</span>
            <span className="sp-v mono">{usage.label}</span>
          </div>
        )}
        <div className="sp-row">
          <span className="sp-k">C2 账号有效期至</span>
          {!usage ? (
            <span className="sp-v">
              <WaitDots />
            </span>
          ) : usage.expires_at ? (
            (() => {
              const left = expiryLeft(usage.expires_at);
              const color = left.tone === "bad" ? "var(--bad)" : left.tone === "warn" ? "var(--warn)" : undefined;
              return (
                <span className="sp-v mono" style={color ? { color } : undefined}>
                  {fmtWhen(usage.expires_at)} · {left.text}
                </span>
              );
            })()
          ) : (
            <span className="sp-v mono">长期有效</span>
          )}
        </div>
      </div>
      <LimitResets />

      <h3>Claude 订阅</h3>
      <div className="sp-sec">
        {!a ? (
          <div className="sp-row">
            <span className="sp-k">登录状态</span>
            <span className="sp-v">
              <WaitDots />
            </span>
          </div>
        ) : (
          <>
            <div className="sp-row">
              <span className="sp-k">登录状态</span>
              <span className="sp-v" style={{ color: a.logged_in ? "var(--ok)" : "var(--bad)" }}>
                {a.logged_in
                  ? `已登录（${[a.method, a.subscription].filter(Boolean).join("，") || "正常"}）`
                  : "未登录"}
              </span>
            </div>
            {a.logged_in && plan && (
              <div className="sp-row">
                <span className="sp-k">订阅套餐</span>
                <span className="sp-v">{plan}</span>
              </div>
            )}
            {a.logged_in && a.org_name && (
              <div className="sp-row">
                <span className="sp-k">组织</span>
                <span className="sp-v">{a.org_name}</span>
              </div>
            )}
            {a.logged_in && a.renews_on && (
              <div className="sp-row">
                <span className="sp-k">订阅下次续费</span>
                <span className="sp-v mono">{fmtDay(new Date(a.renews_on + "T12:00:00"))}</span>
              </div>
            )}
            {a.logged_in && a.login_expires_at && (
              <div className="sp-row">
                <span className="sp-k">Claude 登录有效期至</span>
                <span className="sp-v mono">{fmtDay(new Date(a.login_expires_at * 1000))}</span>
              </div>
            )}
            {a.logged_in && a.org_id && (
              <details className="set-more">
                <summary>更多信息</summary>
                <div className="sp-row">
                  <span className="sp-k">组织号</span>
                  <span className="sp-v-wrap">
                    <span className="sp-v mono" title={a.org_id}>
                      {a.org_id}
                    </span>
                    <CopyBtn text={a.org_id} />
                  </span>
                </div>
              </details>
            )}
          </>
        )}
      </div>
      {a && (
        <div className="set-d">
          {a.cloud ? (
            <>在「云端与登录」页登录或退出你自己的 Claude 账号。</>
          ) : a.logged_in ? (
            "订阅登录由管理员在后台管理，你所有电脑共用。"
          ) : (
            "还没有登录订阅，请联系管理员在后台为你登录。"
          )}
          {a.logged_in && !a.renews_on && " 管理员还没有登记这个订阅的开始日期，所以无法显示续费日。"}
        </div>
      )}
      {loginLeft !== null && loginLeft <= 10 && (
        <div
          className="p-err"
          style={
            loginLeft < 0
              ? undefined
              : { color: "var(--warn)", background: "color-mix(in oklch, var(--warn) 10%, transparent)" }
          }
        >
          {(loginLeft < 0 ? "Claude 登录已经失效，" : `Claude 登录还有 ${loginLeft} 天失效，失效后无法对话，`) +
            (a?.cloud ? "到「云端与登录」页重新登录。" : "请联系管理员重新登录。")}
        </div>
      )}
      {a?.ask_button && (
        <div className="set-actions">
          <button type="button" className="p-btn" disabled={acctAsk === "busy"} onClick={() => askAdmin()}>
            {a.ask_button}
          </button>
          {acctAsk === "sent" && <span className="set-ok">已通知管理员。</span>}
        </div>
      )}

      {isCoreMode ? (
        <CoreNet />
      ) : (
        <>
          <h3>账号管理</h3>
          <div className="sp-sec">
            <div className="sp-row">
              <span className="sp-k">添加或删除账号</span>
              <span className="sp-v">到 Urd 桌面版的「账号与用量」页操作</span>
            </div>
          </div>
        </>
      )}

      <h3>续期与兑换</h3>
      <div className="set-actions">
        <input
          type="text"
          className="set-input"
          placeholder="输入 16 位卡密（ABCD-EFGH-JKLM-NPQR）"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <button
          type="button"
          className="primary"
          disabled={busy || !code.trim()}
          onClick={async () => {
            setBusy(true);
            try {
              await redeemCard(code);
              setCode("");
            } finally {
              setBusy(false);
            }
          }}
        >
          兑换卡密
        </button>
        {usage?.points != null && (
          <button type="button" className="p-btn" onClick={() => redeemMonth()}>
            积分兑月卡（{usage.points} 分）
          </button>
        )}
      </div>
      {cardNotice && <div className={cardNotice.ok ? "set-ok" : "p-err"}>{cardNotice.text}</div>}

      <h3>用量统计</h3>
      {spans.length ? (
        <div className="table-wrap">
          <table className="usage-tbl">
            <thead>
              <tr>
                <th>指标</th>
                {spans.map(([n]) => (
                  <th key={n}>{n}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>费用</td>
                {spans.map(([n, s]) => (
                  <td key={n}>{fmtUsd(s.cost_usd)}</td>
                ))}
              </tr>
              <tr>
                <td>请求数</td>
                {spans.map(([n, s]) => (
                  <td key={n}>{s.requests || 0}</td>
                ))}
              </tr>
              <tr>
                <td>输入（含写缓存）</td>
                {spans.map(([n, s]) => (
                  <td key={n}>{fmtTok((s.input || 0) + (s.cache_write || 0))}</td>
                ))}
              </tr>
              <tr>
                <td>缓存读取</td>
                {spans.map(([n, s]) => (
                  <td key={n}>{fmtTok(s.cache_read || 0)}</td>
                ))}
              </tr>
              <tr>
                <td>输出</td>
                {spans.map(([n, s]) => (
                  <td key={n}>{fmtTok(s.output || 0)}</td>
                ))}
              </tr>
              <tr>
                <td>缓存命中率</td>
                {spans.map(([n, s]) => (
                  <td key={n}>{hit(s)}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-empty">暂无用量统计数据。</div>
      )}
    </div>
  );
}
