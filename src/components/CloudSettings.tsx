// C2 Cloud 设置：「云端」页（容器、Claude 登录、改动前先问我、记忆、本机对话）和「插件」页。
// 只有 Cloud 内核才有这两页（Settings.tsx 按 cloudOn 加）。状态在 cloud/settings.ts。
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useC2 } from "../store";
import { isCoreMode, openLink, transport } from "../bridge";
import { agentName, agentsOn, fetchAgents, signIn, signOut, useAgents } from "../cloud/agents";
import { sz } from "../cloud/steps";
import { KEEP_MAX, autoMoveOn, keepRecent, setAutoMove, setKeepRecent } from "../cloud/local";
import {
  changePlugin,
  deleteMemory,
  getCloud,
  getMemory,
  getPlugins,
  logout,
  memProject,
  saveMemory,
  startLogin,
  submitCode,
  submitToken,
  useCloudSet,
  type MemFile,
  type Plugin,
} from "../cloud/settings";
import { pickImport, showExport, startExport, startImport, useBackup } from "../cloud/backup";
import { BackupSec } from "./CoreAuto";
import { Switch, ask } from "./ui";
import { WaitDots } from "./WaitDots";
import { SettingRow as Row } from "./settings/SettingRow";
import { day, when } from "./settings/dates";
import { useEditDraft } from "../edit-drafts";
import { DraftBar } from "./DraftBar";

const memoryKey = (account: string, f: MemFile) => `${account}::mem::${f.project}/${f.name}`;

function SetError() {
  const error = useCloudSet((s) => s.error);
  // 离开这一页就清掉：两页共用一个出错，别带到另一页去
  useEffect(() => () => useCloudSet.setState({ error: "" }), []);
  return error ? (
    <div className="p-err" role="alert" data-cloud="set-error">
      {error}
    </div>
  ) : null;
}

// ---- 云端容器 ----
function ContainerSec() {
  const st = useC2((s) => s.cloudState);
  const busy = useCloudSet((s) => s.cloudBusy);
  const f = st?.files;
  return (
    <section data-cloud="container">
      <h3>云端容器</h3>
      <p className="set-d">任务在你自己的云端容器里运行，电脑关机也会继续完成。</p>
      <div className="set-actions">
        <button type="button" className="p-btn" disabled={busy} onClick={getCloud}>
          {busy ? "正在准备…" : st ? "启动云端容器" : "获取云端容器"}
        </button>
        {st?.running && <span className="set-ok">容器已就绪，工作文件夹：{st.folder || ""}</span>}
      </div>
      {f && f.used != null && (
        <p className="set-d">
          {f.quota ? `磁盘：已用 ${sz(f.used)} / ${sz(f.quota)}` : `磁盘：已用 ${sz(f.used)}`}
          {f.file_max ? ` · 单个文件最大 ${sz(f.file_max)}` : ""}
        </p>
      )}
    </section>
  );
}

// ---- 你的 Claude 账号（在容器里登录） ----
function SignInSec() {
  const a = useC2((s) => s.accountInfo);
  const { busy, code } = useCloudSet(useShallow((s) => ({ busy: s.acctBusy, code: s.code })));
  const keyRef = useRef<HTMLInputElement>(null);
  const clearLink = () => {
    const cur = useC2.getState().accountInfo;
    if (cur?.login_url) useC2.setState({ accountInfo: { ...cur, login_url: null } });
  };

  if (!a)
    return (
      <section data-cloud="signin">
        <h3>你的 Claude 账号</h3>
        <p className="set-d">
          <WaitDots />
        </p>
      </section>
    );
  const left =
    a.logged_in && a.login_expires_at ? Math.floor((a.login_expires_at * 1000 - Date.now()) / 86400000) : null;
  const k = a.token;

  return (
    <section data-cloud="signin">
      <h3>你的 Claude 账号</h3>
      <p className={a.logged_in ? "set-ok" : "cs-bad"} data-cloud="signin-status">
        {a.logged_in ? `已登录（${[a.method, a.subscription].filter(Boolean).join("，") || "正常"}）` : "未登录"}
      </p>
      {a.logged_in ? (
        <>
          {k && (
            <p className="set-d" data-cloud="token">
              登录密钥 ····{k.tail || ""}
              {k.saved_at ? `，保存于 ${day(k.saved_at)}` : ""}。
              {k.ends_about ? ` 大约 ${day(k.ends_about)} 到期。` : ""}
            </p>
          )}
          {left !== null && left <= 10 && (
            <div
              className="p-err"
              style={
                left < 0
                  ? undefined
                  : { color: "var(--warn)", background: "color-mix(in oklch, var(--warn) 10%, transparent)" }
              }
            >
              {left < 0 ? "Claude 登录已经失效，退出后重新登录。" : `Claude 登录还有 ${left} 天失效，失效后无法对话。`}
            </div>
          )}
          <div className="set-actions">
            <button
              type="button"
              className="p-btn"
              disabled={busy}
              onClick={async () => {
                if (
                  !(await ask({
                    title: "退出 Claude 登录？",
                    body: "退出后要重新在浏览器里授权才能继续用。",
                    ok: "退出登录",
                    danger: true,
                  }))
                )
                  return;
                logout();
              }}
            >
              {busy ? "处理中…" : "退出登录"}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="set-d">
            在你自己的云端容器里登录你的 Claude 账号。登录信息由 Claude Code
            在容器里自己保存并自动续期，不会经过这台电脑，服务器也不读取。
          </p>
          <div className="set-actions">
            <button
              type="button"
              className="primary"
              disabled={busy}
              data-cloud="login"
              onClick={() => startLogin(clearLink)}
            >
              {busy ? "正在准备…" : "登录我的 Claude 账号"}
            </button>
          </div>
          {a.login_url && (
            <div className="cs-login" data-cloud="login-url">
              <p className="set-d">
                <button type="button" className="linkish" onClick={() => openLink(a.login_url)}>
                  打开登录页面
                </button>
              </p>
              <p className="set-d" id="cs-code-hint">
                在登录页点「Autoriser」，再点「复制代码」，然后回到这个窗口：授权码会自动填入并提交。
              </p>
              <form
                className="set-actions"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitCode(code);
                }}
              >
                <label className="vh" htmlFor="cs-code">
                  登录页面给的代码
                </label>
                <input
                  id="cs-code"
                  name="code"
                  className="set-input cs-wide"
                  type="text"
                  placeholder="粘贴登录页面给的代码"
                  autoComplete="one-time-code"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-describedby="cs-code-hint"
                  value={code}
                  onChange={(e) => useCloudSet.setState({ code: e.target.value })}
                />
                <button type="submit" className="primary" disabled={busy || !code.trim()}>
                  完成登录
                </button>
              </form>
            </div>
          )}
          <details className="cs-paste" data-cloud="paste-token">
            <summary>已经有登录密钥？粘贴在这里</summary>
            <p className="set-d" id="cs-key-hint">
              在任意电脑上运行 claude setup-token 得到的密钥。它只发送一次，保存在你自己的容器里，之后不会再显示。
            </p>
            <form
              className="set-actions"
              onSubmit={(e) => {
                e.preventDefault();
                const el = keyRef.current;
                if (!el) return;
                const v = el.value;
                el.value = "";
                submitToken(v);
              }}
            >
              <label className="vh" htmlFor="cs-key">
                登录密钥
              </label>
              <input
                id="cs-key"
                name="token"
                ref={keyRef}
                className="set-input cs-wide"
                type="password"
                placeholder="sk-ant-oat01-…"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-describedby="cs-key-hint"
              />
              <button type="submit" className="p-btn" disabled={busy}>
                保存并验证
              </button>
            </form>
          </details>
        </>
      )}
    </section>
  );
}

function OtherAgentsSec() {
  const { state, asking } = useAgents(useShallow((s) => ({ state: s.state, asking: s.asking })));
  useEffect(() => {
    fetchAgents();
  }, []);

  if (!state && asking)
    return (
      <p className="set-d" role="status">
        正在查询…
      </p>
    );
  if (!state || !agentsOn(state)) return null;
  return (
    <section aria-labelledby="other-agents-title">
      <h3 id="other-agents-title">其他助手</h3>
      <p className="set-d">
        用你自己的 ChatGPT 或 Gemini 账号登录后，开新对话时可以在输入框旁的助手按钮里选它。本机和云端都能用。
      </p>
      {state.agents.map((a) => {
        const name = agentName(a.id);
        return (
          <div key={a.id} role="group" aria-label={name}>
            <Row title={name} desc={a.signed_in ? "已登录" : "未登录"}>
              {a.signed_in ? (
                <button
                  type="button"
                  className="p-btn"
                  onClick={async () => {
                    if (
                      await ask({
                        title: `退出 ${name} 登录`,
                        body: `退出你云端容器里的 ${name} 登录？之后要用它得重新登录。`,
                        ok: "退出登录",
                        danger: true,
                      })
                    )
                      signOut(a.id);
                  }}
                >
                  退出登录
                </button>
              ) : (
                <button type="button" className="p-btn" onClick={() => signIn(a.id)}>
                  登录
                </button>
              )}
            </Row>
          </div>
        );
      })}
    </section>
  );
}

// ---- 记忆 ----
function MemItem({ f, busy }: { f: MemFile; busy: string }) {
  const account = useC2((s) => s.prefs.active);
  const draft = useEditDraft(memoryKey(account, f), f.text);
  const text = draft.value ?? f.text;
  return (
    <details className="cs-mem" data-cloud="mem">
      <summary>
        <b>{f.name}</b>{" "}
        <span className="set-d">
          {memProject(f.project)} · {when(f.modified)}
        </span>
      </summary>
      <textarea
        className="set-textarea"
        rows={6}
        value={text}
        aria-label={`记忆 ${f.name}`}
        onChange={(e) => draft.set(e.target.value)}
      />
      <DraftBar draft={draft} />
      <div className="set-actions">
        <button
          type="button"
          className="primary"
          disabled={!!busy || !draft.dirty}
          onClick={() => saveMemory(f, text, account)}
        >
          {busy === f.name ? "保存中…" : "保存"}
        </button>
        <button
          type="button"
          className="p-btn"
          disabled={!!busy}
          onClick={async () => {
            if (
              !(await ask({
                title: `删除记忆“${f.name}”？`,
                body: "Claude 以后就不记得这些了。",
                ok: "删除",
                danger: true,
              }))
            )
              return;
            draft.discard();
            deleteMemory(f);
          }}
        >
          删除
        </button>
      </div>
    </details>
  );
}

function MemorySec() {
  const { memory, busy } = useCloudSet(useShallow((s) => ({ memory: s.memory, busy: s.memBusy })));
  useEffect(() => {
    if (!useCloudSet.getState().memory) getMemory();
  }, []);
  const files = memory?.files || [];
  return (
    <section data-cloud="memory">
      <h3>Claude 的记忆</h3>
      <p className="set-d">
        Claude 在你的云端工作间里自己记下的东西（偏好、项目情况等），以后的对话会用到。可以修改或删除。
      </p>
      {!memory ? (
        <p className="set-d">
          <WaitDots />
        </p>
      ) : !files.length ? (
        <p className="p-empty">Claude 还没有记下任何东西。</p>
      ) : (
        files.map((f) => <MemItem key={f.project + "/" + f.name} f={f} busy={busy} />)
      )}
    </section>
  );
}

// ---- 本机对话 ----
function LocalSec() {
  const { n, size, moveMin } = useC2(
    useShallow((s) => {
      let n = 0,
        size = 0;
      for (const c of s.sessions)
        if (c.local) {
          n++;
          size += c.size || 0;
        }
      return { n, size, moveMin: Number((s.usage as any)?.move_min) || 0 };
    }),
  );
  const [autoMove, setAutoMoveState] = useState(autoMoveOn);
  const [keep, setKeep] = useState(keepRecent);
  const change = async (v: boolean) => {
    if (await setAutoMove(v)) setAutoMoveState(v);
  };
  // 留在云端的个数只有内置核心认（core/auto.ts），官方窗口搬对话时不看它
  const kept = isCoreMode ? `最近 ${keep} 个对话和置顶的` : "置顶的对话";
  return (
    <section data-cloud="local">
      <h3>保存在这台电脑上的对话</h3>
      <p className="set-d">
        完成的对话可以移到这台电脑上保存，这里存好后服务器才删；在里面发消息会自动送回云端，换电脑前先送回云端。
      </p>
      {autoMove !== null && (
        <Row
          title="自动移到这台电脑"
          desc={
            moveMin
              ? `对话闲置 ${moveMin} 分钟后自动移走（时间由管理员设置）。${kept}不会被移走。`
              : "管理员没有开启自动移动；仍可在对话的菜单里手动移走。"
          }
        >
          <Switch
            on={autoMove && moveMin > 0}
            disabled={!moveMin}
            onChange={(v) => void change(v)}
            label="自动移到这台电脑"
          />
        </Row>
      )}
      {isCoreMode && autoMove !== null && (
        <Row
          title="留在云端的对话"
          desc={`最近用过的几个对话一直留在云端，打开就能接着聊。0 到 ${KEEP_MAX}，越多占服务器越多。`}
        >
          <input
            type="number"
            className="set-input core-num"
            aria-label="留在云端的对话"
            min={0}
            max={KEEP_MAX}
            key={keep}
            defaultValue={keep}
            disabled={!moveMin}
            onBlur={(e) => {
              const box = e.currentTarget;
              void setKeepRecent(box.value).then(() => {
                const k = keepRecent();
                box.value = String(k);
                setKeep(k);
              });
            }}
          />
        </Row>
      )}
      <Row title="这台电脑上现有">
        <span className="set-d" data-cloud="local-count">
          {n ? `${n} 个对话，共 ${sz(size)}` : "还没有"}
        </span>
      </Row>
    </section>
  );
}

// ---- 账号数据：导出、导入 ----
function DataSec() {
  const { ex, im } = useBackup();
  const work = useC2((s) => s.prefs.exportWork);
  return (
    <section data-cloud="data">
      <h3>账号数据</h3>
      <Row title="导出我的全部数据" desc="对话、记忆和设置打包存到「下载」，不含 Claude 登录">
        <button type="button" className="p-btn" disabled={ex.state === "busy"} onClick={() => startExport(work)}>
          {ex.state === "busy" ? "正在导出…" : "导出…"}
        </button>
      </Row>
      <div className="cs-data" role="status" data-cloud="export-state">
        {ex.state === "busy" && (
          <span className="set-d">{ex.got ? `已收到 ${sz(ex.got)}` : "服务器正在打包，数据多时要等几分钟…"}</span>
        )}
        {ex.state === "done" && (
          <>
            <span className="set-ok" title={ex.path}>
              已保存到「下载」：{ex.path.split(/[\\/]/).pop()}
            </span>
            <button type="button" className="linkish" onClick={showExport}>
              在文件夹中显示
            </button>
          </>
        )}
      </div>
      {ex.error && (
        <div className="p-err" role="alert" data-cloud="export-error">
          {ex.error}
        </div>
      )}
      <Row title="导出时包含工作文件" desc="带上 ~/c2ly-work 里的文件，超过 1 GB 就不带">
        <Switch
          on={work}
          onChange={(v) => void useC2.getState().setLocalPref("exportWork", v)}
          label="导出时包含工作文件"
        />
      </Row>
      <Row title="导入导出文件" desc="补上这个账号缺的对话、记忆和文件，已有的不覆盖">
        <button
          type="button"
          className="p-btn"
          disabled={im.state === "busy"}
          onClick={async () => {
            const path = await pickImport();
            if (!path) return;
            if (
              await ask({
                title: "导入这个文件？",
                ok: "导入",
                body: `「${path.split(/[\\/]/).pop()}」：缺的对话、记忆和工作文件会补进来，已有的都不改；你自己的全局说明保留。`,
              })
            )
              void startImport(path);
          }}
        >
          {im.state === "busy" ? "正在导入…" : "导入…"}
        </button>
      </Row>
      {im.state === "busy" && (
        <div className="cs-data">
          <progress className="upchip-bar" max={100} value={im.pct} aria-label="导入进度" />
          <span className="set-d">正在上传：{im.pct}%</span>
        </div>
      )}
      {im.state === "done" && (
        <div className="cs-data" role="status" data-cloud="import-done">
          <span className="set-ok">{im.lines.join("\n")}</span>
        </div>
      )}
      {im.error && (
        <div className="p-err" role="alert" data-cloud="import-error">
          {im.error}
        </div>
      )}
    </section>
  );
}

export function CloudTab() {
  const askFirst = useC2((s) => s.prefs.askFirst);
  return (
    <div className="set-pane" data-cloud="settings">
      <SetError />
      <ContainerSec />
      <SignInSec />
      <OtherAgentsSec />
      <h3>权限</h3>
      <Row title="云端对话：改动前先问我" desc="改文件、跑会改东西的命令前先问你，只读的不问。你不回它就一直等">
        <Switch
          on={askFirst}
          onChange={(v) => useC2.getState().setLocalPref("askFirst", v)}
          label="云端对话：改动前先问我"
        />
      </Row>
      <MemorySec />
      <LocalSec />
      {isCoreMode && <BackupSec />}
      <DataSec />
    </div>
  );
}

// ---- 插件 ----
function PlugRow({
  x,
  label,
  primary,
  act,
  disabled,
  desc,
}: {
  x: Plugin;
  label: string;
  primary?: boolean;
  act?: () => void;
  disabled?: boolean;
  desc?: string;
}) {
  return (
    <div className="mcp-card" data-cloud="plugin" data-id={x.id}>
      <div className="mcp-info">
        <b>
          {x.name} {x.version && <span className="set-d">v{x.version}</span>}
        </b>
        {desc && <span className="set-d">{desc}</span>}
      </div>
      <button type="button" className={primary ? "primary" : "p-btn"} disabled={disabled} onClick={act}>
        {label}
      </button>
    </div>
  );
}

export function PluginsTab() {
  const { plugins, busy, q, error } = useCloudSet(
    useShallow((s) => ({ plugins: s.plugins, busy: s.plugBusy, q: s.plugQ, error: s.error })),
  );
  // 每次打开问一次；回答是出错（服务器没开云端对话）就显示在上面，不自动重问
  useEffect(() => {
    const s = useCloudSet.getState();
    if (!s.plugins && s.plugBusy !== "list") getPlugins();
  }, []);
  const working = (id: string, idle: string) => (busy === id ? "处理中…" : idle);

  return (
    <div className="set-pane" data-cloud="plugins">
      <SetError />
      <p className="set-d">
        从 Claude Code 官方插件目录装到你的云端工作间，云端和本机对话都能用，下一个对话生效；插件自带的工具在 C2
        服务器上运行，每次调用先问你。
      </p>
      {!plugins ? (
        !error && (
          <p className="set-d">
            <WaitDots />
          </p>
        )
      ) : (
        <>
          {plugins.notice && (
            <div className="set-ok" role="status" data-cloud="plug-notice">
              {plugins.notice}
            </div>
          )}
          <h3>已安装</h3>
          {!plugins.installed.length ? (
            <p className="p-empty">还没有安装插件。</p>
          ) : (
            <div className="mcp-list">
              {plugins.installed.map((x) => (
                <PlugRow
                  key={x.id}
                  x={x}
                  desc={x.official ? "" : "不是从官方目录安装的"}
                  label={working(x.id, "移除")}
                  act={x.official ? () => changePlugin("plugin_remove", x.id) : undefined}
                  disabled={!x.official || !!busy}
                />
              ))}
            </div>
          )}
          {(() => {
            const rec = (plugins.recommended || []).filter((x) => !x.installed);
            return rec.length ? (
              <>
                <h3>推荐</h3>
                <p className="set-d">大多数人用得上的官方插件，点一下就装好。</p>
                <div className="mcp-list">
                  {rec.map((x) => (
                    <PlugRow
                      key={x.id}
                      x={x}
                      desc={x.description}
                      primary
                      label={working(x.id, "安装")}
                      act={() => changePlugin("plugin_install", x.id)}
                      disabled={!!busy}
                    />
                  ))}
                </div>
              </>
            ) : null;
          })()}
          <h3>官方目录</h3>
          <search>
            <form
              className="set-actions"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy) getPlugins(q.trim());
              }}
            >
              <label className="vh" htmlFor="cs-plug-q">
                搜索插件
              </label>
              <input
                id="cs-plug-q"
                name="q"
                type="search"
                className="set-input cs-wide"
                placeholder={`搜索 ${plugins.total || 0} 个插件…`}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={q}
                onChange={(e) => useCloudSet.setState({ plugQ: e.target.value })}
              />
              <button type="submit" className="p-btn" disabled={!!busy}>
                {busy === "list" ? "搜索中…" : "搜索"}
              </button>
            </form>
          </search>
          {!plugins.found.length ? (
            <p className="p-empty">没有找到匹配的插件。</p>
          ) : (
            <div className="mcp-list">
              {plugins.found.map((x) => (
                <PlugRow
                  key={x.id}
                  x={x}
                  desc={x.description}
                  primary={!x.installed}
                  label={x.installed ? "已安装" : working(x.id, "安装")}
                  act={x.installed ? undefined : () => changePlugin("plugin_install", x.id)}
                  disabled={x.installed || !!busy}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
