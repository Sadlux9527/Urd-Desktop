// 第一次用内置核心：把官方 C2 Cloud 里存的设置搬过来。只搬下面列出的字段，邀请码那几项不搬。
// 纯函数，读官方和落盘在 import.ts。之后以 Urd 自己存的为准，不再回头看官方。
import { officialPrefs } from "../kernel-prefs.ts";
import type { ConnRec } from "./conn-state.ts";

type Obj = Record<string, any>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
const pick = (o: Obj, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));

/** 一条连接。official.connected 是官方记的「上次连着」，没有 joined 字段的老记录靠它判断登记过没有（官方 app.js 的 joined()）。 */
function connection(c: Obj, connected: boolean): ConnRec | null {
  if (!str(c.id) || !/^wss?:\/\//.test(str(c.url).trim())) return null;
  const waiting = !!(c.pending || c.invite || c.inviteText);
  // 新账号加到一半、还没登记成功：身份是空的，不搬
  if (c.from !== undefined && !c.joined) return null;
  const joined = !!(
    c.joined ||
    (Array.isArray(c.invites) && c.invites.length) ||
    (connected && !waiting && !c.needInvite)
  );
  return {
    ...pick(c, ["alt", "root"]),
    id: c.id,
    name: str(c.name) || "C2 Cloud",
    url: c.url.trim(),
    pin: str(c.pin),
    // 换身份换到一半（激活码没被接受过）就用换之前的；最早的 c1 没有 profile 字段，用的是默认身份
    profile: str(c.pending && c.prevProfile !== undefined ? c.prevProfile : c.profile),
    ...(c.prevUrl ? { prevUrl: c.prevUrl, prevPin: str(c.prevPin) } : {}),
    joined,
    ...(c.needInvite || (waiting && !joined) ? { needInvite: true } : {}),
  };
}

export interface Imported {
  prefs: Obj;
  proxy: string;
  mcp: Obj[];
}

export function importOfficial(official: Obj): Imported {
  const connections = list(official.connections)
    .map((c) => connection(c, !!official.connected))
    .filter((c): c is ConnRec => !!c);
  const active = connections.find((c) => c.id === official.active)?.id || connections[0]?.id || "";
  const root = connections.find((c) => c.id === active)?.root;
  return {
    prefs: {
      ...officialPrefs(official),
      connections,
      active,
      connected: !!official.connected,
      autoConnect: official.autoConnect !== false,
      wait: Number(official.wait) || 15,
      folders: [...new Set([...strs(official.folders), ...(root ? [root] : [])])],
      lastFolder: str(official.lastFolder),
      model: str(official.model),
      effort: str(official.effort),
      me: Object.fromEntries(
        Object.entries(official.me || {}).filter(
          ([id, v]) => typeof v === "string" && connections.some((c) => c.id === id),
        ),
      ),
      autoMove: official.autoMove !== false,
      pinned: strs(official.pinned),
      ...(str(official.backupDir) ? { backupDir: official.backupDir } : {}),
      backupKeep: Math.max(1, Math.min(30, Number(official.backupKeep) || 7)),
      backupDay: str(official.backupDay),
      schedules: list(official.schedules)
        .filter((x) => str(x.id))
        .map((x) => ({
          id: x.id,
          n: str(x.n),
          v: str(x.v),
          folder: str(x.folder),
          at: str(x.at),
          days: x.days === "weekdays" ? "weekdays" : "daily",
          on: !!x.on,
          last: str(x.last),
        })),
    },
    proxy: str(official.proxy).trim(),
    mcp: list(official.mcp).filter((m) => str(m.name)),
  };
}
