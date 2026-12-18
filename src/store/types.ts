import type { C2Info, ConnState } from "../bridge";
import type { Timeline, Item, SessionStats } from "../timeline";
import type { ActivityRecord } from "../activity";
import type { CloudRecord } from "../cloud/panel";
import type { McpRuntimeState, McpServerCfg } from "../mcp";
import type { StoreApi } from "zustand";
import type { PanelTab } from "./panel-tabs";
import type { TurnView } from "../turn-files";

export type SettingsTab =
  | "general"
  | "appearance"
  | "snapshots"
  | "claude"
  | "instructions"
  | "mcp"
  | "snippets"
  | "schedules"
  | "cloud"
  | "plugins"
  | "subscription"
  | "support"
  | "account";
export type ExportFormat = "md" | "html" | "full" | "raw" | "copy";
export type SearchTab = "all" | "sessions" | "folders" | "skills" | "actions";

export interface Session {
  id: string;
  title?: string;
  running?: boolean;
  archived?: boolean;
  updated_at: number;
  folder?: string;
  project_id?: string;
  project?: string;
  device?: string;
  waiting?: string;
  /** C2 Cloud：只存在这台电脑上，服务器没有（cloud/convs.ts）；size 是文件大小 */
  local?: boolean;
  size?: number;
  /** C2 Cloud：这个对话在这台电脑上跑（没有就是在云端容器里跑）；开始时定下，之后不变 */
  on_computer?: boolean;
  /** C2 Cloud：用的助手不是 Claude 时才有（`codex`、`gemini`）；开始时定下，之后不变。见 cloud/agents.ts */
  agent?: string;
}
/** C2 Cloud 的容器状态（cloud_get 的回答）：磁盘用量和单个文件上限 */
export interface CloudState {
  running?: boolean;
  folder?: string;
  files?: { used?: number; quota?: number; file_max?: number };
}
export interface Consent {
  id: string;
  tool: string;
  summary: string;
  at: number;
}
export type MascotMood =
  "idle" | "thinking" | "typing" | "conducting" | "notification" | "error" | "happy" | "sleeping" | "compacting";

export interface Account {
  id: string;
  name: string;
}
export interface Snippet {
  n: string;
  v: string;
}
export type ConsentMode = "skip" | "exec" | "all";
export interface Prefs {
  folders: string[];
  lastFolder: string;
  model: string;
  effort: string;
  name: string;
  accounts: Account[];
  active: string;
  snippets: Snippet[];
  editor: string;
  consent: ConsentMode;
  denyAsk: boolean;
  writesInFolder: boolean;
  net: boolean;
  hooks: boolean;
  keepRunning: boolean;
  mcp: McpServerCfg[];
  /** C2 Cloud：云端对话改动前先问我；新对话在哪里运行 */
  askFirst: boolean;
  /** 文件页看本机还是云端（原版 prefs.filesPlace）；空 = 跟着当前对话 */
  filesPlace: "pc" | "cloud" | "";
  /** 导出账号数据时带上云端的工作文件（原版 prefs.exportWork） */
  exportWork: boolean;
  /** 允许 Claude 操作鼠标和键盘（macOS、Windows；没关过就是开，跟官方 prefs.desktop !== false） */
  desktop: boolean;
  /** 当前账号在 Cloud 服务器上的成员 id（原版记的），本机对话按它分文件夹 */
  me: string;
}
/** 从某条消息重来：发送时用 chat_rewind 开一个新对话，记得到 at 为止的内容；atMs 用于查找该时间点之后可撤销的文件改动。 */
/** fork：从某条回答分叉，接着往下说。text 永远是空的，输入框里的字归草稿管 */
export interface Rewind {
  session: string;
  at: string | null;
  text: string;
  atMs: number;
  seq: number;
  fork?: boolean;
}
/** 输入框里 ! 跑的命令：输出会附在下一条消息前面交给 Claude。 */
export interface ShellRun {
  id: number;
  command: string;
  folder: string;
  running: boolean;
  code: number | null;
  out: string;
  /** C2 Cloud：在云端容器里跑的 */
  cloud?: boolean;
  /** 没跑起来（服务器拒绝、没回应）：out 是原因，不附进下一条消息 */
  never?: boolean;
}
/** 切换账号的进度，来自本地服务 GET /api/account/switch（server/accounts.mjs）。 */
export interface SwitchJob {
  id: string;
  name: string;
  phase: string;
  detail: string;
  ok?: boolean;
  error?: string;
}
/** C2 的升级通知和"下载并对比"的进度，来自本地服务 GET /api/update（server/update.mjs）。 */
export interface UpdateNotice {
  version: string;
  current: string;
  notes: string;
  platform: string;
  artifact: { platform: string; url: string; sha256: string } | null;
}
/** 一个云端文件的下载：进度 / 下到哪了 / 为什么没成。按容器里的路径记，步骤行、文件卡、面板共用。 */
export interface CloudDownload {
  state: "busy" | "done" | "bad";
  got: number;
  size: number;
  local?: string;
  error?: string;
}
export interface Delta {
  added: string[];
  removed: string[];
}
export interface UpdateSummary {
  from: string;
  to: string;
  appVersion: string;
  dir: string;
  bridgeChanged: boolean;
  missing: string[];
  files: { added: string[]; removed: string[]; changed: { file: string; plus?: number; minus?: number }[] };
  invoke: Delta;
  listen: Delta;
  msgs: Delta;
}
export interface UpdateJob {
  version: string;
  phase: string;
  detail: string;
  got?: number;
  total?: number;
  ok?: boolean;
  error?: string;
  summary?: UpdateSummary;
}
export interface UpdateView {
  notice: UpdateNotice | null;
  current: string;
  dismissed: boolean;
  job: UpdateJob | null;
}
/** 打开 / 重开窗口 / 重启 C2 的进度，来自本地服务 GET /api/c2（server/c2ctl.mjs）。 */
export interface CtlJob {
  kind: "open" | "window" | "restart" | "pair";
  phase: string;
  detail: string;
  ok?: boolean;
  error?: string;
}
export interface C2State {
  conn: ConnState;
  connDetail?: string;
  status: string;
  member: string;
  usage: any;
  sessions: Session[];
  current: string | null;
  items: Item[];
  todos: Timeline["todos"];
  context: number;
  compactedFrom: number | null;
  stats: SessionStats;
  hasMore: boolean;
  loading: boolean;
  historyError: string;
  consents: Consent[];
  consentReplies: ReadonlySet<string>;
  rememberedConsentCommands: Set<string>;
  autoAllowedConsent: string | null;
  prefsLoaded: boolean;
  prefs: Prefs;
  model: string;
  effort: string;
  folder: string;
  /** 新对话明确选了「不选文件夹」（官方 0.1.60）：存盘，再选任何文件夹就清掉；`folder` 这时为空 */
  noFolder: boolean;
  planBy: Record<string, boolean>;
  /** 下一个新对话在哪跑。每次都从本机开始，选云端只管那一个，不存盘（官方 0.1.49 起） */
  newPlace: "cloud" | "computer";
  filter: string;
  hits: Record<string, string>;
  /** hits 是搜哪个词得到的；和正在搜的词不一样就别显示 */ hitsFor: string;
  searching: boolean;
  flash: MascotMood | null;
  lastActivity: number;
  lastKind: string;
  desktopActing: { what: string; at: number } | null;
  error: string;
  switchJob: SwitchJob | null;
  /** 当前界面跑在哪个内核里（kernels.ts）；另一个内核的账号，合并进账号菜单 */

  update: UpdateView | null;
  applying: "" | "working" | string; // applying：空 / 正在装 / 失败原因
  c2: C2Info | null;
  ctlJob: CtlJob | null;
  rewind: Rewind | null;
  shell: ShellRun[];
  // 右侧面板与持久化活动记录
  activities: ActivityRecord[];
  panelOpen: boolean;
  panelTab: PanelTab;
  /** 开着的标签，按顺序；panelTab 不在里面就是全关掉了 */ panelTabs: PanelTab[];
  panelWidth: number;
  panelFile: string | null;
  panelFileLine: number | null;
  /** 改动页只看这一轮；null 是整个对话 */
  panelTurn: TurnView | null;
  /** 正在记这一轮结束时的文件；记完一次 turnRev 加一 */
  turnSaving: Record<string, boolean>;
  turnRev: number;
  unseen: { changes: number; output: number };
  draftInsert: {
    text: string;
    seq: number;
    /** 没送到的消息还回来，这里写原因（已经说过就空着）：输入框空着才放，否则写成提示 */ lost?: string;
    images?: { media_type: string; data: string }[];
    /** 在输入框上方说一句，改完或发出就没了 */ note?: string;
    /** 替换整框草稿（空白页模板） */ replace?: boolean;
    /** 替换后选中的字符范围（如【…】） */ select?: [number, number];
  } | null;
  /** C2 Cloud 接力：正在哪个对话里写交接摘要（一次一个） */
  handoff: string | null;
  /** 让原对话写交接摘要，再带着它开新对话；不给就是当前对话。摘要已经写好的直接带走。pick：开好后打开助手按钮让用户换助手 */
  startHandoff(session?: string, opts?: { pick?: boolean }): Promise<void>;
  // 能力 D：旁路提问 /btw、跨会话引用与发消息
  /** 正在搬的对话：back 送回云端，here 移到这台电脑（一次一个）。done / size 是搬了多少字节，刚开始还不知道；auto 是到时间自己移的，侧栏不显示 */
  convMove: { id: string; to: "back" | "here"; done?: number; size?: number; auto?: boolean } | null;
  /** auto：到时间自己移的，没移成也不在对话里说 */
  moveConvHere(id: string, auto?: boolean): Promise<boolean>;
  reloadLocal(): Promise<void>;
  sendConvBack(id: string): Promise<boolean>;
  btwOpen: boolean;
  btwReturnSession: string | null;
  crossOpen: "ref" | "send" | null;
  // 顺序 10：多窗格分屏（独立第二条 Timeline，支持双会话同时流式阅读与发送）
  splitSession: string | null;
  splitRatio: number;
  splitItems: Item[];
  splitHasMore: boolean;
  splitLoading: boolean;
  splitHistoryError: string;
  // 设置中心（能力 B + 界面第 6 批）
  settingsTab: SettingsTab | null;
  settingsTarget: { title: string; sub?: string; fallback?: string; seq: number } | null;
  ccValues: Record<string, any> | null;
  ccSaving: boolean;
  instructions: string | null;
  instSaving: boolean;
  instNotice: string;
  accountInfo: any;
  cardNotice: { ok: boolean; text: string } | null;
  /** 「通知管理员」按钮：发出中 / 已通知（原版 acctAskBusy、acctAskNote）。 */
  acctAsk: "" | "busy" | "sent";
  mcpState: McpRuntimeState[];
  adminNet: boolean;
  // 弹窗与会话状态标记（纯界面偏好已拆至 ui-prefs.ts）
  searchOpen: boolean;
  searchTab: SearchTab;
  shortcutsOpen: boolean;
  unreadSessions: Record<string, true>;
  awaitingSessions: Record<string, true>;
  exporting: boolean;
  /** C2 Cloud：云端文件的下载状态 */
  downloads: Record<string, CloudDownload>;
  /** C2 Cloud：容器状态（null 是还没问过）；已经撤销的云端步骤，键是「对话:步骤」 */
  cloudState: CloudState | null;
  cloudUndone: Record<string, true>;
  /** C2 Cloud：自己在容器里用 ! 跑的命令，和 Claude 的命令一起进面板「输出」 */
  cloudBangs: CloudRecord[];
  fetchCloud(): void;
  /** 撤销云端对话里的一处改动；later 是同一个文件之后的改动，服务器会一起放回去，一并记成已撤销。 */
  undoCloud(rec: CloudRecord, later: CloudRecord[]): Promise<boolean>;
  // 动作
  downloadCloudFile(path: string): Promise<void>;
  showDownload(path: string): void;
  /** 额度重置后的自动继续：取消它 */
  cancelResume(session: string, itemId: number): Promise<void>;
  /** 任务到了单次上限：让它接着做 */
  continueTask(session: string): Promise<void>;
  markUnread(id: string): void;
  sendBackground(
    text: string,
    folder: string | undefined,
    onSession: (session: string) => void,
    onRefused: (why: string) => void,
  ): Promise<void>;
  open(id: string): void;
  newChat(): void;
  send(
    text: string,
    images: { media_type: string; data: string }[],
    expectedSession?: string | null,
    directRewind?: Pick<Rewind, "session" | "at" | "atMs">,
    onSession?: (session: string) => void,
  ): Promise<void>;
  stop(): void;
  loadOlder(automatic?: boolean): boolean;
  reloadHistory(split?: boolean): void;
  answer(session: string, qid: string, answer: unknown): Promise<void>;
  consentReply(id: string, allow: boolean, remember?: boolean, minutes?: number): void;
  setConsentMode(mode: ConsentMode): Promise<void>;
  setLocalPref(
    key:
      | "denyAsk"
      | "writesInFolder"
      | "net"
      | "hooks"
      | "keepRunning"
      | "editor"
      | "askFirst"
      | "filesPlace"
      | "exportWork"
      | "desktop",
    value: any,
  ): Promise<boolean>;
  clearDesktopActing(): void;
  stopDesktopActing(): Promise<void>;
  saveSnippets(snippets: Snippet[]): void;
  openSettings(tab?: SettingsTab, target?: { title: string; sub?: string; fallback?: string }): void;
  closeSettings(): void;
  openSearch(tab?: SearchTab): void;
  closeSearch(): void;
  setShortcutsOpen(on: boolean): void;
  exportChat(fmt: ExportFormat): Promise<void>;
  createWorktree(root: string): Promise<void>;
  /** quiet：只加回列表，不换新对话选的文件夹，也不往输入框里放字 */
  addAllowedFolder(folderPath: string, quiet?: boolean): Promise<void>;
  removeAllowedFolder(folderPath: string): Promise<void>;
  /** 弹系统的选文件夹框，选中就加成工作区 */
  pickWorkspace(): Promise<void>;
  fetchCCSettings(): void;
  saveCCSettings(values: Record<string, any>): void;
  fetchInstructions(): void;
  saveInstructions(text: string): void;
  fetchAccountInfo(): void;
  askAdmin(): void;
  redeemCard(code: string): Promise<void>;
  redeemMonth(): Promise<void>;
  refreshMcp(): Promise<void>;
  toggleMcp(name: string, on: boolean): Promise<void>;
  reconnectMcp(name: string): Promise<void>;
  importMcp(): Promise<string>;
  addMcpServer(cfg: McpServerCfg, replace?: string): Promise<{ ok: boolean; message: string }>;
  removeMcpServer(name: string): Promise<{ ok: boolean; message: string }>;
  /** 设了 `folder` 就一起定 `noFolder`：只有 `{ folder: "", noFolder: true }` 置上，其余都清掉 */
  setPick(p: Partial<Pick<C2State, "model" | "effort" | "folder" | "noFolder">>): void;
  togglePlan(): void;
  rename(id: string, title: string): void;
  archive(id: string, archived: boolean): void;
  remove(id: string): void;
  search(q: string): void;
  switchAccount(id: string): Promise<void>;
  dismissSwitch(): void;
  refreshUpdate(): Promise<void>;
  inspectUpdate(): Promise<void>;
  applyUpdate(): Promise<void>;
  dismissUpdate(): void;
  revealUpdate(): void;
  c2Action(act: "open" | "window" | "restart" | "pair"): Promise<void>;
  trustVersion(): Promise<void>;
  startRewind(session: string, at: string | null, text: string, atMs?: number): void;
  startFork(session: string, at: string): void;
  cancelRewind(): void;
  runShell(command: string): Promise<void>;
  dropShell(id: number): void;
  setPanel(open: boolean): void;
  togglePanel(): void;
  setPanelTab(tab: PanelTab): void;
  closePanelTab(tab: PanelTab): void;
  setPanelWidth(w: number): void;
  openPanelFile(rel: string, line?: number | null): Promise<void>;
  closePanelFile(): void;
  /** 改动页只看一轮；null 回到整个对话 */
  showTurn(turn: TurnView | null): void;
  setBtwOpen(on: boolean): void;
  startBtw(question: string): Promise<void>;
  finishBtw(): void;
  setCrossOpen(mode: "ref" | "send" | null): void;
  fetchSessionDigest(sessionId: string): Promise<string>;
  sendToSession(sessionId: string, text: string): Promise<void>;
  /** 还没发出去的消息不等了，放回输入框 */
  takeBackSend(id: string): void;
  openSplit(sessionId?: string): void;
  closeSplit(): void;
  swapSplit(): void;
  setSplitRatio(ratio: number): void;
  loadOlderSplit(automatic?: boolean): boolean;
  sendSplit(text: string): Promise<boolean>;
  stopSplit(): void;
  undoChange(id: string, quiet?: boolean): Promise<boolean>;
  undoAllChanges(ids: string[], session?: string): Promise<{ ok: number; failed: number }>;
  changesSince(session: string, atMs: number): ActivityRecord[];
  restoreSince(session: string, atMs: number): Promise<boolean>;
  runPanelShell(command: string): Promise<void>;
  openInEditor(rel: string, line?: number | null, target?: { root: string; session: string }): Promise<void>;
  /** rel 为空就是项目文件夹自己 */ revealInFinder(rel: string): Promise<void>;
  insertDraft(text: string, opts?: { replace?: boolean; select?: [number, number]; note?: string }): void;
  /** 只在新界面里显示的一行提示（不发给 Claude）。 */
  localNote(text: string, tone?: "err" | "warn"): void;
  /** 按指定会话投递本地提示：若用户已切走则暂存，回到该会话再显示，绝不串会话。 */
  localNoteFor(session: string | null, text: string, tone?: "err" | "warn", handoff?: boolean): void;
}

export type SetC2 = StoreApi<C2State>["setState"];
export type GetC2 = StoreApi<C2State>["getState"];
