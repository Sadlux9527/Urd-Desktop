// 回答末尾的交付卡。文件和自检属于这一轮，预览和 PR 是项目的当前状态。
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { ActivityRecord } from "../activity";
import { splitMessage } from "../attach/format";
import { agentName, agentsOn, canPick, pickReply, signIn, useAgents } from "../cloud/agents";
import { usePrInfo } from "../devflow";
import { useDevServers } from "../devserver";
import { draftBucketOf, useDrafts } from "../drafts";
import { openPreview } from "../preview";
import { buildReviewDraft, reviewDiffs } from "../review-draft";
import {
  formatFailurePrompt,
  formatReportForChat,
  isSelfCheckEnabled,
  reportForTurn,
  selfCheckSnapshot,
  subscribeSelfCheck,
  type SelfCheckReport,
} from "../selfcheck";
import { convCloud, folderOf, useC2 } from "../store";
import type { C2State } from "../store/types";
import {
  KIND,
  editsIn,
  filesFromEdits,
  latestTurnOf,
  markDoubt,
  ranOthers,
  type ShownFile,
  type TurnFound,
  type TurnSpan,
} from "../turn-files";
import { DOUBT, Delta } from "./Delta";
import { RunCheck } from "./RunCheck";
import { Caret } from "./icons";
import { ask, menuKeys, PopItem, Popover } from "./ui";

/** 一次最多列这么多，剩下的去改动页看 */
const LIST_MAX = 100;
const NONE: ActivityRecord[] = [];

// 滚到看得见才去比快照：长对话里有几百轮
const waiting = new WeakMap<Element, () => void>();
let io: IntersectionObserver | undefined;
function whenSeen(el: Element, fn: () => void) {
  io ??= new IntersectionObserver((list) => {
    for (const e of list)
      if (e.isIntersecting) {
        io!.unobserve(e.target);
        waiting.get(e.target)?.();
        waiting.delete(e.target);
      }
  });
  waiting.set(el, fn);
  io.observe(el);
  return () => {
    io!.unobserve(el);
    waiting.delete(el);
  };
}

function useTurn(
  session: string,
  { user, prevAt, nextAt }: TurnSpan,
  seen: boolean,
): (TurnFound & { folder: string }) | null {
  const folder = useC2(folderOf),
    cloud = useC2(convCloud),
    rev = useC2((s) => s.turnRev);
  const saving = useC2((s) => nextAt === undefined && !!s.turnSaving[session]);
  /** undefined 还不知道；null 没有快照，从编辑记录凑 */
  const [snap, setSnap] = useState<TurnFound | null>();
  const go = seen && !!folder && !cloud && !saving;
  useEffect(() => {
    if (!go) return;
    let on = true;
    void import("../rewind")
      .then((rw) =>
        rw.turnChanges({
          folder,
          session,
          atMs: user.at * 1000,
          mark: user.mark,
          near: [prevAt, nextAt].filter((x) => x !== undefined).map((x) => x * 1000),
          rev,
        }),
      )
      .catch(() => null)
      .then((r) => {
        if (!on) return;
        if (!r) {
          setSnap(null);
          return;
        }
        const { files, startMs, endMs, from, to } = r,
          st = useC2.getState();
        setSnap({
          files: markDoubt(files, st.activities, { folder, session, startMs, endMs }, ranOthers(st.items, user)),
          range: { from, to },
          startMs,
          endMs,
        });
      });
    return () => {
      on = false;
    };
  }, [go, folder, session, user, prevAt, nextAt, rev]);
  // 没有快照的才跟着编辑记录变
  const acts = useC2((s) => (go && snap === null ? s.activities : NONE));
  if (!go || snap === undefined) return null;
  if (snap) return { ...snap, folder };
  const span = {
    folder,
    session,
    startMs: user.at * 1000 - 1000,
    endMs: nextAt ? nextAt * 1000 - 1000 : Number.MAX_SAFE_INTEGER,
  };
  return { files: filesFromEdits(editsIn(acts, span), folder), ...span };
}

type Props = { session: string; span: TurnSpan };
type Found = TurnFound & { folder: string };

export function TurnDeliveryCard({ session, span }: Props) {
  const box = useRef<HTMLDivElement>(null); // 自己没有框（display: contents），看上一层
  const [seen, setSeen] = useState(false);
  useEffect(() => whenSeen(box.current!.parentElement!, () => setSeen(true)), []);
  const found = useTurn(session, span, seen);
  return (
    <div className="turn-files" ref={box}>
      {found && <Delivery session={session} span={span} found={found} />}
    </div>
  );
}

function Delivery({ session, span, found }: Props & { found: Found }) {
  const account = useC2((s) => s.prefs.active);
  const { turnKey, user, prevAt, nextAt } = span;
  const report = useSyncExternalStore(subscribeSelfCheck, () =>
    reportForTurn(selfCheckSnapshot(), { account, session, turnKey, turnAt: user.at, prevAt, nextAt }),
  );
  if (!found.files.length && !report) return null;
  return <DeliverySummary {...{ account, session, span, found, report }} />;
}

function DeliverySummary({
  account,
  session,
  span,
  found,
  report,
}: Props & { account: string; found: Found; report: SelfCheckReport | null }) {
  const [open, setOpen] = useState(false);
  const statusId = useId();
  const { folder, files } = found;
  const { user, turnKey, nextAt } = span;
  const target = { account, session, turnKey, turnAt: user.at };
  const busy = useSyncExternalStore(subscribeSelfCheck, () => {
    const active = selfCheckSnapshot().active[folder];
    return active?.account === account && active.session === session && active.turnKey === turnKey;
  });
  const enabled = useSyncExternalStore(subscribeSelfCheck, () => isSelfCheckEnabled(folder));
  const showBadge = enabled || busy || !!report;
  const status = busy ? "正在跑" : !report ? "未验证" : report.ok ? "通过" : "失败";
  const tone = busy ? "pending" : !report ? "" : report.ok ? "ok" : "bad";
  const sum = (i: 0 | 1) => files.reduce((n, f) => n + (f.lines?.[i] ?? 0), 0);

  const showChanges = (f: ShownFile) => {
    const ask = splitMessage(span.user.text).rest.trim().split("\n")[0].slice(0, 80) || "这条消息";
    useC2.getState().showTurn({ ...found, session, title: ask, open: f.path, seq: Date.now() });
  };
  const show = (f: ShownFile) => {
    // 图片、PDF 这类没法逐行比的，直接看文件
    if (found.range && !f.lines && f.status !== "D") {
      void useC2.getState().openPanelFile(f.path);
      return;
    }
    showChanges(f);
  };
  return (
    <>
      <span className="delivery-summary">
        <button
          type="button"
          className="turn-files-sum"
          aria-describedby={showBadge ? statusId : undefined}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Caret open={open} />
          {files.length ? (
            <>
              改了 {files.length} 个文件
              <Delta added={sum(0)} removed={sum(1)} />
            </>
          ) : (
            "改后自检"
          )}
        </button>
        {showBadge && (
          <span id={statusId} className={`delivery-badge ${tone}`}>
            {status}
          </span>
        )}
      </span>
      {open && (
        <div className="delivery-panel">
          {!!files.length && (
            <div className="turn-files-list">
              {files.slice(0, LIST_MAX).map((f) => (
                <button type="button" key={f.path} onClick={() => show(f)} title={f.path}>
                  <span className="p-path">{f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}</span>
                  <span className="p-kind">{KIND[f.status]}</span>
                  {f.lines && <Delta added={f.lines[0]} removed={f.lines[1]} />}
                  {f.doubt && <span className="p-muted">{DOUBT}</span>}
                </button>
              ))}
              {files.length > LIST_MAX && (
                <button type="button" onClick={() => showChanges(files[LIST_MAX])}>
                  还有 {files.length - LIST_MAX} 个，去改动页看
                </button>
              )}
            </div>
          )}
          <div className="delivery-check">
            <div className="delivery-row">
              <b>本轮自检</b>
              {(!report || busy) && <span className="p-muted">{status}</span>}
              {!report && <RunCheck folder={folder} target={target} />}
            </div>
            {report?.steps.map((step, i) => (
              <div key={i}>
                <span className={`delivery-badge ${step.ok ? "ok" : "bad"}`}>{step.ok ? "通过" : "失败"}</span>{" "}
                <b>{step.name}</b> ·{" "}
                <span className="p-muted">
                  <code>{step.command}</code> · 退出码 {step.code}
                </span>
                {!step.ok && step.output && (
                  <pre className="pv-sc-out">{step.output.slice(-2000).split("\n").slice(-6).join("\n")}</pre>
                )}
              </div>
            ))}
          </div>
          <div className="p-muted">
            {found.range
              ? "这一轮前后都有快照"
              : "这一轮没有文件快照，只能列出和撤销 Claude 直接编辑的文件，不含命令改的。"}
          </div>
          {nextAt === undefined && <ProjectStatus folder={folder} />}
          <div className="delivery-row">
            {!!files.length && (
              <button type="button" className="p-btn" onClick={() => showChanges(files[0])}>
                看改动
              </button>
            )}
            {!!files.length && <ReviewButton {...{ session, span, found, report }} />}
            {report && !report.ok && (
              <button
                type="button"
                className="p-btn"
                onClick={() => useC2.getState().insertDraft(formatFailurePrompt(report))}
              >
                修复失败项
              </button>
            )}
            {!!files.length && nextAt === undefined && <Withdraw session={session} span={span} found={found} />}
          </div>
        </div>
      )}
    </>
  );
}

// cloudOn 在桌面壳里始终为真；复核需要账号本身支持 C2 Cloud。
const cloudAccount = (s: C2State) => !!(s.usage?.cloud ?? s.accountInfo?.cloud);

function ReviewButton({ session, span, found, report }: Props & { found: Found; report: SelfCheckReport | null }) {
  const cloud = useC2(cloudAccount);
  const conv = useC2((s) => s.sessions.find((c) => c.id === session));
  const state = useAgents((s) => s.state);
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!cloud || !conv || conv.running || !agentsOn(state)) return null;
  const own = conv.agent || "claude";
  const others = [{ id: "claude", signed_in: true }, ...(state?.agents ?? [])].filter((a) => a.id !== own);
  const ready = others.filter((a) => a.signed_in);
  const review = async (id: string) => {
    setOpen(false);
    if (!canPick(id)) {
      signIn(id);
      return;
    }
    const name = agentName(id),
      source = useC2.getState();
    const bucket = draftBucketOf(`${source.prefs.active}::${session}`);
    const original = bucket(useDrafts.getState()).text;
    const here = () => {
      const now = useC2.getState();
      return (
        now.current === session &&
        now.prefs.active === source.prefs.active &&
        folderOf(now) === found.folder &&
        !now.sessions.find((c) => c.id === session)?.running &&
        cloudAccount(now) &&
        agentsOn() &&
        canPick(id)
      );
    };
    setBusy(true);
    try {
      if (
        original &&
        !(await ask({ title: "替换输入框里的草稿？", body: `现有文字会被给 ${name} 的复核草稿替换。`, ok: "替换" }))
      )
        return;
      if (!here()) return;
      const diffs = await reviewDiffs({ ...found, session }, source.activities);
      if (!here()) return;
      if (original !== bucket(useDrafts.getState()).text) {
        source.localNote("输入框内容已变化，没替换草稿。请重新点复核。");
        return;
      }
      const draft = buildReviewDraft({
        ask: span.user.text,
        files: found.files,
        diffs,
        report: report && formatReportForChat(report),
      });
      if (useC2.getState().rewind) source.cancelRewind();
      pickReply(session, id, own);
      source.insertDraft(draft, { replace: true, note: `已生成给 ${name} 的复核草稿，可以先改再发` });
    } finally {
      setBusy(false);
    }
  };
  if (ready.length === 1)
    return (
      <button type="button" className="p-btn" disabled={busy} onClick={() => review(ready[0].id)}>
        请 {agentName(ready[0].id)} 复核
      </button>
    );
  return (
    <>
      <button
        type="button"
        className="p-btn"
        ref={anchor}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          setOpen(!open);
          if (!open && e.detail === 0)
            requestAnimationFrame(() =>
              menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(),
            );
        }}
      >
        请其他助手复核
      </button>
      {createPortal(
        <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} side="above-left" label="请其他助手复核">
          <div ref={menu} role="menu" className="pop-body" onKeyDown={menuKeys}>
            {others.map((a) => (
              <PopItem key={a.id} onClick={() => review(a.id)}>
                {a.signed_in ? "" : "登录 "}
                {agentName(a.id)}
              </PopItem>
            ))}
          </div>
        </Popover>,
        document.body,
      )}
    </>
  );
}

function ProjectStatus({ folder }: { folder: string }) {
  const pr = usePrInfo(folder);
  const server = useDevServers().find((s) => s.folder === folder && s.state === "running" && s.url);
  if (!server && !pr) return null;
  return (
    <div className="delivery-row">
      {pr && (
        <span title={pr.title}>
          PR #{pr.number} · {pr.state} · CI{" "}
          {{ pass: "通过", pending: "正在跑", fail: "失败", none: "无检查项" }[pr.summary]}
        </span>
      )}
      {server && (
        <button
          type="button"
          className="p-btn"
          title={server.url}
          onClick={() => {
            openPreview(folder, server.url, { server: server.id });
            const s = useC2.getState();
            s.setPanel(true);
            s.setPanelTab("preview");
          }}
        >
          本机预览
        </button>
      )}
    </div>
  );
}

function Withdraw({ session, span, found }: Props & { found: Found }) {
  const [busy, setBusy] = useState(false);
  const { folder, range } = found;
  const withdraw = async () => {
    const source = useC2.getState();
    const note = (text: string, tone?: "warn" | "err") => {
      if (useC2.getState().prefs.active === source.prefs.active) source.localNoteFor(session, text, tone);
    };
    const here = () => {
      const now = useC2.getState();
      if (now.prefs.active !== source.prefs.active) return false;
      if (now.current !== session || folderOf(now) !== folder || convCloud(now)) {
        note("切到了别的对话，这一轮没有撤回，文件也没动。", "warn");
        return false;
      }
      if (now.sessions.find((c) => c.id === session)?.running || latestTurnOf(now.items)?.turnKey !== span.turnKey) {
        note("对话已继续，这一轮没有撤回，文件也没动。", "warn");
        return false;
      }
      return true;
    };
    if (busy || !here()) return;
    const confirm = (body: string) => ask({ title: "撤回这一轮？", body, ok: "确认撤回", danger: true });
    setBusy(true);
    try {
      if (range) {
        const [rw, actions] = await Promise.all([import("../rewind"), import("../rewind/actions")]);
        const atMs = span.user.at * 1000;
        const snap = await rw.findSnapshotForRewind(folder, session, atMs, span.user.mark);
        if (!here()) return;
        if (!snap || snap.tree !== range.from) return note("找不到这一轮的原始快照，文件没动。", "err");
        const preview = await actions.prepareSnapshotRestore(folder, session, atMs, snap.id);
        if (!here()) return;
        if (preview.protectedConflicts.length) {
          return note(
            `有文件挡着，没法自动恢复：${preview.protectedConflicts
              .slice(0, 3)
              .map((c) => c.protectedPath)
              .join("、")}`,
            "err",
          );
        }
        if (!preview.diffs.length) return note("工作区已经和这一轮之前一样，文件没动。");
        if ((await confirm(rw.formatRestoreConfirmBody(preview))) && here())
          await actions.applySnapshotRestore(folder, session, preview, "");
      } else {
        // 展示容忍时钟偏差；撤销不跨轮，有明确归属时不混入同目录的匿名编辑。
        const candidates = editsIn(source.activities, { ...found, session, startMs: span.user.at * 1000 });
        const known =
          candidates.some((a) => a.conv === session) ||
          source.sessions.some((c) => c.id !== session && c.folder === folder && c.running);
        const edits = candidates
          .filter((a) => !a.undone && !a.cut && (a.conv === session || (!known && a.root === folder)))
          .sort((a, b) => b.at - a.at);
        if (!edits.length) return note("这一轮没有可自动撤销的编辑记录。", "warn");
        if (
          !(await confirm(
            `没有快照，只能撤销 Claude 直接编辑的文件。将从新到旧撤销 ${edits.length} 处改动，遇到冲突会停下。`,
          )) ||
          !here()
        )
          return;
        const remaining = new Set(
          useC2
            .getState()
            .activities.filter((a) => !a.undone && !a.cut)
            .map((a) => a.id),
        );
        const ids = edits.map((a) => a.id).filter((id) => remaining.has(id));
        if (!ids.length) return note("这一轮没有可自动撤销的编辑记录。");
        const { ok, failed } = await source.undoAllChanges(ids, session);
        if (!failed) note(`这一轮已撤销 ${ok} 处改动。`);
      }
    } catch (e) {
      note(`撤回这一轮失败：${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="p-btn danger" disabled={busy} onClick={withdraw}>
      撤回这一轮
    </button>
  );
}
