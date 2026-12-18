// C2 Cloud 的其他助手（ChatGPT / Codex、Gemini）：服务器在云端容器里用它们自己的命令行跑。
// 本机对话里它们也在容器里思考，读写和命令只走设备工具、在用户选的文件夹里，和本机的 Claude 一样（官方 0.1.56 起）。
// 事件翻成和 Claude 一样的格式（官方 docs/chat.md 第 8 节）。对话列表里这种对话带 `agent`，
// 开始时定下，之后不能换。没有回退（chat_rewind）、在终端里接着、搬到本机这些 Claude 才有的操作。
//
// 这里还管：服务器的 `agents` 状态（agents_get 的回复和登录结束时的推送）、下一个新对话用哪个助手、
// 登录弹窗开着什么。登录照官方 apps/desktop/ui/agents.js（Apache-2.0）的行为写，不照它的代码结构。
// 账号密码不经过客户端；Gemini 的授权码只在提交那一下从输入框读出来，不进这里的状态。
import { create } from "zustand";
import { control } from "../bridge";
import { tell } from "../components/ui";
import { serverText } from "./settings";
import { quotaName } from "./resets";

/** 那个助手自己的模型或思考强度：value 发给服务器，name 给人看，current 是它的默认 */
export interface AgentChoice {
  current?: string;
  options: { value: string; name?: string; description?: string }[];
}
/** 登录进行中：链接、一次性码（ChatGPT）或要用户粘贴授权码（Gemini，paste: true、code 为空） */
export interface AgentLogin {
  url: string;
  code?: string;
  expires_at?: number;
  paste?: boolean;
}
/** 用户自己账号在那个助手里的用量（0.1.58 起）。name 和 Claude 的窗口同名；group 是 Gemini 的模型组；resets_at 是 Unix 秒，未知时 0；at 是助手报这些数的时间 */
export interface AgentUsage {
  windows: { name: string; group?: string; used_pct: number; resets_at: number }[];
  plan?: string;
  at?: number;
}
export interface AgentInfo {
  id: string;
  name?: string;
  signed_in: boolean;
  login?: AgentLogin | null;
  models?: AgentChoice;
  efforts?: AgentChoice;
  usage?: AgentUsage;
}
export interface AgentsState {
  on: boolean;
  agents: AgentInfo[];
}

interface AgentsStore {
  /** 服务器最近一次说的；null 是这个账号还没收到过 */
  state: AgentsState | null;
  /** 发了 agents_get 还没回（第一次服务器要问一下各个助手，可能等几秒） */
  asking: boolean;
  /** 下一个新对话用哪个助手。开新对话（newChat）、切账号、它退出登录时回到 Claude */
  newAgent: string;
  /** 登录弹窗：id 是哪个助手；login 没到时显示「正在准备登录…」；sent 是授权码已交上去、在等结果 */
  dialog: { id: string; login: AgentLogin | null; sent?: boolean } | null;
  /** 「换个助手接着做」：摘要带进新对话后，助手按钮自己打开（按钮开了就清掉） */
  pickNow: boolean;
  /** 在等哪个助手的登录或退出（官方的 agentWait）；它没完时来的无会话出错算它的 */
  wait: string;
  /** 已开始的对话里，下一条交给另一个助手回答（官方 0.1.63 的 replyTo）：发出时在前面加「@名字 」，发完回到对话自己的助手 */
  replyTo: { conv: string; id: string } | null;
}

const initial = (): AgentsStore => ({
  state: null,
  asking: false,
  newAgent: "claude",
  dialog: null,
  pickNow: false,
  wait: "",
  replyTo: null,
});
export const useAgents = create<AgentsStore>(initial);
const set = useAgents.setState;
const get = useAgents.getState;

/** 刚交过授权码的助手（官方的 agentPasted）：之后的推送没登上、也没有新的 login，就是码不对或过期了 */
let pasted = "";
/** 账号版本：切账号加一。这个账号还没发过 agents_get 时到的推送是上一个账号的，不收 */
let epoch = 0;
let askedEpoch = -1;

/** 照官方 apps/desktop/ui/agents.js 的 AGENT_SHORT（Apache-2.0）：界面上叫的名字 */
const SHORT: Record<string, string> = { claude: "Claude", codex: "ChatGPT", gemini: "Gemini" };

export const agentName = (id: string, st: AgentsState | null = get().state) =>
  SHORT[id] || st?.agents.find((a) => a.id === id)?.name || id;

/** 用的不是 Claude 的对话 */
export const isOtherAgent = (c: { agent?: string } | null | undefined) => !!c?.agent && c.agent !== "claude";

export const agentFixedTip = (id: string) =>
  `这个对话用的是 ${agentName(id)}。助手在对话开始时选定，之后不能更改；要换助手，请开一个新对话。`;

const find = (st: AgentsState | null | undefined, id: string) => st?.agents.find((a) => a.id === id);

/** 服务器开放了其他助手（没开放时 on 为 false、列表为空） */
export const agentsOn = (st: AgentsState | null = get().state) => !!st?.on && st.agents.length > 0;

/** 这个助手现在能选给新对话 */
export const canPick = (id: string, st: AgentsState | null = get().state) =>
  id === "claude" || (!!st?.on && !!find(st, id)?.signed_in);

/** 其他助手的额度：plan 首字母大写接在名字后（如 ChatGPT Plus）；窗口按 group 分组，没有 group 的是一组；过了重置时间的算 0 */
export function agentQuota(id: string, st: AgentsState | null, now = Date.now()) {
  const a = find(st, id),
    u = a?.usage;
  const groups = new Map<string, { name: string; utilization: number; resets_at: number; reset?: boolean }[]>();
  for (const w of u?.windows ?? []) {
    const reset = !!w.resets_at && w.resets_at * 1000 <= now;
    const g = groups.get(w.group || "") ?? [];
    g.push({ name: w.name, utilization: reset ? 0 : w.used_pct, resets_at: w.resets_at, reset });
    groups.set(w.group || "", g);
  }
  return {
    title: agentName(id, st) + (u?.plan ? " " + u.plan.replace(/^./, (c) => c.toUpperCase()) : ""),
    signed: !!a?.signed_in,
    groups: [...groups].map(([group, rows]) => ({ group, rows })),
    at: u?.at,
  };
}

/** 登录了的其他助手各自的额度窗口，交给额度提醒（resets.ts 的 quotaAlerts）。分了组的 label 带组名，照官方 drawAgentQuota */
export function agentAlertRows(st: AgentsState | null, now = Date.now()) {
  return (st?.agents ?? [])
    .filter((a) => a.signed_in && a.usage?.windows?.length)
    .map((a) => {
      const q = agentQuota(a.id, st, now),
        many = q.groups.length > 1;
      return {
        who: agentName(a.id, st),
        rows: q.groups.flatMap(({ group, rows }) =>
          rows.map((w) => ({ ...w, label: (many && group ? group + " · " : "") + (quotaName(w.name) || w.name) })),
        ),
      };
    });
}

/** 新对话真正用哪个其他助手（本机、云端都行）；是 Claude 时 null（chat_send 不带 agent） */
export function agentForNew(cloud: boolean): string | null {
  const id = get().newAgent;
  return cloud && id !== "claude" && canPick(id) ? id : null;
}

// ---- 每个助手的模型和强度：新对话在输入框旁选，那个助手的对话接着发也带它（store.ts 的 chatSend）；按助手分开记在本机 ----
const PICKS_KEY = "c2-refresh-agent-picks";
type Picks = { model: Record<string, string>; effort: Record<string, string> };
function readPicks(): Picks {
  try {
    const v = JSON.parse(localStorage.getItem(PICKS_KEY) || "{}");
    return { model: v?.model || {}, effort: v?.effort || {} };
  } catch {
    return { model: {}, effort: {} };
  }
}
/** 记下用户给这个助手选的模型或强度；"" 是用它的默认 */
export function setAgentPick(kind: "model" | "effort", id: string, value: string) {
  const p = readPicks();
  p[kind] = { ...p[kind], [id]: value };
  try {
    localStorage.setItem(PICKS_KEY, JSON.stringify(p));
  } catch {
    /* 存不下就算了，下次用默认 */
  }
  set({}); // 让选择框跟着重画
}
/** 选择框显示的值：记下的那个还在助手给的列表里就用它，不然 ""（默认） */
export function agentPick(kind: "model" | "effort", id: string): string | null {
  const v = readPicks()[kind][id] || "";
  const list = find(get().state, id)?.[kind === "model" ? "models" : "efforts"];
  return v && list?.options.some((o) => o.value === v) ? v : null;
}

// ---- 查询、登录、退出 ----
/** 请求没发出去时的处理，只在还是发请求时那个账号时做（切账号后晚到的失败不算新账号的） */
const thisAccount = (fn: (e: unknown) => void) => {
  const at = epoch;
  return (e: unknown) => {
    if (at === epoch) fn(e);
  };
};
/** 问服务器各个助手的状态。连上服务器、打开设置页、点开助手按钮时各问一次 */
export function fetchAgents() {
  askedEpoch = epoch;
  set({ asking: true });
  control({ t: "agents_get" }).catch(thisAccount(() => set({ asking: false })));
}

/** 开始登录：弹窗先显示「正在准备登录…」，服务器推回 login 后换成链接和码 */
export function signIn(id: string) {
  pasted = "";
  askedEpoch = epoch;
  set({ wait: id, dialog: { id, login: null } });
  control({ t: "agent_login", agent: id }).catch(thisAccount((e) => agentErr(String(e))));
}

/** Gemini：把用户粘贴的授权码交上去。只去掉首尾空白、判空；空格和长度由服务器判断 */
export function submitAgentCode(id: string, raw: string): boolean {
  const code = raw.trim();
  if (!code) return false;
  pasted = id;
  set((s) => ({ wait: id, dialog: { id, login: s.dialog?.login ?? null, sent: true } }));
  control({ t: "agent_login", agent: id, code }).catch(thisAccount((e) => agentErr(String(e))));
  return true;
}

/** 退出登录（确认由界面先问过）。选着它的新对话先回到 Claude */
export function signOut(id: string) {
  set((s) => ({ wait: id, newAgent: s.newAgent === id ? "claude" : s.newAgent }));
  control({ t: "agent_logout", agent: id }).catch(thisAccount((e) => agentErr(String(e))));
}

/** 关登录弹窗。登录本身不停：在浏览器里完成了照样会收到推送、照样提示 */
export function closeAgentDialog() {
  set({ dialog: null });
}

/** 选下一个新对话的助手（界面调；运行位置由调用方一起改） */
export function pickNewAgent(id: string) {
  set({ newAgent: canPick(id) ? id : "claude" });
}

/** 这个对话的下一条谁来答：选了另一个助手就是它的 id，否则 null（对话自己的助手） */
export const replyFor = (conv: string | null, s: Pick<AgentsStore, "replyTo"> = get()) =>
  conv && s.replyTo?.conv === conv ? s.replyTo.id : null;
/** 选谁来答这个对话的下一条；id 是对话自己的助手或 null 时回到它 */
export function pickReply(conv: string, id: string | null, own: string) {
  set({ replyTo: id && id !== own ? { conv, id } : null });
}
/** 这一条发出去了：选择只管这一条，回到对话自己的助手（和官方一样） */
export function replySent(conv: string | null) {
  if (conv && get().replyTo?.conv === conv) set({ replyTo: null });
}

/** 服务器认的点名：消息开头 @ 或全角 ＠ 加助手名，名字不分大小写（上游 docs/chat.md 第 8 节） */
const MENTION = /^\s*[@＠](claude|chatgpt|gemini)(?=\s|$)\s*/i;
const MENTION_ID: Record<string, string> = { claude: "claude", chatgpt: "codex", gemini: "gemini" };
/** 打的字开头点了哪个助手：返回它的 id 和去掉点名后的字；没点（含 @文件 这种引用）返回 null */
export function mentionOf(text: string): { id: string; rest: string } | null {
  const m = MENTION.exec(text);
  return m ? { id: MENTION_ID[m[1].toLowerCase()], rest: text.slice(m[0].length) } : null;
}
/** 点名放在整条消息最前面：附件、项目卡片、! 命令的输出都排在它后面，不然服务器认不出 */
export const withMention = (id: string, text: string) => `@${agentName(id)} ${text}`;

/** 让新对话的助手按钮打开，等用户选 */
export function askAgentPick() {
  set({ pickNow: true });
}
export function pickAsked() {
  set({ pickNow: false });
}

const say = (body: string) => {
  void tell({ title: "其他助手", body });
};

/**
 * 服务器的 agents（store.ts 的 onChat 交过来）。照官方 onAgents 处理一次登录或退出的五种结局。
 * isNew：现在停在新对话上（登录成功时把它切到这个助手，运行位置不动）。
 */
export function onAgents(raw: any, hooks: { isNew(): boolean }) {
  if (askedEpoch !== epoch) return; // 切账号后还没问过：上一个账号晚到的
  const next: AgentsState = { on: !!raw?.on, agents: Array.isArray(raw?.agents) ? raw.agents : [] };
  const s = get(),
    before = s.state,
    id = s.wait;
  const patch: Partial<AgentsStore> = { state: next, asking: false };
  let msg = "";
  if (id) {
    const a = find(next, id),
      was = find(before, id);
    const n = agentName(id, next);
    if (a?.signed_in && !was?.signed_in) {
      pasted = "";
      Object.assign(patch, { wait: "", dialog: null });
      if (hooks.isNew()) {
        patch.newAgent = id;
        msg = `${n} 已登录。新对话已切换到 ${n}。`;
      } else msg = `${n} 已登录。开新对话时，在输入框旁的助手按钮里选它。`;
    } else if (a && !a.signed_in && was?.signed_in) {
      patch.wait = "";
      msg = `已退出 ${n} 登录。`;
    } else if (a && !a.signed_in && !a.login && pasted === id) {
      pasted = "";
      Object.assign(patch, { wait: "", dialog: s.dialog?.id === id ? null : s.dialog });
      msg = `${n} 没有登录成功：授权码可能已过期或复制不全。请再点一次登录。`;
    } else if (a?.login) {
      if (s.dialog?.id === id && !s.dialog.sent) patch.dialog = { id, login: a.login };
    } else if (a && !a.signed_in && was?.login && !(s.dialog?.id === id && !s.dialog.login)) {
      // 码过期了。弹窗还在「正在准备登录…」的，是用户刚又点了一次登录，旧码的过期推送不关它
      const open = s.dialog?.id === id;
      Object.assign(patch, { wait: "", dialog: open ? null : s.dialog });
      if (open) msg = `${n} 的登录码已过期，没有登录。需要时请再点一次登录。`;
    }
  }
  const na = patch.newAgent ?? s.newAgent;
  if (na !== "claude" && !canPick(na, next)) patch.newAgent = "claude"; // 退出了、或服务器不再列出它
  if (s.replyTo && !canPick(s.replyTo.id, next)) patch.replyTo = null; // 选来答下一条的助手退出了
  set(patch);
  if (msg) say(msg);
}

/** 等登录或退出时来的没有会话的出错，算这次的（官方 agentErr）：关弹窗、说原因。返回是否收下了 */
export function agentErr(text: string): boolean {
  if (!get().wait) return false;
  pasted = "";
  set({ wait: "", dialog: null });
  say(serverText(text));
  return true;
}

/** 新对话回到 Claude（store.ts 的 newChat 调） */
export function resetNewAgent() {
  if (get().newAgent !== "claude") set({ newAgent: "claude" });
}

/** 断线：还在准备、在等结果的登录和退出不会有下文了。链接已经给出来的不动：在浏览器里登好，连上后问到了照样提示 */
export function offlineAgents() {
  set({ asking: false });
  const { wait, dialog, state } = get();
  if (dialog ? dialog.login && !dialog.sent : find(state, wait)?.login) return;
  if (dialog) agentErr("连接断了，登录没有完成。连上后请再点一次登录。");
  pasted = "";
  set({ wait: "", dialog: null });
}

/** 换账号：上一个账号的助手状态、弹窗、等待中的登录都清掉，晚到的推送不收 */
export function resetAgents() {
  epoch++;
  pasted = "";
  set(initial());
}
