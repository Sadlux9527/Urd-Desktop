// 侧栏底栏：额度条、切换账号菜单、设置入口与快速外观（从 Sidebar.tsx 拆出；使用统一 useTheme，不再持有过期主题副本覆盖设置页）。
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode, isEmbedded } from "../bridge";
import { askKey, disconnect, pairPhone, useConn } from "../core/conn";
import { cloudOn, liveQuota, useC2 } from "../store";
import { agentForNew, agentName, agentQuota, fetchAgents, useAgents } from "../cloud/agents";
import { PALETTES, updateTheme, useTheme, type Appearance, type Motion } from "../theme";
import { ChevronDownIcon, CloseIcon, CloudIcon, PaletteIcon, SettingsIcon } from "./icons";
import { Popover, PopItem, Segments, menuKeys } from "./ui";
import { LimitResets } from "./Cloud";
import { useCorePrompt } from "./CoreConn";
import { unreadOf, useBilling } from "../cloud/billing";
import { paceAtText, paceText, weekPace } from "../cloud/resets";
import { keys } from "../paths";

/** C2 Cloud 内核的账号标记 */
function CloudMark() {
  return (
    <span className="acct-cloud" role="img" aria-label="Cloud">
      <CloudIcon size={14} />
    </span>
  );
}

function AccountMenu({ label, row }: { label: string; row: React.RefObject<HTMLDivElement | null> }) {
  const { accounts, active, running, conn, switchJob, c2 } = useC2(
    useShallow((s) => ({
      accounts: s.prefs.accounts,
      active: s.prefs.active,
      running: s.sessions.reduce((n, c) => n + (c.running ? 1 : 0), 0),
      conn: s.conn,
      switchJob: s.switchJob,
      c2: s.c2,
    })),
  );
  const { switchAccount } = useC2.getState();
  const untested = !!c2 && !c2.tested;
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ id: string; name: string } | null>(null);
  const go = useRef<HTMLButtonElement>(null);
  const link = useConn(useShallow((s) => ({ busy: !!s.busy, running: s.running })));
  const busy = link.busy || conn === "switching" || (!!switchJob && switchJob.ok === undefined);
  const close = () => {
    setOpen(false);
    setConfirm(null);
  };
  useEffect(() => {
    if (confirm) go.current?.focus();
  }, [confirm]);
  const doSwitch = (r: { id: string }) => {
    close();
    void switchAccount(r.id).catch(() => {});
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="name acct"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy || (accounts.length === 0 && !isCoreMode)}
        onClick={(e) => {
          const next = !open;
          setOpen(next);
          setConfirm(null);
          if (next && e.detail === 0)
            requestAnimationFrame(() =>
              list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(),
            );
        }}
        title={accounts.length > 1 ? "切换账号" : "账号"}
      >
        <span>{label}</span>
        <ChevronDownIcon size={12} className="acct-chev" />
      </button>
      <Popover
        open={open}
        onClose={close}
        anchor={btn}
        fit={row}
        side="above-left"
        className="acctpop"
        label="切换账号"
      >
        <div ref={list} role="menu" className="pop-body" onKeyDown={menuKeys}>
          {confirm && (
            <>
              <div className="acct-confirm" role="status">
                <p className="acct-confirm-title">切换到“{confirm.name}”？</p>
                <p className="acct-confirm-body">
                  {isEmbedded ? "会断开当前账号，马上切过去，不重启 C2。" : "C2 会退出再重新打开，几秒钟。"}
                </p>
                {running > 0 && (
                  <p className="acct-confirm-body warn">
                    有 {running} 个对话在运行，切换后它们连不上这台电脑（跑命令、读写文件会失败）。
                  </p>
                )}
              </div>
              <div className="pop-sep" role="separator" />
            </>
          )}
          {accounts.map((a) => {
            const cur = a.id === active;
            const text = (
              <>
                {a.name}
                <CloudMark />
              </>
            );
            if (confirm?.id === a.id)
              return (
                <div key={a.id} className="pop-item acct-pending">
                  <span className="pop-text">{text}</span>
                  <button type="button" className="acct-btn ghost" onClick={() => setConfirm(null)}>
                    取消
                  </button>
                  <button ref={go} type="button" className="acct-btn primary" onClick={() => doSwitch(a)}>
                    切换
                  </button>
                </div>
              );
            return (
              <PopItem
                key={a.id}
                tick={cur}
                disabled={!cur && untested}
                onClick={() => {
                  if (cur) close();
                  else setConfirm(a);
                }}
              >
                {text}
              </PopItem>
            );
          })}
          <div className="pop-sep" role="separator" />
          <PopItem
            onClick={() => {
              close();
              useC2.getState().openSettings("account");
            }}
          >
            账号与用量…
          </PopItem>
          {isCoreMode && (
            <>
              <PopItem
                onClick={() => {
                  close();
                  askKey(accounts.length ? "add" : "first");
                }}
              >
                {accounts.length ? "添加账号…" : "输入激活码…"}
              </PopItem>
              {link.running && (
                <PopItem
                  onClick={() => {
                    close();
                    void pairPhone().catch((e) =>
                      useC2.getState().localNote(`没拿到二维码：${e?.message || e}`, "err"),
                    );
                  }}
                >
                  在手机上使用…
                </PopItem>
              )}
              {link.running && (
                <PopItem
                  onClick={() => {
                    close();
                    void disconnect();
                  }}
                >
                  断开连接
                </PopItem>
              )}
            </>
          )}
          <PopItem
            onClick={() => {
              close();
              useC2.getState().openSettings("general");
            }}
          >
            设置中心…
          </PopItem>
          {untested && (
            <>
              <div className="pop-sep" role="separator" />
              <p className="pop-note">C2 {c2!.version} 还没核对过，先按顶部提示核对再切换</p>
            </>
          )}
        </div>
      </Popover>
    </>
  );
}

function SwitchNote() {
  const switchJob = useC2((s) => s.switchJob);
  const { dismissSwitch } = useC2.getState();
  if (!switchJob) return null;
  const failed = switchJob.ok === false;
  return (
    <div className={"switchnote" + (failed ? " bad" : "")} role="status">
      <span>
        {switchJob.ok === undefined
          ? `切换到 ${switchJob.name || "…"}：${switchJob.detail}…`
          : failed
            ? `没有切换：${switchJob.detail}`
            : switchJob.detail}
      </span>
      {switchJob.ok !== undefined && (
        <button type="button" onClick={dismissSwitch} aria-label="关闭">
          <CloseIcon size={13} />
        </button>
      )}
    </div>
  );
}

const DOT_TITLE: Partial<Record<string, string>> = {
  connecting: "正在连接 C2",
  switching: "正在切换账号",
  restarting: "正在重启 C2",
  window_closed: "C2 窗口被关了，发不了消息",
  c2_not_running: "C2 没有在运行",
  pairing: "等你在 C2 Cloud 窗口里允许连接",
  denied: "C2 Cloud 没有允许连接",
  disconnected: "没连上 C2",
};

const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 额度重置时间：一天内写「X 小时 Y 分后重置」，再远写「周四 09:00 重置」。 */
function resetText(resetsAt: number, now: number) {
  if (!resetsAt) return "";
  const at = resetsAt * 1000;
  const min = Math.ceil((at - now) / 60_000);
  if (min <= 0) return "即将重置";
  if (min < 60) return `${min} 分后重置`;
  if (min < 24 * 60) {
    const h = Math.floor(min / 60),
      m = min % 60;
    return `${h} 小时${m ? ` ${m} 分` : ""}后重置`;
  }
  const d = new Date(at);
  return `${WEEKDAY[d.getDay()]} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} 重置`;
}

const QUOTA_LABEL: Record<string, string> = { five_hour: "5 小时", seven_day: "本周" };

/** 额度条下面那句速度预测（5 小时几点用完、重置时用到多少、本周用得太快） */
const Pace = ({ text, calm }: { text: string; calm?: boolean }) =>
  text ? <span className={"quota-pace" + (calm ? " calm" : "")}>{text}</span> : null;

/** 现在这个对话用的其他助手：已开始的看对话自己的，新对话看输入框旁选的；是 Claude 时空 */
function useOtherAgent() {
  const cur = useC2((s) => (s.current ? (s.sessions.find((c) => c.id === s.current)?.agent ?? "") : null));
  const cloud = useC2(cloudOn);
  const picked = useAgents(() => agentForNew(cloud));
  return cur === null ? (picked ?? "") : cur && cur !== "claude" ? cur : "";
}

/** 其他助手的对话里，额度条换成它的：用户自己账号在那边的 5 小时和每周用量（照官方 0.1.58 的 drawAgentQuota） */
function AgentQuota({ id, now }: { id: string; now: number }) {
  const st = useAgents((s) => s.state);
  // 换到这个助手时问一次；服务器每人每助手一分钟最多问它一次，多问只拿到上次的数
  useEffect(() => {
    fetchAgents();
  }, [id]);
  const q = agentQuota(id, st, now);
  const many = q.groups.length > 1;
  return (
    <div className="agent-quota" aria-label={`${agentName(id, st)} 额度`}>
      <div className="quota-empty">{q.title} 额度（你自己的账号）</div>
      {!q.groups.length && <div className="quota-empty">{q.signed ? "正在向它询问额度…" : "登录后显示额度。"}</div>}
      {q.groups.map(({ group, rows }) => (
        <div key={group} className="agent-quota-group">
          {many && group && <div className="quota-empty">{group}</div>}
          {rows.map((w) => {
            const pct = Math.min(100, Math.max(0, w.utilization));
            const key = `aq-${id}-${group}-${w.name}`;
            return (
              <div key={w.name} className="quota">
                <span id={key}>{QUOTA_LABEL[w.name] ?? w.name}</span>
                <progress aria-labelledby={key} max={100} value={pct} className={pct > 85 ? "hot" : undefined} />
                <span className="pct">{Math.round(pct)}%</span>
                <span className="quota-reset">{w.reset ? "已重置" : resetText(w.resets_at, now)}</span>
                <Pace text={weekPace(w, pct, now)} />
              </div>
            );
          })}
        </div>
      ))}
      {q.groups.length > 0 && q.at && (
        <div className="quota-empty">
          截至 {new Date(q.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </div>
      )}
    </div>
  );
}

export function SidebarFooter() {
  // 没有账号、连接停了：这时发不了消息，不说「发出一条消息后显示」
  const halted = !!useCorePrompt().halted;
  const { member, usage, conn, status } = useC2(
    useShallow((s) => ({
      member: s.member,
      usage: s.usage,
      conn: s.conn,
      status: s.status,
    })),
  );
  const unread = useBilling(unreadOf);
  const theme = useTheme();
  const [openLook, setOpenLook] = useState(false);
  const lookBtn = useRef<HTMLButtonElement>(null);
  const whoRow = useRef<HTMLDivElement>(null);

  const label = QUOTA_LABEL;
  const other = useOtherAgent();
  const online = conn === "ready" && status === "online";
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(i);
  }, []);
  const quota = liveQuota(usage, now).filter((q) => label[q.name]);
  const cachedAt: number | undefined = usage?.cachedAt;
  // 重置前会用完是提醒（橙色）；用不完时只说重置时用到多少（淡色），和官方 0.1.61 一样
  const pace = usage?.forecast ? paceText(usage.forecast, now) : "";
  const paceAt = usage?.forecast ? "" : paceAtText(usage?.forecast_pct); // 有预测时间就不说百分比（时间过了也不说），照官方

  return (
    <div className="side-foot">
      {other && <AgentQuota id={other} now={now} />}
      {!other && quota.length === 0 && conn === "ready" && !halted && (
        <div className="quota-empty">额度：发出一条消息后显示</div>
      )}
      {!other &&
        quota.map((q) => (
          <div key={q.name} className="quota">
            <span id={`quota-${q.name}`}>{label[q.name]}</span>
            <progress
              aria-labelledby={`quota-${q.name}`}
              max={100}
              value={Math.min(100, Math.max(0, q.utilization))}
              className={q.utilization > 85 ? "hot" : undefined}
            />
            <span className="pct">{Math.round(q.utilization)}%</span>
            <span className="quota-reset">{q.reset ? "已重置" : resetText(q.resets_at, now)}</span>
            {q.name === "five_hour" ? (
              !q.reset && <Pace text={pace || paceAt} calm={!pace} />
            ) : (
              <Pace text={weekPace(q, q.utilization, now)} />
            )}
          </div>
        ))}
      <LimitResets compact />
      {!other && quota.length > 0 && cachedAt && (
        <div className="quota-empty" title="刷新后先显示上次记下的额度，发出消息后更新">
          截至 {new Date(cachedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}，发消息后更新
        </div>
      )}
      <SwitchNote />
      <div className="who" ref={whoRow}>
        <span
          className={
            "dot " +
            (online
              ? "ok"
              : conn === "ready" ||
                  conn === "switching" ||
                  conn === "restarting" ||
                  conn === "window_closed" ||
                  conn === "pairing"
                ? "warn"
                : "bad")
          }
          title={DOT_TITLE[conn] ?? `C2：${status || "?"}`}
        />
        <AccountMenu label={member || "…"} row={whoRow} />
        <button
          type="button"
          className="look"
          onClick={() => useC2.getState().openSettings("general")}
          aria-label="设置中心"
          title={keys(unread ? `设置中心（Cmd+,）：支持有 ${unread} 条新回复` : "设置中心（Cmd+,）")}
          aria-description={unread ? `支持有 ${unread} 条新回复` : undefined}
        >
          {unread > 0 && <i className="look-dot" aria-hidden="true" />}
          <SettingsIcon />
        </button>
        <button
          ref={lookBtn}
          type="button"
          className="look"
          aria-expanded={openLook}
          onClick={() => setOpenLook(!openLook)}
          title="快速外观"
          aria-label="快速外观"
        >
          <PaletteIcon />
        </button>
      </div>
      <Popover
        open={openLook}
        onClose={() => setOpenLook(false)}
        anchor={lookBtn}
        side="above"
        className="lookpop"
        label="外观"
      >
        <div className="pop-label">外观</div>
        <Segments<Appearance>
          label="外观"
          value={theme.appearance}
          onChange={(appearance) => updateTheme({ appearance }, true)}
          options={[
            { value: "system", label: "跟随系统" },
            { value: "light", label: "浅色" },
            { value: "dark", label: "深色" },
          ]}
        />
        <div className="pop-label">配色</div>
        <div className="swatches" role="radiogroup" aria-label="配色">
          {PALETTES.map((p) => (
            <button
              key={p.id}
              role="radio"
              aria-checked={theme.palette === p.id}
              onClick={() => updateTheme({ palette: p.id }, true)}
              title={p.name}
            >
              <i style={{ background: p.accent }} />
              <span>{p.name}</span>
            </button>
          ))}
        </div>
        <div className="pop-label">动效</div>
        <Segments<Motion>
          label="动效"
          value={theme.motion}
          onChange={(motion) => updateTheme({ motion })}
          options={[
            { value: "system", label: "随系统", title: "系统开了「减弱动态效果」就减弱" },
            { value: "reduced", label: "减弱" },
            { value: "always", label: "总是", title: "不管系统设置都播放" },
          ]}
        />
      </Popover>
    </div>
  );
}
