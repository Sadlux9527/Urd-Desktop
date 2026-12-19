// 项目资料页（计划阶段 3）：固定资料、项目约定、已记住的决定、设计规范四栏。样子和设置中心一样（左栏切换、右边内容）。
// 另有「记到项目」的草稿弹窗：消息上点了以后先在这里改，点「记下」才写进 memory/。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import * as native from "../native";
import { baseName } from "../paths";
import { folderOf, useC2 } from "../store";
import * as P from "../project/store";
import * as A from "../artifacts/store";
import { CloseIcon, RefreshIcon } from "./icons";
import { fmtChars } from "./Attach";
import { listTitle } from "../title";
import { PopItem, Popover, Segments, ask, menuKeys } from "./ui";
import { useModalLayer } from "../modal-layer";
import { useEditDraft, useHasDraft, type EditDraft } from "../edit-drafts";
import { DraftBar, DraftDot } from "./DraftBar";

/** 项目资料不分账号（按文件夹共用），草稿键也不带账号 */
const notesKey = (pid: string) => `proj::${pid}::notes`;
const designKey = (pid: string, n: number) => `proj::${pid}::design::v${n}`;
type DesignDraft = { tokens: string; usage: string; comps: P.RefComp[] };
const equalDesignDraft = (a: DesignDraft, b: DesignDraft) =>
  a.tokens === b.tokens && a.usage === b.usage && JSON.stringify(a.comps) === JSON.stringify(b.comps);
const sourceRowClass = (status: string) => {
  if (status === "failed" || status === "missing") return " is-bad";
  return status === "partial" ? " is-warn" : "";
};
const decisionOrigin = (title?: string, session?: string | null) => {
  if (title) return `来自「${listTitle(title)}」`;
  return session ? "来自一个对话" : "手动添加";
};
const decisionAction = (saving: boolean, edit?: P.Decision) => {
  if (saving) return "保存中…";
  return edit ? "保存" : "记下";
};

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

const TABS: { id: P.ProjTab; label: string }[] = [
  { id: "sources", label: "固定资料" },
  { id: "notes", label: "项目约定" },
  { id: "memory", label: "已记住的决定" },
  { id: "design", label: "设计规范" },
];
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const when = (ms: number) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export function ProjectPage() {
  const page = P.useProject((s) => s.page);
  const rev = P.useProject((s) => s.rev);
  const [proj, setProj] = useState<{ info: P.ProjectInfo | null; id: string; real: string; dataDir: string } | null>(
    null,
  );
  const [ok, setOk] = useState<boolean | null>(null);
  const [err, setErr] = useState("");

  const modal = useRef<HTMLDivElement>(null);
  useModalLayer(modal, { open: !!page, onEscape: () => P.useProject.getState().closePage() });
  const notesDraft = useHasDraft(proj ? notesKey(proj.id) : null);
  const designDraft = useHasDraft(proj ? `proj::${proj.id}::design::` : null);

  useEffect(() => {
    if (!page) {
      setProj(null);
      return;
    }
    let live = true;
    (async () => {
      const yes = await P.available();
      if (!live) return;
      setOk(yes);
      if (!yes) return;
      const [h, { id, real }, info] = await Promise.all([
        native.hello(),
        P.projectId(page.folder),
        P.getProject(page.folder),
      ]);
      const dataDir = h?.dataDir?.replace(/[\\/]+$/, "") || "";
      if (live) {
        setProj({ info, id, real, dataDir });
        setErr("");
      }
    })().catch((e) => {
      if (live) setErr(errText(e));
    });
    return () => {
      live = false;
    };
  }, [page?.folder, rev]);

  if (!page) return null;
  const { openPage, closePage } = P.useProject.getState();
  const name = baseName(page.folder);

  return (
    <div
      className="set-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) closePage();
      }}
    >
      <div
        ref={modal}
        className="set-modal proj-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`项目资料：${name}`}
      >
        <ProjectTabs
          page={page}
          project={proj}
          notesDraft={notesDraft}
          designDraft={designDraft}
          openPage={openPage}
          name={name}
        />
        <section className="set-main">
          <header className="set-top">
            <h2>{TABS.find((t) => t.id === page.tab)?.label}</h2>
            <button type="button" className="ghost icon" onClick={closePage} aria-label="关闭项目资料">
              <CloseIcon />
            </button>
          </header>
          <div className="set-scroll">
            <ProjectPageContent ok={ok} err={err} proj={proj} page={page} />
          </div>
        </section>
      </div>
    </div>
  );
}

function ProjectTabs({
  page,
  project,
  notesDraft,
  designDraft,
  openPage,
  name,
}: {
  page: { folder: string; tab: P.ProjTab };
  project: { id: string; real: string } | null;
  notesDraft: boolean;
  designDraft: boolean;
  openPage: (folder: string, tab: P.ProjTab) => void;
  name: string;
}) {
  return (
    <aside className="set-nav">
      <div className="set-nav-title" title={project?.real ?? page.folder}>
        {name}
      </div>
      {TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          className={"set-nav-item" + (page.tab === t.id ? " cur" : "")}
          aria-current={page.tab === t.id || undefined}
          onClick={() => openPage(page.folder, t.id)}
        >
          {t.label}
          {t.id === "notes" && notesDraft && <DraftDot />}
          {t.id === "design" && designDraft && <DraftDot />}
        </button>
      ))}
    </aside>
  );
}

function ProjectPageContent({
  ok,
  err,
  proj,
  page,
}: {
  ok: boolean | null;
  err: string;
  proj: { info: P.ProjectInfo | null; id: string; real: string; dataDir: string } | null;
  page: { folder: string; tab: P.ProjTab };
}) {
  if (ok === false)
    return (
      <div className="set-pane">
        <p className="p-empty">这个窗口连不上本机，读不了项目资料。</p>
      </div>
    );
  if (err)
    return (
      <div className="set-pane">
        <p className="p-err">{err}</p>
      </div>
    );
  if (!proj)
    return (
      <div className="set-pane">
        <p className="p-empty">读取中…</p>
      </div>
    );
  return (
    <>
      {page.tab === "sources" && <SourcesTab folder={page.folder} pid={proj.id} />}
      {page.tab === "notes" && <NotesTab folder={page.folder} pid={proj.id} />}
      {page.tab === "memory" && <MemoryTab folder={page.folder} pid={proj.id} />}
      {page.tab === "design" && <DesignTab folder={page.folder} pid={proj.id} />}
      <p className="set-d proj-where">
        项目文件夹：{proj.real} · {proj.dataDir && `数据在 ${proj.dataDir}/projects/${proj.id}/ · `}
        按文件夹区分，换账号也共用
      </p>
    </>
  );
}

/** 读一样东西，项目数据一变（rev）就重读。 */
function useLoad<T>(
  load: () => Promise<T>,
  deps: unknown[],
): { data: T | null; err: string; reload: () => void; setData: (d: T) => void } {
  const rev = P.useProject((s) => s.rev);
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    load()
      .then((d) => {
        if (live) {
          setData(d);
          setErr("");
        }
      })
      .catch((e) => {
        if (live) setErr(errText(e));
      });
    return () => {
      live = false;
    };
  }, [rev, n, ...deps]); // 依赖故意没列全
  return { data, err, reload: () => setN((x) => x + 1), setData };
}

// ---------- 固定资料 ----------

function SourcesTab({ folder, pid }: { folder: string; pid: string }) {
  const { data: list, err } = useLoad(() => P.listSources(pid), [pid]);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ name: string; range: string; body: string }[] | null>(null);

  const add = async () => {
    setNote("");
    let paths: string[] = [];
    try {
      const r = await native.pickFiles({ multiple: true, title: "选择要放进项目的资料" });
      if (r.status === "unavailable") {
        setNote("没打开选择框：原生通道不可用");
        return;
      }
      if (r.status === "picked") paths = r.paths;
    } catch (e) {
      setNote("没打开选择框：" + errText(e));
      return;
    }
    const bad: string[] = [];
    for (const [i, p] of paths.entries()) {
      setBusy(`正在读第 ${i + 1}/${paths.length} 份：${baseName(p)}`);
      const e = await P.addSource(folder, p).catch(
        (x) => ({ status: "failed", error: errText(x), name: p }) as P.SourceEntry,
      );
      if (e.status === "failed") bad.push(`${e.name}：${e.error}`);
    }
    setBusy("");
    if (bad.length) setNote("有资料没读进来：\n" + bad.join("\n"));
  };
  const check = async () => {
    setBusy("正在核对原文件…");
    try {
      const r = await P.refreshSources(pid);
      setNote(
        r.rebuilt || r.missing
          ? [r.rebuilt ? `重建了 ${r.rebuilt} 份` : "", r.missing ? `${r.missing} 份原文件不在了` : ""]
              .filter(Boolean)
              .join("，")
          : "都是最新的",
      );
    } catch (e) {
      setNote(errText(e));
    } finally {
      setBusy("");
    }
  };
  const rebuild = async (s: P.SourceEntry) => {
    setBusy(`正在重建 ${s.name}…`);
    try {
      await P.addSource(folder, s.path);
    } finally {
      setBusy("");
    }
  };
  const remove = async (s: P.SourceEntry) => {
    if (
      await ask({
        title: `移除「${s.name}」？`,
        body: "只删 C2 里存的切块和索引，原文件不动。",
        ok: "移除",
        danger: true,
      })
    )
      await P.removeSource(folder, s.id);
  };
  const trySearch = async () => {
    if (!q.trim()) {
      setHits(null);
      return;
    }
    const r = await P.searchBlocks(folder, q).catch(() => []);
    setHits(r.map((b) => ({ name: b.name, range: b.range, body: b.body })));
  };

  return (
    <div className="set-pane">
      <div className="set-head-row">
        <div className="set-d">
          发消息时按你打的字检索最相关的几段（最多 {P.HITS_MAX}{" "}
          段），作为卡片放在输入框上方，可以去掉。原文件改了会自动重建。支持 PDF、Word、PPT、表格、文本。
        </div>
        <div className="set-actions">
          <button type="button" className="p-btn" disabled={!!busy} onClick={check}>
            <RefreshIcon size={12} /> 核对更新
          </button>
          <button type="button" className="p-btn primary" disabled={!!busy} onClick={add}>
            添加文件…
          </button>
        </div>
      </div>
      {busy && (
        <div className="p-muted" role="status">
          {busy}
        </div>
      )}
      {note && <div className="set-ok proj-note">{note}</div>}
      {err && <div className="p-err">{err}</div>}
      {list && !list.length && <div className="p-empty">还没有固定资料。</div>}
      <div className="proj-list">
        {list?.map((s) => (
          <div key={s.id} className={"proj-row" + sourceRowClass(s.status)}>
            <div className="proj-row-main">
              <div className="proj-row-title" title={s.path}>
                {s.name}
              </div>
              <div className="proj-row-meta">
                {s.status === "failed" || s.status === "missing"
                  ? s.error
                  : [`${s.chunks} 块`, fmtChars(s.chars), `${when(s.indexed)} 建索引`, ...s.notes].join(" · ")}
              </div>
            </div>
            <div className="proj-row-acts">
              {s.chunks > 0 && (
                <button
                  type="button"
                  className="p-btn"
                  aria-expanded={open === s.id}
                  onClick={() => setOpen(open === s.id ? null : s.id)}
                >
                  看切块
                </button>
              )}
              <button type="button" className="p-btn" disabled={!!busy} onClick={() => rebuild(s)}>
                重建
              </button>
              <button type="button" className="p-btn" onClick={() => remove(s)}>
                移除
              </button>
            </div>
            {open === s.id && <ChunkList pid={pid} sid={s.id} />}
          </div>
        ))}
      </div>
      {!!list?.length && (
        <>
          <h3 className="proj-h">试一下检索</h3>
          <form
            className="proj-search"
            onSubmit={(e) => {
              e.preventDefault();
              trySearch();
            }}
          >
            <input
              className="dlg-input"
              value={q}
              placeholder="输入一句话，看会带上哪几段"
              onChange={(e) => setQ(e.target.value)}
            />
            <button type="submit" className="p-btn">
              检索
            </button>
          </form>
          {hits && !hits.length && <div className="p-muted">没有足够相关的段落，这句话发出去不会带资料。</div>}
          {hits?.map((h, i) => (
            <div key={i} className="proj-hit">
              <div className="proj-row-title">
                {h.name} · {h.range}
              </div>
              <pre className="att-preview">
                {h.body.slice(0, 600)}
                {h.body.length > 600 ? "…" : ""}
              </pre>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function ChunkList({ pid, sid }: { pid: string; sid: string }) {
  const { data, err } = useLoad(() => P.readChunks(pid, sid), [pid, sid]);
  if (err) return <div className="p-err">{err}</div>;
  if (!data) return <div className="p-muted">读取中…</div>;
  return (
    <div className="proj-chunks">
      {data.slice(0, 50).map((c) => (
        <details key={c.n}>
          <summary>
            {c.n}. {c.title} <span className="p-muted">· {fmtChars(c.text.length)}</span>
          </summary>
          <pre className="att-preview">{c.text}</pre>
        </details>
      ))}
      {data.length > 50 && <div className="p-muted">只列前 50 块，共 {data.length} 块。</div>}
    </div>
  );
}

// ---------- 项目约定 ----------

/** 没读到就不给编辑框：读的时候打的字没处放，读错了也别让人对着空框写、存下去盖掉原文件 */
function NotLoaded({ err }: { err: string }) {
  if (err) return <div className="p-err">{err}</div>;
  return <p className="p-empty">读取中…</p>;
}

function NotesTab({ folder, pid }: { folder: string; pid: string }) {
  const { data, err, setData } = useLoad(() => P.readNotes(pid), [pid]);
  // 改到一半切页签、关页面都还在（内存草稿）；读到之前不读不写
  const draft = useEditDraft(data === null ? null : notesKey(pid), data);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const text = draft.value ?? "";
  const save = async () => {
    setSaving(true);
    setMsg("");
    draft.saving(text);
    try {
      await P.writeNotes(folder, text);
      // 写进去的就是现在的文件：不等重读，编辑框不闪回旧内容；草稿追平了就清掉
      setData(text);
      setMsg("已保存，下一个新对话起生效");
    } catch (e) {
      draft.saveFailed();
      setMsg("没存上：" + errText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="set-pane">
      <p className="set-d">
        简短的项目约定：用什么技术、命名习惯、不要做什么。在这个文件夹开新对话时，自动放在第一条消息前（和决定、设计规范合计不超过{" "}
        {P.CONTEXT_MAX} 字），输入框上方能看到，可以去掉。
      </p>
      {data === null ? (
        <NotLoaded err={err} />
      ) : (
        <>
          <textarea
            className="set-textarea"
            rows={14}
            value={text}
            placeholder="例如：前端用 React + TypeScript；文案用中文；不要引入新的 UI 库。"
            onChange={(e) => draft.set(e.target.value)}
          />
          <DraftBar draft={draft} />
          <div className="set-actions">
            <button type="button" className="primary" disabled={saving || !draft.dirty} onClick={save}>
              {saving ? "保存中…" : "保存约定"}
            </button>
            <span className="p-muted">{fmtChars(text.length)}</span>
            {msg && <span className="set-ok">{msg}</span>}
          </div>
        </>
      )}
    </div>
  );
}

// ---------- 已记住的决定 ----------

const STATUS_LABEL: Record<P.DecisionStatus, string> = { active: "有效", corrected: "已更正", deleted: "已删除" };

function MemoryTab({ folder, pid }: { folder: string; pid: string }) {
  const { data, err } = useLoad(() => P.listDecisions(pid), [pid]);
  const [filter, setFilter] = useState<"active" | "all">("active");
  const shown = (data ?? []).filter((d) => filter === "all" || d.status === "active");
  const byId = useMemo(() => new Map((data ?? []).map((d) => [d.id, d])), [data]);
  const edit = (d: P.Decision) =>
    P.useProject.getState().setDraft({
      folder,
      session: d.session,
      sessionTitle: d.sessionTitle ?? "",
      text: d.text,
      samples: d.sample ? [d.sample] : [],
      edit: d,
    });
  const del = async (d: P.Decision) => {
    if (
      await ask({
        title: "删除这条决定？",
        body: "新对话不再带上它。记录还在，可以在「全部」里恢复。",
        ok: "删除",
        danger: true,
      })
    )
      await P.setDecisionStatus(folder, d, "deleted");
  };
  return (
    <div className="set-pane">
      <div className="set-head-row">
        <div className="set-d">
          消息上点「记到项目」记下的决定。有效的会在新对话第一条消息前带上（新的在前）。改一条会另存一条新的，旧的标成「已更正」。
        </div>
        <div className="set-actions">
          <Segments
            small
            value={filter}
            onChange={setFilter}
            label="筛选"
            options={[
              { value: "active", label: "有效" },
              { value: "all", label: "全部" },
            ]}
          />
          <button
            type="button"
            className="p-btn primary"
            onClick={() =>
              P.useProject.getState().setDraft({ folder, session: null, sessionTitle: "", text: "", samples: [] })
            }
          >
            新增…
          </button>
        </div>
      </div>
      {err && <div className="p-err">{err}</div>}
      {data && !shown.length && (
        <div className="p-empty">{filter === "active" ? "还没有有效的决定。" : "还没有记过决定。"}</div>
      )}
      <div className="proj-list">
        {shown.map((d) => (
          <div key={d.id} className={"proj-row proj-dec" + (d.status !== "active" ? " is-off" : "")}>
            <div className="proj-row-main">
              <div className="proj-dec-text">{d.text}</div>
              {d.sample && (
                <details className="proj-sample">
                  <summary>
                    样本（{d.sample.lang || "代码"}，{fmtChars(d.sample.code.length)}）
                  </summary>
                  <pre className="att-preview">{d.sample.code}</pre>
                </details>
              )}
              <div className="proj-row-meta">
                {[
                  when(d.created),
                  decisionOrigin(d.sessionTitle, d.session),
                  d.status !== "active" ? STATUS_LABEL[d.status] : "",
                  d.replaces && byId.get(d.replaces) ? `更正了「${clip(byId.get(d.replaces)!.text, 20)}」` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            <div className="proj-row-acts">
              {d.status === "active" && (
                <button type="button" className="p-btn" onClick={() => edit(d)}>
                  改…
                </button>
              )}
              {d.status === "active" && (
                <button type="button" className="p-btn" onClick={() => del(d)}>
                  删除
                </button>
              )}
              {d.status === "deleted" && (
                <button type="button" className="p-btn" onClick={() => P.setDecisionStatus(folder, d, "active")}>
                  恢复
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- 设计规范 ----------

const SAMPLE_TOKENS = {
  color: {
    $type: "color",
    primary: { $value: "#1a5cff", $description: "主按钮、链接" },
    "on-primary": { $value: "#ffffff" },
    text: { $value: "#1f1f1f" },
  },
  radius: { $type: "dimension", button: { $value: { value: 8, unit: "px" } } },
  font: { $type: "fontFamily", body: { $value: ["-apple-system", "PingFang SC", "sans-serif"] } },
};

type ParsedDesignTokens = { tokens: unknown | null; error: string };
type DesignDraftState = EditDraft<DesignDraft>;
const parseDesignTokens = (text: string): ParsedDesignTokens => {
  if (!text.trim()) return { tokens: {}, error: "" };
  try {
    return { tokens: JSON.parse(text) as unknown, error: "" };
  } catch (e) {
    return { tokens: null, error: errText(e) };
  }
};

function DesignTokensEditor({
  text,
  parsed,
  css,
  draft,
  server,
}: {
  text: string;
  parsed: ParsedDesignTokens;
  css: ReturnType<typeof P.tokensToCss> | null;
  draft: DesignDraftState;
  server: DesignDraft;
}) {
  return (
    <>
      <h3 className="proj-h">Tokens（Design Tokens 格式 JSON）</h3>
      <textarea
        className="set-textarea proj-code"
        rows={12}
        spellCheck={false}
        value={text}
        placeholder='{ "color": { "$type": "color", "primary": { "$value": "#1a5cff" } } }'
        onChange={(e) => draft.set((prev) => ({ ...(prev ?? server), tokens: e.target.value }))}
      />
      {!text.trim() && (
        <button
          type="button"
          className="p-btn"
          onClick={() => draft.set((prev) => ({ ...(prev ?? server), tokens: JSON.stringify(SAMPLE_TOKENS, null, 2) }))}
        >
          填入示例
        </button>
      )}
      {parsed.error && <div className="p-err">JSON 写得不对：{parsed.error}</div>}
      {css && css.vars.length > 0 && (
        <div
          className="proj-vars"
          aria-label="生成的 CSS 变量"
          style={Object.fromEntries(css.vars.map((v) => [v.name, v.value])) as CSSProperties}
        >
          {css.vars.map((v) => (
            <div key={v.name} className="proj-var">
              {v.type === "color" && (
                <span className="proj-swatch" style={{ background: `var(${v.name})` }} aria-hidden="true" />
              )}
              <code>{v.name}</code>
              <span className="p-muted">{v.value}</span>
            </div>
          ))}
        </div>
      )}
      {css && css.skipped.length > 0 && (
        <div className="p-muted">这些 token 是组合值或格式不认识，没生成变量：{css.skipped.join("、")}</div>
      )}
    </>
  );
}

function DesignUsageEditor({ text, draft, server }: { text: string; draft: DesignDraftState; server: DesignDraft }) {
  return (
    <>
      <h3 className="proj-h">使用说明</h3>
      <textarea
        className="set-textarea"
        rows={4}
        value={text}
        placeholder="例如：主按钮用 --color-primary 底、--color-on-primary 字，圆角 --radius-button；一页最多一个主按钮。"
        onChange={(e) => draft.set((prev) => ({ ...(prev ?? server), usage: e.target.value }))}
      />
    </>
  );
}

function DesignComponentRow({ comp, onRemove }: { comp: P.RefComp; onRemove: () => void }) {
  return (
    <div className="proj-row">
      <div className="proj-row-main">
        <div className="proj-row-title">{comp.title}</div>
        <div className="proj-row-meta">
          {comp.kind.toUpperCase()} · {fmtChars(comp.source.length)} · 存的是加进来那一刻的源码
        </div>
      </div>
      <div className="proj-row-acts">
        <button type="button" className="p-btn" onClick={onRemove}>
          去掉
        </button>
      </div>
    </div>
  );
}

function DesignComponentsEditor({
  comps,
  draft,
  server,
  setMsg,
}: {
  comps: P.RefComp[];
  draft: DesignDraftState;
  server: DesignDraft;
  setMsg: (msg: string) => void;
}) {
  const addComp = async (m: A.ArtMeta) => {
    try {
      const source = await A.readSource(m, m.current);
      draft.set((prev) => ({
        ...(prev ?? server),
        comps: [
          ...(prev ?? server).comps.filter((c) => c.artifact !== m.id),
          { artifact: m.id, title: m.title, kind: m.versions.find((v) => v.n === m.current)?.kind ?? m.kind, source },
        ],
      }));
    } catch (e) {
      setMsg("读不到这个成品：" + errText(e));
    }
  };
  return (
    <>
      <DesignComponentPicker onPick={addComp} />
      {!comps.length && (
        <div className="p-muted">没有参考组件。可以把一个做好的按钮、卡片存成成品再加进来，新对话会照着它做。</div>
      )}
      <div className="proj-list">
        {comps.map((comp) => (
          <DesignComponentRow
            key={comp.artifact}
            comp={comp}
            onRemove={() =>
              draft.set((prev) => ({
                ...(prev ?? server),
                comps: (prev ?? server).comps.filter((x) => x.artifact !== comp.artifact),
              }))
            }
          />
        ))}
      </div>
    </>
  );
}
function DesignComponentPicker({ onPick }: { onPick: (m: A.ArtMeta) => void }) {
  const [open, setOpen] = useState(false);
  const [arts, setArts] = useState<A.ArtMeta[]>([]);
  const pickBtn = useRef<HTMLButtonElement>(null);
  const toggle = async () => {
    setOpen(!open);
    if (!open) setArts(await A.list().catch(() => []));
  };
  return (
    <>
      <div className="set-head-row">
        <h3 className="proj-h">参考组件</h3>
        <button
          ref={pickBtn}
          type="button"
          className="p-btn"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={toggle}
        >
          从成品添加…
        </button>
      </div>
      <Popover open={open} onClose={() => setOpen(false)} anchor={pickBtn} side="below-left" label="选一个成品">
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          {!arts.length && <div className="pop-note">还没有成品。回复里的代码块上点「预览成品」就会有。</div>}
          {arts.map((m) => (
            <PopItem
              key={m.id}
              onClick={() => {
                setOpen(false);
                onPick(m);
              }}
              desc={`v${m.current} · ${when(m.updated)}`}
            >
              {m.title}
            </PopItem>
          ))}
        </div>
      </Popover>
    </>
  );
}

function DesignVersionHeader({
  meta,
  n,
  onChange,
}: {
  meta: P.DesignMeta | null;
  n: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="set-head-row">
      <div className="set-d">
        {meta?.current
          ? `当前 v${meta.current}（${when(meta.versions.find((v) => v.n === meta.current)?.at ?? 0)}）。`
          : "还没有设计规范。"}
        这里的 tokens 会变成 CSS 变量，注入这个文件夹里对话生成的成品页面；新对话第一条消息里也会告诉 Claude
        用这些变量。每次保存是新的一版，成品记着自己用的是哪一版。
      </div>
      {meta && meta.versions.length > 1 && (
        <div className="set-actions">
          <label className="p-muted" htmlFor="proj-ver">
            查看
          </label>
          <select id="proj-ver" className="set-sel" value={n} onChange={(e) => onChange(Number(e.target.value))}>
            {[...meta.versions].reverse().map((v) => (
              <option key={v.n} value={v.n}>
                v{v.n}
                {v.n === meta.current ? "（当前）" : ""} · {when(v.at)}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

function DesignSaveActions({
  label,
  disabled,
  msg,
  onSave,
}: {
  label: string;
  disabled: boolean;
  msg: string;
  onSave: () => void;
}) {
  return (
    <div className="set-actions">
      <button type="button" className="primary" disabled={disabled} onClick={onSave}>
        {label}
      </button>
      {msg && <span className="set-ok">{msg}</span>}
    </div>
  );
}

function DesignTab({ folder, pid }: { folder: string; pid: string }) {
  const { data: meta, err } = useLoad(async () => (await P.designMeta(pid)) ?? { current: 0, versions: [] }, [pid]);
  const [viewN, setViewN] = useState<number | null>(null);
  const n = viewN ?? meta?.current ?? 0;
  const { data: ver, err: verErr } = useLoad(() => (n ? P.readDesign(pid, n) : Promise.resolve(null)), [pid, n]);
  const loadedVer = ver && ver.n === n ? ver : null;
  const serverDraft = useMemo<DesignDraft>(
    () => ({
      tokens: loadedVer ? JSON.stringify(loadedVer.tokens, null, 2) : "",
      usage: loadedVer?.usage ?? "",
      comps: loadedVer?.components ?? [],
    }),
    [loadedVer],
  );
  const ready = !!meta && (n === 0 || !!loadedVer);
  const draft = useEditDraft(ready ? designKey(pid, n) : null, ready ? serverDraft : null, equalDesignDraft);
  const { tokens: tokText, usage: useText, comps: compList } = draft.value ?? serverDraft;
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  const parsed = useMemo(() => parseDesignTokens(tokText), [tokText]);
  const css = useMemo(() => (parsed.tokens ? P.tokensToCss(parsed.tokens) : null), [parsed.tokens]);

  const save = async () => {
    if (!parsed.tokens) return;
    setSaving(true);
    setMsg("");
    try {
      const v = await P.saveDesign(folder, { tokens: parsed.tokens, usage: useText, components: compList });
      draft.discard();
      setViewN(null);
      setMsg(`已存为 v${v.n}。之后生成的成品用这一版，之前的成品还是原来那版。`);
    } catch (e) {
      setMsg("没存上：" + errText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="set-pane">
      <DesignVersionHeader meta={meta} n={n} onChange={setViewN} />
      {ready ? (
        <>
          <DesignTokensEditor text={tokText} parsed={parsed} css={css} draft={draft} server={serverDraft} />
          <DesignUsageEditor text={useText} draft={draft} server={serverDraft} />
          <DesignComponentsEditor comps={compList} draft={draft} server={serverDraft} setMsg={setMsg} />
          <DraftBar draft={draft} />
          <DesignSaveActions
            label={saving ? "保存中…" : `保存为 v${(meta ? Math.max(0, ...meta.versions.map((v) => v.n)) : 0) + 1}`}
            disabled={saving || !!parsed.error || (!draft.dirty && !!meta?.current && n === meta.current)}
            msg={msg}
            onSave={save}
          />
        </>
      ) : (
        <NotLoaded err={err || verErr} />
      )}
    </div>
  );
}

// ---------- 记到项目：草稿弹窗 ----------

/** 消息里的代码块，给「附上样本」选。 */
export function codeBlocks(md: string): { lang: string; code: string }[] {
  const out: { lang: string; code: string }[] = [];
  for (const m of md.matchAll(/(^|\n)(`{3,})([\w+-]*)[^\n]*\n([\s\S]*?)\n\2(?=\n|$)/g)) {
    if (m[4].trim()) out.push({ lang: m[3] || "", code: m[4] });
  }
  return out;
}

/** 消息正文去掉代码块，取前面一段当草稿。 */
export function draftFrom(md: string, max = 300): string {
  const plain = md
    .replace(/(^|\n)(`{3,})[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return plain.length > max ? plain.slice(0, max).replace(/\s+\S*$/, "") + "…" : plain;
}

/** 从消息上开草稿：有选中的字就用选中的，否则取消息开头一段。没有关联文件夹时说明原因。 */
export function startDecision(md: string, el: HTMLElement | null, pickedOverride?: string): string | null {
  const st = useC2.getState();
  const cur = st.sessions.find((c) => c.id === st.current);
  const folder = folderOf(st);
  if (!folder) return "这个对话没有关联项目文件夹，记不到项目里。";
  let picked = pickedOverride;
  if (picked === undefined) {
    const sel = window.getSelection();
    picked = sel && !sel.isCollapsed && el && el.contains(sel.anchorNode) ? sel.toString().trim() : "";
  }
  P.useProject.getState().setDraft({
    folder,
    session: st.current,
    sessionTitle: cur?.title ?? "",
    text: picked || draftFrom(md),
    samples: codeBlocks(md),
  });
  return null;
}

/** 草稿弹窗的表单状态。换了一条草稿就在渲染时换上它的内容，进焦以后能直接全选 */
function useDraftFields(draft: P.DecisionDraft | null) {
  const [text, setText] = useState("");
  const [pick, setPick] = useState(-1);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [pname, setPname] = useState("");
  const [shownDraft, setShownDraft] = useState<typeof draft>(null);
  if (draft !== shownDraft) {
    setShownDraft(draft);
    if (draft) {
      setText(draft.text);
      setErr("");
      setSaving(false);
      setPick(draft.edit?.sample ? 0 : -1);
      setPname(baseName(draft.folder));
    }
  }
  return { text, setText, pick, setPick, saving, setSaving, err, setErr, pname };
}

export function DecisionDialog() {
  const draft = P.useProject((s) => s.draft);
  const { text, setText, pick, setPick, saving, setSaving, err, setErr, pname } = useDraftFields(draft);
  const form = useRef<HTMLFormElement>(null);
  const close = () => P.useProject.getState().setDraft(null);
  useModalLayer(form, { open: !!draft, onEscape: close, initialFocus: "textarea", takeover: true });
  useLayoutEffect(() => {
    const t = form.current?.querySelector("textarea");
    if (draft && t && t === document.activeElement) t.select();
  }, [draft]);

  if (!draft) return null;
  const sample = pick >= 0 ? draft.samples[pick] : undefined;
  const submit = async () => {
    if (!text.trim() || saving) return;
    setSaving(true);
    setErr("");
    try {
      if (draft.edit) await P.correctDecision(draft.folder, draft.edit, text, sample);
      else
        await P.addDecision(draft.folder, {
          text,
          sample,
          session: draft.session,
          sessionTitle: draft.sessionTitle || undefined,
        });
      close();
    } catch (e) {
      setErr(errText(e));
      setSaving(false);
    }
  };
  const title: ReactNode = draft.edit ? "改这条决定" : `记到项目「${pname}」`;

  return (
    <div className="dlg-host">
      <div className="dlg-scrim" onPointerDown={close} />
      <form
        ref={form}
        className="dlg proj-dlg"
        role="dialog"
        aria-modal="true"
        aria-label={draft.edit ? "改这条决定" : "记到项目"}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>{title}</h2>
        <div className="dlg-body">
          {draft.edit
            ? "保存后旧的这条标成「已更正」，新对话用改过的。"
            : "写成一句以后都适用的话，例如「主按钮用品牌蓝 #1a5cff，圆角 8px」。在这个文件夹开新对话时会自动带上。"}
        </div>
        <textarea
          className="dlg-input proj-dlg-text"
          rows={4}
          value={text}
          disabled={saving}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {draft.samples.length > 0 && (
          <label className="proj-dlg-row">
            <span>附上样本</span>
            <select className="set-sel" value={pick} onChange={(e) => setPick(Number(e.target.value))}>
              <option value={-1}>不附</option>
              {draft.samples.map((s, i) => (
                <option key={i} value={i}>
                  {draft.edit ? "原来的样本" : `代码块 ${i + 1}`}（{s.lang || "代码"}，{fmtChars(s.code.length)}）
                </option>
              ))}
            </select>
          </label>
        )}
        {sample && (
          <pre className="att-preview proj-dlg-pre">
            {sample.code.slice(0, 2000)}
            {sample.code.length > 2000 ? "\n…" : ""}
          </pre>
        )}
        {err && <div className="p-err">{err}</div>}
        <div className="dlg-actions">
          <button type="button" className="ghost" onClick={close}>
            取消
          </button>
          <button type="submit" className="primary" disabled={saving || !text.trim()}>
            {decisionAction(saving, draft.edit)}
          </button>
        </div>
      </form>
    </div>
  );
}
