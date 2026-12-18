// 成品的存储：C2Refresh 数据目录下 artifacts/<id>/
//   meta.json   标题、类型、关联会话、当前版本、各版信息、创建和修改时间
//   v1/ v2/ …   每版的源码（source.<扩展名>），写入后不再改
//   data.json   成品自己存的数据（c2.storage），不跟版本走
//   export/     「在浏览器打开」时生成的单文件页面、表格「附到输入框」的 CSV，随时可删
// meta.app 记下安装位置和版本；Windows 快捷方式共用 data.json，macOS App 另存数据。
// 全部经原生通道 fs.*；没有原生通道时成品功能不可用。
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import * as native from "../native";
import { IS_WIN } from "../paths";

export type ArtKind = "html" | "svg" | "markdown" | "jsx" | "tsx" | "sheet";
/** 生成这一版时项目的设计规范（阶段 3）：哪个项目、第几版。页面生成时按这一版注入 CSS 变量。 */
export interface ArtDesign {
  project: string;
  v: number;
  name: string;
}
export interface ArtVersion {
  n: number;
  kind: ArtKind;
  at: number;
  chars: number;
  design?: ArtDesign;
}
export interface ArtMeta {
  id: string;
  title: string;
  kind: ArtKind;
  session: string | null;
  current: number;
  versions: ArtVersion[];
  created: number;
  updated: number;
  app?: ArtApp;
}
export type ArtApp = { path: string; n: number; at: number } & (
  { kind?: "mac-app"; bundleId: string } | { kind: "win-lnk"; desktopPath?: string }
);

export const DATA_MAX = 5 * 1024 * 1024; // data.json 上限
export const SOURCE_MAX = 2 * 1024 * 1024; // 单版源码上限
const ROOT = "artifacts";
const EXT: Record<ArtKind, string> = { html: "html", svg: "svg", markdown: "md", jsx: "jsx", tsx: "tsx", sheet: "csv" };

const ID_RE = /^[A-Za-z0-9_-]+$/;
const newId = () => "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const rel = (id: string, ...p: string[]) => {
  if (!ID_RE.test(id)) throw new Error("成品 id 不对：" + id);
  return [ROOT, id, ...p].join("/");
};

async function abs(r: string): Promise<string> {
  const h = await native.hello();
  if (!h) throw new Error("原生通道不可用，成品要在 Urd 桌面应用里用");
  return h.dataDir + "/" + r;
}
async function readJson<T>(r: string): Promise<T | null> {
  const p = await abs(r);
  const st = await native.stat(p);
  if (!st.exists) return null;
  return JSON.parse(await native.readText(p, DATA_MAX + 1024)) as T;
}
const writeJson = (r: string, v: unknown) => native.writeData(r, JSON.stringify(v, null, 1));

export async function available(): Promise<boolean> {
  return (await native.has("fs.write")) && (await native.has("fs.list")) && (await native.has("fs.remove"));
}

/** 从源码里猜一个标题：HTML/SVG 的 <title>、Markdown 第一个标题、组件名，都没有就按类型。 */
export function guessTitle(kind: ArtKind, src: string): string {
  const clip = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 60);
  if (kind === "html" || kind === "svg") {
    const t =
      /<title[^>]*>([^<]{1,200})<\/title>/i.exec(src)?.[1] ||
      (kind === "html" ? /<h1[^>]*>([^<]{1,200})<\/h1>/i.exec(src)?.[1] : "");
    if (t && clip(t)) return clip(t);
  }
  if (kind === "markdown") {
    const t = /^#{1,3}\s+(.+)$/m.exec(src)?.[1];
    if (t) return clip(t.replace(/[*_`]/g, ""));
  }
  if (kind === "jsx" || kind === "tsx") {
    const t =
      /export\s+default\s+(?:function|class)\s+([A-Za-z_$][\w$]*)/.exec(src)?.[1] ||
      /function\s+([A-Z][\w$]*)\s*\(/.exec(src)?.[1];
    if (t && t !== "App") return t;
  }
  if (kind === "sheet") {
    const first = src.replace(/^﻿/, "").split(/\r\n|\r|\n/, 1)[0] || "";
    const cols = first
      .split(/[,\t;]/)
      .map((s) => s.replace(/^"|"$/g, "").trim())
      .filter(Boolean);
    if (cols.length) return clip("表格：" + cols.slice(0, 3).join("、") + (cols.length > 3 ? "…" : ""));
  }
  return { html: "网页", svg: "SVG 图", markdown: "文档", jsx: "React 组件", tsx: "React 组件", sheet: "表格" }[kind];
}

export async function list(): Promise<ArtMeta[]> {
  let entries: { name: string; type: string }[] = [];
  try {
    entries = (await native.call<{ entries: { name: string; type: string }[] }>("fs.list", { path: ROOT })).entries;
  } catch {
    return [];
  } // 还没有 artifacts 目录
  const metas = await Promise.all(
    entries.filter((e) => e.type === "dir" && ID_RE.test(e.name)).map((e) => get(e.name).catch(() => null)),
  );
  return metas.filter((m): m is ArtMeta => !!m).sort((a, b) => b.updated - a.updated);
}

export const get = (id: string) => readJson<ArtMeta>(rel(id, "meta.json"));

async function writeVersion(id: string, n: number, kind: ArtKind, source: string) {
  if (source.length > SOURCE_MAX) throw new Error(`源码太长（${source.length} 字，上限 ${SOURCE_MAX}）`);
  await native.writeData(rel(id, "v" + n, "source." + EXT[kind]), source);
}

export async function createArtifact(o: {
  kind: ArtKind;
  source: string;
  session: string | null;
  title?: string;
  design?: ArtDesign | null;
}): Promise<ArtMeta> {
  const id = newId();
  const now = Date.now();
  await writeVersion(id, 1, o.kind, o.source);
  const meta: ArtMeta = {
    id,
    title: o.title || guessTitle(o.kind, o.source),
    kind: o.kind,
    session: o.session,
    current: 1,
    versions: [{ n: 1, kind: o.kind, at: now, chars: o.source.length, ...(o.design ? { design: o.design } : {}) }],
    created: now,
    updated: now,
  };
  await writeJson(rel(id, "meta.json"), meta);
  return meta;
}

const metaQueue = new Map<string, Promise<unknown>>();
function withMetaLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = metaQueue.get(id) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  metaQueue.set(
    id,
    next.catch(() => undefined),
  );
  return next;
}

/** 加一版并切到这版。源码和当前版一模一样时不加，直接返回（added=false）。串行化防止连续加版撞号。 */
export function addVersion(
  id: string,
  kind: ArtKind,
  source: string,
  design?: ArtDesign | null,
): Promise<{ meta: ArtMeta; added: boolean }> {
  return withMetaLock(id, async () => {
    const meta = await get(id);
    if (!meta) throw new Error("成品不存在");
    const cur = meta.versions.find((v) => v.n === meta.current);
    if (cur && cur.kind === kind && (await readSource(meta, cur.n)) === source) return { meta, added: false };
    const n = Math.max(0, ...meta.versions.map((v) => v.n)) + 1;
    await writeVersion(id, n, kind, source);
    const now = Date.now();
    const next: ArtMeta = {
      ...meta,
      kind,
      current: n,
      updated: now,
      versions: [...meta.versions, { n, kind, at: now, chars: source.length, ...(design ? { design } : {}) }],
    };
    await writeJson(rel(id, "meta.json"), next);
    return { meta: next, added: true };
  });
}

/** 撤掉刚加的一版（「改存为新成品」用）：只能撤最后一版，且至少留一版。 */
export function dropLastVersion(id: string, n: number): Promise<ArtMeta> {
  return withMetaLock(id, async () => {
    const meta = await get(id);
    if (!meta) throw new Error("成品不存在");
    const last = meta.versions[meta.versions.length - 1];
    if (!last || meta.versions.length < 2) throw new Error("只剩一版，不能撤");
    if (last.n !== n) throw new Error(`v${n} 已经不是最新一版，不能撤`);
    const versions = meta.versions.slice(0, -1);
    const next: ArtMeta = {
      ...meta,
      versions,
      current: meta.current === last.n ? versions[versions.length - 1].n : meta.current,
      kind: versions[versions.length - 1].kind,
      updated: Date.now(),
    };
    await writeJson(rel(id, "meta.json"), next);
    await native.call("fs.remove", { path: rel(id, "v" + last.n), recursive: true });
    return next;
  });
}

export function setCurrent(id: string, n: number): Promise<ArtMeta> {
  return withMetaLock(id, async () => {
    const meta = await get(id);
    if (!meta) throw new Error("成品不存在");
    const v = meta.versions.find((x) => x.n === n);
    if (!v) throw new Error("没有这一版");
    const next: ArtMeta = { ...meta, current: n, kind: v.kind };
    await writeJson(rel(id, "meta.json"), next);
    return next;
  });
}

export function rename(id: string, title: string): Promise<ArtMeta> {
  return withMetaLock(id, async () => {
    const meta = await get(id);
    if (!meta) throw new Error("成品不存在");
    const next = { ...meta, title: title.trim().slice(0, 80) || meta.title };
    await writeJson(rel(id, "meta.json"), next);
    return next;
  });
}

/** 记下或清掉装成的 App。 */
export function setApp(id: string, value: ArtApp | null | (() => Promise<ArtApp | null>)): Promise<ArtMeta> {
  return withMetaLock(id, async () => {
    const meta = await get(id);
    if (!meta) throw new Error("成品不存在");
    const app = typeof value === "function" ? await value() : value;
    const next: ArtMeta = { ...meta };
    if (app) next.app = app;
    else delete next.app;
    await writeJson(rel(id, "meta.json"), next);
    return next;
  });
}

export function removeArtifact(id: string): Promise<void> {
  return withMetaLock(id, async () => {
    // 快捷方式清不掉（被占用、权限）也照删成品：留下的快捷方式点开会提示成品已删
    if (IS_WIN && (await get(id))?.app?.kind === "win-lnk") {
      await invoke("uninstall_artifact_shortcut", { id }).catch(() => {});
    }
    await native.call("fs.remove", { path: rel(id), recursive: true });
  });
}

export async function readSource(meta: ArtMeta, n: number): Promise<string> {
  const v = meta.versions.find((x) => x.n === n);
  if (!v) throw new Error("没有这一版");
  return native.readText(await abs(rel(meta.id, "v" + n, "source." + EXT[v.kind])), SOURCE_MAX * 4);
}

// ---- data.json：同一成品的各版共用；每次读最新磁盘内容 + 写入排队，防止弹窗收回后旧缓存覆盖 ----
const writeQueue = new Map<string, Promise<unknown>>();

export async function readData(id: string): Promise<Record<string, unknown>> {
  const d = (await readJson<Record<string, unknown>>(rel(id, "data.json"))) ?? {};
  return d && typeof d === "object" && !Array.isArray(d) ? d : {};
}

/** 改一个键（value 为 undefined 或 null 时删掉）。超过 5 MB 拒绝，原数据不变。 */
export function setData(id: string, key: string, value: unknown): Promise<void> {
  const run = async () => {
    const cur = await readData(id);
    const next = { ...cur };
    if (value === undefined || value === null) delete next[key];
    else next[key] = value;
    const text = JSON.stringify(next);
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > DATA_MAX) throw new Error(`成品数据超过 5 MB（${(bytes / 1048576).toFixed(1)} MB），没存`);
    await native.writeData(rel(id, "data.json"), text);
  };
  const p = (writeQueue.get(id) ?? Promise.resolve()).then(run, run);
  writeQueue.set(
    id,
    p.catch(() => undefined),
  );
  return p;
}

export const safeName = (s: string) =>
  s
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 40) || "成品";

/** 写「在浏览器打开」用的单文件页面，返回绝对路径。 */
export async function writeExport(meta: ArtMeta, n: number, html: string): Promise<string> {
  return writeExportFile(meta, `${safeName(meta.title)}-v${n}.html`, html);
}

/** 在成品的 export/ 下写一个文件，返回绝对路径。 */
export async function writeExportFile(meta: ArtMeta, name: string, text: string): Promise<string> {
  const r = rel(meta.id, "export", name);
  await native.writeData(r, text);
  return abs(r);
}

/** 成品目录的绝对路径。 */
export const dirOf = (id: string) => abs(rel(id));

// ---- 界面状态：右侧「成品」标签开着哪个成品、哪一版 ----
export interface ArtNotice {
  id: string;
  n: number;
  text: string;
  undo?: { kind: ArtKind; source: string; session: string | null; design?: ArtDesign | null };
}
interface ArtState {
  list: ArtMeta[];
  openId: string | null;
  loaded: boolean;
  error: string;
  notice: ArtNotice | null;
  refresh(): Promise<void>;
  open(id: string | null): void;
  put(meta: ArtMeta): void;
  drop(id: string): void;
  setNotice(n: ArtNotice | null): void;
  setError(e: string): void;
}
export const useArtifacts = create<ArtState>((set, get) => ({
  list: [],
  openId: null,
  loaded: false,
  error: "",
  notice: null,
  async refresh() {
    try {
      const l = await list();
      const keep = get().openId;
      set({
        list: l,
        loaded: true,
        error: "",
        openId: keep && l.some((m) => m.id === keep) ? keep : (l[0]?.id ?? null),
      });
    } catch (e) {
      set({ loaded: true, error: e instanceof Error ? e.message : String(e) });
    }
  },
  open(id) {
    set({ openId: id });
  },
  put(meta) {
    const rest = get().list.filter((m) => m.id !== meta.id);
    set({ list: [meta, ...rest].sort((a, b) => b.updated - a.updated) });
  },
  drop(id) {
    const l = get().list.filter((m) => m.id !== id);
    set({ list: l, openId: get().openId === id ? (l[0]?.id ?? null) : get().openId, notice: null });
  },
  setNotice(n) {
    set({ notice: n });
  },
  setError(e) {
    set({ error: e });
  },
}));

let saveChain: Promise<unknown> = Promise.resolve();

/**
 * 「预览成品」：右侧开着的成品属于同一会话、同一类型时存成它的新版本，否则新建。
 * 串行化防止同一会话连续点击两个代码块时读到同一份 meta 撞版本号。
 */
export function saveFromCode(o: {
  kind: ArtKind;
  source: string;
  session: string | null;
  forceNew?: boolean;
  design?: ArtDesign | null;
}): Promise<{ meta: ArtMeta; mode: "new" | "version" | "same" }> {
  const run = async (): Promise<{ meta: ArtMeta; mode: "new" | "version" | "same" }> => {
    const st = useArtifacts.getState();
    if (!st.loaded) await st.refresh();
    const openMeta = useArtifacts.getState().list.find((m) => m.id === useArtifacts.getState().openId);
    const sameFamily = (a: ArtKind, b: ArtKind) =>
      a === b || ((a === "jsx" || a === "tsx") && (b === "jsx" || b === "tsx"));
    let meta: ArtMeta;
    let mode: "new" | "version" | "same";
    if (!o.forceNew && openMeta && openMeta.session === o.session && sameFamily(openMeta.kind, o.kind)) {
      const r = await addVersion(openMeta.id, o.kind, o.source, o.design);
      meta = r.meta;
      mode = r.added ? "version" : "same";
    } else {
      meta = await createArtifact(o);
      mode = "new";
    }
    const s = useArtifacts.getState();
    s.put(meta);
    s.open(meta.id);
    s.setNotice(
      mode === "version"
        ? {
            id: meta.id,
            n: meta.current,
            text: `已存为「${meta.title}」的 v${meta.current}`,
            undo: { kind: o.kind, source: o.source, session: o.session, design: o.design },
          }
        : mode === "same"
          ? { id: meta.id, n: meta.current, text: `和 v${meta.current} 一样，没有加新版本` }
          : null,
    );
    return { meta, mode };
  };
  const p = saveChain.then(run, run);
  saveChain = p.catch(() => undefined);
  return p;
}

/** 撤掉刚加的版本，改存成一个新成品。 */
export async function splitToNew(notice: ArtNotice): Promise<ArtMeta> {
  if (!notice.undo) throw new Error("没有可撤的版本");
  const back = await dropLastVersion(notice.id, notice.n);
  const s = useArtifacts.getState();
  s.put(back);
  const meta = await createArtifact(notice.undo);
  s.put(meta);
  s.open(meta.id);
  s.setNotice(null);
  return meta;
}
