// 云端对话的右侧面板：改动（撤销走 cloud_undo）、输出（命令记录）、云端文件（容器工作文件夹）。
// 只在 C2 Cloud 开启时出现；桌面版内核走 Panel.tsx 原有标签页。
// 规则照原版 panel.js：drawEdits / cloudUndo / drawCloudFiles / drawCloudFile（c2-frontend-cloud）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useC2 } from "../store";
import { cloudShell, gitCmd, GIT_LIST, okBranch, parseGitList, useGit, type GitRepo } from "../cloud/shell";
import { highlight } from "../highlight";
import * as native from "../native";
import { accountWorkSignal, cloudList, cloudPart, cloudRemove, newId, type CloudEntry } from "../cloud/files";
import { addUpload, dropUpload, retryUpload, useUploads } from "../cloud/upload";
import { cloudRecords, cloudSignature, isCloudChange, laterChanges, undoable, type CloudRecord } from "../cloud/panel";
import { sz } from "../cloud/steps";
import { Caret, CheckIcon, ChevronLeftIcon, CloseIcon, FileKindIcon, RefreshIcon } from "./icons";
import { ReviewCommentBar, ReviewControls, ReviewRecords } from "./ReviewDiff";
import { DownloadButton } from "./Cloud";
import { ask, askText } from "./ui";

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 当前对话的云端记录（从旧到新）。只在步骤开始 / 结束 / 撤销时重算，流式字不会让面板重画。 */
export function useCloudRecords(on: boolean): CloudRecord[] {
  const { sig, conv, undone, bangs } = useC2(
    useShallow((s) =>
      on
        ? { sig: cloudSignature(s.items), conv: s.current || "", undone: s.cloudUndone, bangs: s.cloudBangs }
        : { sig: "", conv: "", undone: s.cloudUndone, bangs: s.cloudBangs },
    ),
  );
  return useMemo(() => {
    if (!conv) return [];
    const recs = cloudRecords(useC2.getState().items, conv, undone);
    // 自己用 ! 跑的命令按时间插进去
    const mine = bangs.filter((b) => b.conv === conv);
    return mine.length ? [...recs, ...mine].sort((a, b) => a.at - b.at) : recs;
  }, [sig, conv, undone, bangs]); // 依赖故意没列全
}

// ---- 改动 ----
export function CloudChangesTab({ all }: { all: CloudRecord[] }) {
  const { undoCloud } = useC2.getState();
  const [busy, setBusy] = useState<string | null>(null);
  const items = useMemo(() => all.filter(isCloudChange).reverse(), [all]);
  const live = useMemo(() => items.filter(undoable), [items]);

  if (!items.length)
    return (
      <div className="p-stack" data-cloud="changes">
        <CloudGitBox />
        <div className="p-empty">这个对话里，Claude 还没有改过文件。</div>
      </div>
    );

  const undoOne = async (a: CloudRecord) => {
    const later = laterChanges(all, a);
    if (
      later.length &&
      !(await ask({
        title: "一起撤销后面的改动？",
        body: `${a.path} 在这之后又被改过 ${later.length} 次。撤销这一处会把文件恢复到这次改动之前，后面的改动也一起撤销。继续吗？`,
        ok: "撤销",
        danger: true,
      }))
    )
      return;
    setBusy(a.id);
    try {
      await undoCloud(a, later);
    } finally {
      setBusy(null);
    }
  };

  const undoAll = async () => {
    if (
      !(await ask({
        title: `撤销全部 ${live.length} 处改动？`,
        body: "会按从新到旧的顺序逐条恢复文件，有一处没撤销成功就停下。",
        ok: "全部撤销",
        danger: true,
      }))
    )
      return;
    setBusy("*");
    try {
      // 从新到旧：每撤一处，文件回到那一步之前
      for (const a of live) if (!(await undoCloud(a, []))) break;
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="p-stack" data-cloud="changes">
      <CloudGitBox />
      <div className="p-toolbar p-review-tools">
        <span className="p-muted">{live.length > 1 ? `${live.length} 处改动可撤销` : `${items.length} 处改动`}</span>
        <span className="grow" />
        <ReviewControls />
        {live.length > 1 && (
          <button type="button" className="p-btn danger" disabled={!!busy} onClick={undoAll}>
            全部撤销
          </button>
        )}
      </div>
      <ReviewRecords
        items={items}
        kind={(a) =>
          a.undone
            ? "已撤销"
            : a.running
              ? "仍在运行"
              : a.halted
                ? "已中断"
                : !a.ok
                  ? "失败"
                  : a.whole
                    ? a.old
                      ? "重写"
                      : "新建"
                    : "修改"
        }
        actions={(a) =>
          undoable(a) && (
            <>
              <DownloadButton path={a.path!} small />
              <button type="button" className="p-btn" disabled={!!busy} onClick={() => void undoOne(a)}>
                {busy === a.id ? "撤销中…" : "撤销"}
              </button>
            </>
          )
        }
      />
      <ReviewCommentBar />
    </div>
  );
}

// ---- Git（云端容器里）----
// 工作文件夹和下面两层里的仓库：分支、改动，常用几步各一个按钮。每步和输入框的 ! 走同一个 shell_run
// （一次一条，最长 2 分钟）。规则照原版 panel.js 的 gitBox。
// 跑的时候切了账号：Git 那块已经清空，旧请求的结果和报错都不写。

async function gitList(quiet: boolean) {
  const account = accountWorkSignal();
  if (!quiet) useGit.setState({ busy: "list" });
  const a = await cloudShell(GIT_LIST);
  if (account.aborted) return;
  if (!quiet) useGit.setState({ busy: "" });
  if (a.error) {
    useGit.setState({ out: String(a.error) });
    return;
  }
  useGit.setState({ repos: parseGitList(String(a.out || "")), at: Date.now() });
}
/** refresh：做完重读仓库列表（改了分支 / 提交的）；成功时不刷新的（看改动）把输出留着 */
async function gitRun(label: string, command: string, refresh: boolean) {
  if (useGit.getState().busy) return;
  const account = accountWorkSignal();
  useGit.setState({ busy: label, out: "" });
  const a = await cloudShell(command);
  if (account.aborted) return;
  useGit.setState({ busy: "" });
  if (a.error) useGit.setState({ out: String(a.error) });
  else if (!refresh || a.code)
    useGit.setState({ out: String(a.out || "").trim() || (a.code ? `失败（退出码 ${a.code}）` : "完成") });
  if (!a.error) {
    await gitList(true);
    useUploads.setState((s) => ({ landed: s.landed + 1 }));
  }
}

function CloudGitBox() {
  const g = useGit();
  const [open, setOpen] = useState(true);
  const btn = (label: string, act: () => void, primary = false) => (
    <button type="button" className={"p-btn" + (primary ? " primary" : "")} disabled={!!g.busy} onClick={act}>
      {label}
    </button>
  );
  const branch = async (r: GitRepo) => {
    const n = await askText({ title: "新分支", body: "给这个任务开一个新分支，名字：", value: "c2/", ok: "开分支" });
    if (n == null) return;
    if (!okBranch(n.trim())) {
      useGit.setState({ out: "分支名只能用字母、数字和 . _ / -" });
      return;
    }
    void gitRun("branch", gitCmd.branch(r.dir, n.trim()), true);
  };
  const commit = async (r: GitRepo) => {
    const m = await askText({ title: "全部提交", body: "提交说明：", value: "", ok: "提交" });
    if (m == null || !m.trim()) return;
    void gitRun("commit", gitCmd.commit(r.dir, m.trim()), true);
  };
  const pr = (name: string) => {
    useC2
      .getState()
      .insertDraft(
        `在「${name}」里为当前分支开一个 Pull Request：先推送，标题和说明根据改动来写。如果还没装 gh 或没登录 GitHub，告诉我怎么做。`,
      );
  };

  return (
    <div className="p-card p-git" data-cloud="git">
      <button type="button" className="p-card-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="p-caret">
          <Caret open={open} />
        </span>
        <b className="p-path">Git</b>
        <span className="grow" />
        {g.at > 0 && <span className="p-time">{clock(g.at)}</span>}
      </button>
      {open && (
        <div className="p-card-body p-git-body">
          <div className="p-git-bar">{btn(g.repos ? "刷新" : "查看仓库", () => void gitList(false))}</div>
          {g.busy && <div className="p-muted">正在运行…</div>}
          {!g.repos ? (
            <div className="p-muted">在你的云端工作文件夹里找 Git 仓库（含下面两层），看分支和改动。</div>
          ) : !g.repos.length ? (
            <div className="p-muted">工作文件夹里还没有 Git 仓库。让 Claude 克隆一个，或在输入框里用 ! git init。</div>
          ) : (
            g.repos.map((r) => {
              const name = r.dir === "." ? "工作文件夹" : r.dir;
              return (
                <div key={r.dir} className="p-git-repo" data-repo={r.dir}>
                  <div className="p-git-head">
                    <b>{name}</b>
                    <span className="p-git-br">{r.branch ? `⎇ ${r.branch}` : "（没有在分支上）"}</span>
                    <span className="p-muted">
                      {r.files.length ? `${r.files.length} 个文件有改动` : "没有未提交的改动"}
                    </span>
                  </div>
                  {r.files.length > 0 && (
                    <pre className="p-out-pre p-git-files">
                      {r.files.slice(0, 30).join("\n") + (r.files.length > 30 ? "\n…" : "")}
                    </pre>
                  )}
                  <div className="p-git-bar">
                    {btn("新分支", () => void branch(r))}
                    {btn("看改动", () => void gitRun("diff", gitCmd.diff(r.dir), false))}
                    {r.files.length > 0 && btn("全部提交", () => void commit(r), true)}
                    {btn("推送", () => void gitRun("push", gitCmd.push(r.dir), true))}
                    {btn("让 Claude 开 PR", () => pr(name))}
                  </div>
                </div>
              );
            })
          )}
          {g.out && <pre className="p-out-pre p-git-out">{g.out}</pre>}
        </div>
      )}
    </div>
  );
}

// ---- 输出 ----
export function CloudOutputTab({ all }: { all: CloudRecord[] }) {
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const items = useMemo(() => all.filter((a) => a.tool === "exec").reverse(), [all]);
  if (!items.length) return <div className="p-empty">这个对话里，Claude 还没有运行过命令。</div>;
  return (
    <div className="p-stack" data-cloud="output">
      {items.map((a, idx) => {
        const isOpen = opened[a.id] ?? idx === 0;
        const [badge, cls] = a.running
          ? ["仍在运行", "run"]
          : a.halted
            ? ["已中断", "bad"]
            : a.bad
              ? ["失败", "bad"]
              : [<CheckIcon size={12} />, "good"];
        return (
          <div key={a.id} className={"p-card" + (a.bad ? " is-err" : "")} data-step={a.id}>
            <button
              type="button"
              className="p-card-head"
              aria-expanded={isOpen}
              onClick={() => setOpened((m) => ({ ...m, [a.id]: !isOpen }))}
            >
              <span className="p-caret">
                <Caret open={isOpen} />
              </span>
              <code className="p-cmd" title={a.command || ""}>
                {a.command || "Bash"}
              </code>
              <span className={"p-badge " + cls}>{badge}</span>
              <span className="p-time">{clock(a.at)}</span>
            </button>
            {isOpen && (
              <div className="p-card-body">
                <pre className="p-out-pre">
                  {a.stdout ||
                    (a.running ? (
                      <span className="p-muted">（还在运行）</span>
                    ) : (
                      <span className="p-muted">（没有输出）</span>
                    ))}
                  {!!a.more && <div className="p-diff-fold">… 还有 {a.more} 行</div>}
                </pre>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---- 云端文件 ----
const IMG: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const MAX_LINES = 5000;
type Peek =
  { loading: true } | { err: string } | { img: string } | { empty: string } | { lines: string[]; note?: string };

function CloudFileView({ path, onBack, onRemove }: { path: string; onBack: () => void; onRemove: () => void }) {
  const [v, setV] = useState<Peek>({ loading: true });
  const ext = (path.match(/\.(\w+)$/) || [])[1]?.toLowerCase() || "";
  useEffect(() => {
    let dead = false,
      url = "";
    setV({ loading: true });
    cloudPart(newId("p"), path, 0)
      .then((f) => {
        if (dead) return;
        if (IMG[ext] && f.last) {
          url = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: IMG[ext] }));
          setV({ img: url });
          return;
        }
        if (IMG[ext]) {
          setV({ empty: `图片太大（${sz(f.size)}），请下载后查看。` });
          return;
        }
        if (f.bytes.subarray(0, 8000).includes(0)) {
          setV({ empty: `这不是文本文件（${sz(f.size)}），请下载后查看。` });
          return;
        }
        // 一块可能断在一行（甚至一个字）中间：最后半行不要
        let text = new TextDecoder("utf-8").decode(f.bytes, { stream: !f.last }),
          note: string | undefined;
        if (!f.last) {
          const newline = text.lastIndexOf("\n");
          if (newline >= 0) text = text.slice(0, newline);
          note = `只显示了开头 ${sz(f.bytes.length)}，整个文件 ${sz(f.size)}。下载可看全部。`;
        }
        let lines = text.replace(/\n$/, "").split("\n");
        if (lines.length > MAX_LINES) {
          lines = lines.slice(0, MAX_LINES);
          note = `只显示了开头 ${MAX_LINES} 行，整个文件 ${sz(f.size)}。下载可看全部。`;
        }
        setV({ lines, note });
      })
      .catch((e) => {
        if (!dead) setV({ err: errText(e) });
      });
    return () => {
      dead = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, ext]);

  return (
    <div className="p-fileview" data-cloud="file">
      <div className="p-toolbar">
        <button type="button" className="p-btn" onClick={onBack}>
          <ChevronLeftIcon size={12} /> 返回
        </button>
        <span className="p-path" title={path}>
          {path}
        </span>
        <span className="grow" />
        <DownloadButton path={path} small />
        <button type="button" className="p-btn danger" onClick={onRemove}>
          删除
        </button>
      </div>
      {"loading" in v ? (
        <div className="p-empty">读取中…</div>
      ) : "err" in v ? (
        <div className="p-err">{v.err}</div>
      ) : "img" in v ? (
        <div className="p-cloud-img">
          <img src={v.img} alt={path} />
        </div>
      ) : "empty" in v ? (
        <div className="p-empty">{v.empty}</div>
      ) : (
        <>
          <pre className="p-code">
            {v.lines.map((l, i) => (
              <div key={i} className="p-code-ln">
                <span className="ln">{i + 1}</span>
                <span
                  className="tx"
                  dangerouslySetInnerHTML={{
                    __html: l ? highlight(l.length > 2000 ? l.slice(0, 2000) + "…" : l, ext) : " ",
                  }}
                />
              </div>
            ))}
          </pre>
          {v.note && <div className="p-muted p-cloud-note">{v.note}</div>}
        </>
      )}
    </div>
  );
}

function DiskLine() {
  const st = useC2((s) => s.cloudState);
  useEffect(() => {
    if (!st) useC2.getState().fetchCloud();
  }, [st]);
  const f = st?.files;
  if (!f || f.used == null) return null;
  const max = f.file_max ? ` · 单个文件最大 ${sz(f.file_max)}` : "";
  return (
    <div className="p-muted p-cloud-disk" data-cloud="disk">
      {f.quota ? `磁盘：已用 ${sz(f.used)} / ${sz(f.quota)}${max}` : `磁盘：已用 ${sz(f.used)}${max}`}
    </div>
  );
}

export function CloudFilesTab({ head }: { head: React.ReactNode }) {
  const landed = useUploads((s) => s.landed);
  const going = useUploads(useShallow((s) => s.list.filter((u) => u.panel)));
  const [openDirs, setOpenDirs] = useState<Set<string>>(() => new Set([""]));
  const [lists, setLists] = useState<Record<string, { entries: CloudEntry[]; more: boolean } | { err: string }>>({});
  const [viewing, setViewing] = useState<string | null>(null);
  const openRef = useRef(openDirs);
  openRef.current = openDirs;

  // 切账号时会重读（上传那边 landed 加一），旧账号那次的结果和「已切换账号」不写
  const load = useCallback(async (rel: string) => {
    const account = accountWorkSignal();
    try {
      const v = await cloudList(rel);
      if (!account.aborted) setLists((m) => ({ ...m, [rel]: v }));
    } catch (e) {
      if (!account.aborted) setLists((m) => ({ ...m, [rel]: { err: errText(e) } }));
    }
  }, []);
  const reloadAll = useCallback(() => {
    for (const d of openRef.current) void load(d);
    useC2.getState().fetchCloud();
  }, [load]);
  // 打开时、上传落地或撤销之后都重读一遍
  useEffect(() => {
    reloadAll();
  }, [landed, reloadAll]);

  const toggle = (rel: string) =>
    setOpenDirs((prev) => {
      const n = new Set(prev);
      if (n.has(rel)) n.delete(rel);
      else {
        n.add(rel);
        void load(rel);
      }
      return n;
    });

  const remove = async (path: string, dir: boolean) => {
    if (
      !(await ask({
        title: "删除",
        body: dir
          ? `删除文件夹 ${path} 和里面的所有内容？删除后无法恢复。`
          : `从云端容器里删除 ${path}？删除后无法恢复。`,
        ok: "删除",
        danger: true,
      }))
    )
      return;
    try {
      await cloudRemove(path);
      if (viewing && (viewing === path || viewing.startsWith(path + "/"))) setViewing(null);
    } catch (e) {
      useC2.getState().localNote(`没能删除 ${path}：${errText(e)}`, "err");
    }
    reloadAll();
  };

  const picker = useRef<HTMLInputElement>(null);
  const upload = async () => {
    try {
      const r = await native.pickFiles({ multiple: true, title: "选择要发到云端的文件" });
      if (r.status === "picked") {
        for (const p of r.paths) await addUpload("panel", { path: p }, true);
      } else if (r.status === "unavailable") {
        picker.current?.click();
      }
    } catch (e) {
      useC2.getState().localNote("打不开选文件窗口：" + errText(e), "err");
    }
  };

  if (viewing)
    return (
      <CloudFileView path={viewing} onBack={() => setViewing(null)} onRemove={() => void remove(viewing, false)} />
    );

  const renderDir = (rel: string, depth: number): React.ReactNode => {
    const v = lists[rel];
    const pad = { paddingLeft: 8 + depth * 14 };
    if (!v)
      return (
        <div key={`ld-${rel}`} className="p-muted" style={pad}>
          加载中…
        </div>
      );
    if ("err" in v)
      return (
        <div key={`err-${rel}`} className="p-err" style={pad}>
          {v.err}
        </div>
      );
    if (!v.entries.length && depth === 0)
      return <div className="p-empty">云端工作文件夹还是空的。点上面的「上传…」把文件发上去。</div>;
    return (
      <>
        {v.entries.map((e) => {
          const full = rel ? `${rel}/${e.name}` : e.name;
          const expanded = e.dir && openDirs.has(full);
          return (
            <div key={full}>
              <div className={"p-trow p-cloud-row" + (e.dir ? " is-dir" : "")} title={full} data-path={full}>
                <button
                  type="button"
                  className="p-cloud-open"
                  style={pad}
                  aria-expanded={e.dir ? expanded : undefined}
                  onClick={() => (e.dir ? toggle(full) : setViewing(full))}
                >
                  <span className="p-caret">{e.dir && <Caret open={expanded} />}</span>
                  <FileKindIcon name={e.name} dir={e.dir} />
                  <span className="p-tname">{e.name}</span>
                </button>
                {!e.dir && <span className="p-cloud-sz">{sz(e.size || 0)}</span>}
                <span className="p-cloud-acts">
                  {!e.dir && <DownloadButton path={full} small />}
                  <button
                    type="button"
                    className="p-cloud-rm"
                    title="删除"
                    aria-label={`删除 ${full}`}
                    onClick={() => void remove(full, e.dir)}
                  >
                    <CloseIcon size={13} />
                  </button>
                </span>
              </div>
              {expanded && renderDir(full, depth + 1)}
            </div>
          );
        })}
        {v.more && (
          <div className="p-muted" style={pad}>
            这个文件夹里的文件太多，没有全部显示。
          </div>
        )}
      </>
    );
  };

  return (
    <div className="p-files" data-cloud="files">
      <div className="p-toolbar">
        {head}
        <span className="grow" />
        <button
          type="button"
          className="p-btn"
          onClick={() => void upload()}
          title="把这台电脑上的文件发到云端工作文件夹（不会附在下一条消息里）"
        >
          上传…
        </button>
        <button type="button" className="ghost icon" onClick={reloadAll} title="刷新" aria-label="刷新">
          <RefreshIcon size={14} />
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          className="p-cloud-pick"
          onChange={(e) => {
            for (const f of [...(e.target.files || [])]) void addUpload("panel", { file: f }, true);
            e.target.value = "";
          }}
        />
      </div>
      {going.length > 0 && (
        <div className="p-cloud-ups">
          {going.map((u) => (
            <div key={u.id} className={"p-cloud-up" + (u.state === "error" ? " is-err" : "")} data-up={u.state}>
              <span className="p-tname" title={u.name}>
                {u.name}
              </span>
              {u.state === "error" ? (
                <span className="p-err-inline" title={u.error}>
                  {u.error}
                </span>
              ) : (
                <progress max={u.size || 1} value={u.sent} aria-label={`${u.name} 上传进度`} />
              )}
              {u.state === "error" && (
                <button type="button" className="p-btn" onClick={() => retryUpload(u.id)}>
                  重试
                </button>
              )}
              <button
                type="button"
                className="p-cloud-rm"
                aria-label={`取消 ${u.name}`}
                onClick={() => dropUpload(u.id)}
              >
                <CloseIcon size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="p-tree">{renderDir("", 0)}</div>
      <div className="p-muted p-cloud-note">点文件可以预览；下载按钮把它存到这台电脑的「下载」文件夹。</div>
      <DiskLine />
    </div>
  );
}
