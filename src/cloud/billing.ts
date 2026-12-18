// C2 Cloud：订阅（到期日、续费、升级、发票）和支持工单（对应原版 billing.js）。
// 回答是没有会话的 event：sub_* / inv_* / tk_*，内容是 JSON，store.ts 在别的处理之前交到这里。
// 续费和发票的链接里带密钥：到了就打开，不存、不写日志、不显示。
// 原版前端在下面照常运行，收到同样的消息会自己 open_url（billing.js 的 onBilling），这里不能再开一次，不然开两个页面。
import { create } from "zustand";
import { control, isEmbedded, readParentPrefs, transport } from "../bridge";
import { serverText } from "./settings";

export interface Order {
  plan: string;
  months: number;
  price: string;
  paid_at?: number;
  test?: boolean;
  state?: string;
  end?: number;
  invoice?: string;
}
export interface SubState {
  ends_on?: string;
  days_left: number;
  can_upgrade?: boolean;
  can_renew?: boolean;
  why_not?: string;
  plan?: { name?: string; tier?: string; cpus: number; mem_gb: number; disk_gb: number; fits?: string };
  orders: Order[];
}
export interface Ticket {
  id: string | number;
  subject: string;
  state: string;
  last_by?: string;
  updated_at: number;
  unread?: number;
}
export interface Thread {
  ticket: { id: string | number; subject: string; state: string };
  msgs: { by: string; at: number; text: string }[];
}

interface Billing {
  sub: SubState | null;
  /** 在等网站链接的是哪个按钮：renew / upgrade / 发票号 */
  subBusy: string;
  note: string;
  noteErr: boolean;
  tickets: { on: boolean; tickets: Ticket[] } | null;
  thread: Thread | null;
  /** 在等工单的哪件事："new" / "reply" / "close" / "get" */
  tkBusy: string;
  tkErr: string;
  subject: string;
  text: string;
  reply: string;
}

const EMPTY: Billing = {
  sub: null,
  subBusy: "",
  note: "",
  noteErr: false,
  tickets: null,
  thread: null,
  tkBusy: "",
  tkErr: "",
  subject: "",
  text: "",
  reply: "",
};
export const useBilling = create<Billing>(() => ({ ...EMPTY }));
const set = useBilling.setState;
const get = useBilling.getState;

const WAIT = 20_000;
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const unreadOf = (s: Pick<Billing, "tickets">) =>
  (s.tickets?.tickets || []).reduce((n, x) => n + (x.unread || 0), 0);

// ---- 订阅 ----
let subTimer = 0;
function subWait() {
  clearTimeout(subTimer);
  subTimer = window.setTimeout(() => {
    if (get().subBusy || !get().sub) set({ subBusy: "", note: "服务器没有回应，请再试一次。", noteErr: true });
  }, WAIT);
}
function subFail(e: unknown) {
  clearTimeout(subTimer);
  set({ subBusy: "", note: serverText(msgOf(e)), noteErr: true });
}

export function getSub() {
  if (!get().sub) {
    set({ note: "", noteErr: false });
    subWait();
  }
  control({ t: "sub_get" }).catch((e) => {
    if (!get().sub) subFail(e);
  });
}
/** 续费或升级：服务器给一个网站链接，在浏览器里付款 */
export function renew(up: boolean) {
  if (get().subBusy) return;
  set({ subBusy: up ? "upgrade" : "renew", note: "", noteErr: false });
  subWait();
  control({ t: "sub_renew", lang: readParentPrefs()?.lang || "zh", ...(up ? { up: true } : {}) }).catch(subFail);
}
export function openInvoice(number: string) {
  if (get().subBusy) return;
  set({ subBusy: number, note: "", noteErr: false });
  subWait();
  control({ t: "invoice_open", number }).catch(subFail);
}
/** 链接由原版打开；只有内嵌着、原版又没有 billing.js 时才由这里开。 */
function openOnce(url: string) {
  if (!isEmbedded) return; // 转发模式：C2 窗口里的原版也收到了
  try {
    if (typeof (window.parent as any).onBilling === "function") return;
  } catch {
    return;
  }
  transport.invoke("open_url", { url }).catch((e) => set({ note: msgOf(e), noteErr: true }));
}

// ---- 工单 ----
let tkTimer = 0;
/** 正要看的工单：回答到了才打开；点了返回就不再弹开 */
let want: string | number | null = null;

export function getTickets() {
  control({ t: "ticket_list" }).catch(() => {});
}
function tkSend(busy: string, msg: Record<string, unknown>) {
  if (get().tkBusy) return;
  set({ tkBusy: busy, tkErr: "" });
  clearTimeout(tkTimer);
  tkTimer = window.setTimeout(() => {
    if (get().tkBusy)
      set({
        tkBusy: "",
        tkErr:
          busy === "new" || busy === "reply"
            ? "服务器没有回应，内容还在，请再发一次。"
            : "服务器没有回应，请再试一次。",
      });
  }, WAIT);
  control(msg).catch((e) => tkFail(msgOf(e)));
}
function tkFail(error: string) {
  clearTimeout(tkTimer);
  set({ tkBusy: "", tkErr: serverText(error) });
}

export function openTicket(id: string | number) {
  if (get().tkBusy) return;
  want = id;
  tkSend("get", { t: "ticket_get", ticket: id });
}
export function newTicket() {
  const { subject, text, tkBusy } = get();
  if (tkBusy) return;
  want = "new";
  tkSend("new", { t: "ticket_new", subject: subject.trim(), text: text.trim() });
}
export function replyTicket(id: string | number) {
  tkSend("reply", { t: "ticket_reply", ticket: id, text: get().reply.trim() });
}
export function closeTicket(id: string | number) {
  tkSend("close", { t: "ticket_close", ticket: id });
}
export function leaveThread() {
  want = null;
  clearTimeout(tkTimer);
  set({ thread: null, tkErr: "", tkBusy: "", reply: "" });
  getTickets();
}

function onThread(v: Thread) {
  const s = get();
  const id = v.ticket.id,
    here = s.thread?.ticket.id === id;
  // 超时以后才到的回答：主题就是草稿里那个，说明其实已经建好了，草稿要清掉，免得再发一遍
  const made = want === "new" || (!!s.subject.trim() && v.ticket.subject === s.subject.trim());
  if (made || want === id || here) {
    const mine = [...v.msgs].reverse().find((m) => m.by !== "support");
    const sent = here && !!s.reply.trim() && (s.tkBusy === "reply" || mine?.text === s.reply.trim());
    clearTimeout(tkTimer);
    want = null;
    set({
      thread: v,
      tkBusy: "",
      tkErr: "",
      ...(made ? { subject: "", text: "" } : {}),
      ...(sent || !here ? { reply: "" } : {}),
    });
  }
  getTickets(); // 看过了，未读数变了
}

// ---- 收消息、上线、换账号 ----
export const isBilling = (kind: unknown) => typeof kind === "string" && /^(sub|inv|tk)_/.test(kind);
export function onBilling(kind: string, text: string) {
  let v: any = {};
  try {
    v = JSON.parse(text) || {};
  } catch {
    /* 当成空的 */
  }
  switch (kind) {
    case "sub_state":
      // 先到的是读取的回答，不放开正在等链接的按钮；「没有回应」那句作废
      set((s) => ({
        sub: { ...v, days_left: Number(v.days_left) || 0, orders: v.orders || [] },
        ...(s.sub ? {} : { note: "", noteErr: false }),
      }));
      if (!get().subBusy) clearTimeout(subTimer);
      return;
    case "sub_renew":
    case "inv_open":
      clearTimeout(subTimer);
      set({
        subBusy: "",
        note:
          kind === "sub_renew"
            ? "已在浏览器里打开续费页面（15 分钟内有效）。付款后这里会自动更新。"
            : "已在浏览器里打开发票。",
        noteErr: false,
      });
      openOnce(String(v.url || ""));
      return;
    case "sub_error":
      subFail(String(v.error || "出错了"));
      return;
    case "tk_list":
      set({ tickets: { on: !!v.on, tickets: v.tickets || [] } });
      return;
    case "tk_thread":
      if (v.ticket) onThread({ ticket: v.ticket, msgs: v.msgs || [] });
      return;
    case "tk_error":
      tkFail(String(v.error || "出错了"));
      return;
  }
}
/** 连上服务器：支持页要不要出现、有几条新回复，都要先问 */
export function billingOnline() {
  getSub();
  getTickets();
}
export function resetBilling() {
  clearTimeout(subTimer);
  clearTimeout(tkTimer);
  want = null;
  set({ ...EMPTY });
}
