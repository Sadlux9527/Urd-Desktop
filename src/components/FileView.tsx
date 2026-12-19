// 文件页里打开的一个文件：按类型显示，文本能编辑。换文件时由外面换 key，状态不用清。
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { transport } from "../bridge";
import { useC2 } from "../store";
import { hydrateLocalImages, openDefault, openLocal } from "../localpath";
import { decodeText } from "../attach/extract";
import { IMAGE_MIME } from "../attach/image";
import { viewKind } from "../file-kind";
import { highlight } from "../highlight";
import { getDraft } from "../file-save";
import { md } from "../markdown";
import * as native from "../native";
import { atPath, FILE_MANAGER, extOf, isAbs, joinPath, parentDir } from "../paths";
import { AtIcon, ChevronLeftIcon, CodeIcon, ExternalIcon, RevealIcon } from "./icons";
import { useLocalLinks } from "./LocalLinks";
import { Loaded, NoView, useLoaded, type ViewProps } from "./files/load";

const FileEditor = lazy(() => import("./FileEditor").then((m) => ({ default: m.FileEditor })));
const PdfView = lazy(() => import("./files/PdfView"));
const SheetView = lazy(() => import("./files/SheetView"));
const DocxView = lazy(() => import("./files/OfficeView").then((m) => ({ default: m.DocxView })));
const PptxView = lazy(() => import("./files/OfficeView").then((m) => ({ default: m.PptxView })));

export const EDITOR_NAME: Record<string, string> = {
  vscode: "VS Code",
  cursor: "Cursor",
  zed: "Zed",
  windsurf: "Windsurf",
  idea: "IDEA",
  system: "默认应用",
};

/** 核心的 read_text 只读这么大的文本，编辑也到这里为止；更大的只显示开头这一段 */
const TEXT_MAX = 512 * 1024;

/** lead：工具栏最左边多放的东西（文件页窄时拉出目录树的按钮） */
export function FileView({
  root,
  rel,
  lead,
  onBack = useC2.getState().closePanelFile,
}: {
  root: string;
  rel: string;
  lead?: React.ReactNode;
  onBack?: () => void;
}) {
  const editor = useC2((s) => s.prefs.editor || "vscode");
  const line = useC2((s) => s.panelFileLine);
  const { openInEditor, revealInFinder, insertDraft } = useC2.getState();
  const path = joinPath(root, rel),
    kind = viewKind(rel);
  const [st, setSt] = useState<{ size: number; rev: string; err?: string }>();
  /** 编辑的底稿；有值就是在编辑 */
  const [base, setBase] = useState<string>();
  const [editErr, setEditErr] = useState("");
  const [source, setSource] = useState(line != null);
  const [actual, setActual] = useState(false);
  const [canEdit, setCanEdit] = useState<boolean>();
  const backBtn = useRef<HTMLButtonElement>(null);
  const editBtn = useRef<HTMLButtonElement>(null);
  const focusAfterEdit = useRef(false);
  useEffect(() => {
    if (line != null) setSource(true);
  }, [line]);

  const edit = useCallback(() => {
    transport.invoke<string>("read_text", { root, rel }).then(
      (t) => {
        setEditErr("");
        setBase(t);
      },
      (e) => setEditErr(`不能编辑：${e?.message || e}`),
    );
  }, [root, rel]);
  // 打开一个有草稿的文件时直接进编辑
  useEffect(() => {
    const draft = getDraft(root, rel);
    setBase(draft?.base);
  }, [root, rel]);

  // 文件变没变：打开时、Claude 干了点什么、一轮开始或结束、窗口重新获得焦点时看一眼，变了才重读。正在编辑时不看，保存时会比。
  const editing = base !== undefined;
  const did = useC2((s) => s.activities);
  const running = useC2((s) => !!s.sessions.find((c) => c.id === s.current)?.running);
  const turn = useRef(0);
  const check = useCallback(() => {
    const n = ++turn.current;
    native
      .stat(path)
      .then(
        (s) =>
          s.exists && s.type === "file"
            ? { size: s.size ?? 0, rev: `${s.mtimeMs}|${s.size}` }
            : { size: 0, rev: "", err: s.exists ? "不是普通文件" : "文件不存在" },
        (e) => ({ size: 0, rev: "", err: e instanceof Error ? e.message : String(e) }),
      )
      .then((next) => {
        if (n === turn.current) setSt((old) => (old?.rev === next.rev && old.err === next.err ? old : next));
      });
  }, [path]);
  useEffect(() => {
    if (!editing) check();
  }, [check, editing, did, running]);
  useEffect(() => {
    if (editing) return;
    addEventListener("focus", check);
    return () => removeEventListener("focus", check);
  }, [check, editing]);

  const hasSource = kind === "md" || kind === "csv" || extOf(rel) === "svg";
  const asText = kind === "text" || (hasSource && source);
  const showsText = asText || kind === "md";
  useEffect(() => {
    if (!focusAfterEdit.current || editing || !st) return;
    if (showsText && !st.err && canEdit === undefined) return;
    focusAfterEdit.current = false;
    (editBtn.current ?? backBtn.current)?.focus();
  }, [editing, st, showsText, canEdit]);

  if (base !== undefined) {
    return (
      <Suspense fallback={<div className="p-empty">加载编辑器…</div>}>
        <FileEditor
          root={root}
          rel={rel}
          base={base}
          onBack={onBack}
          onSaved={setBase}
          onDone={() => {
            focusAfterEdit.current = true;
            setSt(undefined);
            setBase(undefined);
          }}
        />
      </Suspense>
    );
  }

  const view = () => {
    if (!st) return <div className="p-empty">读取中…</div>;
    if (st.err) return <NoView rel={rel} why={st.err} />;
    const p: ViewProps = { path, rel, size: st.size, rev: st.rev };
    if (asText) return <TextView key="text" {...p} line={line} onEditable={setCanEdit} />;
    switch (kind) {
      case "pdf":
        return <PdfView {...p} />;
      case "docx":
        return <DocxView {...p} />;
      case "pptx":
        return <PptxView {...p} />;
      case "sheet":
      case "csv":
        return <SheetView {...p} />;
      case "image":
        return <ImageView {...p} actual={actual} />;
      case "md":
        return <TextView key="md" {...p} onEditable={setCanEdit} pretty />;
      default:
        return <NoView rel={rel} size={st.size} />;
    }
  };
  /** 文档里的链接：网页在浏览器开，# 跳到那一段，相对地址是项目里的另一个文件 */
  const onClick = (e: MouseEvent) => {
    const href = (e.target as Element).closest("a[href]")?.getAttribute("href");
    if (!href) return;
    e.preventDefault();
    e.stopPropagation();
    if (/^https?:/i.test(href)) {
      transport.invoke("open_url", { url: href }).catch(() => {});
      return;
    }
    if (/^[a-z][\w+.-]*:|^\/\//i.test(href)) return;
    const [to, id] = href.split("#").map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
    if (to) void openLocal({ path: beside(rel, to.replace(/\?.*$/, "")) });
    else if (id) e.currentTarget.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" });
  };
  return (
    <div className="p-fileview" data-rel={rel} onClick={onClick}>
      {/* 一排：返回、路径，右边是切换（文字）和打开方式（图标）；面板太窄时右边这组整个换到下一行 */}
      <div className="p-toolbar fv-bar">
        {lead}
        <button ref={backBtn} type="button" className="p-btn" onClick={onBack}>
          <ChevronLeftIcon size={12} /> 返回
        </button>
        <span className="p-path" title={rel}>
          {rel}
        </span>
        <span className="fv-tools">
          {hasSource && (
            <button type="button" className="p-btn" onClick={() => setSource(!source)}>
              {source ? "排版" : "源码"}
            </button>
          )}
          {kind === "image" && !asText && (
            <button type="button" className="p-btn" onClick={() => setActual(!actual)}>
              {actual ? "适应宽度" : "原尺寸"}
            </button>
          )}
          {showsText && canEdit && (
            <button ref={editBtn} type="button" className="p-btn" onClick={edit}>
              编辑
            </button>
          )}
          <button
            type="button"
            className="p-btn icon"
            onClick={() => insertDraft(`${atPath(root, rel)} `)}
            title="插入到输入框"
            aria-label="插入到输入框"
          >
            <AtIcon size={14} />
          </button>
          <button
            type="button"
            className="p-btn icon"
            onClick={() => revealInFinder(rel)}
            title={`在 ${FILE_MANAGER} 中显示`}
            aria-label={`在 ${FILE_MANAGER} 中显示`}
          >
            <RevealIcon size={14} />
          </button>
          <button
            type="button"
            className="p-btn icon"
            onClick={() => void openDefault(rel)}
            title="用默认应用打开"
            aria-label="用默认应用打开"
          >
            <ExternalIcon size={14} />
          </button>
          {editor !== "system" && (
            <button
              type="button"
              className="p-btn icon"
              onClick={() => openInEditor(rel, 1)}
              title={`用 ${EDITOR_NAME[editor] || editor} 打开`}
              aria-label={`用 ${EDITOR_NAME[editor] || editor} 打开`}
            >
              <CodeIcon size={14} />
            </button>
          )}
        </span>
      </div>
      {editErr && <div className="p-err">{editErr}</div>}
      <Suspense fallback={<div className="p-empty">读取中…</div>}>{view()}</Suspense>
    </div>
  );
}

/** 开头一段文字；切在字或行中间的丢掉，不然会被当成别的编码 */
async function readHead(path: string): Promise<{ text: string; cut: boolean; editable: boolean } | null> {
  const r = await native.call<native.FsReadResult>("fs.read", { path, offset: 0, length: TEXT_MAX });
  let b = native.b64ToBytes(r.b64);
  const cut = !r.eof,
    utf16 = (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff);
  if (!utf16 && b.subarray(0, 8000).includes(0)) return null; // 不是文本
  if (cut && utf16) b = b.subarray(0, b.length & ~1);
  else if (cut) {
    let end = b.lastIndexOf(10) + 1;
    if (!end) {
      end = b.length - 1;
      while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
    }
    b = b.subarray(0, end);
  }
  const d = decodeText(b);
  return { text: d.text, cut, editable: !cut && (d.encoding === "UTF-8" || d.encoding === "UTF-8 BOM") };
}

function TextView({
  path,
  rel,
  size,
  rev,
  line,
  pretty,
  onEditable,
}: ViewProps & { line?: number | null; pretty?: boolean; onEditable: (ok: boolean | undefined) => void }) {
  const got = useLoaded(() => readHead(path), [path, rev]);
  const ok = got.value === undefined && !got.err ? undefined : !!got.value?.editable;
  useEffect(() => {
    onEditable(ok);
    return () => onEditable(undefined);
  }, [ok, onEditable]);
  return (
    <Loaded got={got} rel={rel} size={size}>
      {(f) =>
        !f ? (
          <NoView rel={rel} size={size} />
        ) : (
          <>
            {pretty ? <Pretty text={f.text} rel={rel} /> : <Code text={f.text} rel={rel} line={line} />}
            {f.cut && <div className="fv-foot">只显示开头 512 KB，整个文件 {(size / (1 << 20)).toFixed(1)} MB</div>}
          </>
        )
      }
    </Loaded>
  );
}

function Code({ text, rel, line }: { text: string; rel: string; line?: number | null }) {
  const box = useRef<HTMLPreElement>(null);
  const lang = (rel.match(/\.(\w+)$/) || [])[1]?.toLowerCase() || "";
  useEffect(() => {
    if (line)
      box.current?.querySelector(`[data-ln="${line}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [line]);
  const rows = useMemo(
    () =>
      text
        .replace(/\n$/, "")
        .split("\n")
        .map((l, i) => (
          <div key={i} data-ln={i + 1} className={"p-code-ln" + (line === i + 1 ? " is-focus" : "")}>
            <span className="ln">{i + 1}</span>
            <span className="tx" dangerouslySetInnerHTML={{ __html: l ? highlight(l, lang) : " " }} />
          </div>
        )),
    [text, lang, line],
  );
  return (
    <pre className="p-code fv-scroll" ref={box}>
      {rows}
    </pre>
  );
}

/** docs/说明.md 里写的 ../a.md → a.md */
export function beside(rel: string, to: string): string {
  const out: string[] = [];
  for (const s of `${parentDir(rel)}/${to.replace(/\\/g, "/")}`.split("/"))
    if (s === "..") out.pop();
    else if (s && s !== ".") out.push(s);
  return out.join("/");
}

function Pretty({ text, rel }: { text: string; rel: string }) {
  const box = useRef<HTMLDivElement>(null);
  const local = useLocalLinks();
  const html = useMemo(() => md(text, false, { bare: true }), [text]);
  useLayoutEffect(() => {
    // 相对的图片地址从这个文件所在的文件夹算起
    for (const el of box.current!.querySelectorAll<HTMLElement>(".local-img:not([data-at])")) {
      const p = el.dataset.path ?? "";
      el.dataset.at = "1";
      if (!isAbs(p) && !p.startsWith("~")) el.dataset.path = beside(rel, p);
    }
    hydrateLocalImages(box.current);
  }, [html, rel]);
  return (
    <>
      {local.overlay}
      <div
        className="fv-scroll fv-md prose"
        ref={box}
        tabIndex={0}
        onClick={local.onClick}
        onContextMenu={local.onContextMenu}
        onKeyDown={local.onKeyDown}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </>
  );
}

function ImageView({ path, rel, size, rev, actual }: ViewProps & { actual: boolean }) {
  const got = useLoaded(
    async () => new Blob([(await native.readFile(path)) as BlobPart], { type: IMAGE_MIME[extOf(rel)] }),
    [path, rev],
  );
  const [url, setUrl] = useState("");
  const [bad, setBad] = useState(false);
  useEffect(() => {
    if (!got.value) return;
    const u = URL.createObjectURL(got.value);
    setUrl(u);
    setBad(false);
    return () => URL.revokeObjectURL(u);
  }, [got.value]);
  if (bad) return <NoView rel={rel} size={size} why="这种图片这里显示不了" />;
  return (
    <Loaded got={got} rel={rel} size={size}>
      {() =>
        url && (
          <div className="fv-scroll fv-img" data-actual={actual || undefined} tabIndex={0}>
            <img src={url} alt={rel.split("/").pop()} onError={() => setBad(true)} />
          </div>
        )
      }
    </Loaded>
  );
}
