// C2 Cloud：保存在这台电脑上的对话（对应原版 local.js）。文件由核心那侧的 conv_* 命令读写，
// 这里只管两件搬运：送回云端（conv_put）和移到这台电脑（conv_move / conv_get / conv_stored），每块都带 sha256。
// 服务器的每一步都能重复做，丢了回答就再问一次。回包是 c2ly-chat 里的 conv_* 事件，store 收到后交给 onConvAnswer。
import { transport } from "../bridge";
import type { ChatEvent } from "../timeline";
import { Refused, accountWorkSignal, askAgain, b64bytes, refused, sha256hex } from "./files";

const CHUNK = 512 * 1024;
const { invoke } = transport;
export const isConvEvent = (kind: string) => kind.startsWith("conv_");
export interface LocalConv {
  id: string;
  title?: string;
  updated_at: number;
  created_at?: number;
  folder?: string;
  archived?: boolean;
  size: number;
  local: true;
}

interface Wait {
  kinds: string[];
  offset?: number;
  ok: (a: any) => void;
  bad: (e: Error) => void;
}
const waits = new Map<string, Wait>();
export function onConvAnswer(kind: string, text: string) {
  let a: any;
  try {
    a = JSON.parse(text);
  } catch {
    return;
  }
  const w = waits.get(a?.session);
  if (!w) return;
  if (kind === "conv_error") w.bad(new Refused(a.error || "服务器拒绝了"));
  else if (w.kinds.includes(kind) && (kind !== "conv_data" || a.offset === w.offset)) w.ok({ kind, ...a });
}
const convAsk = (msg: any, kinds: string[], signal: AbortSignal): Promise<any> =>
  askAgain(
    msg,
    (ok, bad) => {
      const w: Wait = { kinds, offset: msg.offset, ok, bad };
      waits.set(msg.session, w);
      return () => {
        if (waits.get(msg.session) === w) waits.delete(msg.session);
      };
    },
    60_000,
    signal,
  );

/** 这个账号存在本机的对话。读不到（desk 没有这个命令、文件夹还没有）就是没有。 */
export async function listLocal(account: string): Promise<LocalConv[]> {
  if (!account) return [];
  const all = await invoke<any[]>("conv_list", { account }).catch(() => []);
  return (Array.isArray(all) ? all : []).map((c) => ({
    id: String(c.id),
    title: c.head?.title || "",
    updated_at: c.head?.updated_at || 0,
    created_at: c.head?.created_at || 0,
    folder: c.head?.folder || undefined,
    archived: !!c.head?.archived,
    size: c.size || 0,
    local: true as const,
  }));
}

/** 账号被从别的服务器搬过来（usage.former 是旧账号 ID）：本机按旧 ID 存的对话归到现在的账号下，
 *  之后照样能送回新服务器（照官方 8099b15）。同一组旧 ID 只归并一次；没有要归并的返回 null。 */
let adopted = "";
export function adoptFormer(me: string, former: unknown): Promise<number> | null {
  const from = Array.isArray(former) ? former.map(String).filter((f) => f && f !== me) : [];
  const key = `${me}:${from.join(",")}`;
  if (!me || !from.length || key === adopted) return null;
  adopted = key;
  return (async () => {
    let n = 0;
    for (const f of from) n += Number(await invoke("conv_adopt", { account: me, from: f }).catch(() => 0)) || 0;
    return n;
  })();
}

type LocalEvent = [number, string, string];
const chatEvents = (events: LocalEvent[], firstId: number): ChatEvent[] =>
  events.map(([at, kind, text], i) => ({ id: firstId + i, at, kind, text }));

export async function localEventsPage(account: string, id: string, before?: number) {
  const page = await invoke<{ firstId: number; events: LocalEvent[]; more: boolean }>(
    "conv_events_page",
    { account, id, before: before ?? null },
    30_000,
  );
  return { events: chatEvents(page.events, page.firstId), more: page.more };
}

// 导出和摘要仍读取完整归档；打开和翻页不会把整份归档放进这里。
const opened = new Map<string, Promise<ChatEvent[]>>();
export function localEvents(account: string, id: string, signal?: AbortSignal): Promise<ChatEvent[]> {
  const key = `${account}\0${id}`;
  let p = opened.get(key);
  if (!p) {
    p = invoke<LocalEvent[]>("conv_events", { account, id }, 30_000).then((all) => chatEvents(all, 1));
    p.catch(() => opened.delete(key));
    opened.set(key, p);
    if (opened.size > 2) opened.delete(opened.keys().next().value!);
  }
  if (!signal) return p;
  if (signal.aborted)
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("读取本机对话已取消"));
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason instanceof Error ? signal.reason : new Error("读取本机对话已取消"));
    signal.addEventListener("abort", cancel, { once: true });
    p!.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}
export async function removeLocal(account: string, id: string) {
  opened.delete(`${account}\0${id}`);
  await invoke("conv_remove", { account, id });
}
export async function searchLocal(account: string, q: string): Promise<Record<string, string>> {
  const found = await invoke<any[]>("conv_search", { account, q }, 30_000).catch(() => []);
  return Object.fromEntries((Array.isArray(found) ? found : []).map((h) => [h.id, h.snippet]));
}

/** 搬了多少字节、一共多少 */
type Progress = (done: number, size: number) => void;

/** 送回云端，接着聊。服务器说收齐了才删本机这份。 */
export async function sendBack(account: string, id: string, progress: Progress) {
  const signal = accountWorkSignal();
  const held = await invoke<{ digest: string; size: number }>("conv_digest", { account, id }, 60_000);
  for (let offset = 0, rounds = 0; ; rounds++) {
    signal.throwIfAborted();
    if (rounds > 8192) throw new Error("服务器一直在要同一块");
    progress(offset, held.size);
    const data = await invoke<string>("conv_read", { account, id, offset, len: CHUNK }, 30_000);
    const bytes = b64bytes(data),
      end = offset + bytes.length;
    const a = await convAsk(
      { t: "conv_put", session: id, offset, data, sum: await sha256hex(bytes), last: end >= held.size },
      ["conv_part", "conv_back"],
      signal,
    );
    if (a.kind === "conv_back") break;
    offset = Math.min(typeof a.next === "number" ? a.next : end, held.size); // 服务器从哪接着收
  }
  await removeLocal(account, id).catch(() => {}); // 没删掉也不要紧：之后会和服务器核对再删（reconcile，用官方核心时由原版做）
}

/** 移到这台电脑。本机写完、和服务器核对过 sha256，服务器才删它那份。written：本机这份已经完整了。 */
export async function moveHere(account: string, id: string, written: () => Promise<void>, progress: Progress) {
  const signal = accountWorkSignal();
  let begun = false,
    whole = false;
  try {
    const made = await convAsk({ t: "conv_move", session: id }, ["conv_ready"], signal);
    signal.throwIfAborted();
    await invoke("conv_begin", { account, id });
    begun = true;
    for (let offset = 0; ;) {
      signal.throwIfAborted();
      progress(offset, made.size);
      const p = await convAsk({ t: "conv_get", session: id, offset }, ["conv_data"], signal);
      const bytes = b64bytes(p.data);
      if ((await sha256hex(bytes)) !== p.sum) throw new Error("有一块数据传坏了");
      signal.throwIfAborted();
      await invoke("conv_write", { account, id, data: p.data });
      offset += bytes.length;
      if (p.last) break;
      if (!bytes.length) throw new Error("数据没传完就结束了");
    }
    signal.throwIfAborted();
    const held = await invoke<{ digest: string; size: number }>("conv_end", { account, id, ok: true }, 60_000);
    begun = false;
    whole = true;
    if (held.digest !== made.digest || held.size !== made.size) throw new Refused("写到本机的和服务器发来的不一样");
    signal.throwIfAborted();
    await written();
    await convAsk({ t: "conv_stored", session: id, digest: held.digest }, ["conv_cleared"], signal);
  } catch (e) {
    if (begun) invoke("conv_end", { account, id, ok: false }).catch(() => {});
    // 被拒绝：服务器还留着这个对话，本机这份不要了。没等到回答：先留着，之后再和服务器核对（reconcile，用官方核心时由原版做）
    if (refused(e) && whole) await removeLocal(account, id).catch(() => {});
    if (!whole && !signal.aborted) invoke("control", { msg: { t: "conv_cancel", session: id } }).catch(() => {});
    throw e;
  }
}

/** 本机和服务器两边都有的对话（写完本机后没等到确认、送回后没删掉）：拿本机的指纹问一次。
 *  服务器认可就删它那份；不认可说明服务器那份更新，删本机的。没等到回答就都留着，下次再问。 */
export async function reconcile(account: string, id: string): Promise<void> {
  const signal = accountWorkSignal();
  const held = await invoke<{ digest: string; size: number }>("conv_digest", { account, id }, 60_000);
  try {
    await convAsk({ t: "conv_stored", session: id, digest: held.digest }, ["conv_cleared"], signal);
  } catch (e) {
    if (refused(e)) await removeLocal(account, id);
    else throw e;
  }
}
