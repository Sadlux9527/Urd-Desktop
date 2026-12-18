// 顶部的 C2 状态横条：没连上、窗口被关、正在重启、版本没核对过，各给一句话和能点的按钮。
import { useEffect, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode, isFrame } from "../bridge";
import { useC2 } from "../store";
import { CoreBar } from "./CoreConn";
import { ask } from "./ui";

export function ConnBar() {
  return isFrame ? null : isCoreMode ? <CoreBar /> : <OfficialBar />;
}

function OfficialBar() {
  const s = useC2(
    useShallow((s) => ({
      conn: s.conn,
      detail: s.connDetail,
      c2: s.c2,
      job: s.ctlJob,
      running: s.sessions.filter((c) => c.running).length,
    })),
  );
  const st = useC2.getState();
  const busy = !!s.job && s.job.ok === undefined;
  // 断开超过 8 秒还没重连上，才给"重启 C2"，免得 C2 正常重启时也冒出来
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    setStuck(false);
    if (s.conn !== "disconnected") return;
    const t = setTimeout(() => setStuck(true), 8000);
    return () => clearTimeout(t);
  }, [s.conn]);

  const restart = async () => {
    const warn = s.running ? `有 ${s.running} 个对话还在运行，重启会把它们打断。\n` : "";
    if (
      await ask({
        title: "现在重启 C2？",
        body: `${warn}C2 会退出再重新打开，新界面断开几秒后自动连上。`,
        ok: "重启",
        danger: !!s.running,
      })
    )
      st.c2Action("restart");
  };
  const btn = (label: string, onClick: () => void, title?: string, primary = false) => (
    <button className={primary ? "primary" : "ghost"} disabled={busy} onClick={onClick} title={title}>
      {label}
    </button>
  );

  let text = "";
  let actions: ReactNode = null;
  switch (s.conn) {
    case "ready":
      break;
    case "connecting":
      text = "正在连接 C2…";
      break;
    case "c2_not_running":
      text = "C2 没有在运行。";
      if (s.detail) text += ` ${s.detail}`;
      actions = btn("打开 C2", () => st.c2Action("open"), "在后台打开 C2，打开后这里会自动连上", true);
      break;
    case "window_closed":
      text = "C2 的窗口被关掉了，新界面发不了消息（正在运行的对话还会继续显示）。";
      actions = (
        <>
          {btn("重新打开 C2 窗口", () => st.c2Action("window"), "不重启，只让 C2 重新开窗口；按设置会再藏起来", true)}
          {btn("重启 C2", restart, "退出再打开 C2，会打断正在运行的对话")}
        </>
      );
      break;
    case "pairing":
      text =
        "请在 C2 Cloud 的窗口里点「允许」，让 Urd 连接（2 分钟内）。它会提示「完全控制」：Urd 要运行命令、读写项目文件。";
      actions = btn("重新请求", () => st.c2Action("pair"), "没看到弹窗时点这里，会叫出 C2 Cloud 窗口再问一次");
      break;
    case "denied":
      text = s.detail || "C2 Cloud 没有允许 Urd 连接。";
      actions = btn("重新请求", () => st.c2Action("pair"), "叫出 C2 Cloud 窗口，再问一次", true);
      break;
    case "switching":
      text = s.detail || "正在切换账号…";
      break;
    case "restarting":
      text = s.detail || "正在重启 C2…";
      break;
    default:
      text = "和 C2 的连接断开了，正在重连…";
      if (stuck) actions = btn("重启 C2", restart, "退出再打开 C2，会打断正在运行的对话");
  }
  const untested = s.conn === "ready" && s.c2 && !s.c2.tested;
  const jobLine = s.job?.detail || ""; // 成功的结果 5 秒后由 store 清掉
  if (!text && !untested && !jobLine) return null;

  return (
    <section className="updbar connstate" aria-label="C2 连接状态">
      {text && (
        <div className="updrow">
          <span className="updtitle">{text}</span>
          {actions}
        </div>
      )}
      {untested && (
        <div className="updrow">
          <span className="updtitle">
            C2 现在是 {s.c2!.version || "未知版本"}，新界面还没在这个版本上核对过。切换账号会改 C2
            的存储，核对前先停用。 核对方法见 <code>docs/Bridge协议.md</code>「C2 升级以后」。
          </span>
          <button
            className="ghost"
            onClick={async () => {
              if (
                await ask({
                  title: `确认已经核对过 C2 ${s.c2!.version}？`,
                  body: "之后切换账号会照常改它的存储。",
                  ok: "已核对",
                })
              )
                st.trustVersion();
            }}
          >
            已核对
          </button>
        </div>
      )}
      <p role="status" className={`updstatus${s.job?.ok === false ? " bad" : ""}`}>
        {jobLine}
      </p>
    </section>
  );
}
