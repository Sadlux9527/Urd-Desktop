import { useLayoutEffect, useRef, useState } from "react";
import { openLink } from "../bridge";
import { agentName, closeAgentDialog, submitAgentCode, useAgents } from "../cloud/agents";

export function AgentLoginDialog() {
  const dialog = useAgents((s) => s.dialog);
  return dialog && <AgentLoginPanel key={dialog.id} dialog={dialog} />;
}

function AgentLoginPanel({
  dialog: { id, login, sent },
}: {
  dialog: NonNullable<ReturnType<typeof useAgents.getState>["dialog"]>;
}) {
  const panel = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const name = agentName(id);
  const title = `登录 ${name}`;
  const details = sent ? null : login;
  const paste = !!details?.paste;
  const left =
    details?.expires_at == null ? null : Math.max(0, Math.floor((details.expires_at - Date.now() / 1000) / 60));

  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const form = panel.current;
    return () => {
      if (form?.contains(document.activeElement)) previous?.focus();
    };
  }, []);
  useLayoutEffect(() => {
    (input.current ?? close.current)?.focus();
  }, [paste, sent]);

  return (
    <div className="dlg-host">
      <div className="dlg-scrim" onPointerDown={closeAgentDialog} />
      <form
        ref={panel}
        tabIndex={-1}
        className="dlg agent-login"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-owns-escape
        onSubmit={(e) => {
          e.preventDefault();
          const el = input.current;
          if (!el) return;
          submitAgentCode(id, el.value);
          el.value = "";
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            closeAgentDialog();
          }
          if (e.key === "Tab") {
            const controls = [...e.currentTarget.querySelectorAll<HTMLElement>("a[href], input, button")];
            const i = controls.indexOf(document.activeElement as HTMLElement);
            if (e.shiftKey ? i <= 0 : i === controls.length - 1) {
              e.preventDefault();
              controls[e.shiftKey ? controls.length - 1 : 0]?.focus();
            }
          }
        }}
      >
        <h2>{title}</h2>
        <div className="dlg-body agent-login-body">
          {!details ? (
            <p className="set-d" role="status">
              {sent ? "正在完成登录…" : "正在准备登录…"}
            </p>
          ) : (
            <>
              <p>
                {paste
                  ? `在浏览器里打开下面的链接，登录你自己的 ${name} 账号。登录后页面会显示一个授权码，把它粘贴到下面。`
                  : `在浏览器里打开下面的链接，登录你自己的 ${name} 账号，然后输入这个一次性码：`}
              </p>
              {!paste && details.code && <DeviceCode key={details.code} code={details.code} />}
              <a
                href={details.url}
                className="agent-login-link"
                onClick={(e) => {
                  e.preventDefault();
                  openLink(details.url);
                }}
              >
                {details.url}
              </a>
              {paste && (
                <input
                  ref={input}
                  type="text"
                  className="dlg-input"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="粘贴授权码"
                  aria-label="粘贴授权码"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
                  }}
                />
              )}
              {left !== null && <p className="set-d">这个码大约 {left} 分钟内有效。登录完成后这里会自动提示。</p>}
              <p className="set-d">
                {paste
                  ? "这个码只用来完成你自己发起的这次登录，不要发给任何人。"
                  : "只在你自己发起登录时输入这个码。别人发给你的码不要输入。"}
              </p>
            </>
          )}
        </div>
        <div className="dlg-actions">
          <button ref={close} type="button" className="ghost" onClick={closeAgentDialog}>
            关闭
          </button>
          {details && (
            <button type="button" className={paste ? "ghost" : "primary"} onClick={() => openLink(details.url)}>
              打开登录页
            </button>
          )}
          {paste && (
            <button type="submit" className="primary">
              完成登录
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function DeviceCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="agent-login-row">
      <code>{code}</code>
      <button
        type="button"
        className="ghost"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
          } catch {
            /* 剪贴板不可用时仍可手动复制 */
          }
        }}
      >
        {copied ? "已复制" : "复制"}
      </button>
    </div>
  );
}
