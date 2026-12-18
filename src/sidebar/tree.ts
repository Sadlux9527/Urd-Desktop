// 侧栏工作区列表、目录树、相对时间与排序纯函数（从 Sidebar.tsx 拆出，无 React 依赖）。
import type { Session } from "../store";
import { baseName as lastName, slash, trimSlash } from "../paths";

const DAY = 86400;

/** 云端对话分组键（不会和真实路径冲突） */
export const CLOUD_GROUP = "\u0001cloud";
/** 未关联文件夹分组键 */
export const UNBOUND_GROUP = "\u0001unbound";

export const normKey = (p: string) => slash(trimSlash(p));
export const folderBaseName = (p?: string) => (p ? lastName(p) : "未关联文件夹");
/** 给文件夹起的别名，没起过是 undefined。别名是按第一次见到的写法存的，同一个目录在 Windows 上有两种斜杠写法，按规范化后的路径再找一遍 */
export function folderAliasOf(path: string, alias: Record<string, string>): string | undefined {
  const key = normKey(path);
  return alias[path] || Object.entries(alias).find(([p]) => normKey(p) === key)?.[1];
}
/** 工作区的显示名 */
export const folderDisplayName = (path: string, alias: Record<string, string>) =>
  folderAliasOf(path, alias) || lastName(path);

export function dateGroupOf(t: number, t0: number): string {
  return t >= t0
    ? "今天"
    : t >= t0 - DAY
      ? "昨天"
      : t >= t0 - 7 * DAY
        ? "7 天内"
        : t >= t0 - 30 * DAY
          ? "30 天内"
          : "更早";
}

/** 相对时间短文本（照 DSH 侧栏：刚刚 / X分钟 / X小时 / X天 / X个月 / X年） */
export function relTime(sec: number, nowMs: number): string {
  if (!sec) return "";
  const diff = Math.max(0, Math.floor((nowMs - sec * 1000) / 1000));
  if (diff < 60) return "刚刚";
  const min = Math.floor(diff / 60);
  if (min < 60) return `${min}分钟`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}小时`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}天`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo}个月`;
  return `${Math.floor(day / 365)}年`;
}

export function reorderList(ids: string[], fromId: string, toId: string, after: boolean): string[] {
  if (fromId === toId) return ids;
  const next = ids.filter((id) => id !== fromId);
  const idx = next.indexOf(toId);
  if (idx < 0) return ids;
  next.splice(after ? idx + 1 : idx, 0, fromId);
  return next;
}

export function applyOrder<T>(items: T[], getId: (x: T) => string, order: string[]): T[] {
  if (!order.length) return items;
  const rank = new Map<string, number>();
  order.forEach((id, i) => rank.set(id, i));
  return items.slice().sort((a, b) => {
    const ra = rank.get(getId(a));
    const rb = rank.get(getId(b));
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return 0;
  });
}

export interface WsGroup {
  key: string;
  /** 原始路径（云端 / 未关联为 undefined） */
  path?: string;
  /** 显示名（考虑别名与重名消歧） */
  name: string;
  /** 重名时的上级目录提示 */
  hint?: string;
  list: Session[];
  /** 最近一条会话的更新时间 */
  latest: number;
}

export interface TreeDirNode {
  kind: "dir";
  key: string;
  name: string;
  depth: number;
  children: TreeNode[];
}

export interface TreeWsNode {
  kind: "ws";
  ws: WsGroup;
  depth: number;
  children: TreeNode[];
}

export type TreeNode = TreeDirNode | TreeWsNode;

/** 把带路径的工作区按真实目录层级组装成树（兼容 macOS `/` 与 Windows `\`，压缩单子中间目录） */
export function buildWorkspaceTree(items: WsGroup[]): TreeNode[] {
  if (!items.length) return [];
  interface RawNode {
    seg: string;
    full: string;
    ws?: WsGroup;
    children: Map<string, RawNode>;
  }
  const splitParts = (p: string) => normKey(p).split("/").filter(Boolean);
  const parsed = items.map((ws) => ({ ws, parts: splitParts(ws.path!) }));

  let common = parsed[0].parts.slice(0, -1);
  for (let i = 1; i < parsed.length; i++) {
    const p = parsed[i].parts;
    let k = 0;
    while (k < common.length && k < p.length - 1 && common[k] === p[k]) k++;
    common = common.slice(0, k);
  }
  const drop = items.length > 1 && common.length > 0 ? common.length - 1 : common.length;

  const root: RawNode = { seg: "", full: "", children: new Map() };
  for (const { ws, parts } of parsed) {
    const rel = parts.slice(drop);
    if (!rel.length) rel.push(parts[parts.length - 1] || ws.name);
    let cur = root;
    let acc = parts.slice(0, drop).join("/");
    for (let i = 0; i < rel.length; i++) {
      const seg = rel[i];
      acc = acc ? `${acc}/${seg}` : seg;
      let next = cur.children.get(seg);
      if (!next) {
        next = { seg, full: acc, children: new Map() };
        cur.children.set(seg, next);
      }
      cur = next;
    }
    cur.ws = ws;
  }

  const collapse = (node: RawNode, depth: number): TreeNode[] => {
    const out: TreeNode[] = [];
    for (const child of node.children.values()) {
      let cur = child;
      const labels = [cur.seg];
      while (!cur.ws && cur.children.size === 1) {
        const only = [...cur.children.values()][0];
        if (only.ws) break;
        cur = only;
        labels.push(cur.seg);
      }
      if (cur.ws) {
        out.push({
          kind: "ws",
          ws: cur.ws,
          depth,
          children: collapse(cur, depth + 1),
        });
      } else {
        out.push({
          kind: "dir",
          key: `dir:${cur.full}`,
          name: labels.join("/"),
          depth,
          children: collapse(cur, depth + 1),
        });
      }
    }
    return out;
  };

  return collapse(root, 0);
}
