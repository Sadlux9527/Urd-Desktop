// 浮动输入框：自动增高、Enter 发送 / Shift+Enter 换行、Esc 停止、↑↓ 翻历史、Ctrl+R 搜历史、粘贴或拖入图片；
// 弹出补全：开头的 / 是命令（内置 + 项目命令 + 技能），@ 是项目文件，; 是片段；开头的 ! 在项目文件夹跑命令。
// 底栏：项目文件夹（只对新对话）、模型、思考强度、计划模式、发送 / 停止。吉祥物站在上沿。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isEmbedded, transport } from "../bridge";
import { CODE_REVIEW_PROMPT } from "../devflow";
import { clearGoal, fmtSince, runGoal, useGoal } from "../goal";
import { cloudOn, convCloud, folderOf, useC2 } from "../store";
import { REWIND_MOVED } from "../store/connection";
import { useUiPrefs } from "../ui-prefs";
import { asDraftImg, draftBucketOf, useDrafts, type DraftImg } from "../drafts";
import {
  addUpload,
  dropUpload,
  retryUpload,
  scopeUploads,
  uploadsState,
  useUploads,
  type Upload,
} from "../cloud/upload";
import { FILES_MARK, sz } from "../cloud/steps";
import { crawl, customCommands, expandCustom, matchFiles } from "../cli";
import { CheckIcon, CloseIcon, EnterIcon, FileIcon, TargetIcon } from "./icons";
import { Mascot, useAttentionPrefs } from "./Mascot";
import { useCorePrompt } from "./CoreConn";
import { useSendBackEarly } from "./Cloud";
import { Outbox } from "./Outbox";
import { ask, choose, tell } from "./ui";
import { armFlight, disarmFlight } from "../send-flight";
import { attachCaret } from "../caret";
import { contextScale } from "../ctx-stats";
import {
  AgentChip,
  AgentChoicePicker,
  ContextRing,
  EffortPicker,
  FolderPicker,
  MODELS,
  ModelPicker,
  PermPicker,
  PlaceChip,
  PlusMenu,
  ReplyChip,
} from "./ComposerControls";
import * as native from "../native";
import {
  ACCEPT_EXTS,
  IMAGE_LIMIT,
  SEND_LIMIT,
  books,
  decks,
  extract,
  kindOf,
  newId,
  ocrPending,
  pageList,
  pagesToAttach,
  renderPages,
  runOcr,
  slideImages,
  unsupportedHint,
  type Att,
} from "../attach/extract";
import { clipboardFiles, IMAGE_BYTES, IMAGE_MIME, IMAGE_TYPES, shrinkToSend } from "../attach/image";
import { pasteWantsText } from "../attach/paste";
import { atPath, baseName, extOf, keys } from "../paths";
import { buildBlock, isQuote, joinMessage, splitMessage, type SentAttachment } from "../attach/format";
import { attachmentBlocks, blindPages, composeMessage, ownPictures } from "../attach/outgoing";
import { RewindBar, useRewindRestore } from "./RewindRestore";
import { AttachCard, PickedCard, SentAttachments, fmtChars } from "./Attach";
import { useProjectCards } from "../project/cards";
import { pickScopeKey, removePickedCard, updatePickedCard, usePickedCards } from "../pick";
import { hasRichMarkdown, md } from "../markdown";
import { fuzzy } from "../fuzzy";
import { useEscStop } from "../esc-stop";
import {
  agentFixedTip,
  agentForNew,
  agentName,
  agentsOn,
  isOtherAgent,
  mentionOf,
  replyFor,
  replySent,
  useAgents,
  withMention,
} from "../cloud/agents";
import { useClaudeModels } from "../cloud/claude-models";

const dropData = (id: string) => {
  books.delete(id);
  decks.delete(id);
};

const base = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;
const HIST_KEY = "c2-refresh-history";
const HIST_MAX = 300;
const fmtTok = (n: number) =>
  n >= 1_000_000
    ? (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M"
    : n >= 1000
      ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k"
      : String(n);
/** 点名另一个助手来答：@名字 放在整条消息最前面 */
const named = (replyTo: string | null, body: string) => (replyTo ? withMention(replyTo, body) : body);
const UP_HELD = "有文件没传上去，消息还没发送。点文件上的「重试」，或去掉它，再发送。";

/** 一个正在传到云端容器的文件：名字、进度，没传上去时可以重试，× 去掉。 */
function UploadChip({ u }: { u: Upload }) {
  const pct = u.size ? Math.floor((u.sent / u.size) * 100) : 0;
  return (
    <div
      className={"upchip" + (u.state === "error" ? " is-err" : u.state === "done" ? " is-done" : "")}
      data-up={u.state}
      title={u.state === "error" ? u.error : u.state === "done" ? u.remote : u.path || u.name}
    >
      <FileIcon size={14} className="upchip-ic" />
      <span className="upchip-name">{u.name}</span>
      <span className="upchip-st" role="status">
        {u.state === "done" ? (
          <>
            {sz(u.size)} <CheckIcon size={12} />
          </>
        ) : u.state === "error" ? (
          "没传上去"
        ) : u.state === "waiting" ? (
          "等待中"
        ) : (
          `${pct}% · ${sz(u.size)}`
        )}
      </span>
      {u.state === "sending" && (
        <progress className="upchip-bar" max={100} value={pct} aria-label={`${u.name} 上传进度`} />
      )}
      {u.state === "error" && (
        <button type="button" className="upchip-retry" onClick={() => retryUpload(u.id)}>
          重试
        </button>
      )}
      <button type="button" className="upchip-x" aria-label={`去掉 ${u.name}`} onClick={() => dropUpload(u.id)}>
        <CloseIcon size={12} />
      </button>
    </div>
  );
}

const fmtSec = (ms: number) =>
  ms < 1000
    ? `${ms}ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)}s`
      : `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;

/** 新界面自己处理的命令；其余（/compact 和项目命令）交给 Claude Code。 */
const SLASH: [string, string][] = [
  ["/compact", "压缩上下文：把前面的对话浓缩成摘要，省 token"],
  ["/clear", "新对话"],
  ["/new", "新对话"],
  ["/context", "上下文用量"],
  ["/plan", "切换计划模式（先出方案、确认后再动手）"],
  ["/model", "切换模型：/model opus | sonnet | haiku | fable | default"],
  ["/mcp", "打开 MCP 扩展设置与状态"],
  ["/memory", "编辑长期指令（全局 CLAUDE.md）"],
  ["/cost", "查看账号与用量统计"],
  ["/settings", keys("打开设置中心（Cmd+,）")],
  ["/code-review", "审查当前项目最近改动并生成可跳转审查卡片"],
  [
    "/goal",
    "定一个完成条件，Claude 一直干到满足为止：/goal <条件> · /goal 看状态 · /goal clear 取消（同一时间只跑一个）",
  ],
  ["/btw", keys("旁路提问（Cmd+;）：带当前摘要开临时对话问一句")],
  ["/ref", "引用其他对话记录或跨对话发消息"],
  ["/help", "命令和快捷键"],
];
/** 只有 C2 Cloud 才有的命令 */
const CLOUD_SLASH: [string, string][] = [["/handoff", "接力：写一份交接摘要，带着它开新对话"]];
/** Claude Code 自己的命令：其他助手的对话里没有（cloud/agents.ts） */
const CLAUDE_SLASH = new Set(["/compact", "/goal"]);
const slashFor = (cloud: boolean, agent = "") => {
  const all = cloud ? [...CLOUD_SLASH, ...SLASH] : SLASH;
  return agent ? all.filter(([c]) => !CLAUDE_SLASH.has(c)) : all;
};
const helpFor = (cloud: boolean, agent = "") =>
  slashFor(cloud, agent)
    .map(([c, d]) => `${c}  ${d}`)
    .join("\n") +
  "\n\n! 开头：在项目文件夹里跑命令，输出附在下一条消息里\n@ 文件名：提到项目里的文件\n; 片段名：插入 C2 设置里的片段\n↑↓ 翻历史 · Ctrl+R 搜历史 · Shift+Tab 计划模式 · 连按两次 Esc 停止";

type Opt = { v: string | null; n: string; d: string };
type Pop = {
  kind: "slash" | "at" | "snip" | "hist";
  start: number;
  word: string;
  items: Opt[];
  idx: number;
  navigated?: boolean;
};

function ctxNote(n: number, compactedFrom: number | null) {
  const k = (x: number) =>
    x >= 1_000_000 ? (x / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M" : Math.round(x / 1000) + "k";
  if (compactedFrom !== null)
    return `上下文刚压缩过（压缩前约 ${k(compactedFrom)}）。压缩后的用量要等这一轮结束、或下一条消息回完才报上来。`;
  if (!n) return "这段对话还没有用量数据，发一条消息后再看。";
  const c = contextScale(n, useC2.getState().ccValues);
  return `上下文约 ${k(n)}，占 ${k(c.limit)} 的 ${c.pct}%。${c.note}想早点省 token，可以先用 /compact。`;
}

/** 光标所在的词：开头的 /（后面没有别的内容）、@、;（有片段时）。 */
function wordAt(v: string, at: number, snippets: boolean): { start: number; w: string; kind: Pop["kind"] } | null {
  const start = Math.max(v.lastIndexOf(" ", at - 1), v.lastIndexOf("\n", at - 1)) + 1;
  const w = v.slice(start, at);
  if (w.startsWith("@")) return { start, w, kind: "at" };
  if (w.startsWith(";") && snippets) return { start, w, kind: "snip" };
  if (start === 0 && w.startsWith("/") && !v.slice(at).trim()) return { start, w, kind: "slash" };
  return null;
}

const TODOS_KEY = "c2-refresh-todos-closed";
const closedTodos = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(TODOS_KEY) || "{}");
  } catch {
    return {};
  }
};

/** 输入框上方的任务清单。停下以后还有没勾的，可以手动关掉；关的是这一份清单，Claude 之后改了它会再出来。 */
function TodoBar({
  session,
  todos,
  running,
}: {
  session: string;
  todos: { content: string; status: string; activeForm?: string }[];
  running: boolean;
}) {
  const [closed, setClosed] = useState(closedTodos);
  const left = todos.filter((x) => x.status !== "completed").length;
  const sig = JSON.stringify(todos.map((x) => [x.content, x.status]));
  if (!left || closed[session] === sig) return null;
  const now = todos.find((x) => x.status === "in_progress");
  const close = () => {
    const { [session]: _, ...rest } = closedTodos();
    const next = Object.fromEntries([...Object.entries(rest).slice(-49), [session, sig]]);
    try {
      localStorage.setItem(TODOS_KEY, JSON.stringify(next));
    } catch {
      /* */
    }
    setClosed(next);
  };
  return (
    <div className="todos">
      <details>
        {/* 这一轮已经结束还有没勾掉的：不能再写「正在…」，写停在哪一项 */}
        <summary>
          任务 {todos.length - left}/{todos.length}
          {running
            ? now
              ? ` · ${now.activeForm || now.content}`
              : ""
            : now
              ? ` · 已停，停在「${now.content}」`
              : ` · 已停，还有 ${left} 项没勾`}
        </summary>
        <ol>
          {todos.map((x, i) => (
            <li key={i} className={x.status}>
              {x.content}
            </li>
          ))}
        </ol>
      </details>
      {!running && (
        <button type="button" className="act" onClick={close} title="关掉这份清单，有新进度会再显示">
          关闭
        </button>
      )}
    </div>
  );
}

/** 输入框随内容长高。支持 field-sizing 的引擎（WebKit 26.2、WebView2 123 起）由样式自己长高，不用每次按键强制排版。
 *  旧引擎用脚本量，最高到样式里的 max-height：量之前把外框钉在现在的高度，输入框缩回一行去量的那一下只在框里，
 *  不然对话区会跟着变高，停在最底下时浏览器收回滚动位置，每打一个字对话就往下掉一截。分屏的输入框也用这个。
 *  框变宽变窄（换对话宽度、拖窗口、开关侧栏）折行跟着变，也重量一次 */
export function useGrowFallback(ta: React.RefObject<HTMLTextAreaElement | null>, text: string) {
  useEffect(() => {
    if (ta.current && !CSS.supports("field-sizing", "content")) growToFit(ta.current);
  }, [ta, text]);
  useEffect(() => {
    const el = ta.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== w) {
        w = el.clientWidth;
        growToFit(el);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ta]);
}
function growToFit(el: HTMLTextAreaElement) {
  const frame = el.parentElement;
  if (!frame) return;
  frame.style.height = `${frame.offsetHeight}px`;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, parseFloat(getComputedStyle(el).maxHeight) || Infinity) + "px";
  frame.style.height = "";
}

export function Composer({ home }: { home?: boolean }) {
  const s = useC2(
    useShallow((s) => {
      const cur = s.sessions.find((c) => c.id === s.current);
      return {
        current: s.current,
        model: s.model,
        effort: s.effort,
        folder: s.folder,
        noFolder: s.noFolder,
        prefs: s.prefs,
        planBy: s.planBy,
        conn: s.conn,
        running: !!cur?.running,
        todos: s.todos,
        consents: s.consents.length,
        rewind: s.rewind,
        shell: s.shell,
        context: s.context,
        compactedFrom: s.compactedFrom,
        stats: s.stats,
        where: folderOf(s),
        draftInsert: s.draftInsert,
        agent: isOtherAgent(cur) ? cur!.agent! : "",
        newPlace: s.newPlace,
      };
    }),
  );
  const { composerMarkdown, composerMdFolded } = useUiPrefs(
    useShallow((st) => ({
      composerMarkdown: st.composerMarkdown,
      composerMdFolded: st.composerMdFolded,
    })),
  );
  const { setComposerMdFolded } = useUiPrefs.getState();
  const {
    send,
    stop,
    setPick,
    togglePlan,
    localNote,
    runShell,
    dropShell,
    cancelRewind,
    createWorktree,
    pickWorkspace,
  } = useC2.getState();
  const attn = useAttentionPrefs();
  const corePrompt = useCorePrompt();
  // 按「账号 + 会话」隔离草稿正文、待发附件、图片与回退带回卡片，跨首页/对话/分屏共享同一响应式存储
  const draftScope = `${s.prefs.active || ""}::${s.current || "__new__"}`;
  const draftScopeRef = useRef(draftScope);
  draftScopeRef.current = draftScope;
  const curDraft = useDrafts(draftBucketOf(draftScope));
  const text = curDraft.text;
  const imgs = curDraft.imgs;
  const atts = curDraft.atts;
  const carried = curDraft.carried;
  const setTextFor = (scope: string, u: string | ((prev: string) => string)) => useDrafts.getState().setText(scope, u);
  const setImgsFor = (scope: string, u: DraftImg[] | ((arr: DraftImg[]) => DraftImg[])) =>
    useDrafts.getState().setImgs(scope, u);
  const setAttsFor = (scope: string, u: Att[] | ((arr: Att[]) => Att[])) => useDrafts.getState().setAtts(scope, u);
  const setCarriedFor = (scope: string, u: SentAttachment[] | ((arr: SentAttachment[]) => SentAttachment[])) =>
    useDrafts.getState().setCarried(scope, u);
  const setText = (u: string | ((prev: string) => string)) => setTextFor(draftScopeRef.current, u);
  const setImgs = (u: DraftImg[] | ((arr: DraftImg[]) => DraftImg[])) => setImgsFor(draftScopeRef.current, u);
  const setAtts = (u: Att[] | ((arr: Att[]) => Att[])) => setAttsFor(draftScopeRef.current, u);
  const setCarried = (u: SentAttachment[] | ((arr: SentAttachment[]) => SentAttachment[])) =>
    setCarriedFor(draftScopeRef.current, u);
  const pickScope = pickScopeKey(s.prefs.active, s.where, s.current);
  const picked = usePickedCards(pickScope);
  // 输入框里的图片和点选截图先占名额，剩下的给附件
  const ownPics = imgs.length + picked.filter((p) => p.withImage && p.png).length;
  const picPlan = pagesToAttach(atts, ownPics);
  const planned = (id: string) => (picPlan.pages[id]?.length ?? 0) + (picPlan.slides[id] ?? 0);
  const hasAtt = atts.length > 0 || carried.length > 0 || picked.length > 0;
  // C2 Cloud：云端对话的文件先传到容器，消息里写它在哪；传完才发
  const cloudAcct = useC2(cloudOn);
  const cloudConv = useC2(convCloud);
  const newAgent = useAgents(() => (s.current ? null : agentForNew(cloudAcct)));
  // 已开始的对话里左边有「回答：…」按钮时，右边不再重复放一个写着助手名的按钮
  const replyShown = useAgents((st) => cloudAcct && !!s.current && agentsOn(st.state));
  // 这个对话存在本机，要先送回云端，可后台正在搬别的
  const queuedMove = useC2(
    (st) => !!st.convMove && st.convMove.id !== st.current && !!st.sessions.find((c) => c.id === st.current)?.local,
  );
  const ups = useUploads(useShallow((st) => scopeUploads(st.list, draftScope)));
  const upState = uploadsState(ups);
  const reading = atts.some((a) => a.status === "reading");
  const holdFor = useRef<{ scope: string; ocr: boolean } | null>(null); // 等上传、附件提取或 OCR 完成再发
  const ocring = atts.some(ocrPending);
  const [held, setHeld] = useState(0); // 选的时候可能刚好识别完了，再看一遍
  // 项目卡片：新对话带上约定和决定，打字时检索固定资料（阶段 3）
  const pc = useProjectCards(s.where, !s.current && !s.rewind, text);
  const projBlocks = pc.cards.map((c) => ({ text: c.raw }));
  const hasCards = hasAtt || pc.cards.length > 0;
  const hasContent = !!text.trim() || imgs.length > 0 || hasCards || ups.length > 0;
  useSendBackEarly(s.current, hasContent);
  const [drop, setDrop] = useState(false);
  const fileDragDepth = useRef(0);
  const [sending, setSending] = useState(false);
  const rr = useRewindRestore({ current: s.current, account: s.prefs.active, where: s.where, rewind: s.rewind });
  // 发出去到清空之间：草稿已经交给飞行替身，输入框里那份字先藏起来
  // 准备得久（存快照、送回云端）就放出来，不然像是字没了
  const [launching, setLaunching] = useState(false);
  const [pop, setPop] = useState<Pop | null>(null);
  const popBox = useRef<HTMLDivElement>(null);
  // 方向键、Ctrl+R 换了选中项：列表跟着滚，选中的那项留在眼前
  useEffect(() => {
    popBox.current?.querySelector(".opt.cur")?.scrollIntoView({ block: "nearest" });
  }, [pop?.idx, pop?.items]);
  /** 从这里重来时从那条消息里带回来的卡；取消时只去掉它们 */
  const rwCarried = useRef<Set<SentAttachment>>(new Set());
  /** 点「从这里重来」之前输入框里没发的字：取消、或重来发出去以后放回原处 */
  const rwDraft = useRef<{ scope: string; text: string } | null>(null);
  const rwOn = useRef(false);
  const restoreRwDraft = () => {
    const saved = rwDraft.current;
    // 还在重来里、或那条重来的字还没清掉：等清了再放，不盖别的字
    if (!saved || useC2.getState().rewind || draftBucketOf(saved.scope)(useDrafts.getState()).text) return;
    rwDraft.current = null;
    if (saved.text) setTextFor(saved.scope, saved.text);
  };
  const goal = useGoal((g) => g.goal);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!goal) return;
    setClock(Date.now());
    const t = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [goal]);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const hist = useRef<string[]>(
    (() => {
      try {
        return JSON.parse(localStorage.getItem(HIST_KEY) || "[]");
      } catch {
        return [];
      }
    })(),
  );
  const histAt = useRef(-1);
  const histDraft = useRef("");
  const histBefore = useRef("");
  const caret = useRef<number | [number, number] | null>(null); // 下一次渲染后把光标或选区放到这里
  const popSeq = useRef(0);
  const popBlur = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const plan = !!s.planBy[s.current || ""];
  const bang = text.startsWith("!") && !imgs.length && !hasAtt && !ups.length;
  const escStop = useEscStop(s.running && !bang, s.current, stop);

  useGrowFallback(ta, text);
  useLayoutEffect(() => {
    setPop(null);
    histAt.current = -1;
    return () => {
      popSeq.current++;
      clearTimeout(popBlur.current);
    };
  }, [draftScope, s.where]);
  useEffect(() => {
    ta.current?.focus();
  }, [draftScope]);
  useLayoutEffect(() => {
    const el = ta.current;
    if (el && caret.current != null) {
      if (Array.isArray(caret.current)) el.setSelectionRange(caret.current[0], caret.current[1]);
      else el.selectionStart = el.selectionEnd = caret.current;
      caret.current = null;
    }
    drawn.current?.queue();
  }, [text, s.current]);
  // 画出来的光标（换位置时滑过去）
  const drawn = useRef<ReturnType<typeof attachCaret> | null>(null);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    const c = attachCaret(el);
    drawn.current = c;
    return () => {
      c.dispose();
      drawn.current = null;
    };
  }, []);
  // 点了「从这里重来」：把那条消息放进输入框，并重置恢复文件勾选 + 查找该轮对应的工作区快照
  // 带附件的消息：附件块变回卡片，输入框里只放打的字
  useEffect(() => {
    if (!s.rewind) {
      rwOn.current = false;
      rr.clear();
      restoreRwDraft();
      return;
    }
    // 分叉：框里的字和图不动，只收掉重来那几样。先点了重来再点分叉：带回来的旧提问换回原来的草稿
    if (s.rewind.fork) {
      rr.reset();
      if (rwOn.current) {
        const saved = rwDraft.current;
        rwOn.current = false;
        rwDraft.current = null;
        dropRwCarried(saved?.text ?? "");
      }
      ta.current?.focus();
      return;
    }
    // 重来里又换了一条：框里已经是带回来的字，还留最早那份草稿
    if (!rwOn.current) rwDraft.current = { scope: draftScopeRef.current, text };
    rwOn.current = true;
    rr.reset();
    const sp = splitMessage(s.rewind.text);
    // 换掉上一次重来带回来的，刚引用进来的留着
    const mine = (l: SentAttachment[]) => l.filter((c) => isQuote(c) && !rwCarried.current.has(c));
    rwCarried.current = new Set(sp.attachments);
    setCarried((l) => [...sp.attachments, ...mine(l)]);
    put([sp.rest, sp.tail].filter(Boolean).join("\n\n"));
    ta.current?.focus();
    return rr.lookup(s.where, s.rewind);
  }, [s.rewind?.seq]); // 依赖故意没列全
  // 放进来的字的说明：字清掉（发出）或换了对话就没了
  const [tip, setTip] = useState<{ scope: string; text: string } | null>(null);
  useEffect(() => {
    if (!text.trim()) setTip(null);
  }, [text]);
  // 从右侧文件面板点「加到输入框（@路径）」时插入到光标处
  useEffect(() => {
    if (!s.draftInsert) return;
    const { text: ins, images, lost, note, replace, select } = s.draftInsert;
    useC2.setState({ draftInsert: null }); // 用过就清：之后新挂上的输入框不会再放一遍
    if (note) setTip({ scope: draftScope, text: note });
    if (lost !== undefined) {
      // 只贴了新图、挂了附件也算占着：不拿旧图盖掉
      const busy = !!text.trim() || imgs.length > 0 || atts.length > 0 || carried.length > 0;
      if (!busy) {
        put(ins);
        if (images?.length) setImgs(images.map(asDraftImg));
      }
      if (busy)
        localNote(
          `${lost || "有一条消息没有发出"}${images?.length ? "（图片要重新添加）" : ""}，请再发一次：\n${ins}`,
          "err",
        );
      else if (lost) localNote(`${lost}，文字已放回输入框，请再发一次。`, "err");
      return;
    }
    if (images?.length) setImgs((a) => [...a, ...images.map(asDraftImg)].slice(0, IMAGE_LIMIT));
    const el = ta.current;
    if (replace) {
      put(ins, select ?? ins.length);
      el?.focus();
      return;
    }
    if (ins) {
      const pos = el ? el.selectionStart : text.length;
      const end = el ? el.selectionEnd : text.length;
      put(text.slice(0, pos) + ins + text.slice(end), pos + ins.length);
    }
    el?.focus();
  }, [s.draftInsert?.seq]); // 依赖故意没列全
  // 内嵌在 C2.app 里时，Tauri 默认原生拖放会拦截 HTML5 onDrop，改为听 tauri://drag-drop + read_attachment
  useEffect(() => {
    if (!isEmbedded) return;
    const offEnter = transport.on("tauri://drag-enter", () => setDrop(true));
    const offLeave = transport.on("tauri://drag-leave", () => setDrop(false));
    const offDrop = transport.on("tauri://drag-drop", async (p: any) => {
      setDrop(false);
      const pos = p?.position;
      if (
        pos &&
        document.elementFromPoint(pos.x / devicePixelRatio, pos.y / devicePixelRatio)?.closest(".secondary-pane")
      )
        return;
      const paths: string[] = Array.isArray(p?.paths) ? p.paths : [];
      addPaths(paths);
    });
    return () => {
      offEnter();
      offLeave();
      offDrop();
    };
  }, []); // 依赖故意没列全

  useEffect(() => {
    const leaveWindow = (e: DragEvent) => {
      if (!fileDragDepth.current || e.relatedTarget) return;
      if (e.target === window || e.target === document || e.target === document.documentElement) {
        fileDragDepth.current = 0;
        setDrop(false);
      }
    };
    addEventListener("dragleave", leaveWindow);
    return () => removeEventListener("dragleave", leaveWindow);
  }, []);

  const put = (v: string, at: number | [number, number] = v.length) => {
    caret.current = at;
    setText(v);
  };
  /** 收掉「从这里重来」带回来的提问和卡片，框里换成 text */
  const dropRwCarried = (text = "") => {
    setCarried((l) => l.filter((c) => isQuote(c) && !rwCarried.current.has(c)));
    rwCarried.current = new Set();
    put(text);
  };

  // ---- 文件附件 ----
  const updateAtt =
    (id: string, scope = draftScopeRef.current) =>
    (fn: (a: Att) => Att) =>
      setAttsFor(scope, (arr) => arr.map((x) => (x.id === id ? fn(x) : x)));
  // 该识别文字的就在后台识别；切走对话也接着跑，附件没了就停
  useEffect(() => {
    for (const { id, ocrBusy } of atts.filter(ocrPending)) {
      if (!ocrBusy)
        void runOcr(
          () => useDrafts.getState().buckets[draftScope]?.atts.find((x) => x.id === id),
          updateAtt(id, draftScope),
        );
    }
  }, [atts, draftScope]); // 依赖故意没列全
  const removeAtt = (id: string) => {
    dropData(id);
    setAtts((arr) => arr.filter((x) => x.id !== id));
  };
  /** 在电脑上运行的对话：读不了的文件和文件夹写成 @路径，Claude 自己去打开（照官方 app.js 的 takePath）。 */
  const addRef = (p: string, scope: string, dir = false, folder = folderOf(useC2.getState())) => {
    setTextFor(scope, (t) => {
      const v = t + (t && !/\s$/.test(t) ? " " : "") + atPath(folder, p, dir) + " ";
      if (scope === draftScopeRef.current) caret.current = v.length;
      return v;
    });
    if (scope === draftScopeRef.current) ta.current?.focus();
  };
  const toPath = (a: Att) => {
    removeAtt(a.id);
    addRef(a.path!, draftScopeRef.current);
  };
  const startAtt = (
    a: Att,
    src: { path?: string; file?: File },
    scope = draftScopeRef.current,
    folder = folderOf(useC2.getState()),
  ) => {
    const curAtts = useDrafts.getState().buckets[scope]?.atts ?? [];
    if (a.path && curAtts.some((x) => x.path === a.path)) return; // 同一个文件不重复加
    setAttsFor(scope, (arr) => [...arr, a]);
    extract(a, src).then((done) => {
      if (!useDrafts.getState().buckets[scope]?.atts.some((x) => x.id === a.id)) {
        dropData(a.id);
        return;
      }
      // 读不出来（有密码、损坏、没有文字）：不留一张发不出去的卡片，改成路径
      if (done.status === "failed" && a.path) {
        dropData(a.id);
        setAttsFor(scope, (arr) => arr.filter((x) => x.id !== a.id));
        addRef(a.path, scope, false, folder);
        localNote(`${a.name}：${done.error || "读不出来"}。已改成文件路径，让 Claude 自己打开。`);
        return;
      }
      setAttsFor(scope, (arr) =>
        arr.map((x) => (x.id === a.id ? { ...done, pageSpec: x.pageSpec ?? done.pageSpec } : x)),
      );
    });
  };
  // 等剪贴板、选文件窗口或读图返回时，用户可能已经切到了另一种对话。
  const fileTarget = () => {
    const st = useC2.getState();
    return { scope: draftScopeRef.current, cloud: convCloud(st), folder: folderOf(st) };
  };
  type FileTarget = ReturnType<typeof fileTarget>;
  const inputTarget = useRef<FileTarget | null>(null);
  const openFileInput = (target: FileTarget) => {
    inputTarget.current = target;
    fileInput.current?.click();
  };
  const addImagePath = async (filePath: string, { scope, cloud, folder }: FileTarget) => {
    if ((useDrafts.getState().buckets[scope]?.imgs.length ?? 0) >= IMAGE_LIMIT) {
      addRef(filePath, scope, false, folder);
      return;
    }
    try {
      const a = await transport.invoke<{ media_type: string; data: string }>("read_attachment", { path: filePath });
      if (a?.media_type && a?.data && IMAGE_TYPES.includes(a.media_type)) {
        setImgsFor(scope, (arr) =>
          arr.length >= IMAGE_LIMIT
            ? arr
            : [...arr, { media_type: a.media_type, data: a.data, url: `data:${a.media_type};base64,${a.data}` }],
        );
      }
    } catch {
      // 云端对话：读不了的图片（太大）当文件传上去
      if (cloud) {
        void addUpload(scope, { path: filePath });
        return;
      }
      try {
        await addBigImage(await native.readFile(filePath), IMAGE_MIME[extOf(filePath)], scope);
      } catch {
        addRef(filePath, scope, false, folder);
      } // 缩不了，或者读不了
    }
  };
  const addBigImage = async (bytes: Uint8Array, mime: string, scope: string) => {
    const img = { ...asDraftImg(await shrinkToSend(bytes, mime)), small: true };
    setImgsFor(scope, (arr) => (arr.length >= IMAGE_LIMIT ? arr : [...arr, img]));
  };
  /** 拖进来或「+」选的本机路径：图片照旧做缩略图，文档和表格做成附件卡，其余写成 @路径。 */
  const addPaths = async (paths: string[], target = fileTarget()) => {
    const { scope, cloud, folder } = target;
    for (const p of paths) {
      const name = baseName(p),
        k = kindOf(name);
      // 云端对话：图片满了以后和别的文件都传到容器（不在这里抽文字），消息里写它在哪
      if (cloud && (k !== "image" || (useDrafts.getState().buckets[scope]?.imgs.length ?? 0) >= IMAGE_LIMIT)) {
        void addUpload(scope, { path: p });
        continue;
      }
      if (k === "image") {
        await addImagePath(p, target);
        continue;
      }
      let size = 0;
      try {
        const st = await native.stat(p);
        if (st.type === "dir") {
          addRef(p, scope, true, folder);
          continue;
        }
        size = st.size ?? 0;
      } catch {
        /* 读不到信息交给 extract 报错 */
      }
      if (!k) {
        addRef(p, scope, false, folder);
        continue;
      }
      startAtt({ id: newId(), name, path: p, kind: k, size, status: "reading", notes: [] }, { path: p }, scope, folder);
    }
  };
  const pickFiles = async () => {
    const target = fileTarget();
    try {
      const r = await native.pickFiles({ multiple: true, title: "选择要附上的文件" });
      if (r.status === "picked") addPaths(r.paths, target);
      else if (r.status === "unavailable") openFileInput(target);
    } catch (e) {
      localNote("打不开选文件窗口：" + (e instanceof Error ? e.message : String(e)));
    }
  };

  const addFile = (f: File, { scope, cloud, folder }: FileTarget) => {
    const k = kindOf(f.name);
    if (cloud) {
      const img =
        IMAGE_TYPES.includes(f.type) &&
        f.size <= IMAGE_BYTES &&
        (useDrafts.getState().buckets[scope]?.imgs.length ?? 0) < IMAGE_LIMIT;
      if (!img) {
        void addUpload(scope, { file: f });
        return;
      }
    }
    if (k && k !== "image") {
      startAtt(
        { id: newId(), name: f.name, kind: k, size: f.size, status: "reading", notes: [] },
        { file: f },
        scope,
        folder,
      );
      return;
    }
    if (!k && !IMAGE_TYPES.includes(f.type)) {
      localNote(unsupportedHint(f.name));
      return;
    }
    if (!IMAGE_TYPES.includes(f.type)) return;
    if ((useDrafts.getState().buckets[scope]?.imgs.length ?? 0) >= IMAGE_LIMIT) {
      localNote(`一条消息最多带 ${IMAGE_LIMIT} 张图，${f.name} 没有附上。`, "warn");
      return;
    }
    if (f.size > IMAGE_BYTES) {
      f.arrayBuffer()
        .then((b) => addBigImage(new Uint8Array(b), f.type, scope))
        .catch(() => localNote(`${f.name}：超过 ${IMAGE_BYTES >> 20} MB，又没能缩小，没有附上。`, "warn"));
      return;
    }
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      setImgsFor(scope, (a) =>
        a.length >= IMAGE_LIMIT ? a : [...a, { media_type: f.type, data: url.slice(url.indexOf(",") + 1), url }],
      );
    };
    r.readAsDataURL(f);
  };
  /** 粘贴事件里带的文件（表格、Word 那种文字带预览图的除外）。访达里复制的找回原路径，和拖进来一样处理；截图这类没有路径的直接读内容。处理了返回 true。 */
  const pasteFiles = (e: Pick<ClipboardEvent, "clipboardData" | "preventDefault">): boolean => {
    // 表格、Word 复制带着预览图：按文字交给输入框自己插
    if (pasteWantsText(e.clipboardData)) return false;
    const files = clipboardFiles(e.clipboardData);
    if (!files.length) return false;
    e.preventDefault();
    const target = fileTarget();
    void (async () => {
      const copied = await native
        .call<{ files: { path: string; dir: boolean; size: number }[] }>("clip.files")
        .then((r) => r.files ?? [])
        .catch(() => []);
      const paths: string[] = [],
        rest: File[] = [];
      for (const f of files) {
        // 访达给的名字可能是拆开的重音字符（NFD）
        const i = copied.findIndex(
          (c) => baseName(c.path).normalize() === f.name.normalize() && (c.dir || c.size === f.size),
        );
        if (i < 0) rest.push(f);
        else paths.push(...copied.splice(i, 1).map((c) => c.path));
      }
      rest.forEach((f) => addFile(f, target));
      await addPaths(paths, target);
    })();
    return true;
  };
  // 没点输入框也能粘贴图片和文件。光标在别的输入框、终端里，或者开着弹窗时不管
  useEffect(() => {
    const ours = (e: Event) =>
      !e.defaultPrevented &&
      e.target instanceof Element &&
      !e.target.closest("input, textarea, select, [contenteditable], .xterm") &&
      !document.querySelector('dialog[open], [aria-modal="true"]');
    // 不拦 beforepaste 的话，焦点不在输入框里时 WebKit 的「粘贴」菜单是灰的
    const before = (e: Event) => {
      if (ours(e)) e.preventDefault();
    };
    const paste = (e: ClipboardEvent) => {
      if (ours(e) && pasteFiles(e)) ta.current?.focus();
    };
    document.addEventListener("beforepaste", before);
    document.addEventListener("paste", paste);
    return () => {
      document.removeEventListener("beforepaste", before);
      document.removeEventListener("paste", paste);
    };
  }, []); // 依赖故意没列全

  const remember = (t: string) => {
    if (!t) return;
    hist.current = [...hist.current.filter((h) => h !== t), t].slice(-HIST_MAX);
    try {
      localStorage.setItem(HIST_KEY, JSON.stringify(hist.current));
    } catch {
      /* 存不下就算了 */
    }
    histAt.current = -1;
  };

  // ---- 弹出补全 ----
  const refresh = async (v: string, at: number) => {
    const pw = wordAt(v, at, s.prefs.snippets.length > 0);
    const seq = ++popSeq.current;
    if (!pw) {
      setPop((p) => (p?.kind === "hist" ? p : null));
      return;
    }
    let items: Opt[] = [];
    if (pw.kind === "slash") {
      const own = await customCommands(s.where);
      if (seq !== popSeq.current) return;
      items = fuzzy(
        pw.w.slice(1),
        [
          ...slashFor(cloudAcct, s.agent || newAgent || "").map(([c, d]) => ({ v: c + " ", n: c, d })),
          ...own.map((c) => ({
            v: "/" + c.name + " ",
            n: "/" + c.name,
            d: (c.kind === "skill" ? "技能" : "项目命令") + (c.desc ? " · " + c.desc : ""),
          })),
        ],
        (x) => x.n.slice(1),
      );
    } else if (pw.kind === "snip") {
      items = fuzzy(
        pw.w.slice(1),
        s.prefs.snippets,
        (sn) => sn.n,
        (sn) => sn.v,
      )
        .slice(0, 12)
        .map((sn) => ({ v: sn.v, n: sn.n, d: sn.v.replace(/\s+/g, " ").slice(0, 60) }));
    } else {
      const q = pw.w.slice(1);
      // 已开始的对话、消息开头打 @：先列可以点名来回答这一条的助手（官方 0.1.63），再列文件
      const st = useAgents.getState().state;
      const own = s.agent || "claude";
      const agents: Opt[] =
        cloudAcct && s.current && pw.start === 0 && agentsOn(st)
          ? fuzzy(
              q,
              [{ id: "claude", signed_in: true }, ...(st?.agents ?? [])]
                .filter((a) => a.signed_in && a.id !== own)
                .map((a) => agentName(a.id)),
              (n) => n,
            ).map((n) => ({ v: "@" + n + " ", n: "@" + n, d: `让 ${n} 回答这一条` }))
          : [];
      if (!s.where) {
        setPop(agents.length ? { kind: pw.kind, start: pw.start, word: pw.w, items: agents, idx: 0 } : null);
        return;
      }
      const files = await crawl(s.where);
      if (seq !== popSeq.current) return;
      items = [...agents, ...matchFiles(files, q).map((p) => ({ v: "@" + p + " ", n: p.split("/").pop()!, d: p }))];
      if (!items.length && q) items = [{ v: null, n: "文件夹里没有匹配的文件", d: "" }];
    }
    setPop(items.length ? { kind: pw.kind, start: pw.start, word: pw.w, items, idx: 0 } : null);
  };

  const histItems = (q: string) => {
    q = q.trim().toLowerCase();
    const seen = new Set<string>();
    return hist.current
      .slice()
      .reverse()
      .filter((h) => !seen.has(h) && (seen.add(h), !q || h.toLowerCase().includes(q)))
      .slice(0, 12)
      .map((h) => ({ v: h, n: h.replace(/\s+/g, " ").slice(0, 120), d: "" }));
  };
  const openHist = (q: string, idx = 0) => setPop({ kind: "hist", start: 0, word: "", items: histItems(q), idx });

  const pick = (i: number) => {
    const p = pop;
    setPop(null);
    if (!p) return;
    const it = p.items[i];
    if (p.kind === "hist") {
      put(it ? it.v! : histBefore.current);
      return;
    }
    if (!it || it.v == null) return;
    const el = ta.current!;
    const end = el.selectionStart;
    put(text.slice(0, p.start) + it.v + text.slice(end), p.start + it.v.length);
  };

  // ---- 发送 ----
  /** 文件还在传：记下来传完再发；有没传上去的：不发。返回 true 就是这次先不发。 */
  const holdForUploads = () => {
    if (upState === "busy") {
      holdFor.current = { scope: draftScope, ocr: false };
      localNote("文件还在上传，传完后会自动发送。");
      return true;
    }
    if (upState === "error") {
      localNote(UP_HELD, "err");
      return true;
    }
    return false;
  };
  /** 消息末尾那一行 `[uploaded files] a | b`：告诉 Claude 文件在容器里的哪里（服务器认这个标记）。 */
  const withUploads = (out: string) => {
    const remotes = ups.map((u) => u.remote).filter(Boolean);
    return remotes.length ? out + (out ? "\n\n" : "") + FILES_MARK + " " + remotes.join(" | ") : out;
  };
  const go = async () => {
    const sentRaw = text;
    const t = sentRaw.trim();
    if (!hasContent || sending || rr.busy) return;
    if (s.conn !== "ready") {
      localNote("还没连上 C2，这条没有发。连上后再按一次发送。", "warn");
      return;
    }
    setPop(null);
    if (ups.length && holdForUploads()) return;
    // 已开始的对话里点名另一个助手来答这一条：自己打了 @名字 开头，或者在「回答」按钮里选了。
    // 点名放到整条消息最前面（附件、项目卡片之前），发件箱里的字也带着它：没发成还回输入框，再发还是给它
    // 从某条重来走的是另一条发送路径（官方也只在普通发送里点名）：字原样发，「回答：…」的选择留到下一条
    const rewinding = !!useC2.getState().rewind;
    const typedTo = cloudAcct && s.current && !rewinding ? mentionOf(t) : null;
    const replyTo = typedTo?.id ?? (rewinding ? null : replyFor(s.current));
    const said = typedTo ? typedTo.rest : t;
    if (hasAtt) {
      await goWithFiles(said, sentRaw, replyTo);
      return;
    }
    if (bang) {
      const cmd = t.slice(1).trim();
      if (!cmd) return;
      remember(t);
      put("");
      await runShell(cmd);
      return;
    }
    // 打了 @名字 的整条交给那个助手，后面的 /… 不当本机命令
    const [cmd, ...rest] = (typedTo ? "" : t).split(/\s+/),
      arg = rest.join(" ").toLowerCase();
    const done = () => {
      remember(t);
      put("");
    };
    if (cmd === "/clear" || cmd === "/new") {
      useC2.getState().newChat();
      done();
      return;
    }
    if (cmd === "/plan" && !rest.length) {
      togglePlan();
      done();
      return;
    }
    // 已开始的其他助手对话，或新对话选了其他助手：Claude Code 自己的命令不给
    const other = s.agent || newAgent || "";
    if (cmd === "/help") {
      localNote(helpFor(cloudAcct, other));
      done();
      return;
    }
    if (other && CLAUDE_SLASH.has(cmd)) {
      localNote(`${cmd} 只有 Claude 的对话能用。`);
      done();
      return;
    }
    if (s.agent && cmd === "/model") {
      localNote(agentFixedTip(s.agent));
      done();
      return;
    }
    if (newAgent && cmd === "/model") {
      localNote(`新对话用的是 ${agentName(newAgent)}，它的模型在输入框旁选。`);
      done();
      return;
    }
    if (cmd === "/context") {
      localNote(ctxNote(s.context, s.compactedFrom));
      done();
      return;
    }
    if (cmd === "/mcp") {
      useC2.getState().openSettings("mcp");
      done();
      return;
    }
    if (cmd === "/memory") {
      useC2.getState().openSettings("instructions");
      done();
      return;
    }
    if (cmd === "/cost") {
      useC2.getState().openSettings("account");
      done();
      return;
    }
    if (cmd === "/settings") {
      useC2.getState().openSettings("general");
      done();
      return;
    }
    if (cmd === "/btw") {
      const q = rest.join(" ").trim();
      done();
      if (q)
        useC2
          .getState()
          .startBtw(q)
          .catch(() => {});
      else useC2.getState().setBtwOpen(true);
      return;
    }
    if (cmd === "/handoff" && cloudAcct) {
      done();
      void useC2.getState().startHandoff();
      return;
    }
    if (cmd === "/ref") {
      useC2.getState().setCrossOpen("ref");
      done();
      return;
    }
    if (cmd === "/goal") {
      const startDraftScope = draftScopeRef.current;
      setSending(true);
      try {
        const ok = await runGoal(t.slice(cmd.length));
        if (ok) {
          remember(t);
          useDrafts.getState().clearSent(startDraftScope, { text: sentRaw });
        }
      } catch {
        /* store 已经提示 */
      } finally {
        setSending(false);
      }
      return;
    }
    if (cmd === "/code-review") {
      done();
      setSending(true);
      try {
        await send(CODE_REVIEW_PROMPT, []);
      } catch {
        /* */
      } finally {
        setSending(false);
      }
      return;
    }
    if (cmd === "/model") {
      const m = arg === "default" ? "" : arg;
      const ok = !!arg && MODELS.some((x) => x.id === m);
      if (ok) setPick({ model: m });
      const now = ok ? m : s.model;
      const name = useClaudeModels.getState()[now] || MODELS.find((x) => x.id === now)?.name || "默认模型";
      localNote((arg && !ok ? `没有「${arg}」这个模型。` : "") + `当前模型：${name}`);
      done();
      return;
    }
    const to = sendTarget();
    const sentImgs = imgs;
    const sentUpIds = ups.map((u) => u.id);
    setSending(true);
    try {
      if (!(await rr.restoreIfAsked())) return;
      let out = said;
      if (!typedTo && t.startsWith("/")) {
        try {
          out = (await expandCustom(t, to.folder)) ?? t;
        } catch {
          /* 读不了命令文件就原样发 */
        }
      }
      if (!stillOn(to)) {
        disarmFlight();
        return;
      }
      if (!sentImgs.length && useUiPrefs.getState().messageEnter === "flight") {
        armFlight(ta.current?.closest<HTMLElement>(".input-box") ?? null, out);
        setLaunching(true);
        setTimeout(() => setLaunching(false), 600);
      }
      if (projBlocks.length) {
        const full = joinMessage(out, projBlocks);
        if (full.length > SEND_LIMIT) {
          localNote(`加上项目卡片一共 ${fmtChars(full.length)}，超过一次 10 万字的上限。去掉几张卡片再发。`);
          disarmFlight();
          return;
        }
        out = full;
      }
      await send(named(replyTo, withUploads(out)), ownPictures(sentImgs, []), to.session);
      if (replyTo) replySent(to.session);
      remember(t);
      useDrafts.getState().clearSent(to.draftScope, { text: sentRaw, imgs: sentImgs });
      restoreRwDraft();
      sentUpIds.forEach(dropUpload);
      if (stillHere(to)) {
        setPop(null);
        rr.setRestoreFiles(false);
        pc.reset();
      }
    } catch {
      disarmFlight(); /* store 已经提示 */
    } finally {
      setSending(false);
      setLaunching(false);
    }
  };

  /** 发送开始时的目标：账号、会话、目录、重来对象和草稿桶。准备期间（恢复文件、展开命令、画页图）都拿它核对 */
  const sendTarget = () => {
    const st = useC2.getState();
    return {
      account: s.prefs.active,
      session: st.current,
      folder: folderOf(st),
      rewind: st.rewind,
      draftScope: draftScopeRef.current,
    };
  };
  type SendTarget = ReturnType<typeof sendTarget>;
  /** 还停在发起时的目标上才发。换了账号不提示（提示会落到别的账号里）；换了对话、目录或重来对象，在原对话里说明 */
  const stillOn = (to: SendTarget) => {
    const now = useC2.getState();
    if (now.prefs.active !== to.account) return false;
    if (now.current !== to.session || folderOf(now) !== to.folder) {
      now.localNoteFor(to.session, "发送准备期间切换了对话，已取消本次发送以免发错对话", "warn");
      return false;
    }
    if (now.rewind !== to.rewind) {
      now.localNoteFor(to.session, REWIND_MOVED, "warn");
      return false;
    }
    return true;
  };
  /** 发完还在原对话、原账号：才收掉弹出列表、恢复勾选和项目卡 */
  const stillHere = (to: SendTarget) =>
    useC2.getState().current === to.session && useC2.getState().prefs.active === to.account;

  // 带文件附件的发送：不走斜杠命令和 ! 命令，附件块在前、打的字在后
  const goWithFiles = async (t: string, sentRaw: string, replyTo: string | null) => {
    const to = sendTarget();
    const sentImgs = imgs;
    const sentAtts = atts;
    const sentCarried = carried;
    const sentPicked = picked;
    const sentUpIds = ups.map((u) => u.id);
    if (sentAtts.some((a) => a.status === "reading")) {
      holdFor.current = { scope: draftScope, ocr: false };
      localNote("附件还在提取，提取完会自动发送。");
      return;
    }
    // 没识别完、也没附图的页，Claude 什么都看不到
    const blind = blindPages(sentAtts, picPlan);
    if (blind.length) {
      const v = await choose({
        title: "还有页没识别完",
        body:
          blind.map((x) => `${x.a.name}：第 ${pageList(x.ns)} 页`).join("\n") +
          "\n\n这些页没有附图，现在发出去 Claude 看不到它们的内容。",
        ok: "识别完再发",
        extra: "现在就发",
      });
      if (v === "cancel") return;
      if (v === "ok") {
        if (draftScopeRef.current === to.draftScope) {
          holdFor.current = { scope: to.draftScope, ocr: true };
          setHeld((n) => n + 1);
        }
        return;
      }
    }
    let built = attachmentBlocks(sentAtts, picPlan);
    const empty = built.filter((x) => !x.b.text);
    const otherContent =
      !!t || !!(sentCarried.length || sentPicked.length || sentImgs.length || sentUpIds.length || projBlocks.length);
    if (empty.length) {
      const ok = await ask({
        title: empty.length === sentAtts.length && !otherContent ? "附件里没有可发的文字" : "有附件不会发出去",
        body:
          empty.map((x) => `${x.a.name}：${x.b.error}`).join("\n") +
          (empty.length < sentAtts.length || otherContent ? "\n\n其余内容照常发送。" : ""),
        ok: "照常发送",
      });
      if (!ok || (empty.length === sentAtts.length && !otherContent)) return;
    }
    const compose = () =>
      composeMessage(t, { cards: projBlocks, carried: sentCarried, picked: sentPicked, blocks: built.map((x) => x.b) });
    const chars = compose().length;
    if (chars > SEND_LIMIT) {
      localNote(
        `这次一共 ${fmtChars(chars)}，超过一次 10 万字的上限。点附件卡片缩小范围（页码、段落或区域），或者改成只给路径。`,
      );
      return;
    }
    setSending(true);
    try {
      if (!(await rr.restoreIfAsked())) return;
      // 「同时附上这几页的图」：和输入框里的图片、点选截图共用 6 张的上限
      const pics = ownPictures(sentImgs, sentPicked);
      const skipped: string[] = [];
      for (const x of built) {
        const want = picPlan.pages[x.a.id],
          slides = picPlan.slides[x.a.id];
        if (!x.b.text) continue;
        if (slides !== undefined) {
          const r = await slideImages(x.a, slides);
          pics.push(...r.images);
          if (r.skipped) skipped.push(`${x.a.name}：${r.skipped} 张`);
        } else if (want) {
          const r = await renderPages(x.a, want);
          pics.push(...r.images);
          if (r.pages.length === want.length) continue;
          skipped.push(`${x.a.name}：第 ${pageList(want.filter((n) => !r.pages.includes(n)))} 页画不出来`);
          built = built.map((y) => (y.a === x.a ? { a: y.a, b: buildBlock(y.a, r.pages) } : y)); // 文字里别说附了没附上的图
        }
      }
      if (!stillOn(to)) return;
      await send(named(replyTo, withUploads(compose())), pics, to.session);
      if (replyTo) replySent(to.session);
      remember(sentRaw.trim()); // ↑ 翻历史时连 @名字 一起
      sentUpIds.forEach(dropUpload);
      if (skipped.length)
        useC2
          .getState()
          .localNoteFor(
            to.session,
            `有图片没附上（超出 ${IMAGE_LIMIT} 张上限、太小或格式不支持）：${skipped.join("；")}`,
          );
      sentAtts.forEach((a) => dropData(a.id));
      sentPicked.forEach((p) => removePickedCard(p.id, pickScope));
      useDrafts.getState().clearSent(to.draftScope, {
        text: sentRaw,
        imgs: sentImgs,
        attIds: sentAtts.map((a) => a.id),
        carried: sentCarried,
      });
      restoreRwDraft();
      if (stillHere(to)) {
        setPop(null);
        rr.setRestoreFiles(false);
        pc.reset();
      }
    } catch {
      /* store 已经提示 */
    } finally {
      setSending(false);
    }
  };

  // 等文件的那次发送：文件都到了就发；有没传上去的就不发，说怎么办（照原版 uploadsSettled）
  useEffect(() => {
    const queued = holdFor.current;
    if (!queued) return;
    if (queued.scope !== draftScope) {
      holdFor.current = null;
      return;
    }
    if (upState === "busy" || reading || (queued.ocr && ocring)) return;
    holdFor.current = null;
    if (upState === "error") {
      localNote(UP_HELD, "err");
      return;
    }
    void go();
  }, [upState, reading, ocring, held, draftScope]); // 依赖故意没列全

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // 按了一次 Esc 以后又去做别的：之前那一次不算了
    if (e.key !== "Escape") escStop.disarm();
    const el = e.currentTarget;
    // Ctrl+R：历史搜索；再按一次跳到下一条
    if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "r" || e.key === "R")) {
      e.preventDefault();
      if (pop?.kind === "hist") setPop({ ...pop, idx: (pop.idx + 1) % Math.max(1, pop.items.length) });
      else {
        histBefore.current = text;
        openHist(text);
      }
      return;
    }
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      setPop(null);
      togglePlan();
      return;
    }
    if (pop) {
      const n = pop.items.length;
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && n) {
        e.preventDefault();
        setPop({ ...pop, navigated: true, idx: (pop.idx + (e.key === "ArrowDown" ? 1 : n - 1)) % n });
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (pop.kind === "hist") put(histBefore.current);
        setPop(null);
        return;
      }
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        (pop.items[pop.idx]?.v === null ||
          (!pop.navigated &&
            ((pop.kind === "slash" && pop.items.some((it) => it.n.toLowerCase() === pop.word.toLowerCase())) ||
              (pop.kind === "at" && pop.items.some((it) => it.d === pop.word.slice(1))))))
      ) {
        // 没有匹配的，或者命令、路径已经打全了：Enter 直接发，不再补一遍
        setPop(null);
      } else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        pick(pop.idx);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      go();
      return;
    }
    if (e.key === "Escape" && bang) {
      e.preventDefault();
      put(text.slice(1), 0);
      return;
    }
    // 按住不放时系统重复发的那几下不算第二次
    if (e.key === "Escape" && s.running) {
      e.preventDefault();
      if (!e.repeat) escStop.press();
      return;
    }
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    // ↑ 在第一行（或空框）往回翻；↓ 在最后一行往前，翻过最新一条回到原来打的字
    if (e.key === "ArrowUp" && !text.slice(0, el.selectionStart).includes("\n") && hist.current.length) {
      if (histAt.current === -1) {
        histDraft.current = text;
        histAt.current = hist.current.length;
      }
      if (histAt.current === 0) return;
      e.preventDefault();
      histAt.current--;
      put(hist.current[histAt.current]);
    } else if (e.key === "ArrowDown" && histAt.current !== -1 && !text.slice(el.selectionEnd).includes("\n")) {
      e.preventDefault();
      histAt.current++;
      if (histAt.current >= hist.current.length) {
        histAt.current = -1;
        put(histDraft.current);
      } else put(hist.current[histAt.current]);
    }
  };

  const goalHere = goal && (goal.session === s.current || (goal.session === "__new__" && !s.current)) ? goal : null;
  const listId = "composer-pop";

  return (
    <div className={"composer-wrap" + (home ? " is-home" : "")}>
      {goalHere && (
        <div className={"goalbar" + (s.running ? " live" : "")} title={goalHere.cond}>
          <span className="goal-mark">
            <TargetIcon size={14} />
          </span>
          <span className="goal-state">
            /goal {s.running ? "进行中" : "已停下"} · {fmtSince(clock - goalHere.since)}
          </span>
          <span className="goal-cond">{goalHere.cond}</span>
          {!s.running && s.current && (
            <button
              type="button"
              className="act"
              onClick={() => runGoal("")}
              title="问 Claude Code 目标现在的状态（达成、还在等、还是被清掉了）"
            >
              看状态
            </button>
          )}
          <button type="button" className="act" onClick={() => clearGoal()}>
            清除
          </button>
        </div>
      )}
      {s.current && <TodoBar key={s.current} session={s.current} todos={s.todos} running={s.running} />}
      {s.shell.length > 0 && (
        <div className="shellruns">
          {s.shell.map((r) => (
            <details
              key={r.id}
              className={"shellrun" + (r.running ? " live" : r.code || r.never ? " err" : "")}
              data-cloud={r.cloud || undefined}
              data-never={r.never || undefined}
              open
            >
              <summary>
                <code>! {r.command}</code>
                <span className="grow" />
                {r.cloud && <span className="shellrun-where">云端</span>}
                {!r.running && (
                  <button
                    className="act"
                    onClick={(e) => {
                      e.preventDefault();
                      dropShell(r.id);
                    }}
                    title={r.never ? "关掉这条" : "不附在下一条消息里"}
                  >
                    移除
                  </button>
                )}
              </summary>
              <pre>
                {r.running
                  ? "运行中…"
                  : r.never
                    ? `没有运行：${r.out}`
                    : (r.out || "（没有输出）") + (r.code ? `\n\n退出码 ${r.code}` : "")}
              </pre>
            </details>
          ))}
          {s.shell.some((r) => !r.running && !r.never) && (
            <p className="shellhint">命令和输出会附在你的下一条消息里，一起交给 Claude。</p>
          )}
        </div>
      )}
      <Outbox session={s.current} />
      {home && (
        // 首页：工作区和运行位置放在输入框上面（照 DSH）
        <div className="home-place">
          {!(cloudAcct && cloudConv) && (
            <FolderPicker
              folder={s.folder}
              folders={s.prefs.folders}
              noFolder={s.noFolder}
              onSelect={(f) => setPick({ folder: f })}
              onNoFolder={() => setPick({ folder: "", noFolder: true })}
              onWorktree={() => createWorktree(s.folder)}
              onAddFolder={pickWorkspace}
            />
          )}
          {cloudAcct && <PlaceChip />}
          {cloudAcct && !s.current && <AgentChip />}
        </div>
      )}
      <div
        className={
          "composer inline" +
          (home ? " is-home" : "") +
          (attn.mascotPos === "hidden" ? " no-mascot" : "") +
          (drop ? " drop" : "") +
          (plan ? " plan" : "") +
          (bang ? " bang" : "") +
          (s.rewind ? " rewind" : "") +
          (imgs.length || hasCards || ups.length ? " has-imgs" : "") +
          (!hasContent ? " draft-empty" : "") +
          (launching ? " launching" : "")
        }
        onDragEnter={(e) => {
          if (e.dataTransfer.types.includes("Files") && fileDragDepth.current++ === 0) setDrop(true);
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDragLeave={() => {
          if (fileDragDepth.current > 0 && --fileDragDepth.current === 0) setDrop(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          fileDragDepth.current = 0;
          setDrop(false);
          const target = fileTarget();
          [...e.dataTransfer.files].forEach((f) => addFile(f, target));
        }}
      >
        <Mascot />
        {s.rewind?.fork && (
          <div className="cbar rewindbar">
            <span>发送后会开一个新对话，接着这条回答往下说；原对话不变。</span>
            <button type="button" className="act" onClick={cancelRewind}>
              取消
            </button>
          </div>
        )}
        {s.rewind && !s.rewind.fork && (
          <RewindBar
            rewind={s.rewind}
            r={rr}
            sending={sending}
            onCancel={() => {
              cancelRewind();
              rr.setRestoreFiles(false);
              dropRwCarried();
            }}
          />
        )}
        {tip && tip.scope === draftScope && (
          <div className="cbar tipbar" role="status" data-cloud="draft-tip">
            <span>{tip.text}</span>
          </div>
        )}
        {!!curDraft.lost && (
          <div className="cbar tipbar" role="status">
            <span>上次没发的草稿里有 {curDraft.lost} 个附件没留下（图片和文件不存盘），要的话重新加一下。</span>
            <button type="button" className="p-btn" onClick={() => useDrafts.getState().dismissLost(draftScope)}>
              知道了
            </button>
          </div>
        )}
        {bang && (
          <div className="cbar bangbar">
            {cloudConv
              ? "! 这条会作为命令在你的云端容器里运行（工作文件夹，最长 2 分钟）· Esc 取消"
              : s.where
                ? `! 这条会作为命令在你的电脑上运行（文件夹 ${base(s.where)}）· Esc 取消`
                : "先选一个项目文件夹，命令会在那里运行。"}
          </div>
        )}
        {hasCards &&
          (() => {
            const total = composeMessage(text.trim(), {
              cards: projBlocks,
              carried,
              picked,
              blocks: attachmentBlocks(atts, picPlan).map((x) => x.b),
            }).length;
            // 最长的那份最可能是该改的
            const [longest] = cloudConv
              ? []
              : atts
                  .filter((a) => a.path)
                  .sort((x, y) => buildBlock(y, picPlan.pages[y.id]).chars - buildBlock(x, picPlan.pages[x.id]).chars);
            return total > SEND_LIMIT ? (
              <div className="cbar bangbar att-over" role="status">
                <span>
                  这次一共 {fmtChars(total)}，超过一次 10 万字的上限。点附件卡片缩小范围（页码、段落或区域）
                  {longest && `，或者让 Claude 自己打开 ${longest.name}`}。
                </span>
                {longest && (
                  <button type="button" className="p-btn" onClick={() => toPath(longest)}>
                    改成只给路径
                  </button>
                )}
              </div>
            ) : null;
          })()}
        <div className="composer-stage">
          {(imgs.length > 0 || hasCards || ups.length > 0) && (
            <div className="thumbs">
              {ups.map((u) => (
                <UploadChip key={u.id} u={u} />
              ))}
              {pc.cards.length > 0 && (
                <SentAttachments list={pc.cards} onRemove={pc.remove} note="项目资料，会随这条消息发出；点 × 去掉" />
              )}
              {carried.length > 0 && (
                <SentAttachments list={carried} onRemove={(i) => setCarried(carried.filter((_, j) => j !== i))} />
              )}
              {atts.map((a) => (
                <AttachCard
                  key={a.id}
                  a={a}
                  update={updateAtt(a.id)}
                  onRemove={() => removeAtt(a.id)}
                  pics={picPlan.pages[a.id] ?? []}
                  onPath={a.path && !cloudConv ? () => toPath(a) : undefined}
                  imageRoom={Math.max(
                    0,
                    IMAGE_LIMIT - ownPics - atts.reduce((n, x) => n + (x.id === a.id ? 0 : planned(x.id)), 0),
                  )}
                />
              ))}
              {picked.map((p) => (
                <PickedCard
                  key={p.id}
                  p={p}
                  update={(patch) => updatePickedCard(p.id, patch, pickScope)}
                  onRemove={() => removePickedCard(p.id, pickScope)}
                />
              ))}
              {imgs.map((a, i) => (
                <div key={i} className="thumb">
                  <img src={a.url} alt="" />
                  {a.small && (
                    <span
                      className="thumb-small"
                      title={`原图超过 ${IMAGE_BYTES >> 20} MB，缩小后附上（动图只留第一帧）`}
                    >
                      已缩小
                    </span>
                  )}
                  <button type="button" aria-label="去掉这张图" onClick={() => setImgs(imgs.filter((_, j) => j !== i))}>
                    <CloseIcon size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {pop && (
            <div
              ref={popBox}
              className={"popup" + (pop.kind === "hist" ? " histpop" : "")}
              id={listId}
              role="listbox"
              aria-label={pop.kind === "hist" ? "历史消息" : "补全"}
            >
              {pop.kind === "hist" && (
                <div className="pophead">历史搜索：继续输入可筛选，↑↓ 选择，Enter 选用，Esc 关闭</div>
              )}
              {pop.kind === "hist" && !pop.items.length && <div className="pophead">没有匹配的历史消息</div>}
              {pop.items.map((it, i) => (
                <div
                  key={i}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === pop.idx}
                  aria-disabled={it.v == null || undefined}
                  className={"opt" + (i === pop.idx ? " cur" : "") + (it.v == null ? " none" : "")}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(i);
                  }}
                >
                  <span>{it.n}</span>
                  {it.d && <small>{it.d}</small>}
                </div>
              ))}
            </div>
          )}
          {composerMarkdown && !bang && !pop && hasRichMarkdown(text) && (
            <div className={"composer-md-live" + (composerMdFolded ? " is-folded" : "")} aria-label="Markdown 实时预览">
              <div className="composer-md-head">
                <span className="composer-md-tag">Markdown 预览</span>
                <button
                  type="button"
                  className="composer-md-toggle"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setComposerMdFolded(!composerMdFolded)}
                >
                  {composerMdFolded ? "展开" : "收起"}
                </button>
              </div>
              {!composerMdFolded && (
                <div
                  className="prose composer-md-body"
                  dangerouslySetInnerHTML={{ __html: md(text, true, { bare: true }) }}
                />
              )}
            </div>
          )}
          <div className="input-box">
            <textarea
              ref={ta}
              rows={1}
              value={text}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={!!pop}
              aria-controls={pop ? listId : undefined}
              aria-activedescendant={pop && pop.items.length ? `${listId}-${pop.idx}` : undefined}
              placeholder={
                corePrompt.halted === "no_account"
                  ? "还没有账号，先按顶部提示添加"
                  : corePrompt.halted === "official"
                    ? "官方 C2 Cloud 开着，先按顶部提示接管"
                    : corePrompt.halted === "load_failed"
                      ? "设置没读出来，先按顶部提示重试"
                      : corePrompt.halted === "stopped"
                        ? "连接已断开，先按顶部提示重新连接"
                        : s.conn === "ready"
                          ? home
                            ? "描述任务或提出问题"
                            : s.running
                              ? "回答中，可以先写下一条…"
                              : "继续对话，输入 / 用命令"
                          : s.conn === "window_closed"
                            ? "C2 窗口被关了，先按顶部提示重新打开"
                            : s.conn === "restarting"
                              ? "正在重启 C2…"
                              : s.conn === "switching"
                                ? "正在切换账号…"
                                : s.conn === "pairing" || s.conn === "denied"
                                  ? "还没连上，先按顶部提示在 C2 Cloud 里允许连接"
                                  : "正在连接 C2…"
              }
              onChange={(e) => {
                const v = e.target.value;
                setText(v);
                if (histAt.current >= 0 && hist.current[histAt.current] !== v) histAt.current = -1;
                if (pop?.kind === "hist") openHist(v);
                else refresh(v, e.target.selectionStart);
              }}
              onKeyDown={onKey}
              onFocus={() => clearTimeout(popBlur.current)}
              onBlur={() => {
                const blurred = ++popSeq.current;
                clearTimeout(popBlur.current);
                popBlur.current = setTimeout(() => {
                  if (blurred === popSeq.current) setPop(null);
                }, 150);
              }}
              onPaste={pasteFiles}
            />
            {escStop.armed && (
              <span className="stop-confirm" role="status">
                再按一次 Esc 停止
              </span>
            )}
            <div className="inline-actions">
              {s.running && !bang && (
                <button
                  type="button"
                  className="inline-stop"
                  onClick={() => {
                    escStop.disarm();
                    stop();
                  }}
                  title="停止（连按两次 Esc）"
                  aria-label="停止"
                />
              )}
              {(!s.running || hasContent) && (
                <button
                  type="button"
                  className={"inline-send" + (bang ? " run" : "")}
                  disabled={!hasContent || sending || rr.busy || s.conn !== "ready"}
                  onClick={go}
                  title={
                    bang
                      ? "运行（Enter）"
                      : s.running
                        ? "排到后面（Enter）"
                        : s.rewind?.fork
                          ? "分叉（Enter）"
                          : s.rewind
                            ? "从这里重来（Enter）"
                            : "发送（Enter）"
                  }
                  aria-label="发送"
                >
                  {bang ? <span className="bang-glyph">!</span> : <EnterIcon />}
                </button>
              )}
            </div>
          </div>
          <input
            ref={fileInput}
            type="file"
            accept={
              cloudConv
                ? undefined
                : ["image/png", "image/jpeg", "image/gif", "image/webp", ...ACCEPT_EXTS.map((e) => "." + e)].join(",")
            }
            multiple
            hidden
            onChange={(e) => {
              const target = inputTarget.current ?? fileTarget();
              inputTarget.current = null;
              [...(e.target.files || [])].forEach((f) => addFile(f, target));
              e.target.value = "";
            }}
          />
        </div>
        <div className="composer-send-status" role="status">
          {!sending ? "" : queuedMove ? "正在搬另一个对话，搬完就发这条…" : "正在准备发送…"}
        </div>
        <div className="bar inline-bar">
          <div className="bar-left">
            {/* DSH 的顺序：权限在前，+ 在后 */}
            <PermPicker />
            <PlusMenu
              plan={plan}
              hasSnippets={s.prefs.snippets.length > 0}
              hasFolder={!!s.where}
              onPickImages={() => openFileInput(fileTarget())}
              onPickFiles={pickFiles}
              onTogglePlan={togglePlan}
              onWorktree={() => createWorktree(s.where)}
              onAddFolder={pickWorkspace}
              onInsert={(prefix) => {
                const next = prefix === "/" ? "/" : text && !/\s$/.test(text) ? text + " " + prefix : text + prefix;
                put(next, next.length);
                ta.current?.focus();
                refresh(next, next.length);
              }}
            />
            {!home && cloudAcct && <PlaceChip />}
            {!home && cloudAcct && !s.current && <AgentChip />}
            {!home && cloudAcct && s.current && (
              <ReplyChip conv={s.current} own={s.agent || "claude"} onPicked={() => ta.current?.focus()} />
            )}
            {!home && !s.current && !(cloudAcct && cloudConv) && (
              <FolderPicker
                folder={s.folder}
                folders={s.prefs.folders}
                noFolder={s.noFolder}
                onSelect={(f) => setPick({ folder: f })}
                onNoFolder={() => setPick({ folder: "", noFolder: true })}
                onWorktree={() => createWorktree(s.folder)}
                onAddFolder={pickWorkspace}
              />
            )}
            {plan && (
              <button
                type="button"
                className="chip planchip on"
                onClick={togglePlan}
                title="点击退出计划模式（Shift+Tab）"
              >
                计划模式 <CloseIcon size={12} />
              </button>
            )}
          </div>
          <div className="bar-right">
            {s.agent ? (
              // 其他助手：模型和强度在对话开始时定了，Claude 的那套对它没有意义
              !replyShown && (
                <button
                  type="button"
                  className="chip agentchip fixed"
                  title={agentFixedTip(s.agent)}
                  onClick={() => void tell({ title: "这个对话的助手", body: agentFixedTip(s.agent) })}
                >
                  {agentName(s.agent)}
                </button>
              )
            ) : newAgent ? (
              <>
                <AgentChoicePicker key={newAgent + ":model"} id={newAgent} kind="model" />
                <AgentChoicePicker key={newAgent + ":effort"} id={newAgent} kind="effort" />
              </>
            ) : (
              <>
                <ModelPicker value={s.model} onChange={(v) => setPick({ model: v })} />
                <EffortPicker value={s.effort} onChange={(v) => setPick({ effort: v })} />
              </>
            )}
            <ContextRing
              context={s.context}
              compactedFrom={s.compactedFrom}
              canCompact={!s.agent && !!s.current && !s.running && s.conn === "ready"}
              onCompact={() => {
                send("/compact", []).catch(() => {});
              }}
              onHandoff={
                cloudAcct && s.current && !s.running && s.conn === "ready"
                  ? () => void useC2.getState().startHandoff()
                  : undefined
              }
            />
          </div>
        </div>
      </div>
      {!home &&
        s.current &&
        s.stats.turns > 0 &&
        (() => {
          const totalTok = s.stats.input + s.stats.output + s.stats.cacheRead + s.stats.cacheWrite;
          const parts = [
            `${s.stats.turns} 回合`,
            s.stats.steps ? `${s.stats.steps} 步` : "",
            totalTok ? `${fmtTok(totalTok)} tok` : "",
            s.stats.costUsd >= 0.005 ? `$${s.stats.costUsd.toFixed(2)}` : "",
            s.stats.ms ? fmtSec(s.stats.ms) : "",
          ].filter(Boolean);
          return (
            <button
              type="button"
              className="stats-line"
              title="点击打开右侧「详情」查看完整统计与 Token 用量"
              onClick={() => {
                useC2.getState().setPanelTab("details");
                useC2.getState().setPanel(true);
              }}
            >
              {parts.join(" · ")}
            </button>
          );
        })()}
    </div>
  );
}
