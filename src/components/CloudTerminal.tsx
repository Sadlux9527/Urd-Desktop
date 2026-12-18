// 云端对话的「终端」标签：原版 Claude Code 跑在云端容器里。实现见 ../cloud/term.ts。
// 只在 C2 Cloud 的云端对话里出现；本机对话走 Terminal.tsx 的本机终端。
import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useC2 } from "../store";
import {
  askList,
  cloudTermLive,
  endCloudTerm,
  mountCloudTerm,
  openCloudTerm,
  reopenCloudTerm,
  select,
  useCloudTerms,
  type CloudTermView,
} from "../cloud/term";
import { CloseIcon, PlusIcon } from "./icons";
import { ask } from "./ui";
import { listTitle } from "../title";
import { isOtherAgent } from "../cloud/agents";

function Screen({ view }: { view: CloudTermView }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => (box.current ? mountCloudTerm(view.key, box.current) : undefined), [view.key]);
  const ended = view.status === "exited" || view.status === "moved" || view.status === "failed";
  return (
    <div className="term-wrap">
      <div className="term-screen" ref={box} />
      {(view.note || ended) && (
        <div
          className={"term-ended" + (view.status === "failed" ? " is-err" : "")}
          role="status"
          data-cterm={view.status}
        >
          <span className="p-muted">{view.note}</span>
          {ended && (
            <button type="button" className="p-btn" onClick={() => void reopenCloudTerm(view.key)}>
              {view.status === "moved" ? "接回来" : "重新打开"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function CloudTerminalTab() {
  const s = useCloudTerms();
  const { conv, running, titles } = useC2(
    useShallow((st) => {
      const c = st.sessions.find((x) => x.id === st.current);
      return {
        // 其他助手的对话没法在终端里接着（终端跑的是 Claude Code），当没开对话处理：只开新的
        conv: st.current && !isOtherAgent(c) ? st.current : "",
        running: !!c?.running,
        titles: st.sessions.map((x) => `${x.id}\u0001${listTitle(x.title, "")}`).join("\u0002"),
      };
    }),
  );
  const titleOf = (session: string) => {
    if (!session) return "新的终端";
    const hit = titles.split("\u0002").find((x) => x.startsWith(session + "\u0001"));
    return (hit ? hit.slice(session.length + 1) : "") || "对话";
  };
  // 打开标签时问一次服务器还有哪些终端在跑；这个对话已经有终端就选中它
  useEffect(() => {
    askList();
  }, []);
  const mine = s.list.find((t) => conv && t.session === conv && t.status !== "exited");
  useEffect(() => {
    if (mine && s.active !== mine.key) select(mine.key);
  }, [mine?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const cur = s.list.find((t) => t.key === s.active) || s.list[s.list.length - 1];
  const start = () => {
    openCloudTerm(conv, running);
  };
  const end = async (t: CloudTermView) => {
    if (
      cloudTermLive(t.key) &&
      !(await ask({
        title: "结束这个终端？",
        body: "结束终端里的 Claude Code，正在做的事会中断。",
        ok: "结束",
        danger: true,
      }))
    )
      return;
    endCloudTerm(t.key);
  };

  return (
    <div className="term-tab" data-cloud="terminal">
      <div className="term-bar">
        <div className="term-tabs" role="tablist" aria-label="云端终端">
          {s.list.map((t) => (
            <div
              key={t.key}
              className="term-chip"
              data-on={t.key === cur?.key || undefined}
              data-status={t.status === "opening" ? "starting" : t.status === "live" ? "live" : "exited"}
            >
              <button
                type="button"
                role="tab"
                aria-selected={t.key === cur?.key}
                className="term-chip-main"
                title={titleOf(t.session)}
                onClick={() => select(t.key)}
              >
                <i className="term-dot" aria-hidden="true" />
                <span className="term-chip-label">{titleOf(t.session)}</span>
              </button>
              <button
                type="button"
                className="term-chip-x"
                aria-label={`结束 ${titleOf(t.session)}`}
                title="结束"
                onClick={() => void end(t)}
              >
                <CloseIcon size={12} />
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="ghost icon term-add"
          title={mine || !conv ? "新的 Claude Code" : "在终端里接着这个对话"}
          aria-label="打开终端"
          onClick={() => (mine ? openCloudTerm("", false) : start())}
        >
          <PlusIcon size={14} />
        </button>
      </div>
      {cur ? (
        <Screen key={cur.key} view={cur} />
      ) : (
        <div className="p-empty">
          原版 Claude Code，在你的云端容器里运行；关掉窗口也不停。
          <br />
          <button type="button" className="p-btn primary term-empty-btn" onClick={start}>
            {conv ? "在终端里接着这个对话" : "打开终端"}
          </button>
        </div>
      )}
    </div>
  );
}
