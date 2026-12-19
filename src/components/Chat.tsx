// 对话流（DSH 第 1 批：chat-send 回弹、chat-reveal 渐显、chat-wait 三态波浪等待行+超时、message-actions、turn-nav 当前态+落点标记、row-skip）。
import {
  BookmarkIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  ForkIcon,
  PencilIcon,
  RefreshIcon,
  RewindIcon,
} from "./icons";
import { WaitDots } from "./WaitDots";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { convCloud, folderOf, MOVE_TO_MODEL, overtimeMargin, useC2 } from "../store";
import { draftValue, useEditDraft } from "../edit-drafts";
import { useUiPrefs } from "../ui-prefs";
import type { Item } from "../timeline";
import { codeWrap } from "../markdown";
import { recheckLocalImages } from "../localpath";
import { Steps } from "./Steps";
import { Arrive, SwapText, useArrive } from "./Motion";
import { CardView } from "./Cards";
import { ask, choose, pageZoom, tell } from "./ui";
import { AnswerBody } from "./AnswerBody";
import { useLocalLinks } from "./LocalLinks";
import { motionMs, motionReduced } from "../motion";
import { easeValueAt } from "../easing";
import { fly } from "../send-flight";
import { glideScroll, stopGlide } from "../scroll-glide";
import { splitMessage } from "../attach/format";
import { SentAttachments } from "./Attach";
import { TurnDeliveryCard } from "./TurnDeliveryCard";
import { turnKeyAt, type TurnSpan } from "../turn-files";
import { FileCard, GuestCard, LocalNote, NoteRow, ResumeNote, UploadTags } from "./Cloud";
import { ReviewFindingsCard } from "./ReviewFindingsCard";
import { SelectionBar } from "./SelectionBar";
import { answerPick, quoteToComposer, type Picked } from "../quote";
import { captureReading, keepRow, pinBlock, readingPositions, restoreReading, type ReadingRow } from "../chat-scroll";
import { centerFindHit, type FindHostProps, type FindStep } from "../chat-find";
import { ChatFind } from "./ChatFind";
import { isOtherAgent } from "../cloud/agents";

const inTerminal = (t: EventTarget | null) => t instanceof Element && !!t.closest(".xterm");
// 旧 WKWebView 没有 scrollend；停顿后不再把后续滚动算作同一手势。
const SCROLL_IDLE_MS = 160;

const when = (s: number) => {
  const d = new Date(s * 1000),
    now = new Date();
  const t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? t : `${d.toLocaleDateString()} ${t}`;
};
const fmtTok = (n: number) => (n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(n));
const fmtSec = (ms: number) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);

const IconFold = ({ folded }: { folded: boolean }) =>
  folded ? <ChevronDownIcon size={15} /> : <ChevronUpIcon size={15} />;

/** 记到项目：先出草稿弹窗，用户改完点「记下」才写进项目的 memory/。选中了消息里的字就用选中的。 */
function RememberBtn({ get, box }: { get: () => string; box: RefObject<HTMLElement | null> }) {
  return (
    <button
      type="button"
      className="act-ic"
      title="记到项目（先编辑再保存；选中一段字就只记那段）"
      aria-label="记到项目"
      onPointerDown={(e) => e.preventDefault() /* 别让按钮抢走选区 */}
      onClick={() => {
        const el = box.current;
        const sel = window.getSelection();
        const picked = sel && !sel.isCollapsed && el && el.contains(sel.anchorNode) ? sel.toString().trim() : "";
        const text = get();
        void import("./ProjectPage").then((m) => {
          const why = m.startDecision(text, el, picked);
          if (why) void tell({ title: "记不到项目", body: why });
        });
      }}
    >
      <BookmarkIcon size={15} />
    </button>
  );
}

/** 工具条上的「记到项目」：选中的字当草稿，整条回答里的代码块给「附上样本」选 */
function rememberPicked(p: Picked, el: Element) {
  const msg = el.closest(".m.ai");
  const id = Number(msg?.getAttribute("data-item"));
  const it = useC2.getState().items.find((x) => x.id === id);
  const text = it && "text" in it && typeof it.text === "string" ? it.text : p.text;
  void import("./ProjectPage").then((m) => {
    const why = m.startDecision(text, msg?.querySelector<HTMLElement>(".prose") ?? null, p.text.trim());
    if (why) void tell({ title: "记不到项目", body: why });
  });
}

function CopyBtn({ get }: { get: () => string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className={"act-ic" + (ok ? " is-ok" : "")}
      title={ok ? "已复制" : "复制"}
      aria-label={ok ? "已复制" : "复制"}
      onClick={() =>
        navigator.clipboard.writeText(get()).then(() => {
          setOk(true);
          setTimeout(() => setOk(false), 1500);
        })
      }
    >
      {ok ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
    </button>
  );
}

/** 当前对话在跑。只给「要等这一轮停下」的按钮用：发送和答完时只重画这些按钮，不把整列历史行都重画一遍 */
const BusyCtx = createContext(false);
/** 此刻这个对话在不在跑：编辑框里按回车这类不经过按钮的路径用 */
const runningNow = (session: string | null) => !!useC2.getState().sessions.find((c) => c.id === session)?.running;

/** 要等这一轮停下来才能点的操作按钮 */
function IdleAct({
  label,
  title,
  busyTitle,
  disabled,
  onClick,
  children,
}: {
  label: string;
  title: string;
  busyTitle: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const busy = useContext(BusyCtx);
  return (
    <button
      type="button"
      className="act-ic"
      disabled={busy || disabled}
      title={busy ? busyTitle : title}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const UserMsg = memo(function UserMsg({
  item,
  landed,
  session,
  rewindable,
}: {
  item: Extract<Item, { k: "user" }>;
  landed: boolean;
  session: string | null;
  /** 能从这里重来：其他助手的对话没有 chat_rewind */
  rewindable: boolean;
}) {
  // 附件块显示成卡片，气泡里只放打的字；编辑时也只改打的字，附件原样带上
  const parts = useMemo(() => splitMessage(item.text), [item.text]);
  const shown = parts.rest;
  const withFiles = (typed: string) =>
    [...parts.attachments.map((a) => a.raw), typed, parts.tail].filter((x) => x.trim()).join("\n\n");
  const long = shown.split("\n").length > 12 || shown.length > 1200;
  const [fold, setFold] = useState(long);
  const account = useC2((s) => s.prefs.active);
  const draftKey = session && item.mark !== undefined ? `${account}::${session}::msg::${item.mark}::${item.at}` : null;
  const editDraft = useEditDraft(draftKey, shown);
  const [localDraft, setLocalDraft] = useState(shown);
  const [editing, setEditing] = useState(() => draftKey !== null && draftValue(draftKey) !== undefined);
  useEffect(() => {
    if (draftKey && draftValue(draftKey) !== undefined) setEditing(true);
  }, [draftKey]);
  const draft = draftKey ? (editDraft.value ?? shown) : localDraft;
  const [saving, setSaving] = useState(false);
  const edRef = useRef<HTMLTextAreaElement>(null);
  const on = useC2(
    (s) =>
      !!s.rewind &&
      !s.rewind.fork &&
      s.rewind.session === session &&
      s.rewind.at === item.mark &&
      s.rewind.text === item.text,
  );
  const canRewind = rewindable && !!session && item.mark !== undefined;
  const bubble = useRef<HTMLDivElement>(null);
  // 自己刚发的：对得上输入框记下的那份就从输入框飞过来，对不上照旧放大入场
  useLayoutEffect(() => {
    if (item.fresh && bubble.current) fly(bubble.current, shown);
  }, []);

  useEffect(() => {
    if (!editing) return;
    const el = edRef.current;
    if (!el) return;
    el.focus();
    el.selectionStart = el.selectionEnd = el.value.length;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 320) + "px";
  }, [editing]);

  const startRewind = () => {
    if (!canRewind || runningNow(session)) return;
    useC2.getState().startRewind(session!, item.mark!, item.text, item.at * 1000);
  };

  const commitInlineEdit = async () => {
    const next = withFiles(draft.trim());
    if (!canRewind || runningNow(session) || saving || !next) return;
    setSaving(true);
    try {
      await useC2.getState().send(next, [], session, { session: session!, at: item.mark!, atMs: item.at * 1000 });
      setEditing(false);
      editDraft.discard();
    } catch {
      /* store 已提示 */
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={
        "m user" +
        useArrive() +
        (item.fresh ? " fresh" : "") +
        (on ? " rewinding" : "") +
        (landed ? " turn-landed" : "") +
        (editing ? " is-editing" : "")
      }
      data-turn={item.id}
    >
      {editing ? (
        <div className="msg-editor">
          <textarea
            ref={edRef}
            className="msg-editor-input"
            rows={2}
            value={draft}
            disabled={saving}
            onChange={(e) => {
              if (draftKey) editDraft.set(e.target.value);
              else setLocalDraft(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = Math.min(e.target.scrollHeight, 320) + "px";
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.preventDefault();
                setEditing(false);
                if (draftKey) editDraft.discard();
                setLocalDraft(shown);
              } else if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                commitInlineEdit();
              }
            }}
          />
          <div className="msg-editor-acts">
            <span className="msg-editor-hint">修改后将开新分支重跑，原对话保留</span>
            <button
              type="button"
              className="msg-ed-btn"
              disabled={saving}
              onClick={() => {
                setEditing(false);
                if (draftKey) editDraft.discard();
                setLocalDraft(shown);
              }}
            >
              取消
            </button>
            <button
              type="button"
              className="msg-ed-btn save"
              disabled={saving || (!draft.trim() && !parts.attachments.length && !parts.tail)}
              onClick={commitInlineEdit}
            >
              {saving ? "发送中…" : "保存并重来"}
            </button>
          </div>
        </div>
      ) : (
        <>
          {parts.attachments.length > 0 && <SentAttachments list={parts.attachments} />}
          {parts.uploads.length > 0 && <UploadTags list={parts.uploads} />}
          {(shown || !(parts.attachments.length || parts.uploads.length)) && (
            <div ref={bubble} className={"bubble" + (fold ? " folded" : "")}>
              {shown}
            </div>
          )}
          <div className="acts">
            <time>{when(item.at)}</time>
            {long && (
              <button
                type="button"
                className="act-ic"
                title={fold ? "展开全部" : "收起"}
                aria-label={fold ? "展开全部" : "收起"}
                onClick={() => setFold(!fold)}
              >
                <IconFold folded={fold} />
              </button>
            )}
            <CopyBtn get={() => item.text} />
            <RememberBtn get={() => shown} box={bubble} />
            {canRewind && (
              <>
                <IdleAct
                  label="编辑"
                  title="原地编辑并从这里重来"
                  busyTitle="等这一轮停下来再编辑"
                  onClick={() => {
                    if (!draftKey) setLocalDraft(shown);
                    setEditing(true);
                  }}
                >
                  <PencilIcon size={15} />
                </IdleAct>
                <IdleAct
                  label="从这里重来"
                  title="放进底部输入框从这里重来（支持勾选恢复文件）"
                  busyTitle="等这一轮停下来再重来"
                  onClick={startRewind}
                >
                  <RewindIcon size={15} />
                </IdleAct>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
});

const AiMsg = memo(function AiMsg({
  item,
  turnUser,
  span,
  session,
  rewindable,
}: {
  item: Extract<Item, { k: "ai" }>;
  turnUser?: Extract<Item, { k: "user" }>;
  span?: TurnSpan;
  session: string | null;
  /** 能重跑这一轮（也走 chat_rewind） */
  rewindable: boolean;
}) {
  const canRerun = rewindable && !!session && !!turnUser && turnUser.mark !== undefined && !item.streaming;
  const canFork = rewindable && !!session && !!item.mark && !item.streaming;
  const prose = useRef<HTMLDivElement>(null);
  const revealOn = useUiPrefs((s) => s.chatReveal);

  const [checking, setChecking] = useState(false);
  const rerun = async () => {
    if (!session || !canRerun || runningNow(session) || checking || !turnUser) return;
    const title = "重跑这一轮？",
      body = "会开一个新对话并重新发送你刚才那条消息，原对话保持不变。";
    const source = { ...useC2.getState(), current: session },
      folder = folderOf(source);
    const atMs = turnUser.at * 1000;
    // 检查文件要等一会儿，确认框开着时也可能被带去别的对话：不在这个对话了就不动文件、不重跑
    const here = () => {
      const now = useC2.getState();
      if (now.prefs.active !== source.prefs.active) return false;
      if (now.current === session && folderOf(now) === folder) return true;
      source.localNoteFor(session, "切到了别的对话，这一轮没有重跑，文件也没动。", "warn");
      return false;
    };
    setChecking(true);
    try {
      const preview =
        folder && !convCloud(source)
          ? await (async () => {
              const [rw, actions] = await Promise.all([import("../rewind"), import("../rewind/actions")]);
              const snap = await rw.findSnapshotForRewind(folder, session, atMs, turnUser.mark);
              if (!snap) return null;
              const files = await actions.prepareSnapshotRestore(folder, session, atMs, snap.id);
              return files.diffs.length ? { files, rw, actions } : null;
            })().catch((e) => {
              source.localNoteFor(session, `没能检查要恢复的文件：${e?.message || String(e)}`, "err");
              return null;
            })
          : null;
      if (!here()) return;
      const blocked = preview?.files.protectedConflicts ?? [];
      if (preview && !blocked.length) {
        const choice = await choose({
          title,
          body: `${body}\n\n这一轮之后工作区里的文件有改动，可以先恢复到这一轮之前再重跑。\n${preview.rw.formatRestoreConfirmBody(preview.files)}`,
          ok: "只重跑",
          extra: "恢复文件再重跑",
        });
        if (choice === "cancel") return;
        if (
          choice === "extra" &&
          !(
            here() &&
            (await preview.actions.applySnapshotRestore(folder, session, preview.files).catch((e) => {
              source.localNoteFor(session, `准备文件恢复失败：${e?.message || String(e)}（未重发对话）`, "err");
              return false;
            }))
          )
        )
          return;
      } else if (
        !(await ask(
          blocked.length
            ? {
                title,
                ok: "只重跑",
                body: `${body}\n\n这一轮之后工作区里的文件有改动，但有 ${blocked.length} 项超限、被忽略或在里面 Git 仓库里的文件挡着（${blocked
                  .slice(0, 3)
                  .map((c) => c.protectedPath)
                  .join("、")}${blocked.length > 3 ? " 等" : ""}），没法自动恢复，只能在现在的文件上重跑。`,
              }
            : { title, body, ok: "重跑" },
        ))
      )
        return;
      await useC2
        .getState()
        .send(turnUser.text, [], session, { session, at: turnUser.mark!, atMs })
        .catch(() => {});
    } finally {
      setChecking(false);
    }
  };

  const ts = item.turnStats;
  const usageLabel =
    ts && (ts.tokens || ts.ms)
      ? [
          ts.tokens ? `${fmtTok(ts.tokens)} tok` : "",
          ts.ms ? fmtSec(ts.ms) : "",
          ts.costUsd >= 0.005 ? `$${ts.costUsd.toFixed(2)}` : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";

  return (
    <div className={"m ai" + useArrive() + (item.streaming ? " streaming" : "")} data-item={item.id}>
      <AnswerBody text={item.text} streaming={item.streaming} prose={prose} reveal={revealOn} />
      {!item.streaming && <ReviewFindingsCard text={item.text} session={session} />}
      {!item.streaming && (
        <div className="acts-row">
          {span && session && <TurnDeliveryCard session={session} span={span} />}
          <div className="acts">
            <CopyBtn get={() => item.text} />
            <RememberBtn get={() => item.text} box={prose} />
            {canRerun && (
              <IdleAct
                label="重跑这一轮"
                disabled={checking}
                title={checking ? "正在检查这一轮改过的文件…" : "开新对话重新生成这一轮回答"}
                busyTitle="等这一轮停下来再重跑"
                onClick={rerun}
              >
                <RefreshIcon size={15} />
              </IdleAct>
            )}
            {canFork && (
              <IdleAct
                label="分叉"
                title="开新对话，接着这条回答往下说；原对话不变"
                busyTitle="等这一轮停下来再分叉"
                onClick={() => useC2.getState().startFork(session!, item.mark!)}
              >
                <ForkIcon size={15} />
              </IdleAct>
            )}
            {item.at > 0 && <time>{when(item.at)}</time>}
            {usageLabel && <span className="turn-usage">{usageLabel}</span>}
          </div>
        </div>
      )}
    </div>
  );
});

// 批量量行高（单帧先统一读 getBoundingClientRect 再统一写 style/data-*），避免打开长对话时每行触发一次强制回流
const rowMeasureQueue = new Set<HTMLDivElement>();
let rowMeasureRaf = 0;
function flushRowMeasures() {
  rowMeasureRaf = 0;
  const batch: [HTMLDivElement, number][] = [],
    zoom = pageZoom();
  for (const el of rowMeasureQueue) {
    if (!el.isConnected) continue;
    const h = el.getBoundingClientRect().height / zoom;
    // 不取整：一页加进来一两百行，每行差零点几像素，加起来画面会跳几十像素
    if (h > 0) batch.push([el, h]);
  }
  rowMeasureQueue.clear();
  for (const [el, h] of batch) {
    el.style.setProperty("--row-h", `${h}px`);
    el.dataset.laidOut = "1";
  }
}
function scheduleRowMeasure(el: HTMLDivElement) {
  rowMeasureQueue.add(el);
  if (!rowMeasureRaf) rowMeasureRaf = requestAnimationFrame(flushRowMeasures);
}

/** WebKit：选区离开 content-visibility: auto 的行以后，重新打开过的对话里它会把这一行当成屏幕外，整段不画，
 *  明明就在屏幕上，等多久也不回来。摘掉 data-laid-out 一帧再加回，让它重新算一次。 */
function useRowSkipSelectionFix(col: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let held = new Set<HTMLElement>();
    const onSel = () => {
      const now = new Set<HTMLElement>();
      const selection = getSelection(),
        root = col.current;
      if (root && selection?.rangeCount && !selection.isCollapsed) {
        const range = selection.getRangeAt(0);
        if (range.intersectsNode(root)) {
          for (const row of root.querySelectorAll<HTMLElement>(".row-skip")) {
            if (range.intersectsNode(row)) now.add(row);
          }
        }
      }
      for (const el of held) {
        if (now.has(el) || !el.isConnected || el.dataset.laidOut !== "1") continue;
        delete el.dataset.laidOut;
        requestAnimationFrame(() => {
          if (el.isConnected) el.dataset.laidOut = "1";
        });
      }
      held = now;
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [col]);
}

/** row-skip：屏幕外已测过真实高度的非用户、非流式行启用 content-visibility: auto，避免长对话卡顿与滚动条跳动。 */
const RowWrap = memo(function RowWrap({
  item,
  turnUser,
  span,
  landed,
  arrive,
  session,
  rewindable,
  findStep,
}: {
  item: Item;
  turnUser?: Extract<Item, { k: "user" }>;
  /** 这一轮的最后一条才有：在这里写改了哪些文件 */
  span?: TurnSpan;
  landed: boolean;
  arrive: boolean;
  session: string | null;
  rewindable: boolean;
  findStep?: FindStep;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const skipEligible =
    item.k !== "user" &&
    !(item.k === "ai" && item.streaming) &&
    !(item.k === "steps" && !item.closed) &&
    item.k !== "card";

  useEffect(() => {
    const el = ref.current;
    if (!el || !skipEligible) return;
    scheduleRowMeasure(el);
    return () => {
      rowMeasureQueue.delete(el);
    };
  }, [skipEligible, item]);

  const inner = (() => {
    switch (item.k) {
      case "user":
        return <UserMsg item={item} landed={landed} session={session} rewindable={rewindable} />;
      case "ai":
        return <AiMsg item={item} turnUser={turnUser} span={span} session={session} rewindable={rewindable} />;
      case "steps":
        return <Steps item={item} find={findStep} />;
      case "card":
        return <CardView item={item} />;
      case "note":
        return <NoteRow item={item} session={session} />;
      case "file":
        return <FileCard item={item} />;
      case "resume":
        return <ResumeNote item={item} />;
      case "guest":
        return <GuestCard item={item} session={session} />;
    }
  })();

  // 外层这个 div 一直在，只换类名：回答收尾、步骤收起时要是多包一层，整行会拆掉重建，高度先塌后长，画面跟着甩
  const bare = item.k === "user" || item.k === "card";
  return (
    <Arrive.Provider value={arrive}>
      {bare ? (
        inner
      ) : (
        <div ref={ref} className={skipEligible ? "row-skip" : undefined}>
          {inner}
          {span && session && item.k !== "ai" && <TurnDeliveryCard session={session} span={span} />}
        </div>
      )}
    </Arrive.Provider>
  );
});

/** 哪些行是刚到的。打开旧对话、重新载入整页、往前翻一页都是一次来一大批或加在前面，算历史不播 enter；
 *  对话进行中接在末尾的一两行才算刚到。判定过的 id 一直记着，类名不会中途掉、动画不会被打断。 */
function useArrivals(items: Item[], session: string | null) {
  const st = useRef({ session, seen: new Set<number>(), arrived: new Set<number>() });
  return useMemo(() => {
    const s = st.current;
    if (s.session !== session) {
      s.session = session;
      s.seen = new Set();
      s.arrived = new Set();
    }
    const fresh = items.filter((it) => !s.seen.has(it.id));
    const few = fresh.length > 0 && fresh.length <= 2 && items.length > fresh.length;
    if (few && items.slice(-fresh.length).every((it) => fresh.includes(it)))
      fresh.forEach((it) => s.arrived.add(it.id));
    fresh.forEach((it) => s.seen.add(it.id));
    return s.arrived;
  }, [items, session]);
}

// 流式跟随时整列平滑上移（DSH stream-slide）：跟到底部后，在同一帧里把列放回原位再滑到位，
// 时长取「滑动 token」和最近两次长高间隔里的较小者，免得一段没滑完下一段又来、越欠越多。
// 列在滑时外层 .col-clip 加 sliding 裁掉下方溢出，否则位移会撑大 scrollHeight；等待行反向滑，看上去不动。
function useStreamSlide(col: React.RefObject<HTMLDivElement | null>) {
  const st = useRef({
    active: null as { stop: () => number } | null,
    grewAt: 0,
    grewEvery: 0,
    longest: 240,
    easing: "ease-out",
    styleAt: 0,
  });
  return useMemo(() => {
    const stop = () => st.current.active?.stop() ?? 0;
    const start = (dist: number) => {
      const c = col.current;
      if (!c) return;
      if (motionReduced()) return;
      const s = st.current,
        now = performance.now();
      if (s.grewAt > 0) {
        const gap = now - s.grewAt;
        s.grewEvery = s.grewEvery === 0 ? gap : Math.min(gap, s.grewEvery * 0.6 + gap * 0.4);
      }
      s.grewAt = now;
      // 缓存滑动 token，避免流式输出每帧读两次 getComputedStyle(documentElement)
      if (now - s.styleAt > 2000) {
        s.longest = motionMs("--dsh-claude-duration-slide", 240);
        s.easing =
          getComputedStyle(document.documentElement).getPropertyValue("--dsh-claude-ease-glide").trim() || "ease-out";
        s.styleAt = now;
      }
      const duration = s.grewEvery === 0 ? s.longest : Math.min(s.longest, Math.max(s.grewEvery, 1));
      const from = Math.min(1200, dist);
      const clip = c.parentElement!;
      const wait = c.querySelector<HTMLElement>(":scope > .working");
      let raf = 0,
        offset = from;
      const place = (y: number) => {
        offset = y;
        c.style.top = `${y}px`;
        if (wait) wait.style.top = `${-y}px`;
      };
      // 只移动排版位置。给整列反复创建合成动画时，WebKit 会为长对话积攒绘制缓冲。
      const finish = () => {
        cancelAnimationFrame(raf);
        c.style.removeProperty("top");
        wait?.style.removeProperty("top");
        clip.classList.remove("sliding");
        s.active = null;
        return offset;
      };
      const frame = (t: number) => {
        const elapsed = t - now;
        if (elapsed >= duration || !c.isConnected) {
          finish();
          return;
        }
        place(from * (1 - easeValueAt(s.easing, elapsed / duration)));
        raf = requestAnimationFrame(frame);
      };
      s.active = { stop: finish };
      clip.classList.add("sliding");
      place(from);
      raf = requestAnimationFrame(frame);
    };
    const reset = () => {
      stop();
      st.current.grewAt = 0;
      st.current.grewEvery = 0;
      st.current.styleAt = 0;
    };
    return { stop, start, reset };
  }, [col]);
}

export function Chat(props: FindHostProps = {}) {
  const scope = useC2((s) => `${s.prefs.active}::${s.current ?? ""}`);
  return <ChatView key={scope} scope={scope} {...props} />;
}

function ChatView({ scope, findRequest, closeFind }: FindHostProps & { scope: string }) {
  const { items, hasMore, loading, historyError, loadOlder, reloadHistory, current, running, rewindable } = useC2(
    useShallow((s) => {
      const cur = s.sessions.find((c) => c.id === s.current);
      return {
        items: s.items,
        hasMore: s.hasMore,
        loading: s.loading,
        historyError: s.historyError,
        loadOlder: s.loadOlder,
        reloadHistory: s.reloadHistory,
        current: s.current,
        running: !!cur?.running,
        rewindable: !isOtherAgent(cur),
      };
    }),
  );
  const { showTurnNav, viewMode, chatAnchor } = useUiPrefs(
    useShallow((s) => ({
      showTurnNav: s.showTurnNav,
      viewMode: s.viewMode,
      chatAnchor: s.chatAnchor,
    })),
  );
  const box = useRef<HTMLDivElement>(null);
  const [findStep, setFindStep] = useState<FindStep>();
  const follow = useRef(true);
  /** DSH chat-anchor：回答首行定位（发新消息后把该轮锚在视口顶部，长提问则贴近回答起点，长回答往下自然展开不被推走） */
  const anchorTurnId = useRef<number | null>(null);
  const anchoredUsers = useRef<Set<number>>(new Set());
  const col = useRef<HTMLDivElement>(null);
  useRowSkipSelectionFix(col);
  /** .col-clip 的高度下限，比内容高出来的就是底部留白（pad）。平时等于内容高度：换 DOM 的瞬间内容会短暂塌下去，
   *  有下限顶着，浏览器就不会把滚动位置往回夹。直接写样式，和滚动位置同一帧生效。 */
  const pad = useRef(0);
  const lastTop = useRef(0);
  const userScrolling = useRef(false);
  const scrollIdle = useRef(0);
  const idleFrame = useRef(0);
  const gestureMoved = useRef(false);
  const wantsUp = useRef(false);
  const touchY = useRef<number | undefined>(undefined);
  const holdUntil = useRef(0);
  const setPad = useCallback((n: number) => {
    const c = col.current;
    if (!c) return;
    pad.current = Math.max(0, Math.ceil(n));
    c.parentElement!.style.minHeight = `${c.offsetHeight + pad.current}px`;
  }, []);
  const [below, setBelow] = useState(false);
  const [landedId, setLandedId] = useState<number | null>(null);
  const landTimer = useRef(0);
  const turnAnchorFrame = useRef(0);
  const prevH = useRef(0);
  const arrived = useArrivals(items, current);
  const pendingReading = useRef<ReadingRow[] | undefined>(undefined);
  const lastReading = useRef<ReturnType<typeof captureReading>>(undefined);
  const shown = useRef(items);

  // 为每条 ai 消息找到所属这一轮的 user 消息（供「重跑这一轮」）
  const turnUserById = useMemo(() => {
    const map = new Map<number, Extract<Item, { k: "user" }>>();
    let curUser: Extract<Item, { k: "user" }> | undefined;
    for (const it of items) {
      if (it.k === "user") curUser = it;
      else if (it.k === "ai" && curUser) map.set(it.id, curUser);
    }
    return map;
  }, [items]);
  // 每一轮的最后一条：下面写这一轮改了哪些文件。内容没变就沿用上次的对象，输出时别的行不用重画
  const spans = useRef(new Map<number, TurnSpan>());
  const ends = useMemo(() => {
    const map = new Map<number, TurnSpan>();
    let user: TurnSpan["user"] | undefined,
      prevAt: number | undefined,
      tail: Item | undefined,
      occurrence = 0;
    const finish = (nextAt?: number) => {
      if (!user || !tail) return;
      const turnKey = turnKeyAt(user, occurrence),
        old = spans.current.get(tail.id);
      map.set(
        tail.id,
        old && old.user === user && old.prevAt === prevAt && old.nextAt === nextAt && old.turnKey === turnKey
          ? old
          : { user, turnKey, prevAt, nextAt },
      );
    };
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.k !== "user") {
        if (it.k !== "note" && it.k !== "card") tail = it;
        continue;
      }
      finish(it.at);
      occurrence = user && user.mark === it.mark ? occurrence + 1 : 1;
      prevAt = user?.at;
      user = it;
      tail = undefined;
    }
    if (!running) finish();
    return (spans.current = map);
  }, [items, running]);

  useLayoutEffect(() => {
    const positions = readingPositions();
    const saved = current ? positions.get(scope) : undefined;
    pendingReading.current = saved === "bottom" ? undefined : saved;
    follow.current = !pendingReading.current;
    const el = box.current!,
      c = col.current!;
    return () => {
      cancelAnimationFrame(turnAnchorFrame.current);
      cancelAnimationFrame(idleFrame.current);
      clearTimeout(scrollIdle.current);
      if (!current || pendingReading.current || !shown.current.length) return;
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      const saved = follow.current && atBottom ? "bottom" : captureReading(el, c, shown.current)?.saved;
      if (saved) positions.set(scope, saved);
    };
  }, [current, scope]);
  // 各行自己填本机图片（回答正文、计划卡片、子任务日志）；来了新内容时只把已经填过的再对一遍磁盘，不扫整列
  useEffect(() => {
    recheckLocalImages();
  }, [items]);
  const slide = useStreamSlide(col);
  const prevSession = useRef(current);
  const prevLen = useRef(0);
  const runningRef = useRef(running);

  /** 内容或视口高度变了：长高先吃掉留白；变矮时运行中和刚结束补留白，画面停在原处（锚定时补满，跟随时最多视口四成，免得留一大片空），闲着就照常缩。 */
  const settle = useCallback(() => {
    const el = box.current,
      c = col.current;
    if (!el || !c) return;
    const view = el.clientHeight;
    // 触控板拉过头时 scrollTop 会超过底，别把那段也当成要留的
    const need = Math.min(el.scrollTop + view, el.scrollHeight) - c.offsetHeight;
    const holding = runningRef.current || performance.now() < holdUntil.current;
    const most = anchorTurnId.current !== null ? view : holding ? Math.max(pad.current, view * 0.4) : pad.current;
    setPad(Math.min(need, most));
  }, [setPad]);
  /** 程序接管滚动：不再算用户在滚。按键、滚轮排下的「下一帧开始计手势」和停手计时一并取消，
   *  不然下一帧又把 userScrolling 置回真，这期间行高变化不补位置 */
  const endUserScroll = useCallback(() => {
    clearTimeout(scrollIdle.current);
    cancelAnimationFrame(idleFrame.current);
    userScrolling.current = wantsUp.current = false;
  }, []);
  const toBottom = useCallback(() => {
    const el = box.current;
    if (!el) return;
    if (el.scrollTop >= el.scrollHeight - el.clientHeight) return;
    endUserScroll();
    lastReading.current = undefined;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, [endUserScroll]);
  const keepReading = useCallback((rowsChanged = false) => {
    const el = box.current,
      c = col.current,
      reading = lastReading.current;
    if (!el || !c || !reading || follow.current || anchorTurnId.current !== null) return;
    const before = el.scrollTop;
    // 交给原生平滑滚动，避免渲染时写 scrollTop 把滚动动画取消。
    if (!rowsChanged && userScrolling.current) return;
    if (!keepRow(el, reading.anchor)) {
      restoreReading(el, c, shown.current, reading.saved);
      lastReading.current = captureReading(el, c, shown.current);
    }
    if (el.scrollTop !== before) lastTop.current = el.scrollTop;
  }, []);

  useLayoutEffect(() => {
    const el = box.current,
      c = col.current;
    if (!el || !c) return;
    const rowsChanged = shown.current[0]?.id !== items[0]?.id;
    shown.current = items;
    if (runningRef.current && !running) holdUntil.current = performance.now() + 1500;
    runningRef.current = running;
    const sameSession = prevSession.current === current;
    const grows = items.length - prevLen.current;
    // 找最新一条用户消息：按 fresh + 未锚定 ID 判定，连续追问（无需先滚回底部）与新会话首轮均可触发
    let latestUser: Extract<Item, { k: "user" }> | undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.k === "user") {
        latestUser = it;
        break;
      }
    }
    const freshUser = !!latestUser?.fresh && !anchoredUsers.current.has(latestUser.id);
    const streamGrow = running && sameSession && grows >= 0 && grows <= 2 && !freshUser;
    prevSession.current = current;
    prevLen.current = items.length;

    // 回答首行定位：刚发出新提问时定位到该轮起点（提问很长时直接贴近回答首行），底部只补刚好够用的留白
    if (chatAnchor && freshUser && latestUser) {
      pendingReading.current = undefined;
      lastReading.current = undefined;
      endUserScroll();
      const targetId = latestUser.id;
      anchoredUsers.current.add(targetId);
      anchorTurnId.current = targetId;
      follow.current = false;
      setBelow(false);
      slide.stop();
      const calcAnchorTarget = (sc: HTMLDivElement, colEl: HTMLDivElement) => {
        const node = sc.querySelector<HTMLElement>(`[data-turn="${targetId}"]`);
        if (!node) return null;
        const scRect = sc.getBoundingClientRect();
        const nodeRect = node.getBoundingClientRect();
        const zoom = pageZoom(),
          nodeH = nodeRect.height / zoom;
        const nodeTop = sc.scrollTop + (nodeRect.top - scRect.top) / zoom;
        // 短提问保留提问+回答首行；长提问（超视口 35%）直接把锚点下移到提问底部/回答起点，避免回答首行被挤出视口
        const targetTop =
          nodeH <= sc.clientHeight * 0.35 ? Math.max(0, nodeTop - 16) : Math.max(0, nodeTop + nodeH - 24);
        const naturalH = colEl.offsetHeight;
        const neededPad = targetTop <= 16 ? 0 : Math.max(0, Math.round(targetTop + sc.clientHeight - naturalH));
        return { targetTop, neededPad };
      };
      cancelAnimationFrame(turnAnchorFrame.current);
      turnAnchorFrame.current = requestAnimationFrame(() => {
        const sc = box.current;
        const colEl = col.current;
        if (!sc || !colEl) return;
        const m = calcAnchorTarget(sc, colEl);
        if (!m) return;
        setPad(m.neededPad);
        sc.scrollTop = m.targetTop;
        lastTop.current = sc.scrollTop;
      });
      prevH.current = el.scrollHeight;
      return;
    }

    const saved = pendingReading.current;
    if (saved) {
      if (!items.length) return;
      const restored = restoreReading(el, c, items, saved);
      // 历史还没到、只先画了本机提示：接着等
      if (!restored && loading) return;
      pendingReading.current = undefined;
      follow.current = !restored;
      if (!follow.current) {
        wantsUp.current = false;
        lastReading.current = captureReading(el, c, items);
        lastTop.current = el.scrollTop;
      }
    } else keepReading(rowsChanged);

    settle();
    if (chatAnchor && anchorTurnId.current !== null) {
      if (el.scrollHeight - pad.current - el.scrollTop - el.clientHeight > 80) setBelow(true);
    } else if (follow.current) {
      const before = el.scrollTop;
      toBottom();
      // 只滑真正长出来的那一段；没长高就让上一段接着滑完
      const dist = Math.min(el.scrollTop - before, el.scrollHeight - prevH.current);
      if (streamGrow && dist > 0) slide.start(slide.stop() + dist);
    } else setBelow(true);
    prevH.current = el.scrollHeight;
  }, [items, chatAnchor, current, running]);
  // 不经过 items 的高度变化（步骤收起的过渡、图片载入、输入框一侧变高变矮）也在画之前摆好
  // 换对话宽度：字重新折行，钉整条回答的顶边不够，读到长回答中间时那一段会被推走。
  // 换档时（还是旧排版）记下屏幕最上面那一段，宽度变了以后把它放回原处
  const widthPin = useRef<{ row: Element; top: number } | null>(null);
  useEffect(
    () =>
      useUiPrefs.subscribe((s, p) => {
        const el = box.current,
          c = col.current;
        if (s.chatWidth === p.chatWidth || !el || !c || follow.current || anchorTurnId.current !== null) return;
        widthPin.current = pinBlock(el, c, shown.current.length) ?? null;
      }),
    [],
  );
  useEffect(() => {
    const el = box.current,
      c = col.current;
    if (!el || !c) return;
    let colW = c.clientWidth;
    const ro = new ResizeObserver(() => {
      const widthChanged = c.clientWidth !== colW;
      colW = c.clientWidth;
      const pin = widthPin.current;
      widthPin.current = null;
      if (widthChanged && pin && keepRow(el, pin)) {
        lastReading.current = captureReading(el, c, shown.current);
        lastTop.current = el.scrollTop;
      } else keepReading();
      settle();
      // 跑着的时候贴底；列宽变了、原来贴着底的也贴回去
      if ((runningRef.current || widthChanged) && follow.current && anchorTurnId.current === null) toBottom();
      prevH.current = el.scrollHeight;
    });
    ro.observe(c);
    ro.observe(el);
    return () => ro.disconnect();
  }, [keepReading, settle, toBottom]);
  useLayoutEffect(() => () => slide.reset(), [slide, current]);
  useEffect(() => {
    if (!chatAnchor) {
      anchorTurnId.current = null;
      setPad(0);
    }
  }, [chatAnchor, setPad]);
  // 本轮结束时释放锚定。留白不动，往上滚时自然收回（onScroll），结束那一下画面不跳
  useEffect(() => {
    if (!running) anchorTurnId.current = null;
  }, [running]);

  const jumpToTurn = useCallback(
    (id: number) => {
      const target = box.current?.querySelector<HTMLElement>(`[data-turn="${id}"]`);
      if (!target) return;
      const el = box.current!;
      follow.current = false;
      endUserScroll();
      lastReading.current = undefined;
      anchorTurnId.current = null;
      // DSH turn-nav-jump：远处先跳到只差 480px，最后一段弹簧滑进去；落点短线在行上方 8px，留 24px 让它露出来
      glideScroll(
        el,
        () => el.scrollTop + (target.getBoundingClientRect().top - el.getBoundingClientRect().top) / pageZoom() - 24,
      );
      clearTimeout(landTimer.current);
      setLandedId(null);
      requestAnimationFrame(() => {
        setLandedId(id);
        landTimer.current = window.setTimeout(
          () => setLandedId((cur) => (cur === id ? null : cur)),
          motionMs("--dsh-claude-period-landed", 1400),
        );
      });
    },
    [endUserScroll],
  );

  const jumpToFind = useCallback(
    (row: Element, range?: Range) => {
      const el = box.current,
        c = col.current;
      if (!el || !c) return;
      stopGlide(el);
      slide.stop();
      cancelAnimationFrame(turnAnchorFrame.current);
      follow.current = false;
      endUserScroll();
      pendingReading.current = undefined;
      anchorTurnId.current = null;
      centerFindHit(el, row, range);
      lastTop.current = el.scrollTop;
      lastReading.current = captureReading(el, c, shown.current);
      setBelow(el.scrollHeight - el.scrollTop - el.clientHeight >= 80);
    },
    [slide, endUserScroll],
  );

  const loadOlderPage = useCallback(
    (automatic = false) => {
      follow.current = false;
      endUserScroll();
      anchorTurnId.current = null;
      if (box.current && col.current) lastReading.current = captureReading(box.current, col.current, shown.current);
      return loadOlder(automatic);
    },
    [loadOlder, endUserScroll],
  );
  const continueFind = useCallback(() => loadOlderPage(true), [loadOlderPage]);

  // 代码块的复制和换行按钮、本机链接和图片（markdown.ts 生成的）
  const local = useLocalLinks();
  const finishScroll = () => {
    if (!userScrolling.current) return;
    cancelAnimationFrame(idleFrame.current);
    clearTimeout(scrollIdle.current);
    userScrolling.current = wantsUp.current = false;
    // 手势期间有图片改变了行高的话，现在补齐，免得打断原生滚动。
    keepReading();
  };
  const markScrollActive = () => {
    userScrolling.current = true;
    clearTimeout(scrollIdle.current);
    cancelAnimationFrame(idleFrame.current);
    // 到点后还要再空过一帧才算停手：机器忙时平滑滚动两帧能隔得比 SCROLL_IDLE_MS 还久，
    // 计时先到就会清掉「往上读」，补位置时写 scrollTop 还会打断原生滚动。下一帧有新的滚动位置的话，scroll 事件先于帧回调到，把它取消。
    // 滚动线程恰好掉一帧、这一帧没有 scroll 时仍会提前算停手；再出现就改成支持 scrollend 的引擎滚动起来以后等 scrollend
    scrollIdle.current = window.setTimeout(() => {
      idleFrame.current = requestAnimationFrame(finishScroll);
    }, SCROLL_IDLE_MS);
  };
  const startScroll = (el: HTMLElement, up: boolean) => {
    stopGlide(el);
    gestureMoved.current = false;
    userScrolling.current = true;
    wantsUp.current = up;
    anchorTurnId.current = null;
    // 停手的计时从下一帧算起：滚动事件在这一帧的 rAF 之前派发，机器忙、第一下滚动来得晚，
    // 也不会在它来之前就当成停手、把「往上读」清掉
    clearTimeout(scrollIdle.current);
    cancelAnimationFrame(idleFrame.current);
    idleFrame.current = requestAnimationFrame(markScrollActive);
  };
  const onClick = (e: React.MouseEvent) => {
    if (local.onClick(e)) return;
    const t = e.target as HTMLElement;
    if (t.closest(".code-wrap")) {
      codeWrap.set(!codeWrap.get());
      return;
    }
    const art = t.closest<HTMLElement>(".code-art");
    if (art) {
      void import("./ArtifactView").then((m) => m.previewCodeBlock(art, useC2.getState().current));
      return;
    }
    const b = t.closest(".code-copy");
    if (!b) return;
    const code = b.closest(".code")?.querySelector("code")?.textContent || "";
    navigator.clipboard.writeText(code).then(() => {
      b.textContent = "已复制";
      setTimeout(() => {
        b.textContent = "复制";
      }, 1500);
    });
  };

  return (
    <>
      {findRequest && closeFind && (
        <ChatFind
          key={findRequest.seed?.id}
          request={findRequest}
          items={items}
          box={box}
          leading={Number(hasMore) + Number(loading && !items.length && !!current) + (historyError && current ? 2 : 0)}
          hasMore={hasMore}
          loading={loading}
          loadOlder={loadOlderPage}
          continueOlder={continueFind}
          onClose={closeFind}
          onReveal={setFindStep}
          onJump={jumpToFind}
        />
      )}
      <div className={"chat-wrap" + (viewMode === "trace" ? " is-trace" : "")}>
        {local.overlay}
        <SelectionBar host={box} pick={answerPick} onQuote={quoteToComposer} onRemember={rememberPicked} />
        <div
          className="chat"
          ref={box}
          tabIndex={0}
          onClick={onClick}
          onContextMenu={local.onContextMenu}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) finishScroll();
          }}
          onScrollEnd={() => {
            if (gestureMoved.current) finishScroll();
          }}
          onKeyDown={(e) => {
            local.onKeyDown(e);
            if (e.defaultPrevented || (e.target as Element).closest("input, textarea, [contenteditable]")) return;
            if (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home") startScroll(e.currentTarget, true);
            else if (e.key === " " && e.target === e.currentTarget) startScroll(e.currentTarget, e.shiftKey);
            else if (e.key === "ArrowDown" || e.key === "PageDown" || e.key === "End")
              startScroll(e.currentTarget, false);
            else wantsUp.current = false;
          }}
          onWheel={(e) => {
            if (e.deltaY && !e.ctrlKey) startScroll(e.currentTarget, e.deltaY < 0);
          }}
          onTouchStart={(e) => {
            touchY.current = e.touches[0]?.clientY;
            wantsUp.current = false;
          }}
          onTouchMove={(e) => {
            const y = e.touches[0]?.clientY;
            if (y !== undefined && touchY.current !== undefined && y !== touchY.current)
              startScroll(e.currentTarget, y > touchY.current);
            touchY.current = y;
          }}
          onPointerDown={(e) => {
            wantsUp.current = false;
            if (e.pointerType === "mouse" && e.target === e.currentTarget) startScroll(e.currentTarget, true);
          }}
          onPointerUp={() => {
            wantsUp.current = false;
          }}
          onLoadCapture={(e) => {
            const row =
              e.target instanceof HTMLImageElement && e.target.closest<HTMLDivElement>(".row-skip[data-laid-out]");
            if (row) {
              delete row.dataset.laidOut;
              scheduleRowMeasure(row);
            }
          }}
          onScroll={(e) => {
            const el = e.currentTarget,
              top = el.scrollTop;
            if (pendingReading.current || top === lastTop.current) return;
            if (userScrolling.current) {
              gestureMoved.current = true;
              markScrollActive();
            }
            const upward = Math.max(0, top) < Math.max(0, lastTop.current);
            if (top < lastTop.current - 1) anchorTurnId.current = null;
            lastTop.current = top;
            // 往上滚时收掉视口以下的留白，看不见，也不影响位置
            if (pad.current > 0) settle();
            const atBottom = el.scrollHeight - top - el.clientHeight < 80;
            follow.current = anchorTurnId.current === null && atBottom;
            if (atBottom) setBelow(false);
            lastReading.current =
              follow.current || !col.current ? undefined : captureReading(el, col.current, shown.current);
            prevH.current = el.scrollHeight;
            if (
              wantsUp.current &&
              upward &&
              !follow.current &&
              lastReading.current &&
              top < el.clientHeight * 2 &&
              el.scrollHeight - pad.current - el.clientHeight >= 80
            ) {
              if (loadOlder(true)) wantsUp.current = false;
            }
          }}
        >
          <div className="col-clip">
            <div className="col" ref={col}>
              {hasMore && (
                <button type="button" className="more" disabled={loading} onClick={() => loadOlderPage()}>
                  {loading ? "加载中…" : "加载更早的内容"}
                </button>
              )}
              {loading && !items.length && current && (
                <div className="chat-loading" role="status">
                  正在加载对话…
                </div>
              )}
              {historyError && current && (
                <>
                  <div className="chat-loading" role="status">
                    {historyError}
                  </div>
                  <button type="button" className="more" onClick={() => reloadHistory()}>
                    重新加载
                  </button>
                </>
              )}
              <BusyCtx.Provider value={running}>
                {items.map((it) => (
                  <RowWrap
                    key={it.id}
                    item={it}
                    turnUser={it.k === "ai" ? turnUserById.get(it.id) : undefined}
                    span={ends.get(it.id)}
                    landed={it.k === "user" && it.id === landedId}
                    arrive={arrived.has(it.id)}
                    session={current}
                    rewindable={rewindable}
                    findStep={findRequest && findStep?.item.id === it.id ? findStep : undefined}
                  />
                ))}
              </BusyCtx.Provider>
              {running && <Working key={current} />}
              <LocalNote id={current} />
            </div>
          </div>
        </div>
        {below && (
          <button
            type="button"
            className="newbelow"
            onClick={() => {
              anchorTurnId.current = null;
              endUserScroll();
              lastReading.current = undefined;
              setPad(0);
              const el = box.current!;
              glideScroll(el, () => el.scrollHeight - el.clientHeight);
              follow.current = true;
              setBelow(false);
            }}
          >
            回到底部 ↓
          </button>
        )}
        {showTurnNav && <TurnNav scroller={box} onJump={jumpToTurn} />}
      </div>
    </>
  );
}

/** 照 DSH shared/format.ts formatHostDuration：不到一分钟写秒，再往上带分、带小时。 */
function formatWait(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600),
    m = Math.floor(total / 60) % 60,
    sec = total % 60;
  return `${h > 0 ? `${h}小时` : ""}${total >= 60 ? `${m}分` : ""}${sec}秒`;
}

/** 模型正在往外吐字（思考、回答）的事件。 */
const WRITING = new Set(["thinking_delta", "delta"]);
/** 一段思考或回答刚收尾：接下来多半是模型在写工具调用的参数，C2 要等参数写完才推 tool_call，中间收不到任何事件。 */
const DRAFTING = new Set(["thinking", "text"]);

/** 工具名 → 等待行里的动词。mcp__device__exec 这类只看最后一段。 */
function toolPhrase(raw: string): string {
  const n = raw.split("__").pop()!.toLowerCase();
  if (n.startsWith("desktop_")) return "正在操作鼠标键盘";
  if (/^(bash|exec|shell|run|job_output)/.test(n)) return "正在运行命令";
  if (/^(read|fs_read|read_bytes|notebookread)$/.test(n)) return "正在读文件";
  if (/^(edit|write|multiedit|fs_edit|fs_write|notebookedit)$/.test(n)) return "正在改文件";
  if (/^(grep|glob|ls|fs_search|fs_glob|fs_list)$/.test(n)) return "正在查找文件";
  if (/^(websearch|web_search)/.test(n)) return "正在搜索网页";
  if (/^(webfetch|browser_)/.test(n)) return "正在看网页";
  if (/(screen_capture|screenshot)/.test(n)) return "正在截屏";
  if (/^(todowrite|todo)/.test(n)) return "正在更新待办";
  if (/^(ask_user|askuserquestion)$/.test(n)) return "等你回答";
  if (/^(present_plan|exitplanmode)$/.test(n)) return "等你看计划";
  return "正在调用工具";
}

/** 安静太久时的小标签：灰 = 只是久，黄 = 有点久，红 = 多半卡了。 */
type WaitBadge = { text: string; tone: "" | "slow" | "warn" } | null;

/**
 * DSH chat-wait：等待圆点四种走法（WaitDots）+ 动态文案（150ms 换词）+ 计时 + 状态小标签。
 *  - 计时从这一轮开始算（用户发出那一刻），格式照 formatHostDuration（7分56秒）。
 *  - 文案按最近的事件分：刚发出 / 思考 / 写回答 / 写工具参数 / 各类工具 / 子任务 / 看结果 / 排队。
 *  - 轮到模型却一直没出声，不再一过门槛就喊「暂未响应」：思考摘要是一段段推的，中间常隔几十秒，
 *    关了思考摘要更是整段想完才出声。所以分三档：过门槛（本会话平均首字时间两倍，最少 10 秒）只标灰色「想得比较久」，
 *    2 分钟黄色「很久没出声」，5 分钟才红色「可能卡住了」。
 *  - 工具在跑、写长参数时标出这一步已经多久，不算超时。
 */
const Working = memo(function Working() {
  const { lastKind, lastActivity, current, liveKind, liveName, agents, lastUserAt } = useC2(
    useShallow((s) => {
      const items = s.items;
      let liveKind: "" | "agent" | "tool" | "think" = "";
      let liveName = "";
      let agents = 0;
      const last = items[items.length - 1];
      if (last?.k === "steps" && !last.closed) {
        for (const st of last.steps) {
          if (st.k === "agent" && st.running) agents++;
          if (!liveKind && (("live" in st && st.live) || ((st.k === "agent" || st.k === "cc") && st.running))) {
            liveKind =
              st.k === "agent" ? "agent" : st.k === "tool" || st.k === "cc" ? "tool" : st.k === "think" ? "think" : "";
            if (st.k === "tool" || st.k === "cc") liveName = st.name;
          }
        }
      }
      let lastUserAt = 0;
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        if (it.k === "user") {
          lastUserAt = it.at;
          break;
        }
      }
      return {
        lastKind: s.lastKind,
        lastActivity: s.lastActivity,
        current: s.current,
        liveKind,
        liveName,
        agents,
        lastUserAt,
      };
    }),
  );
  const [mountedAt] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);

  const hasLiveStep = !!liveKind;
  const quietMs = now - lastActivity;
  const drafting = !hasLiveStep && DRAFTING.has(lastKind) && quietMs >= 1000;
  const waitingModel = !hasLiveStep && MOVE_TO_MODEL.has(lastKind) && !WRITING.has(lastKind);
  const justSent = quietMs < 2500;

  const phrase = useMemo(() => {
    if (liveKind === "agent") return agents > 1 ? `正在指挥 ${agents} 个子任务` : "正在指挥子任务";
    if (liveKind === "tool") return toolPhrase(liveName);
    if (liveKind === "think") return "正在思考";
    if (drafting) return "正在写工具参数";
    if (lastKind === "queued") return "排队中";
    if (lastKind === "thinking_delta") return "正在思考";
    if (lastKind === "tool_call") return "正在调用工具";
    if (lastKind === "delta") return "正在写回答";
    if (lastKind === "tool_result" || lastKind === "step_done") return "正在看结果";
    if (lastKind === "tool_error") return "工具出错，正在调整";
    if (lastKind === "agent_done") return "正在汇总子任务";
    if (lastKind === "answer") return "收到回答，继续";
    if (lastKind === "compaction") return "压缩完，继续";
    if ((lastKind === "user" || lastKind === "send") && justSent) return "已发出";
    return "正在思考";
  }, [liveKind, liveName, agents, drafting, lastKind, justSent]);

  const margin = overtimeMargin(current);
  const badge: WaitBadge = (() => {
    if (lastKind === "queued") return { text: "正在排队", tone: "slow" };
    // 工具在跑 / 在写长参数：只告诉这一步多久了（子任务一直有输出，安静时长不代表这一步的时长，不标）
    if (liveKind === "tool" && quietMs >= 15_000) {
      if (/^(ask_user|askuserquestion|present_plan|exitplanmode)$/i.test(liveName.split("__").pop()!)) return null;
      return { text: `这一步 ${formatWait(quietMs)}`, tone: "" };
    }
    if (drafting && quietMs >= 20_000) return { text: "参数较长", tone: "" };
    if (!waitingModel || quietMs < margin) return null;
    // 黄红两档把「多久没动静」写出来：它按上一个事件算，不是整轮的计时，免得看成整轮超时
    if (quietMs >= 5 * 60_000) return { text: `${formatWait(quietMs)}没动静，可能卡住了`, tone: "warn" };
    if (quietMs >= 2 * 60_000) return { text: `${formatWait(quietMs)}没动静`, tone: "slow" };
    return { text: "想得比较久", tone: "" };
  })();

  // 「模型正在输出」：有正在跑的步骤，或刚刚（800ms 内）来过事件。从输出落回安静那一刻，圆点换走法。
  const [streamingNow, setStreamingNow] = useState(false);
  useEffect(() => {
    if (!lastActivity) return;
    setStreamingNow(true);
    const t = window.setTimeout(() => setStreamingNow(false), 800);
    return () => clearTimeout(t);
  }, [lastActivity]);
  const outputting = streamingNow || hasLiveStep;

  // 这一轮从最后一条用户消息算起；切到一个正在跑的对话时也不会从 0 重新数
  const turnStart = lastUserAt ? Math.min(lastUserAt * 1000, mountedAt) : mountedAt;

  return (
    <div className="working" role="status" aria-live="polite">
      <WaitDots outputting={outputting} />
      <span className="wait-phrase">
        <SwapText text={phrase} sweep />
      </span>
      <span className="wait-clock">{formatWait(Math.max(1000, now - turnStart))}</span>
      {badge && (
        <span
          className={"wait-badge" + (badge.tone ? " " + badge.tone : "")}
          title={badge.tone === "warn" ? "从上一个动静算起 5 分钟没收到任何东西，可以点停止后重发" : undefined}
        >
          {badge.text}
        </span>
      )}
    </div>
  );
});

/* 轮次导航（照 DSH turn-nav.ts / turn-nav-jump.ts）：一条刻度轨，一轮一道短线；指针碰到轨就原地展开整张卡片，
   每行的短线正好压在轨上的刻度上。轨最多露 10 轮（240px），多了轨和卡片列表同步滚，两端淡出。Alt+↑/↓ 逐轮跳。 */
const TURN_PITCH = 24;
const TURN_STEER_INSET = 8;
const TURN_KEY_REPEAT_MS = 1200;
const TURN_CLOSE_MS = 100;

function turnLabel(text: string, i: number): string {
  const sp = splitMessage(text);
  const line = sp.rest
    .split("\n")
    .map((s) => s.trim())
    .find(Boolean);
  if (!line && sp.attachments.length)
    return (
      "附件：" +
      sp.attachments
        .map((a) => a.name)
        .join("、")
        .slice(0, 200)
    );
  if (!line && sp.uploads.length)
    return (
      "文件：" +
      sp.uploads
        .map((p) => p.slice(p.lastIndexOf("/") + 1))
        .join("、")
        .slice(0, 200)
    );
  return line ? line.slice(0, 200) : `第 ${i + 1} 轮`;
}

function holdsDraft(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.tagName === "SELECT") return true;
  if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return t.value.length > 0;
  if (t.isContentEditable) return (t.textContent ?? "").length > 0;
  return false;
}

const TurnNav = memo(function TurnNav({
  scroller,
  onJump,
}: {
  scroller: React.RefObject<HTMLDivElement | null>;
  onJump: (id: number) => void;
}) {
  const items = useC2((s) => s.items);
  const pos = useUiPrefs((s) => s.turnNavPosition);
  // 保持用户轮次数组引用稳定：AI 流式输出期间 items 每帧变化，但 user 条目不变，避免反复解绑滚动监听和全量量位置
  const prevUsers = useRef<Extract<Item, { k: "user" }>[]>([]);
  const users = useMemo(() => {
    const next = items.filter((i): i is Extract<Item, { k: "user" }> => i.k === "user");
    const prev = prevUsers.current;
    if (next.length === prev.length && next.every((u, i) => u === prev[i])) return prev;
    prevUsers.current = next;
    return next;
  }, [items]);
  const labels = useMemo(() => users.map((u, i) => turnLabel(u.text, i)), [users]);
  const n = users.length;
  const right = pos === "right-center";
  const railRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const activeRef = useRef(0);
  const [open, setOpen] = useState(false);
  const [railH, setRailH] = useState(0);
  const [offset, setOffsetState] = useState(0);
  const offsetRef = useRef(0);
  const closeTimer = useRef<number | undefined>(undefined);
  const keyJump = useRef<{ at: number; idx: number } | null>(null);
  const most = Math.max(0, n * TURN_PITCH - railH);

  const setOffset = useCallback(
    (v: number) => {
      const next = Math.round(Math.min(Math.max(v, 0), most));
      offsetRef.current = next;
      setOffsetState(next);
    },
    [most],
  );

  // 正在读的那轮：轮的顶边过了对话区顶部 80px 就算到了它
  useEffect(() => {
    const el = scroller.current;
    if (!el || n < 2) return;
    let raf = 0;
    const sync = () => {
      raf = 0;
      const top = el.getBoundingClientRect().top + 80;
      let cur = 0;
      users.forEach((u, i) => {
        const node = el.querySelector<HTMLElement>(`[data-turn="${u.id}"]`);
        if (node && node.getBoundingClientRect().top <= top) cur = i;
      });
      activeRef.current = cur;
      setActive(cur);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(sync);
    };
    sync();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scroller, users, n]);

  // 轨的实际高度：n×24 被 max-height（对话区 - 64px，最多 240px）截住
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const measure = () => setRailH(rail.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(rail);
    return () => ro.disconnect();
  }, [n]);

  // 跟读：当前那轮不在轨的可见段里（离两端各留一行）就把它滚到中间；卡片开着时由卡片自己滚
  useEffect(() => {
    if (open || railH <= 0) return;
    const top = active * TURN_PITCH;
    const off = offsetRef.current;
    if (top >= off + TURN_PITCH && top + TURN_PITCH * 2 <= off + railH) return;
    setOffset(top - (railH - TURN_PITCH) / 2);
  }, [active, open, railH, n, setOffset]);

  // 卡片叠在轨上：行的短线落在刻度的位置，列表高度 = 轨高，滚动位置 = 轨的偏移
  useLayoutEffect(() => {
    if (!open) return;
    const rail = railRef.current;
    const card = cardRef.current;
    const list = listRef.current;
    const frame = rail?.offsetParent as HTMLElement | null;
    if (!rail || !card || !list || !frame) return;
    const r = rail.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    const cs = getComputedStyle(card);
    const bw = parseFloat(cs.borderTopWidth) || 0;
    const pad = parseFloat(cs.paddingTop) || 0;
    const zoom = r.height / rail.offsetHeight || 1;
    if (right) {
      card.style.left = "auto";
      card.style.right = `${(f.right - r.right) / zoom - frame.clientLeft - bw - pad}px`;
    } else {
      card.style.right = "auto";
      card.style.left = `${(r.left - f.left) / zoom - frame.clientLeft - bw - pad}px`;
    }
    card.style.top = `${(r.top - f.top) / zoom - frame.clientTop - bw - pad}px`;
    list.style.height = `${r.height / zoom}px`;
    list.scrollTop = offsetRef.current;
  }, [open, right, railH]);

  // Alt+↑/↓：输入框里有草稿、或者弹窗在前面时不抢；连按 1.2 秒内从上一次跳到的那轮接着走
  useEffect(() => {
    if (n < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (holdsDraft(e.target) || inTerminal(e.target)) return;
      if (document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]')) return;
      if (!railRef.current || railRef.current.offsetParent === null) return;
      const now = performance.now();
      const last = keyJump.current;
      const from = last && now - last.at < TURN_KEY_REPEAT_MS ? last.idx : activeRef.current;
      const to = e.key === "ArrowDown" ? (from < 0 ? 0 : from + 1) : from - 1;
      e.preventDefault();
      if (to < 0 || to >= n) return;
      keyJump.current = { at: now, idx: to };
      onJump(users[to].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [n, users, onJump]);

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  const show = () => {
    window.clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const hide = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), TURN_CLOSE_MS);
  };
  // 指针停在刻度那一列上下移动时，列表跟着指针滚（离两端各留 8px 才到头）
  const steer = (e: React.PointerEvent) => {
    const rail = railRef.current;
    const list = listRef.current;
    if (!rail || !list || most <= 0) return;
    const r = rail.getBoundingClientRect();
    if (right ? e.clientX < r.left : e.clientX > r.right) return;
    const inset = TURN_STEER_INSET * (r.height / rail.offsetHeight || 1);
    const share = Math.min(Math.max((e.clientY - r.top - inset) / (r.height - inset * 2), 0), 1);
    list.scrollTop = Math.round(share * most);
  };

  if (n < 2) return null;
  return (
    <>
      <div
        ref={railRef}
        className="turn-rail"
        data-pos={pos}
        data-open={open || undefined}
        data-fade-top={offset > 0 || undefined}
        data-fade-bottom={offset < most || undefined}
        style={{ height: n * TURN_PITCH }}
        aria-hidden
        onPointerEnter={show}
      >
        <div className="turn-rail-track" style={{ transform: `translateY(${-offset}px)` }}>
          {users.map((u, i) => (
            <span
              key={u.id}
              className="turn-rail-mark"
              style={{ top: i * TURN_PITCH }}
              data-current={i === active || undefined}
            />
          ))}
        </div>
      </div>
      <nav
        ref={cardRef}
        className="turn-card"
        data-pos={pos}
        data-open={open}
        aria-label="对话轮次导航"
        onMouseEnter={show}
        onMouseLeave={hide}
        onPointerMove={steer}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
      >
        <div ref={listRef} className="turn-card-list" onScroll={(e) => setOffset(e.currentTarget.scrollTop)}>
          {users.map((u, i) => (
            <button
              key={u.id}
              type="button"
              className="turn-card-row"
              data-current={i === active || undefined}
              aria-current={i === active || undefined}
              onClick={() => onJump(u.id)}
            >
              <span className="turn-card-dash" aria-hidden />
              <span className="turn-card-text">{labels[i]}</span>
            </button>
          ))}
        </div>
      </nav>
    </>
  );
});
