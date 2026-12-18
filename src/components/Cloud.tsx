// 只有 C2 Cloud 才会出现的几个小件：交过来的文件、传到云端的文件标签、改动差异、额度重置后的自动继续、单次上限后的「继续」。
// 主窗格和分屏共用。下载的进度放在 store 里（同一个文件在步骤行、文件卡、面板里是同一份状态）。
import { memo, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode, readParentPrefs, transport, writeParentPrefs } from "../bridge";
import { cloudOn, useC2, type Session } from "../store";
import type { C2State } from "../store/types";
import { CheckIcon } from "./icons";
import { PopItem, ask, choose, tell } from "./ui";
import type { Item } from "../timeline";
import { requestShare, setShareUi } from "../cloud/share";
import { useGrant, useResets } from "../cloud/resets";
import { cloudDownloadable, stepDiff, sz } from "../cloud/steps";
import { useArrive } from "./Motion";
import { keys } from "../paths";
import { listTitle } from "../title";
import { agentName, isOtherAgent } from "../cloud/agents";
import { serverText } from "../cloud/settings";
import { AnswerBody } from "./AnswerBody";
import { ReviewFindingsCard } from "./ReviewFindingsCard";

const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** 下载到这台电脑的「下载」文件夹；下完变成「在文件夹中显示」。 */
export function DownloadButton({ path, small }: { path: string; small?: boolean }) {
  const d = useC2((s) => s.downloads[path]);
  const { downloadCloudFile, showDownload } = useC2.getState();
  const cls = small ? "cloud-dl small" : "cloud-dl";
  if (!d)
    return (
      <button
        type="button"
        className={cls}
        title={`把 ${nameOf(path)} 下载到这台电脑`}
        onClick={() => downloadCloudFile(path)}
      >
        下载
      </button>
    );
  if (d.state === "busy")
    return (
      <button type="button" className={cls} disabled aria-live="polite">
        {d.size ? Math.min(100, Math.floor((d.got / d.size) * 100)) + "%" : "…"}
      </button>
    );
  if (d.state === "done")
    return (
      <button type="button" className={cls + " ok"} title={d.local} onClick={() => showDownload(path)}>
        <CheckIcon size={12} /> 在文件夹中显示
      </button>
    );
  return (
    <button type="button" className={cls + " bad"} title={d.error} onClick={() => downloadCloudFile(path)}>
      重试
    </button>
  );
}

const badge = (name: string) => {
  const i = name.lastIndexOf(".");
  return (i > 0 ? name.slice(i + 1) : "文件").slice(0, 4).toUpperCase();
};

export const FileCard = memo(function FileCard({ item }: { item: Extract<Item, { k: "file" }> }) {
  const err = useC2((s) => {
    const d = s.downloads[item.path];
    return d?.state === "bad" ? d.error : "";
  });
  return (
    <div className={"cloud-file" + useArrive()}>
      <span className="att-badge" aria-hidden="true">
        {badge(item.name)}
      </span>
      <span className="cloud-file-col">
        <span className="cloud-file-name" title={item.path}>
          {item.name}
        </span>
        <span className={"cloud-file-meta" + (err ? " bad" : "")}>
          {err ? (
            "下载失败：" + err
          ) : (
            <>
              {item.size ? sz(item.size) : ""}
              {item.size && item.note ? " · " : ""}
              <span className="cloud-file-note">{item.note}</span>
            </>
          )}
        </span>
      </span>
      <DownloadButton path={item.path} />
    </div>
  );
});

/** 用户消息里传到云端的文件。 */
export function UploadTags({ list }: { list: string[] }) {
  return (
    <div className="cloud-tags">
      {list.map((p) => (
        <span key={p} className="cloud-tag" title={p}>
          <span className="cloud-tag-name">{nameOf(p)}</span>
          {cloudDownloadable(p) && <DownloadButton path={p} small />}
        </span>
      ))}
    </div>
  );
}

const DIFF_MAX = 400;
export const DiffView = memo(function DiffView({
  before,
  after,
  revealLine,
}: {
  before: string;
  after: string;
  revealLine?: number;
}) {
  const [all, setAll] = useState(false);
  const lines = stepDiff(before, after);
  const shown = all ? lines : lines.slice(0, revealLine === undefined ? DIFF_MAX : Math.max(DIFF_MAX, revealLine + 1));
  return (
    <div className="cloud-diff" tabIndex={0}>
      {shown.map((l, i) => (
        <div key={i} className={"cloud-diff-row" + (l.t === "+" ? " add" : l.t === "-" ? " del" : "")}>
          <span className="sg">{l.t === "-" ? "−" : l.t}</span>
          <span className="tx">{l.s || " "}</span>
        </div>
      ))}
      {shown.length < lines.length && (
        <button type="button" className="cloud-diff-more" onClick={() => setAll(true)}>
          还有 {lines.length - shown.length} 行，全部显示
        </button>
      )}
    </div>
  );
});

export function ResumeNote({ item }: { item: Extract<Item, { k: "resume" }> }) {
  if (item.canceled) return <div className="note">已取消，不会自动继续。</div>;
  return (
    <div className="note">
      {item.text}
      {item.live && (
        <button type="button" className="note-act" onClick={() => useC2.getState().cancelResume(item.session, item.id)}>
          不要自动继续
        </button>
      )}
    </div>
  );
}

/** 在对话里 @ 点名的其他助手：正在答时一行「ChatGPT 正在回答…」，答完换成它的回答，都能打开它自己那个对话看过程（照官方 0.1.63） */
export const GuestCard = memo(function GuestCard({
  item,
  session,
}: {
  item: Extract<Item, { k: "guest" }>;
  session: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const name = agentName(item.agent);
  return (
    <div className={"m ai guest" + (item.state === "running" ? " live" : "") + useArrive()}>
      <div className="guest-who">
        <b>{name}</b>
        {item.state === "running" && (
          <span className="guest-working" role="status">
            正在回答…
          </span>
        )}
      </div>
      {item.state === "done" && <AnswerBody text={item.text} streaming={false} />}
      {item.state === "done" && <ReviewFindingsCard text={item.text} session={session} />}
      {item.state === "failed" && (
        <div className="note err">
          {name} 没能回答：{serverText(item.error) || "原因不明"}
        </div>
      )}
      {(item.state === "done" || (item.child && item.state !== "failed")) && (
        <div className="acts-row guest-acts">
          {item.state === "done" && item.text && (
            <button
              type="button"
              className="act"
              onClick={() =>
                navigator.clipboard.writeText(item.text).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                })
              }
            >
              {copied ? "已复制" : "复制"}
            </button>
          )}
          {item.child && (
            <button type="button" className="act" onClick={() => useC2.getState().open(item.child)}>
              看它的过程
            </button>
          )}
        </div>
      )}
    </div>
  );
});

/** 这条提示还算不算数：对话停着，后面没有再发过消息 */
const stillLast = (s: C2State, session: string | null, id: number) => {
  const items = session === s.current ? s.items : session === s.splitSession ? s.splitItems : [];
  if (s.sessions.find((c) => c.id === session)?.running) return false;
  for (let i = items.length - 1; i >= 0 && items[i].id !== id; i--) if (items[i].k === "user") return false;
  return true;
};

/** 提示行；任务到了单次上限、出了临时性的错时带「继续」，上下文太长、摘要写好时带「带摘要开新对话」。 */
export function NoteRow({ item, session }: { item: Extract<Item, { k: "note" }>; session: string | null }) {
  const [gone, setGone] = useState(false);
  const last = useC2((s) => !!item.more && stillLast(s, session, item.id));
  return (
    <div className={"note" + (item.tone ? " " + item.tone : "")}>
      {item.text}
      {last && !gone && session && (
        <button
          type="button"
          className="note-act"
          onClick={() => {
            setGone(true);
            useC2
              .getState()
              .continueTask(session)
              .catch(() => setGone(false));
          }}
        >
          继续
        </button>
      )}
      {item.handoff && session && (
        <button type="button" className="note-act" onClick={() => void useC2.getState().startHandoff(session)}>
          带摘要开新对话
        </button>
      )}
      {item.back && (
        <button type="button" className="note-act" onClick={() => useC2.getState().open(item.back!)}>
          回到原对话
        </button>
      )}
    </div>
  );
}

/** 「12 / 68 MB」。不到 1 MB 的一两块就搬完，不显示；已搬的往下取，没搬完不会显示成满的 */
function moved(done = 0, size = 0) {
  const mb = 1024 * 1024,
    all = size / mb;
  if (all < 1) return "";
  return all < 10
    ? `${(Math.floor((done / mb) * 10) / 10).toFixed(1)} / ${all.toFixed(1)} MB`
    : `${Math.floor(done / mb)} / ${Math.round(all)} MB`;
}

/** 时间线末尾：对话在本机，或者正在搬。 */
export function LocalNote({ id }: { id: string | null }) {
  const local = useC2((s) => !!s.sessions.find((c) => c.id === id)?.local);
  const to = useC2((s) => (s.convMove?.id === id ? s.convMove?.to : undefined));
  const progress = useC2((s) => (s.convMove?.id === id ? moved(s.convMove?.done, s.convMove?.size) : ""));
  const { sendConvBack } = useC2.getState();
  if (!id || (!local && !to)) return null;
  // 数字不放进 role="status"：不然每走一步读屏都要念一遍
  if (to)
    return (
      <div className="note">
        <span role="status">{to === "back" ? "正在把对话送回云端…" : "正在把对话移到这台电脑…"}</span>
        {progress && <span style={{ fontVariantNumeric: "tabular-nums" }}> {progress}</span>}
      </div>
    );
  return (
    <div className="note">
      这个对话保存在这台电脑上。发消息时会自动送回云端继续。
      <button type="button" className="note-act" onClick={() => sendConvBack(id)}>
        现在送回
      </button>
    </div>
  );
}

/** 在本机的对话里开始打字（输入框有了东西）：先在后台送回云端，点发送时多半已经传完。
 *  发送前本来就要送回（store 的 ensureOnServer，同一趟不会传两遍），这里只是提早。
 *  只打开看不送：送回去它还是个旧对话，离开以后又会被整份移回本机。没连上时不试，连上了再看。 */
export function useSendBackEarly(id: string | null | undefined, typing: boolean) {
  const local = useC2((s) => !!id && !!s.sessions.find((c) => c.id === id)?.local);
  const online = useC2((s) => s.status === "online" && cloudOn(s));
  useEffect(() => {
    if (id && local && typing && online) void useC2.getState().sendConvBack(id);
  }, [id, local, typing, online]);
}

/** 侧栏和顶栏菜单里的一项：送回云端 / 移到这台电脑。不是 Cloud、共享项目里的、正在运行的、其他助手的（只能在云端）没有。 */
export function MoveItem({ c, onDone }: { c: Session; onDone: () => void }) {
  const on = useC2(cloudOn),
    busy = useC2((s) => !!s.convMove);
  const { sendConvBack, moveConvHere } = useC2.getState();
  if (c.local)
    return (
      <PopItem
        disabled={busy}
        onClick={() => {
          onDone();
          void sendConvBack(c.id);
        }}
      >
        送回云端
      </PopItem>
    );
  if (!on || c.project_id || c.running || isOtherAgent(c)) return null;
  const pinned: string[] = (isCoreMode && readParentPrefs()?.pinned) || [],
    kept = pinned.includes(c.id);
  return (
    <>
      <PopItem
        disabled={busy}
        onClick={() => {
          onDone();
          void moveConvHere(c.id);
        }}
      >
        移到这台电脑
      </PopItem>
      {isCoreMode && (
        <PopItem
          onClick={() => {
            onDone();
            void writeParentPrefs({ pinned: kept ? pinned.filter((x) => x !== c.id) : [...pinned, c.id] });
          }}
        >
          {kept ? "允许自动移到这台电脑" : "不自动移到这台电脑"}
        </PopItem>
      )}
    </>
  );
}

// ---- 只读分享链接 ----
function ShareLink({ url }: { url: string }) {
  const box = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState("");
  const timer = useRef(0);
  const copy = async () => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      box.current?.select();
      ok = document.execCommand("copy");
    }
    setSaid(ok ? "已复制" : keys("没能复制，请选中链接后按 Cmd+C。"));
    clearTimeout(timer.current);
    if (ok) timer.current = window.setTimeout(() => setSaid(""), 2000);
  };
  return (
    <div className="share-link">
      <span>{SHARE_WHAT}</span>
      <div className="share-row">
        <input
          ref={box}
          className="dlg-input"
          readOnly
          value={url}
          aria-label="只读链接"
          onFocus={(e) => e.target.select()}
        />
        <button type="button" className="p-btn" onClick={copy}>
          复制链接
        </button>
      </div>
      <span className="share-said" role="status">
        {said}
      </span>
    </div>
  );
}
const SHARE_WHAT = "拿到链接的人能看到这个对话（你的消息、Claude 的回答、步骤名称），会随进度更新，但不能发任何东西。";
setShareUi({
  async show(session, url) {
    if (!url) {
      void tell({ title: "链接已结束", body: "旧链接打不开了。" });
      return;
    }
    const pick = await choose({
      title: "只读分享链接",
      body: <ShareLink url={url} />,
      cancel: false,
      extra: "结束链接",
      ok: "完成",
    });
    if (pick === "extra") requestShare(session, false);
  },
  fail(why) {
    void tell({ title: "分享没有成功", body: why });
  },
});

/** 菜单里的一项：给对话开一个只读链接。先说清楚谁能看到什么，再开。 */
export function ShareItem({ c, onDone }: { c: Session; onDone: () => void }) {
  if (!useC2(cloudOn) || c.local || c.project_id) return null;
  return (
    <PopItem
      onClick={async () => {
        onDone();
        const pick = await choose({
          title: "分享这个对话？",
          ok: "生成链接",
          extra: "结束已有链接",
          body: `${SHARE_WHAT}\n对话里有密码之类的内容就别分享。可以随时结束链接。`,
        });
        if (pick !== "cancel") requestShare(c.id, pick === "ok");
      }}
    >
      分享只读链接…
    </PopItem>
  );
}

/** 删对话前问一句。只在本机的，删掉就没有了。 */
export const askRemove = (c: Session) =>
  ask({
    title: "删除这个对话？",
    ok: "删除",
    danger: true,
    body: c.local
      ? `“${listTitle(c.title)}”只保存在这台电脑上，删除后无法恢复。`
      : `“${listTitle(c.title)}”的聊天记录会一起删除，无法恢复。`,
  });

/** 官方赠送的免费限额重置（C2 Cloud，对应原版 drawResets）。没有 grant 时不显示。 */
export function LimitResets({ compact }: { compact?: boolean }) {
  const on = useC2(cloudOn);
  const { grants, busy } = useResets(useShallow((s) => ({ grants: s.grants, busy: s.busy })));
  if (!on || !grants.length) return null;
  const day = (s?: string) => {
    if (!s) return "";
    const d = new Date(s);
    return isNaN(d.getTime()) ? "" : d.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
  };
  return (
    <div className={"resets-box" + (compact ? " is-compact" : "")} data-cloud="resets">
      <div className="resets-title">限额重置</div>
      {grants.map((r) => {
        const until = day(r.ends_at);
        const meta = [until ? `有效期至 ${until}` : "", r.total > 1 ? `剩 ${r.left}/${r.total} 次` : ""]
          .filter(Boolean)
          .join(" · ");
        const can = r.left > 0 && !r.paused && (r.usable_now || !r.needs_limit);
        const name = r.label || "限额重置";
        return (
          <div key={r.id} className="reset-row" data-cloud="reset-row">
            <div className="reset-meta">
              <div className="reset-name">{name}</div>
              {meta && <div className="reset-sub">{meta}</div>}
            </div>
            <button
              type="button"
              className="p-btn"
              disabled={!can || busy}
              title={can ? "" : "现在还不能用：通常要先用到上限"}
              onClick={async () => {
                const ok = await ask({
                  title: "使用免费重置？",
                  body: `用掉一次「${name}」，你的 Claude 额度会马上恢复。这是官方送给你账户的，用了就没有了。`,
                  ok: "免费重置",
                });
                if (ok) useGrant(r.id);
              }}
            >
              免费重置
            </button>
          </div>
        );
      })}
    </div>
  );
}

interface VscodeEditor {
  key: string;
  name: string;
  found?: boolean;
  installed?: boolean;
  current?: boolean;
}

/** C2 Cloud 0.1.46+：设置「通用与权限」里的 VS Code / Cursor / Windsurf 插件一键安装行；0.1.45 不支持时自动隐藏。 */
export function VscodeExtRow() {
  const on = useC2(cloudOn);
  const [list, setList] = useState<VscodeEditor[] | null>(null);
  const [busyKey, setBusyKey] = useState("");
  const load = () => {
    transport
      .invoke<{ editors?: VscodeEditor[] }>("vscode_editors")
      .then((r) => setList(((r && r.editors) || []).filter((e) => e.found || e.installed)))
      .catch(() => setList(null));
  };
  useEffect(() => {
    if (on) load();
    else setList(null);
  }, [on]);
  if (!on || list === null) return null;
  return (
    <div className="set-row" data-cloud="vscode-ext">
      <div className="set-meta">
        <div className="set-t">VS Code 插件</div>
        <div className="set-d">
          在 VS Code、Cursor 或 Windsurf 的侧边栏里用 C2 Cloud（本 App 要开着）。App 更新后，插件会跟着自动更新。
        </div>
      </div>
      <div className="set-ctl vsx-row">
        {!list.length ? (
          <span className="set-d">这台电脑上没找到 VS Code、Cursor 或 Windsurf。</span>
        ) : (
          list.map((e) => (
            <button
              key={e.key}
              type="button"
              className="p-btn"
              disabled={!!e.current || !e.found || busyKey === e.key}
              onClick={() => {
                setBusyKey(e.key);
                transport
                  .invoke("vscode_install", { editor: e.key })
                  .then(() => {
                    void tell({
                      title: `已装进 ${e.name}`,
                      body: `在 ${e.name} 左边的活动栏点 C2 Cloud 图标就能打开；如果没看到，重启一下 ${e.name}。`,
                    });
                    load();
                  })
                  .catch((err) => {
                    const why = err instanceof Error ? err.message : String(err),
                      msg = why === "not found" ? "这台电脑上没找到对应编辑器。" : why;
                    void tell({ title: `没装进 ${e.name}`, body: msg });
                    load();
                  })
                  .finally(() => setBusyKey(""));
              }}
            >
              {busyKey === e.key
                ? "正在安装…"
                : e.current
                  ? `${e.name}：已装好`
                  : e.installed
                    ? `更新 ${e.name} 里的插件`
                    : `装进 ${e.name}`}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
