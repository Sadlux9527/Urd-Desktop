// C2 有新版本时的横条：不自动安装。可以先下载新版拆出前端，对比它和现在这版对新界面有没有影响，再决定装不装。
import { useShallow } from "zustand/react/shallow";
import { isEmbedded } from "../bridge";
import { useC2, type Delta, type UpdateSummary } from "../store";
import { ask } from "./ui";

const mb = (n = 0) => (n / 1048576).toFixed(1);
const list = (xs: string[]) => xs.map((x) => <code key={x}>{x}</code>);

function DeltaRow({ name, d }: { name: string; d: Delta }) {
  if (!d.added.length && !d.removed.length) return null;
  return (
    <li>
      {name}
      {d.added.length > 0 && <> 新增 {list(d.added)}</>}
      {d.removed.length > 0 && <> 去掉 {list(d.removed)}</>}
    </li>
  );
}

function Result({ s }: { s: UpdateSummary }) {
  const f = s.files;
  const same = !f.added.length && !f.removed.length && !f.changed.length;
  const api = [s.invoke, s.listen, s.msgs].some((d) => d.added.length || d.removed.length);
  const risky = s.bridgeChanged || s.missing.length > 0 || [s.invoke, s.listen, s.msgs].some((d) => d.removed.length);
  return (
    <div className={`updresult${risky ? " bad" : ""}`}>
      <p>
        {same
          ? "内嵌前端和现在这版完全一样，新界面应该不受影响。"
          : risky
            ? "新版改了新界面依赖的接口，装之前先看下面几项，新界面可能要跟着改。"
            : `内嵌前端有改动，没碰到新界面依赖的接口。`}
      </p>
      {!same && (
        <ul>
          {s.bridgeChanged && (
            <li>
              <code>bridge.js</code> 改了（Bridge 的转发逻辑）
            </li>
          )}
          {s.missing.length > 0 && <li>新版里找不到 {list(s.missing)}</li>}
          <DeltaRow name="命令" d={s.invoke} />
          <DeltaRow name="事件" d={s.listen} />
          <DeltaRow name="消息类型" d={s.msgs} />
          {!api && <li>命令、事件、消息类型都没变</li>}
          <li>
            文件：改动 {f.changed.length}，新增 {f.added.length}，删除 {f.removed.length}
            {f.changed.length > 0 && (
              <>
                （
                {f.changed.map((c) => (
                  <code key={c.file}>
                    {c.file} +{c.plus ?? 0} −{c.minus ?? 0}
                  </code>
                ))}
                ）
              </>
            )}
          </li>
        </ul>
      )}
      <button className="ghost" onClick={() => useC2.getState().revealUpdate()}>
        在访达里显示完整差异
      </button>
    </div>
  );
}

export function UpdateBar() {
  const s = useC2(
    useShallow((s) => ({
      update: s.update,
      applying: s.applying,
      running: s.sessions.filter((c) => c.running).length,
    })),
  );
  const n = s.update?.notice;
  if (!n || s.update!.dismissed) return null;
  const job = s.update!.job;
  const busy = !!job && job.ok === undefined;
  const st = useC2.getState();

  const apply = async () => {
    const warn = s.running ? `有 ${s.running} 个对话还在运行，更新时会被打断。\n` : "";
    if (
      !(await ask({
        title: `现在更新到 C2 ${n.version}？`,
        body: `${warn}C2 会下载新版，验证签名后替换自己并重启。新界面会断开几秒再连上。`,
        ok: "更新",
      }))
    )
      return;
    st.applyUpdate();
  };

  let status = "";
  if (s.applying === "working") status = "C2 正在下载并安装，装好会自己重启…";
  else if (s.applying) status = `更新没成功：${s.applying}`;
  else if (busy)
    status =
      job!.phase === "download" && job!.total
        ? `${job!.detail} ${mb(job!.got)} / ${mb(job!.total)} MB`
        : `${job!.detail}…`;
  else if (job?.ok === false) status = `对比没做成：${job.error}`;

  return (
    <section className="updbar" aria-label="C2 更新">
      <div className="updrow">
        <span className="updtitle">
          C2 有新版本 <b>{n.version}</b>
          <span className="muted">（现在是 {s.update!.current || n.current}）</span>
        </span>
        {n.artifact ? (
          <>
            {!isEmbedded && (
              <button
                className="ghost"
                disabled={busy || s.applying === "working"}
                onClick={() => st.inspectUpdate()}
                title="下载新版，拆出它的前端和现在这版比较，不安装"
              >
                {job?.ok ? "重新对比" : "下载并对比"}
              </button>
            )}
            <button className="primary" disabled={busy || s.applying === "working"} onClick={apply}>
              更新并重启
            </button>
          </>
        ) : (
          <span className="muted">这个版本没有 {n.platform || "本机"} 的安装包</span>
        )}
        <button className="ghost" onClick={() => st.dismissUpdate()} title="这个版本不再提示；有更新的版本时还会出现">
          这版先不装
        </button>
      </div>
      {n.notes && (
        <details>
          <summary>更新说明</summary>
          <p className="updnotes">{n.notes}</p>
        </details>
      )}
      {busy && job!.phase === "download" && (
        <progress aria-label="下载进度" max={job!.total || undefined} value={job!.total ? job!.got : undefined} />
      )}
      <p
        role="status"
        className={`updstatus${(s.applying && s.applying !== "working") || job?.ok === false ? " bad" : ""}`}
      >
        {status}
      </p>
      {job?.ok && job.summary && <Result s={job.summary} />}
    </section>
  );
}
