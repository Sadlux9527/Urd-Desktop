// 右侧面板「终端」标签：一个项目文件夹可以开多个终端，标签条在上面。实现见 ../terminal.ts。
import { useEffect, useRef } from "react";
import {
  closeTerminal,
  initTerminals,
  isLive,
  mountTerminal,
  newTerminal,
  reopenTerminal,
  selectTerminal,
  terminalSnapshot,
  useTerminals,
  type TermView,
} from "../terminal";
import { CloseIcon, PlusIcon } from "./icons";
import { ask } from "./ui";

const autoOpened = new Set<string>();

function TermScreen({ view }: { view: TermView }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    return mountTerminal(view.key, box.current);
  }, [view.key]);

  const ended = view.status === "exited" || view.status === "lost" || view.status === "failed";
  const why =
    view.status === "lost"
      ? "C2 重启过，这个终端已经结束"
      : view.status === "failed"
        ? `没有打开：${view.error}`
        : `进程已结束${view.code != null ? `，退出码 ${view.code}` : ""}`;

  return (
    <div className="term-wrap">
      <div className="term-screen" ref={box} />
      {ended && (
        <div className="term-ended" role="status">
          <span className="p-muted">{why}</span>
          <button type="button" className="p-btn" onClick={() => void reopenTerminal(view.key)}>
            重新打开
          </button>
        </div>
      )}
    </div>
  );
}

export function TerminalTab({ root }: { root: string }) {
  const s = useTerminals();
  const folder = root || "";
  const list = s.list.filter((t) => t.folder === folder);
  const cur = list.find((t) => t.key === s.active[folder]) || list[list.length - 1];
  const others = s.list.filter((t) => t.folder !== folder && t.status === "live").length;

  useEffect(() => {
    let gone = false;
    void initTerminals().then(() => {
      if (gone || autoOpened.has(folder)) return;
      autoOpened.add(folder);
      // 第一次切到这个项目的终端标签、又一个都没有时，直接开一个
      const st = terminalSnapshot();
      if (st.support === "yes" && !st.list.some((t) => t.folder === folder)) void newTerminal(folder).catch(() => {});
    });
    return () => {
      gone = true;
    };
  }, [folder]);

  const add = () => {
    void newTerminal(folder).catch(() => {});
  };
  const close = async (t: TermView) => {
    if (
      isLive(t.key) &&
      !(await ask({ title: `关闭「${t.label}」？`, body: "终端里正在运行的程序会被结束。", ok: "关闭", danger: true }))
    )
      return;
    closeTerminal(t.key);
  };

  if (s.support === "no") {
    return <div className="p-empty">这个窗口连不上本机，开不了终端。</div>;
  }

  return (
    <div className="term-tab">
      <div className="term-bar">
        <div className="term-tabs" role="tablist" aria-label="终端">
          {list.map((t) => (
            <div key={t.key} className="term-chip" data-on={t.key === cur?.key || undefined} data-status={t.status}>
              <button
                type="button"
                role="tab"
                aria-selected={t.key === cur?.key}
                className="term-chip-main"
                title={t.label}
                onClick={() => selectTerminal(folder, t.key)}
                onAuxClick={(e) => {
                  if (e.button === 1) void close(t);
                }}
              >
                <i className="term-dot" aria-hidden="true" />
                <span className="term-chip-label">{t.label}</span>
              </button>
              <button
                type="button"
                className="term-chip-x"
                aria-label={`关闭 ${t.label}`}
                title="关闭"
                onClick={() => void close(t)}
              >
                <CloseIcon size={12} />
              </button>
            </div>
          ))}
        </div>
        <button type="button" className="ghost icon term-add" title="新终端" aria-label="新终端" onClick={add}>
          <PlusIcon size={14} />
        </button>
      </div>
      {cur ? (
        <TermScreen key={cur.key} view={cur} />
      ) : (
        <div className="p-empty">
          {s.support === "unknown" ? (
            "正在准备终端…"
          ) : (
            <>
              这个项目还没有终端。
              <br />
              <button type="button" className="p-btn primary term-empty-btn" onClick={add}>
                新终端
              </button>
            </>
          )}
          {others > 0 && <div className="p-muted term-others">其他项目还有 {others} 个终端在运行</div>}
        </div>
      )}
    </div>
  );
}
