// 项目资料、项目记忆、设计规范（计划阶段 3）。全部存在 C2Refresh 数据目录下 projects/<项目 id>/，经原生通道 fs.*：
//   project.json         项目文件夹真实路径、名称
//   notes.md             项目约定：新对话第一条消息前自动带上
//   sources/index.json   固定资料清单：原文件路径、修改时间、大小、哈希、块数、状态
//   sources/<sid>.json   一份资料切好的块（复用附件提取）
//   memory/<did>.json    一条决定：内容、样本、来源会话、日期、状态（有效 / 已更正 / 已删除）
//   design/meta.json     设计规范的版本清单
//   design/v<n>.json     一版规范：tokens（Design Tokens 格式）、使用说明、参考组件（成品源码快照）
//   design/tokens.json   当前版的 tokens，方便别的工具直接读
// 项目 id = 文件夹真实路径的 SHA-256 前 16 位，换账号仍然共享。
import { create } from "zustand";
import * as native from "../native";
import {
  books,
  decks,
  extract,
  kindOf,
  newId as attId,
  ocrPage,
  officeNow,
  unsupportedHint,
  type Att,
} from "../attach/extract";
import { baseName } from "../paths";
import { rawBlock, type SentAttachment } from "../attach/format";
import type { ArtKind } from "../artifacts/store";
import { Index, pack, type Doc } from "./search";

const ROOT = "projects";
const ID_RE = /^p[0-9a-f]{16}$/;
const SUB_RE = /^[sd][0-9a-z]{6,24}$/;
const JSON_MAX = 32 * 1024 * 1024;

/** 新对话自动带上的「约定 + 决定 + 规范」总字数上限。 */
export const CONTEXT_MAX = 8000;
const NOTES_MAX = 3000;
/** 一次检索最多带几块资料。 */
export const HITS_MAX = 4;
/** 扫描件最多自动识别几页。 */
const OCR_PAGES_MAX = 40;

// ---------- 基础读写 ----------

const rel = (pid: string, ...p: string[]) => {
  if (!ID_RE.test(pid)) throw new Error("项目 id 不对：" + pid);
  return [ROOT, pid, ...p].join("/");
};
async function abs(r: string): Promise<string> {
  const h = await native.hello();
  if (!h) throw new Error("这个窗口连不上本机，读不了项目资料");
  return h.dataDir + "/" + r;
}
async function readJson<T>(r: string): Promise<T | null> {
  const p = await abs(r);
  const st = await native.stat(p);
  if (!st.exists) return null;
  return JSON.parse(await native.readText(p, JSON_MAX)) as T;
}
async function readTextRel(r: string): Promise<string> {
  const p = await abs(r);
  const st = await native.stat(p);
  return st.exists ? native.readText(p, JSON_MAX) : "";
}
const writeJson = (r: string, v: unknown) => native.writeData(r, JSON.stringify(v, null, 1));
async function listDir(r: string): Promise<{ name: string; type: string }[]> {
  try {
    return (await native.call<{ entries: { name: string; type: string }[] }>("fs.list", { path: r })).entries;
  } catch {
    return [];
  }
}
const subId = (p: "s" | "d") => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const checkSub = (id: string) => {
  if (!SUB_RE.test(id)) throw new Error("id 不对：" + id);
  return id;
};

async function sha256(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, "0")).join("");
}

export async function available(): Promise<boolean> {
  return (
    (await native.has("fs.write")) &&
    (await native.has("fs.list")) &&
    (await native.has("fs.remove")) &&
    (await native.has("fs.stat"))
  );
}

// ---------- 界面状态：哪个项目的资料页开着、记到项目的草稿、数据版本号 ----------

/** 「记到项目」的草稿；edit 有值时是改一条已有的决定（保存走 correctDecision） */
export interface DecisionDraft {
  folder: string;
  session: string | null;
  sessionTitle: string;
  text: string;
  samples: { lang: string; code: string }[];
  edit?: Decision;
}
interface ProjState {
  /** 每次写入项目数据就加 1，输入框据此重拼上下文 */
  rev: number;
  page: { folder: string; tab: ProjTab } | null;
  draft: DecisionDraft | null;
  bump(): void;
  openPage(folder: string, tab?: ProjTab): void;
  closePage(): void;
  setDraft(d: DecisionDraft | null): void;
}
export type ProjTab = "sources" | "notes" | "memory" | "design";
export const useProject = create<ProjState>((set, get) => ({
  rev: 0,
  page: null,
  draft: null,
  bump() {
    set({ rev: get().rev + 1 });
  },
  openPage(folder, tab = "sources") {
    set({ page: { folder, tab } });
  },
  closePage() {
    set({ page: null });
  },
  setDraft(d) {
    set({ draft: d });
  },
}));
const projInfoCache = new Map<string, ProjectInfo | null>();
const changed = () => {
  projInfoCache.clear();
  useProject.getState().bump();
};

// ---------- 项目 ----------

export interface ProjectInfo {
  id: string;
  folder: string;
  name: string;
  created: number;
}

const idCache = new Map<string, Promise<{ id: string; real: string }>>();

/** 文件夹 → 项目 id（不建目录）。换账号还是同一个项目。 */
export function projectId(folder: string): Promise<{ id: string; real: string }> {
  let p = idCache.get(folder);
  if (!p) {
    p = (async () => {
      const st = await native.stat(folder);
      const real = st.realpath || folder.replace(/\/+$/, "");
      return { id: "p" + (await sha256(real)).slice(0, 16), real };
    })();
    p.catch(() => idCache.delete(folder));
    idCache.set(folder, p);
  }
  return p;
}

/** 读项目；还没有时 create 为 true 就建一个。内存缓存结果（含 null），避免打字检索时对无资料项目反复 fs.read。 */
export async function getProject(folder: string, create = false): Promise<ProjectInfo | null> {
  const { id, real } = await projectId(folder);
  if (!create && projInfoCache.has(id)) return projInfoCache.get(id)!;
  const info = await readJson<ProjectInfo>(rel(id, "project.json"));
  if (info) {
    projInfoCache.set(id, info);
    return info;
  }
  if (!create) {
    projInfoCache.set(id, null);
    return null;
  }
  const fresh: ProjectInfo = { id, folder: real, name: baseName(real), created: Date.now() };
  await writeJson(rel(id, "project.json"), fresh);
  projInfoCache.set(id, fresh);
  return fresh;
}

// ---------- 项目约定 ----------

export const readNotes = (pid: string) => readTextRel(rel(pid, "notes.md"));
export async function writeNotes(folder: string, text: string): Promise<void> {
  const p = (await getProject(folder, true))!;
  await native.writeData(rel(p.id, "notes.md"), text);
  changed();
}

// ---------- 已记住的决定 ----------

export type DecisionStatus = "active" | "corrected" | "deleted";
export interface Decision {
  id: string;
  text: string;
  sample?: { lang: string; code: string };
  session: string | null;
  sessionTitle?: string;
  created: number;
  updated: number;
  status: DecisionStatus;
  replaces?: string;
  replacedBy?: string;
}

export async function listDecisions(pid: string): Promise<Decision[]> {
  const files = (await listDir(rel(pid, "memory"))).filter(
    (e) => e.type === "file" && /^d[0-9a-z]+\.json$/.test(e.name),
  );
  const all = await Promise.all(files.map((e) => readJson<Decision>(rel(pid, "memory", e.name)).catch(() => null)));
  const records = all.filter((d): d is Decision => !!d).sort((a, b) => b.created - a.created);
  // 以新版的替换关系为准。旧文件可能没来得及更新，删除新版也不能让上一版重新生效。
  const replaced = new Map<string, string>();
  for (const d of records) {
    if (d.replaces && d.replaces !== d.id && !replaced.has(d.replaces)) replaced.set(d.replaces, d.id);
  }
  for (const d of records) {
    const next = replaced.get(d.id);
    if (next && d.status === "active") {
      d.status = "corrected";
      d.replacedBy = next;
    }
  }
  return records;
}

export async function addDecision(
  folder: string,
  d: { text: string; sample?: Decision["sample"]; session: string | null; sessionTitle?: string; replaces?: string },
): Promise<Decision> {
  const p = (await getProject(folder, true))!;
  const now = Date.now();
  const dec: Decision = {
    id: subId("d"),
    text: d.text.trim(),
    sample: d.sample,
    session: d.session,
    sessionTitle: d.sessionTitle,
    created: now,
    updated: now,
    status: "active",
    replaces: d.replaces,
  };
  if (!dec.text) throw new Error("内容是空的");
  await writeJson(rel(p.id, "memory", dec.id + ".json"), dec);
  changed();
  return dec;
}

/** 改一条决定：旧的标成「已更正」，另存一条新的（记着替换关系），历史不丢。 */
export async function correctDecision(
  folder: string,
  old: Decision,
  text: string,
  sample?: Decision["sample"],
): Promise<Decision> {
  const p = (await getProject(folder, true))!;
  const path = rel(p.id, "memory", checkSub(old.id) + ".json");
  const next = await addDecision(folder, {
    text,
    sample,
    session: old.session,
    sessionTitle: old.sessionTitle,
    replaces: old.id,
  });
  // 新记录已提交。旧文件的反向链接只为兼容旧版，写失败也不要提示重试、再建一份新版。
  await writeJson(path, {
    ...old,
    status: "corrected",
    replacedBy: next.id,
    updated: Date.now(),
  } satisfies Decision).catch(() => {});
  return next;
}

export async function setDecisionStatus(folder: string, d: Decision, status: DecisionStatus): Promise<void> {
  const p = (await getProject(folder, true))!;
  await writeJson(rel(p.id, "memory", checkSub(d.id) + ".json"), {
    ...d,
    status,
    updated: Date.now(),
  } satisfies Decision);
  changed();
}

// ---------- 固定资料 ----------

export interface Chunk {
  n: number;
  title: string;
  text: string;
}
export interface SourceEntry {
  id: string;
  path: string;
  name: string;
  kind: string;
  size: number;
  mtimeMs: number;
  hash: string;
  chunks: number;
  chars: number;
  added: number;
  indexed: number;
  status: "ok" | "partial" | "failed" | "missing";
  error?: string;
  notes: string[];
}

export const listSources = async (pid: string) =>
  (await readJson<SourceEntry[]>(rel(pid, "sources", "index.json"))) ?? [];
const saveSources = (pid: string, list: SourceEntry[]) => writeJson(rel(pid, "sources", "index.json"), list);
export const readChunks = async (pid: string, sid: string) =>
  (await readJson<{ chunks: Chunk[] }>(rel(pid, "sources", checkSub(sid) + ".json")))?.chunks ?? [];

/** 用附件那套提取读出一份文件，按页、段落或工作表切块。 */
export async function chunkFile(
  path: string,
): Promise<{ kind: string; chunks: Chunk[]; status: "ok" | "partial"; notes: string[] }> {
  const name = baseName(path);
  const k = kindOf(name);
  if (k === "image") throw new Error("图片不能当资料（只收文字）");
  if (!k) throw new Error(unsupportedHint(name));
  const st = await native.stat(path);
  let a: Att = await extract(
    { id: attId(), name, path, kind: k, size: st.size ?? 0, status: "reading", notes: [] },
    { path },
  );
  try {
    if (a.status === "failed") throw new Error(a.error || "读不出来");
    const notes = [...a.notes];
    if (a.status === "scan" && a.pages) {
      const want = a.pages
        .filter((p) => p.chars < 5)
        .map((p) => p.page)
        .slice(0, OCR_PAGES_MAX);
      const pages = [...a.pages];
      for (const n of want) pages[n - 1] = await ocrPage(path, n);
      a = { ...a, pages };
      notes.length = 0;
      notes.push(
        `扫描件，识别了 ${want.length} 页文字${(a.pageCount ?? 0) > OCR_PAGES_MAX ? `（只识别前 ${OCR_PAGES_MAX} 页）` : ""}`,
      );
    }
    const raw: { title: string; text: string }[] = [];
    switch (a.kind) {
      case "pdf":
        for (const p of a.pages ?? []) if (p.text.trim()) raw.push({ title: `第 ${p.page} 页`, text: p.text.trim() });
        break;
      case "pptx":
        for (const s of a.slides ?? []) {
          const text = [s.md, s.notes ? `备注：${s.notes}` : ""].filter(Boolean).join("\n\n").trim();
          if (text) raw.push({ title: `第 ${s.n} 页${s.title ? " · " + s.title : ""}`, text });
        }
        break;
      case "docx":
        for (const s of a.sections ?? []) if (s.md.trim()) raw.push({ title: s.title || "正文", text: s.md.trim() });
        break;
      case "sheet":
      case "csv": {
        const off = officeNow(),
          book = books.get(a.id);
        if (!off || !book) throw new Error("表格没加载上");
        for (const sh of a.sheets ?? []) {
          if (!sh.ref || sh.hidden) continue;
          const r = off.defaultRange(sh.ref, 2000);
          if (!r) continue;
          const md = off.sliceSheet(book.book, sh.name, r).md;
          raw.push({
            title: (a.sheets!.length > 1 ? `工作表「${sh.name}」` : "表格") + (r !== sh.ref ? `（前 2000 行）` : ""),
            text: md,
          });
        }
        break;
      }
      case "text": {
        // 按 Markdown 标题分段，没有标题就整篇按段落拼
        const lines = (a.text ?? "").split(/\r?\n/);
        let title = "",
          buf: string[] = [];
        const flush = () => {
          const t = buf.join("\n").trim();
          if (t) raw.push({ title: title || "正文", text: t });
          buf = [];
        };
        for (const ln of lines) {
          const h = /^#{1,4}\s+(.+)$/.exec(ln);
          if (h) {
            flush();
            title = h[1].trim().slice(0, 80);
          }
          buf.push(ln);
        }
        flush();
        break;
      }
    }
    const chunks: Chunk[] = [];
    for (const r of raw) {
      const parts = pack(r.text);
      parts.forEach((t, i) =>
        chunks.push({
          n: chunks.length + 1,
          title: parts.length > 1 ? `${r.title}（${i + 1}/${parts.length}）` : r.title,
          text: t,
        }),
      );
    }
    if (!chunks.length) throw new Error("没有读到文字");
    return { kind: a.kind, chunks, status: a.status === "partial" ? "partial" : "ok", notes };
  } finally {
    books.delete(a.id);
    decks.delete(a.id);
  }
}

async function fileHash(path: string): Promise<string> {
  return sha256(await native.readFile(path, 64 * 1024 * 1024));
}

const sourceListLocks = new Map<string, Promise<unknown>>();
function withSourceListLock<T>(pid: string, fn: () => Promise<T>): Promise<T> {
  const prev = sourceListLocks.get(pid) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  sourceListLocks.set(
    pid,
    next.catch(() => undefined),
  );
  return next;
}

/** 加一份资料（同一路径已有就重建）。清单写入按项目串行合并，避免并发重建抹掉新加资料。 */
export async function addSource(folder: string, path: string): Promise<SourceEntry> {
  const p = (await getProject(folder, true))!;
  const initial = await listSources(p.id);
  const old = initial.find((s) => s.path === path);
  const entry = await indexSource(p.id, path, old);
  await withSourceListLock(p.id, async () => {
    const cur = await listSources(p.id);
    await saveSources(p.id, [...cur.filter((s) => s.path !== path && s.id !== entry.id), entry]);
  });
  changed();
  return entry;
}

async function indexSource(pid: string, path: string, old?: SourceEntry): Promise<SourceEntry> {
  const id = old?.id ?? subId("s");
  const now = Date.now();
  const base: SourceEntry = old ?? {
    id,
    path,
    name: baseName(path),
    kind: "",
    size: 0,
    mtimeMs: 0,
    hash: "",
    chunks: 0,
    chars: 0,
    added: now,
    indexed: 0,
    status: "ok",
    notes: [],
  };
  try {
    const st = await native.stat(path);
    if (!st.exists) return { ...base, status: "missing", error: "原文件不在了" };
    const hash = await fileHash(path);
    const r = await chunkFile(path);
    await writeJson(rel(pid, "sources", id + ".json"), { path, chunks: r.chunks });
    indexes.get(pid)?.idx.setSource(id, docsOf(base, r.chunks));
    return {
      ...base,
      kind: r.kind,
      size: st.size ?? 0,
      mtimeMs: st.mtimeMs ?? 0,
      hash,
      chunks: r.chunks.length,
      chars: r.chunks.reduce((n, c) => n + c.text.length, 0),
      indexed: now,
      status: r.status,
      error: undefined,
      notes: r.notes,
    };
  } catch (e) {
    return { ...base, status: "failed", error: e instanceof Error ? e.message : String(e), indexed: now };
  }
}

export async function removeSource(folder: string, sid: string): Promise<void> {
  const p = await getProject(folder);
  if (!p) return;
  await withSourceListLock(p.id, async () => {
    const cur = await listSources(p.id);
    await saveSources(
      p.id,
      cur.filter((s) => s.id !== sid),
    );
  });
  await native.call("fs.remove", { path: rel(p.id, "sources", checkSub(sid) + ".json") }).catch(() => {});
  indexes.get(p.id)?.idx.removeSource(sid);
  changed();
}

const refreshInFlight = new Map<string, Promise<{ rebuilt: number; missing: number }>>();

/**
 * 核对每份资料的原文件：修改时间或大小变了就算哈希，哈希也变了才重新提取、重建这份的索引。
 * 提交清单时按项目加锁并与最新清单合并，绝不覆盖并发新添加的资料或复活已删除资料。
 */
export function refreshSources(pid: string): Promise<{ rebuilt: number; missing: number }> {
  const active = refreshInFlight.get(pid);
  if (active) return active;
  const run = (async () => {
    const snap = await listSources(pid);
    let rebuilt = 0,
      missing = 0;
    const updates = new Map<string, { origIndexed: number; entry: SourceEntry }>();
    for (const s of snap) {
      let st: native.FsStat;
      try {
        st = await native.stat(s.path);
      } catch {
        continue;
      }
      if (!st.exists) {
        missing++;
        indexes.get(pid)?.idx.removeSource(s.id);
        if (s.status !== "missing") {
          updates.set(s.id, { origIndexed: s.indexed, entry: { ...s, status: "missing", error: "原文件不在了" } });
        }
        continue;
      }
      if (s.status !== "missing" && s.status !== "failed" && st.mtimeMs === s.mtimeMs && st.size === s.size) continue;
      if (s.status !== "missing" && s.status !== "failed" && s.hash) {
        const h = await fileHash(s.path).catch(() => "");
        if (h === s.hash) {
          updates.set(s.id, { origIndexed: s.indexed, entry: { ...s, mtimeMs: st.mtimeMs ?? 0, size: st.size ?? 0 } });
          continue;
        }
      }
      const nextEntry = await indexSource(pid, s.path, s);
      updates.set(s.id, { origIndexed: s.indexed, entry: nextEntry });
      rebuilt++;
    }
    if (updates.size) {
      let wrote = false;
      await withSourceListLock(pid, async () => {
        const latest = await listSources(pid);
        const latestIds = new Set(latest.map((x) => x.id));
        // 若某条资料在后台重建期间已被删掉，清掉刚才顺手塞回索引的残留
        for (const id of updates.keys()) {
          if (!latestIds.has(id)) indexes.get(pid)?.idx.removeSource(id);
        }
        const merged = latest.map((cur) => {
          const u = updates.get(cur.id);
          if (!u || cur.indexed !== u.origIndexed) return cur;
          wrote = true;
          return u.entry;
        });
        if (wrote) await saveSources(pid, merged);
      });
      if (wrote) changed();
    }
    return { rebuilt, missing };
  })().finally(() => {
    refreshInFlight.delete(pid);
  });
  refreshInFlight.set(pid, run);
  return run;
}

// ---------- 检索 ----------

const docsOf = (s: Pick<SourceEntry, "id" | "name" | "path">, chunks: Chunk[]): Doc[] =>
  chunks.map((c) => ({ sid: s.id, n: c.n, title: c.title, text: c.text, source: s.name, path: s.path }));

const indexes = new Map<string, { idx: Index; checked: number; loading?: Promise<void> }>();
const CHECK_EVERY = 20_000;

async function indexFor(pid: string): Promise<Index> {
  let e = indexes.get(pid);
  if (!e) {
    e = { idx: new Index(), checked: 0 };
    indexes.set(pid, e);
    const ent = e;
    ent.loading = (async () => {
      for (const s of await listSources(pid)) {
        if (s.status === "failed" || s.status === "missing") continue;
        ent.idx.setSource(s.id, docsOf(s, await readChunks(pid, s.id).catch(() => [])));
      }
    })();
    ent.loading.catch(() => indexes.delete(pid));
  }
  await e.loading;
  // 原文件变没变：最多 20 秒查一次，后台查，不挡这次检索
  if (Date.now() - e.checked > CHECK_EVERY) {
    e.checked = Date.now();
    refreshSources(pid).catch(() => {});
  }
  return e.idx;
}

/** 在文件夹对应的项目里找和 q 最相关的几块资料，做成附件块（可以直接拼进消息）。 */
export async function searchBlocks(folder: string, q: string, k = HITS_MAX): Promise<SentAttachment[]> {
  if (!q.trim()) return [];
  const p = await getProject(folder);
  if (!p) return [];
  const idx = await indexFor(p.id);
  return idx.search(q, k).map((h) => {
    const b = rawBlock(
      {
        name: h.doc.source,
        type: "project-source",
        path: h.doc.path,
        range: h.doc.title,
        key: `${h.doc.sid}:${h.doc.n}`,
      },
      h.doc.text,
    );
    return b;
  });
}

// ---------- 设计规范 ----------

export interface RefComp {
  artifact: string;
  title: string;
  kind: ArtKind;
  source: string;
}
export interface DesignVersion {
  n: number;
  at: number;
  tokens: unknown;
  usage: string;
  components: RefComp[];
}
export interface DesignMeta {
  current: number;
  versions: { n: number; at: number; vars: number }[];
}

export const designMeta = (pid: string) => readJson<DesignMeta>(rel(pid, "design", "meta.json"));
export async function readDesign(pid: string, n?: number): Promise<DesignVersion | null> {
  const m = n ? null : await designMeta(pid);
  const v = n ?? m?.current;
  if (!v || !Number.isInteger(v) || v < 1) return null;
  return readJson<DesignVersion>(rel(pid, "design", `v${v}.json`));
}

/** 存一版新规范（只加不改，成品记的旧版本号一直有效）。 */
export async function saveDesign(
  folder: string,
  d: { tokens: unknown; usage: string; components: RefComp[] },
): Promise<DesignVersion> {
  const p = (await getProject(folder, true))!;
  const css = tokensToCss(d.tokens);
  const meta = (await designMeta(p.id)) ?? { current: 0, versions: [] };
  const n = Math.max(0, ...meta.versions.map((v) => v.n)) + 1;
  const ver: DesignVersion = { n, at: Date.now(), tokens: d.tokens, usage: d.usage, components: d.components };
  await writeJson(rel(p.id, "design", `v${n}.json`), ver);
  await writeJson(rel(p.id, "design", "tokens.json"), d.tokens);
  await writeJson(rel(p.id, "design", "meta.json"), {
    current: n,
    versions: [...meta.versions, { n, at: ver.at, vars: css.vars.length }],
  } satisfies DesignMeta);
  changed();
  return ver;
}

export interface CssVar {
  name: string;
  value: string;
  path: string;
  type?: string;
}

/**
 * Design Tokens（W3C 社区组格式：$value、$type，组可以继承 $type）→ :root 上的 CSS 变量。
 * color.brand.primary → --color-brand-primary；{color.blue} 这种引用变成 var(--color-blue)。
 * 阴影、排版这类组合值暂不支持，列在 skipped 里。
 */
export function tokensToCss(tokens: unknown): { css: string; vars: CssVar[]; skipped: string[] } {
  const vars: CssVar[] = [],
    skipped: string[] = [];
  const nameOf = (path: string[]) =>
    "--" +
    path
      .map((k) =>
        k
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, ""),
      )
      .filter(Boolean)
      .join("-");
  const ref = (s: string) => {
    const m = /^\{([^{}]+)\}$/.exec(s.trim());
    return m ? `var(${nameOf(m[1].split("."))})` : null;
  };
  const safe = (s: string) => (/[<>{};]|\/\*|\\/.test(s) ? null : s.trim());
  const conv = (v: unknown, type?: string): string | null => {
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
    if (typeof v === "string") return ref(v) ?? safe(v);
    if (Array.isArray(v)) {
      if (type === "cubicBezier" && v.length === 4 && v.every((x) => typeof x === "number"))
        return `cubic-bezier(${v.join(", ")})`;
      if (v.every((x) => typeof x === "string")) {
        const parts = v.map((x) => (/[\s,]/.test(x) && !/^["'].*["']$/.test(x) ? `"${x}"` : x));
        return safe(parts.join(", "));
      }
      return null;
    }
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if ((typeof o.value === "number" || typeof o.value === "string") && typeof o.unit === "string")
        return safe(`${o.value}${o.unit}`);
      if (typeof o.hex === "string") return safe(o.hex);
    }
    return null;
  };
  const walk = (node: unknown, path: string[], inherited?: string) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const o = node as Record<string, unknown>;
    const type = typeof o.$type === "string" ? o.$type : inherited;
    if ("$value" in o) {
      const value = conv(o.$value, type);
      const name = nameOf(path);
      if (value === null || name === "--") skipped.push(path.join("."));
      else vars.push({ name, value, path: path.join("."), type });
      return;
    }
    for (const [k, v] of Object.entries(o)) if (!k.startsWith("$")) walk(v, [...path, k], type);
  };
  walk(tokens, []);
  const css = vars.length ? `:root{${vars.map((v) => `${v.name}:${v.value}`).join(";")}}` : "";
  return { css, vars, skipped };
}

/** 成品用：某一版规范生成的 CSS；读不到返回空串。 */
export async function designCss(pid: string, n: number): Promise<string> {
  try {
    const d = await readDesign(pid, n);
    return d ? tokensToCss(d.tokens).css : "";
  } catch {
    return "";
  }
}

/** 成品某一版记的规范 → 生成页面时注入的 CSS；没记规范或读不到返回 null。 */
export async function designFor(
  d: { project: string; v: number } | undefined | null,
): Promise<{ css: string; v: number } | null> {
  if (!d || !ID_RE.test(d.project)) return null;
  const css = await designCss(d.project, d.v);
  return css ? { css, v: d.v } : null;
}

/** 文件夹当前生效的规范：成品生成时记到 meta 里。没有项目或没有规范返回 null。 */
export async function currentDesign(
  folder: string | null | undefined,
): Promise<{ project: string; v: number; name: string } | null> {
  if (!folder) return null;
  try {
    const p = await getProject(folder);
    if (!p) return null;
    const m = await designMeta(p.id);
    return m?.current ? { project: p.id, v: m.current, name: p.name } : null;
  } catch {
    return null;
  }
}

// ---------- 新对话自动带上的上下文 ----------

const day = (ms: number) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")}`;
};
const fence = (lang: string, code: string) => {
  const f = code.includes("```") ? "````" : "```";
  return `${f}${lang}\n${code.trim()}\n${f}`;
};

/**
 * 项目约定 + 有效的决定 + 当前设计规范，拼成一个附件块。都没有时返回 null。
 * 超过 CONTEXT_MAX 时先截约定，再丢较早的决定，最后截参考组件，截了在 truncated 里写明。
 */
export async function contextBlock(folder: string): Promise<SentAttachment | null> {
  const p = await getProject(folder);
  if (!p) return null;
  const [notesRaw, decs, design] = await Promise.all([
    readNotes(p.id),
    listDecisions(p.id),
    readDesign(p.id).catch(() => null),
  ]);
  const active = decs.filter((d) => d.status === "active");
  const notes = notesRaw.trim();
  if (!notes && !active.length && !design) return null;
  const cut: string[] = [];
  const head = `这是项目「${p.name}」（${p.folder}）的约定和已记住的决定，C2 自动附在新对话的第一条消息前。请照着做；和这次的要求冲突时以这次为准，并指出冲突。`;
  // 每个段落连标题和分隔符一起计费。设计变量、决定和组件只能整条加入。
  const parts: string[] = [];
  let room = CONTEXT_MAX;
  const append = (prefix: string, value: string) => {
    if (prefix.length + value.length > room) return false;
    parts.push(prefix, value);
    room -= prefix.length + value.length;
    return true;
  };
  const appendText = (prefix: string, value: string, label: string, cap = room) => {
    const n = Math.min(cap, room - prefix.length);
    if (n >= value.length) return append(prefix, value);
    cut.push(`${label}过长，已省略部分内容`);
    if (n < 2) return false;
    return append(prefix, value.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, "") + "…");
  };
  appendText("", head, "项目路径");
  const hasNotes = notes && appendText("\n\n## 项目约定\n", notes, "约定", NOTES_MAX);
  const designStart = parts.length;
  const hasDesign = design && append("\n\n## 设计规范 v", String(design.n));
  if (design && !hasDesign) cut.push("没有空间附上设计规范");
  if (design && hasDesign) {
    const { vars } = tokensToCss(design.tokens);
    let count = 0;
    for (const v of vars) {
      const prefix = count
        ? "\n"
        : "\n在 C2 里预览的成品页面（HTML、SVG、Markdown、JSX、TSX）会自动在 :root 上注入下面这些 CSS 变量。请直接用 var(--名字)，不要再另写一遍这些值。\n";
      if (append(prefix, `${v.name}: ${v.value}`)) count++;
    }
    if (count < vars.length) cut.push(`设计变量只带了 ${count}/${vars.length} 条`);
    if (design.usage.trim()) appendText("\n使用说明：\n", design.usage.trim(), "使用说明");
  }
  // 先给规范留好位置，正文仍按约定、决定、规范的顺序排列。
  const designParts = parts.splice(designStart);
  let kept = 0;
  for (const d of active) {
    const src = d.sessionTitle ? `，来自「${d.sessionTitle}」` : "";
    const line =
      `- ${d.text}（${day(d.created)}${src}）` + (d.sample ? `\n  样本：\n${fence(d.sample.lang, d.sample.code)}` : "");
    if (!append(kept ? "\n" : "\n\n## 已记住的决定（新的在前）\n", line)) break;
    kept++;
  }
  if (kept < active.length) cut.push(`决定只带了较新的 ${kept}/${active.length} 条`);
  parts.push(...designParts);
  if (design && hasDesign) {
    let count = 0;
    for (const c of design.components) {
      const t = `### ${c.title}\n${fence(c.kind === "markdown" ? "md" : c.kind, c.source)}`;
      if (append(count ? "\n\n" : "\n\n参考组件（照这个样子做）：\n\n", t)) count++;
    }
    if (count < design.components.length) cut.push(`有 ${design.components.length - count} 个参考组件太长没带`);
  }
  const range = [hasNotes ? "约定" : "", kept ? `${kept} 条决定` : "", hasDesign ? `规范 v${design.n}` : ""]
    .filter(Boolean)
    .join(" · ");
  return rawBlock(
    {
      name: `项目：${p.name}`,
      type: "project",
      path: p.folder,
      range,
      truncated: cut.join("；") || undefined,
      key: "project",
    },
    parts.join(""),
  );
}
