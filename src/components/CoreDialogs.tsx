// 内置核心的几个对话框：隐私条款、激活码、手机扫码、新登录码。由 core/conn.ts 的状态决定开哪个，同时只有一个。
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { agreePrivacy, closeKey, submitKey, useConn, type KeyForm } from "../core/conn";
import { PRIVACY } from "../core/privacy-text";
import { useC2 } from "../store";

/** onClose 不给就是必须选一个按钮 */
function Modal({
  title,
  onClose,
  wide,
  children,
}: {
  title: string;
  onClose?: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    d.querySelector<HTMLElement>("[data-first]")?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={"dlg core-dlg" + (wide ? " wide" : "")}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose?.();
      }}
      // 在 keydown 里就认领 Esc：下层的设置页、项目页看到 defaultPrevented 就不跟着关（它们先 preventDefault 的话 cancel 也不会来）
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing || e.keyCode === 229) return; // 输入法组字时的 Esc 只取消组字
        e.preventDefault();
        onClose?.();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && (e.nativeEvent as PointerEvent).detail) {
          const r = e.currentTarget.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose?.();
        }
      }}
    >
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>
  );
}

function Privacy() {
  const [err, setErr] = useState("");
  return (
    <Modal title={PRIVACY.title} wide>
      <div className="dlg-body core-terms" tabIndex={0} role="region" aria-label="条款全文">
        <p>{PRIVACY.lead}</p>
        {PRIVACY.sections.map(([h, t]) => (
          <section key={h}>
            <h3>{h}</h3>
            <p>{t}</p>
          </section>
        ))}
      </div>
      {err && (
        <div className="p-err" role="alert">
          {err}
        </div>
      )}
      <div className="dlg-actions">
        <button type="button" className="ghost" onClick={() => void invoke("quit_app")}>
          不同意并退出
        </button>
        <button
          type="button"
          className="primary"
          data-first
          onClick={() => agreePrivacy().catch((e) => setErr(`没有存下来：${e?.message || e}`))}
        >
          我已阅读并同意
        </button>
      </div>
    </Modal>
  );
}

function KeyDialog({ form }: { form: KeyForm }) {
  const [code, setCode] = useState(form.code),
    [name, setName] = useState("");
  const [bad, setBad] = useState<ReturnType<typeof submitKey>>(null);
  const id = useId(),
    codeRef = useRef<HTMLInputElement>(null),
    nameRef = useRef<HTMLInputElement>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = submitKey(form.kind, code, name);
    setBad(r);
    if (r) (r.field === "code" ? codeRef : nameRef).current?.focus();
  };
  return (
    <Modal title={form.kind === "add" ? "添加账号" : "输入激活码"} onClose={closeKey}>
      <form className="core-form" onSubmit={submit} noValidate>
        {form.why && (
          <div className="p-err" role="alert">
            {form.why}
          </div>
        )}
        <div className="core-field">
          <label htmlFor={id + "c"}>激活码或加入码</label>
          <input
            ref={codeRef}
            id={id + "c"}
            data-first
            className="dlg-input"
            value={code}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={bad?.field === "code" || undefined}
            aria-describedby={id + "ch"}
            onChange={(e) => {
              setCode(e.target.value);
              if (bad?.field === "code") setBad(null);
            }}
          />
          <small
            id={id + "ch"}
            className={bad?.field === "code" ? "core-bad" : "set-d"}
            role={bad?.field === "code" ? "alert" : undefined}
          >
            {bad?.field === "code"
              ? bad.text
              : "管理员发来或邮件里的那一串，整段粘贴进来。它不会存在电脑上；重装或在别的电脑上登录时还要用它，请自己留一份。"}
          </small>
        </div>
        <div className="core-field">
          <label htmlFor={id + "n"}>你的名字</label>
          <input
            ref={nameRef}
            id={id + "n"}
            className="dlg-input"
            value={name}
            maxLength={40}
            autoComplete="name"
            aria-invalid={bad?.field === "name" || undefined}
            aria-describedby={id + "nh"}
            onChange={(e) => {
              setName(e.target.value);
              if (bad?.field === "name") setBad(null);
            }}
          />
          <small
            id={id + "nh"}
            className={bad?.field === "name" ? "core-bad" : "set-d"}
            role={bad?.field === "name" ? "alert" : undefined}
          >
            {bad?.field === "name" ? bad.text : "用 16 位激活码时要填，别的可以空着。"}
          </small>
        </div>
        <div className="dlg-actions">
          <button type="button" className="ghost" onClick={closeKey}>
            以后再说
          </button>
          <button type="submit" className="primary">
            {form.kind === "add" ? "添加并连接" : "激活并连接"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Phone({ svg, url, until }: { svg: string; url: string; until: string }) {
  const close = () => useConn.setState({ phone: null });
  const [copied, setCopied] = useState("");
  return (
    <Modal title="用手机扫码" onClose={close}>
      <img
        className="core-qr"
        alt="绑定手机用的二维码"
        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(/xmlns=/.test(svg) ? svg : svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"'))}`}
      />
      <p className="dlg-body">
        用手机相机扫这个二维码，打开后点「绑定」，用面容或指纹确认。{until && `${until} 前有效，`}
        只能绑定一台手机。以后在手机上打开同一个网址，用面容或指纹就能登录。活还是在这台电脑上干，电脑要开着 Urd。
      </p>
      <p className="vh" role="status">
        {copied}
      </p>
      <div className="dlg-actions">
        <button
          type="button"
          className="ghost"
          onClick={() =>
            navigator.clipboard.writeText(url).then(
              () => setCopied("已复制"),
              () => setCopied("没复制成"),
            )
          }
        >
          {copied || "复制链接"}
        </button>
        <button type="button" className="primary" data-first onClick={close}>
          完成
        </button>
      </div>
    </Modal>
  );
}

function LoginCode({ code }: { code: string }) {
  const close = () => useConn.setState({ loginCode: null });
  const [copied, setCopied] = useState("");
  return (
    <Modal title="新的登录码" onClose={close}>
      <p className="core-code mono">{code}</p>
      <p className="dlg-body">记下来。重装之后或在另一台电脑上，在「添加账号」或第一次连接时填它。旧码已经不能用了。</p>
      <p className="vh" role="status">
        {copied}
      </p>
      <div className="dlg-actions">
        <button
          type="button"
          className="ghost"
          onClick={() =>
            navigator.clipboard.writeText(code).then(
              () => setCopied("已复制"),
              () => setCopied("没复制成"),
            )
          }
        >
          {copied || "复制"}
        </button>
        <button type="button" className="primary" data-first onClick={close}>
          完成
        </button>
      </div>
    </Modal>
  );
}

export function CoreDialogs() {
  const { privacy, key, phone, loginCode, openConn } = useConn();
  useEffect(() => {
    if (!openConn) return;
    useConn.setState({ openConn: false });
    useC2.getState().openSettings("account");
  }, [openConn]);
  if (privacy) return <Privacy />;
  if (key) return <KeyDialog key={key.kind + key.why} form={key} />;
  if (phone) return <Phone {...phone} />;
  if (loginCode) return <LoginCode code={loginCode} />;
  return null;
}
