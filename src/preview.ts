// 右侧面板「预览」的标签：按项目文件夹分组，每个标签一个本机地址。
// - 只开本机和局域网地址（devflow.isSafeLocalUrl）；外部网址交给系统浏览器，不在 C2 里开。
// - 存在 localStorage：界面刷新后标签还在（页面会重新加载）；弹出的预览窗口和主窗口经 storage 事件同步。
// - 页面跨源，外层读不到它里面的地址和标题；点选那一步注入的脚本会把这两样报上来（setPreviewInfo）。
// - Claude 经 c2-preview MCP 只能读这些标签，不能改（见 preview-bus.ts）。
import { useSyncExternalStore } from "react";
import { isSafeLocalUrl } from "./devflow";

export interface PvTab {
  id: string;
  folder: string;
  /** 当前地址（页面内跳转后由注入脚本更新） */
  url: string;
  /** iframe 的 src：只在用户跳转、刷新时变。和 url 分开，页面自己跳转时不会被外层重新加载 */
  src: string;
  /** 页面自己报上来的标题（注入脚本），没有就空 */
  title: string;
  /** 每加一次刷新一次 iframe */
  rev: number;
  /** 这个标签是哪个开发服务器开的（devserver 的 id） */
  server?: string;
  cloudPort?: number;
}

interface State {
  tabs: PvTab[];
  active: Record<string, string>;
}

const LS = "c2-refresh-preview";
let seq = 0;

function load(): State {
  try {
    const raw = JSON.parse(localStorage.getItem(LS) || "{}");
    const tabs: PvTab[] = Array.isArray(raw.tabs)
      ? raw.tabs
          .filter((t: PvTab) => t && typeof t.id === "string" && typeof t.url === "string" && isSafeLocalUrl(t.url))
          .map((t: PvTab) => ({
            id: t.id,
            folder: String(t.folder || ""),
            url: t.url,
            src: t.url,
            title: String(t.title || ""),
            rev: 0,
            server: t.server,
            cloudPort: t.cloudPort,
          }))
      : [];
    const active = raw.active && typeof raw.active === "object" ? (raw.active as Record<string, string>) : {};
    return { tabs, active };
  } catch {
    return { tabs: [], active: {} };
  }
}

let st: State = load();
const subs = new Set<() => void>();
function set(next: State, save = true) {
  st = next;
  if (save) {
    try {
      localStorage.setItem(
        LS,
        JSON.stringify({ tabs: st.tabs.map(({ rev: _r, src: _s, ...t }) => t), active: st.active }),
      );
    } catch {
      /* */
    }
  }
  subs.forEach((f) => f());
}
addEventListener("storage", (e) => {
  if (e.key !== LS) return;
  // 别的窗口改了：保留本窗口的 rev，免得无故刷新页面
  const next = load();
  const revs = new Map(st.tabs.map((t) => [t.id, t]));
  next.tabs = next.tabs.map((t) => {
    const old = revs.get(t.id);
    return old && old.url === t.url ? { ...t, src: old.src, rev: old.rev } : t;
  });
  set(next, false);
});

export const previewSnapshot = () => st;
export function usePreview() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    () => st,
  );
}

export function tabsOf(folder: string): PvTab[] {
  return st.tabs.filter((t) => t.folder === folder);
}
export function activeTab(folder: string): PvTab | undefined {
  const list = tabsOf(folder);
  return list.find((t) => t.id === st.active[folder]) || list[list.length - 1];
}

/** 用户输入的地址：补上 http://；分成本机能开的、要交给系统浏览器的、认不出的。 */
export function classifyUrl(raw: string): { local: string } | { external: string } | { bad: true } {
  const s = raw.trim();
  if (!s) return { bad: true };
  const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`;
  let u: URL;
  try {
    u = new URL(withProto);
  } catch {
    return { bad: true };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { bad: true };
  return isSafeLocalUrl(u.href) ? { local: u.href } : { external: u.href };
}

const sameOrigin = (a: string, b: string) => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

/**
 * 开一个预览标签。reuse：同项目里已有同源（同协议、主机、端口）的标签就切过去并换地址，不再新开——
 * 开发服务器重启、Claude 的命令又打印一次地址时不会越开越多。
 */
export function openPreview(
  folder: string,
  url: string,
  o: { server?: string; cloudPort?: number; reuse?: boolean; activate?: boolean } = {},
): string | null {
  if (!isSafeLocalUrl(url)) return null;
  const hit =
    o.reuse !== false
      ? tabsOf(folder).find((t) => (o.cloudPort == null ? sameOrigin(t.url, url) : t.cloudPort === o.cloudPort))
      : undefined;
  let id: string;
  let tabs: PvTab[];
  if (hit) {
    id = hit.id;
    tabs = st.tabs.map((t) =>
      t.id === id ? { ...t, url, src: url, rev: t.rev + 1, server: o.server ?? t.server } : t,
    );
  } else {
    id = `p${Date.now().toString(36)}${++seq}`;
    tabs = [...st.tabs, { id, folder, url, src: url, title: "", rev: 0, server: o.server, cloudPort: o.cloudPort }];
  }
  const active = o.activate === false && st.active[folder] ? st.active : { ...st.active, [folder]: id };
  set({ tabs, active });
  return id;
}

export function navigatePreview(id: string, url: string) {
  if (!isSafeLocalUrl(url)) return;
  set({ ...st, tabs: st.tabs.map((t) => (t.id === id ? { ...t, url, src: url, title: "", rev: t.rev + 1 } : t)) });
}

/** 刷新：重新加载当前地址（页面内跳转过的话就是跳过去的那个）。 */
export function reloadPreview(id: string) {
  set({ ...st, tabs: st.tabs.map((t) => (t.id === id ? { ...t, src: t.url, rev: t.rev + 1 } : t)) }, false);
}

export function selectPreview(folder: string, id: string) {
  set({ ...st, active: { ...st.active, [folder]: id } });
}

export function closePreview(id: string) {
  const t = st.tabs.find((x) => x.id === id);
  if (!t) return;
  const tabs = st.tabs.filter((x) => x.id !== id);
  const active = { ...st.active };
  for (const folder of Object.keys(active)) {
    if (active[folder] !== id) continue;
    const rest = tabs.filter((x) => x.folder === folder);
    if (rest.length) active[folder] = rest[rest.length - 1].id;
    else delete active[folder];
  }
  set({ tabs, active });
}

/** 页面里的注入脚本报上来的当前地址和标题（页面内跳转后也会报）。 */
export function setPreviewInfo(id: string, info: { url?: string; title?: string }) {
  const t = st.tabs.find((x) => x.id === id);
  if (!t) return;
  const url = info.url && isSafeLocalUrl(info.url) ? info.url : t.url;
  const title = info.title != null ? String(info.title).slice(0, 200) : t.title;
  if (url === t.url && title === t.title) return;
  // 只记下来，不动 rev：页面已经在那个地址上了
  set({ ...st, tabs: st.tabs.map((x) => (x.id === id ? { ...x, url, title } : x)) });
}

/** 标签上显示的名字：页面标题，没有就「主机:端口/路径」。 */
export function tabLabel(t: PvTab): string {
  if (t.cloudPort != null) return `云端 ${t.cloudPort}`;
  if (t.title.trim()) return t.title.trim();
  try {
    const u = new URL(t.url);
    const path = u.pathname === "/" ? "" : u.pathname;
    return `${u.host}${path}${u.search}`.slice(0, 60);
  } catch {
    return t.url;
  }
}
