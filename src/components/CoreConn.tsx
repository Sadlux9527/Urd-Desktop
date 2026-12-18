// 内置核心：设置「账号与用量」里的账号和连接，以及主界面顶上的连接条。
import { useRef, useState, type FormEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode, readParentPrefs, transport } from "../bridge";
import {
  activeConn,
  askKey,
  connect,
  disconnect,
  importNow,
  newLoginCode,
  pairPhone,
  removeAccount,
  saveLink,
  switchTo,
  useConn,
} from "../core/conn";
import { useC2 } from "../store";
import { SettingRow as Row } from "./settings/SettingRow";
import { MoreIcon, TrashIcon } from "./icons";
import { PopItem, Popover, Switch, ask, menuKeys } from "./ui";

/** 停着、在重试还是在线，加上该点什么 */
function useLink() {
  const c = useConn(
    useShallow((s) => ({ busy: s.busy, why: s.why, running: s.running, official: s.official, privacy: s.privacy })),
  );
  const status = useC2((s) => s.status);
  useC2((s) => s.prefs); // 账号变了要重画
  return { ...c, conn: activeConn(), online: c.running && status === "online" };
}

export interface CoreAction {
  label: string;
  primary?: boolean;
  onClick: () => void;
}

export interface CorePrompt {
  /** 不会自己恢复、停下来等人处理的状态；null 表示在线、正在连接/重连、或正在执行操作 */
  halted: "load_failed" | "official" | "no_account" | "stopped" | null;
  text: string;
  actions: CoreAction[];
  busy: boolean;
}

/** 首页、输入框和顶部连接条共用的停机提示与动作 */
export function useCorePrompt(): CorePrompt {
  const s = useLink();
  const { conn, connDetail, status } = useC2(
    useShallow(({ conn, connDetail, status }) => ({ conn, connDetail, status })),
  );
  if (!isCoreMode) return { halted: null, text: "", actions: [], busy: false };
  // 设置还没读到时不知道有没有账号：先不算停机，免得启动时闪一下「还没有账号」
  if (conn === "connecting") return { halted: null, text: "", actions: [], busy: false };
  if (conn === "disconnected") {
    return {
      halted: "load_failed",
      text: `设置没读出来${connDetail ? `：${connDetail}` : ""}`,
      actions: [{ label: "重试", primary: true, onClick: () => transport.start() }],
      busy: false,
    };
  }
  if (s.privacy || s.busy) return { halted: null, text: "", actions: [], busy: !!s.busy };
  if (s.official) {
    return {
      halted: "official",
      text: "官方 C2 Cloud 开着，这台电脑现在由它连接，Urd 没有连。",
      actions: [
        { label: s.conn ? "退出官方并接管" : "导入设置并接管", primary: true, onClick: () => void connect(true) },
      ],
      busy: false,
    };
  }
  if (!s.conn) {
    return {
      halted: "no_account",
      text: s.why || "还没有账号。",
      actions: [
        { label: "输入激活码", primary: true, onClick: () => askKey("first") },
        { label: "从官方 C2 Cloud 导入", onClick: () => void importNow() },
      ],
      busy: false,
    };
  }
  if (!s.running && status !== "online") {
    return {
      halted: "stopped",
      text: s.why || "已断开。",
      actions: [
        { label: "连接", primary: true, onClick: () => void connect() },
        { label: "连接设置", onClick: () => useC2.getState().openSettings("account") },
      ],
      busy: false,
    };
  }
  return { halted: null, text: "", actions: [], busy: false };
}

export function CoreBar() {
  const s = useLink();
  const prompt = useCorePrompt();
  const conn = useC2((x) => x.conn);
  // 设置还没读到时不知道有没有账号：先不显示，免得每次启动闪一下「还没有账号」
  if (conn === "connecting") return null;
  if (prompt.halted) {
    return (
      <section className="updbar connstate" aria-label="连接状态">
        <div className="updrow">
          <span className="updtitle" role="status">
            {prompt.text}
          </span>
          {prompt.actions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={a.primary ? "primary" : "ghost"}
              disabled={prompt.busy}
              onClick={a.onClick}
            >
              {a.label}
            </button>
          ))}
        </div>
      </section>
    );
  }
  if (s.privacy || (s.online && !s.busy)) return null;
  const btn = (label: string, onClick: () => void, primary = false) => (
    <button type="button" className={primary ? "primary" : "ghost"} disabled={!!s.busy} onClick={onClick}>
      {label}
    </button>
  );
  const settings = btn("连接设置", () => useC2.getState().openSettings("account"));
  let text = s.busy,
    actions = null;
  if (!s.busy) {
    if (!s.running) {
      text = s.why || "已断开。";
      actions = (
        <>
          {btn("连接", () => void connect(), true)}
          {settings}
        </>
      );
    } else {
      text = s.why || "正在连接…";
      actions = s.why ? (
        <>
          {btn("重新连接", () => void connect())}
          {settings}
        </>
      ) : null;
    }
  }
  return (
    <section className="updbar connstate" aria-label="连接状态">
      <div className="updrow">
        <span className="updtitle" role="status">
          {text}
        </span>
        {actions}
      </div>
    </section>
  );
}

function AccountCard({
  id,
  name,
  state,
  running,
  only,
}: {
  id: string;
  name: string;
  /** 正在用的那个才有 */ state?: string;
  running: boolean;
  only: boolean;
}) {
  const busy = useConn((c) => !!c.busy);
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="mcp-card">
      <div className="mcp-info">
        <b>{name}</b>
        {state && (
          <span className="set-d" role="status">
            {state}
          </span>
        )}
      </div>
      <div className="set-actions">
        {!state ? (
          <button type="button" className="p-btn" disabled={busy} onClick={() => void switchTo(id)}>
            切换
          </button>
        ) : running ? (
          <button type="button" className="p-btn" disabled={busy} onClick={() => void disconnect()}>
            断开连接
          </button>
        ) : (
          <button type="button" className="p-btn primary" disabled={busy} onClick={() => void connect()}>
            连接
          </button>
        )}
        {!only && (
          <>
            <button
              ref={more}
              type="button"
              className="ghost icon"
              aria-label={`「${name}」的更多操作`}
              title="更多"
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <MoreIcon size={14} />
            </button>
            <Popover open={open} onClose={() => setOpen(false)} anchor={more} side="below-right" label="账号操作">
              <div role="menu" className="pop-body" onKeyDown={menuKeys}>
                <PopItem
                  danger
                  disabled={busy}
                  icon={<TrashIcon />}
                  onClick={async () => {
                    setOpen(false);
                    if (
                      await ask({
                        title: `从这台电脑上去掉「${name}」？`,
                        body: "服务器上的账号和对话不受影响。以后要在这台电脑上再用它，填这个账号的登录码就行；找不到的话向管理员要一个新的。",
                        ok: "去掉",
                        danger: true,
                      })
                    )
                      void removeAccount(id);
                  }}
                >
                  从这台电脑上去掉…
                </PopItem>
              </div>
            </Popover>
          </>
        )}
      </div>
    </div>
  );
}

/** 这台电脑上的账号：连接、切换、添加 */
export function CoreAccounts() {
  const s = useLink();
  const { accounts, active } = useC2(useShallow((x) => ({ accounts: x.prefs.accounts, active: x.prefs.active })));
  const busy = !!s.busy;
  const state =
    s.busy || (s.online ? "已连接" : s.official ? "官方 C2 Cloud 占着" : s.running ? "正在连接…" : "已断开");
  return (
    <section data-core="conn" className="core-accts">
      <div className="mcp-list">
        {accounts.map((a) => (
          <AccountCard
            key={a.id}
            id={a.id}
            name={a.name}
            state={a.id === active ? state : undefined}
            running={s.running}
            only={accounts.length < 2}
          />
        ))}
      </div>
      {s.why && (
        <div className="p-err" role="alert">
          {s.why}
        </div>
      )}
      <div className="set-actions">
        <button
          type="button"
          className="p-btn"
          disabled={busy}
          onClick={() => askKey(accounts.length ? "add" : "first")}
        >
          {accounts.length ? "添加账号…" : "输入激活码…"}
        </button>
        {accounts.length > 0 && !s.running && (
          <button type="button" className="p-btn" disabled={busy} onClick={() => askKey("first")}>
            重新激活当前账号…
          </button>
        )}
        <button
          type="button"
          className="p-btn"
          disabled={!s.online}
          onClick={() =>
            void pairPhone().catch((e) => useC2.getState().localNote(`没拿到二维码：${e?.message || e}`, "err"))
          }
        >
          在手机上使用…
        </button>
        <button
          type="button"
          className="p-btn"
          disabled={!s.online}
          title="旧登录码可能被别人看到时用：旧码立刻作废，这台电脑保持登录"
          onClick={() =>
            void newLoginCode().catch((e) => useC2.getState().localNote(`没换成：${e?.message || e}`, "err"))
          }
        >
          换登录码…
        </button>
      </div>
    </section>
  );
}

export function CoreNet() {
  const busy = !!useLink().busy;
  const p = readParentPrefs() || {};
  const [proxy, setProxy] = useState<string | null>(null);
  const saveProxy = (e: FormEvent) => {
    e.preventDefault();
    if (proxy !== null) void saveLink({ proxy }).then(() => setProxy(null));
  };
  return (
    <section data-core="net">
      <h3>网络</h3>
      <Row title="打开时自动连接" desc="关掉后，每次打开要自己点「连接」。">
        <Switch
          on={p.autoConnect !== false}
          onChange={(v) => void saveLink({ autoConnect: v })}
          label="打开时自动连接"
        />
      </Row>
      <Row title="连接等待时间" desc="网络慢、总是连不上时调长一些。">
        <select
          className="set-sel"
          aria-label="连接等待时间"
          disabled={busy}
          value={String(Number(p.wait) || 15)}
          onChange={(e) => void saveLink({ wait: Number(e.target.value) })}
        >
          {[...new Set([10, 15, 30, 60, Number(p.wait) || 15])]
            .sort((a, b) => a - b)
            .map((n) => (
              <option key={n} value={n}>
                {n} 秒
              </option>
            ))}
        </select>
      </Row>
      <form className="core-field" onSubmit={saveProxy}>
        <label htmlFor="core-proxy">代理</label>
        <div className="set-actions">
          <input
            id="core-proxy"
            className="set-input core-grow"
            value={proxy ?? String(p.proxy || "")}
            placeholder="http://用户名:密码@主机:端口"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby="core-proxy-d"
            onChange={(e) => setProxy(e.target.value)}
          />
          <button type="submit" className="p-btn" disabled={busy || proxy === null}>
            保存
          </button>
        </div>
        <small id="core-proxy-d" className="set-d">
          公司网络要走代理时才填，清空就是直连。密码存进钥匙串，保存后不再显示
        </small>
      </form>
    </section>
  );
}
