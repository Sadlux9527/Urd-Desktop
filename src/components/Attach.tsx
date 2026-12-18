// 文件附件的卡片和范围选择（计划 1a）。
// 输入框里：每份文件一张卡（文件名、类型、状态、页数或工作表、将发送的字数），点开弹层选范围、预览要发的文字。
// 历史里：发出去的附件块认回来，显示成同样的卡，点开看发了什么。
// 样子照 Claude Desktop 的附件块：和图片缩略图同高、并排，类型角标 + 文件名 + 一行说明，右上角 × 移除。
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { CloseIcon } from "./icons";
import { Popover } from "./ui";
import type { PickedElement } from "../pick";
import {
  IMAGE_LIMIT,
  extOf,
  ocrLow,
  ocrPending,
  ocrTodo,
  officeNow,
  pageList,
  parseSpec,
  pptxImageCount,
  type Att,
} from "../attach/extract";
import { buildBlock, kindLabel, type SentAttachment } from "../attach/format";

export const fmtChars = (n: number) =>
  n >= 10_000 ? `约 ${(n / 10_000).toFixed(1).replace(/\.0$/, "")} 万字` : `${n} 字`;
const PREVIEW_MAX = 6000;

/** 文件名拆成可截断的主体和总是看得见的扩展名。 */
function FileName({ name }: { name: string }) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name,
    ext = dot > 0 ? name.slice(dot) : "";
  return (
    <span className="att-name" title={name}>
      <span>{stem}</span>
      {ext}
    </span>
  );
}

/** 一张附件卡的外壳：输入框里、历史里、重来时带回来的都用它。 */
export function AttTile({
  name,
  badge,
  meta,
  hint,
  tone,
  busy,
  onOpen,
  onRemove,
  btnRef,
  expanded,
}: {
  name: string;
  badge: string;
  meta: ReactNode;
  hint?: string;
  tone?: "warn" | "bad";
  busy?: boolean;
  onOpen?: () => void;
  onRemove?: () => void;
  btnRef?: RefObject<HTMLButtonElement | null>;
  expanded?: boolean;
}) {
  return (
    <div className={"att-tile" + (tone ? " is-" + tone : "") + (busy ? " is-busy" : "")}>
      <button
        ref={btnRef}
        type="button"
        className="att-open"
        title={hint}
        onClick={onOpen}
        aria-haspopup={onOpen ? "dialog" : undefined}
        aria-expanded={expanded}
      >
        <span className="att-badge" aria-hidden="true">
          {badge}
        </span>
        <span className="att-col">
          <FileName name={name} />
          <span className="att-meta">{meta}</span>
        </span>
      </button>
      {onRemove && (
        <button type="button" className="att-x" onClick={onRemove} aria-label={`移除 ${name}`} title="移除">
          <CloseIcon size={12} />
        </button>
      )}
    </div>
  );
}

/** 发过的附件卡第二行：引用写引文的头一行，出处和字数放悬停提示；别的写范围和字数 */
function sentMeta(s: SentAttachment): { meta: string; hint?: string } {
  const info = [s.range, fmtChars(s.chars)].filter(Boolean).join(" · ");
  if (s.type !== "quote") return { meta: info };
  const first = headLine(s.body);
  return first ? { meta: first, hint: info } : { meta: info };
}

/** 卡片只显示一行：取头一个有字的行的前 200 字。引一大段不换行的字（压缩过的代码、长日志）时，整行放进去排版会卡好几秒 */
function headLine(body: string): string {
  // 第一个不是空白的字，就是头一个有字的行（去掉行首空白）的开头
  const start = body.search(/\S/);
  if (start < 0) return "";
  const end = body.indexOf("\n", start);
  return body.slice(start, Math.min(end < 0 ? body.length : end, start + 200)).trimEnd();
}

const badgeOf = (name: string, kind: string) =>
  kind === "quote" ? "“”" : (extOf(name) || kindLabel(kind)).slice(0, 4).toUpperCase();

/** 卡片第二行：状态 + 页数 / 工作表 + 将发送的字数 */
function metaOf(a: Att, chars: number): { text: string; tone?: "warn" | "bad" } {
  if (a.status === "reading") return { text: "提取中…" };
  if (a.status === "failed") return { text: "失败：" + (a.error || "读不出来"), tone: "bad" };
  const size =
    a.kind === "pdf" || a.kind === "pptx"
      ? `${a.pageCount} 页`
      : a.kind === "sheet"
        ? `${a.sheets?.length ?? 0} 张表`
        : a.kind === "docx"
          ? `${a.sections?.length ?? 0} 段`
          : "";
  const ocred = (a.pages ?? []).filter((p) => p.ocr !== undefined).length;
  if (a.status === "scan") {
    if (ocrPending(a)) return { text: `扫描件 · 识别中 ${ocred}/${ocred + ocrTodo(a).length}`, tone: "warn" };
    return ocred
      ? { text: `扫描件 · 已识别 ${ocred} 页 · ${fmtChars(chars)}`, tone: lowPages(a).length ? "warn" : undefined }
      : { text: `扫描件 · ${size} · 点开识别文字`, tone: "warn" };
  }
  const st = a.status === "partial" ? "部分成功" : "成功";
  return {
    text: [st, size, chars ? fmtChars(chars) : ""].filter(Boolean).join(" · "),
    tone: a.status === "partial" ? "warn" : undefined,
  };
}

const lowPages = (a: Att) => (a.pages ?? []).filter(ocrLow).map((p) => p.page);

/** 输入框里的附件卡 + 范围选择弹层。 */
/** pics：这份附件要附图的页；onPath：改成只给路径，没有就不显示按钮 */
interface CardProps {
  a: Att;
  update: (fn: (a: Att) => Att) => void;
  onRemove: () => void;
  imageRoom: number;
  pics: number[];
  onPath?: () => void;
}
export function AttachCard({ a, update, onRemove, imageRoom, pics, onPath }: CardProps) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const block = buildBlock(a, pics);
  const m = metaOf(a, block.chars);
  return (
    <>
      <AttTile
        name={a.name}
        badge={badgeOf(a.name, a.kind)}
        meta={
          pics.length ? (
            <>
              {m.text}
              <br />
              {a.withImages ? "附图" : "自动附图"}：第 {pageList(pics)} 页
            </>
          ) : (
            m.text
          )
        }
        tone={m.tone}
        busy={a.status === "reading" || ocrPending(a)}
        btnRef={btn}
        expanded={open}
        onOpen={() => setOpen(!open)}
        onRemove={onRemove}
      />
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        side="above-left"
        gap={8}
        className="att-pop"
        label={`${a.name} 的发送范围`}
      >
        {open && (
          <RangePicker
            a={a}
            update={update}
            imageRoom={imageRoom}
            pics={pics}
            onPath={onPath}
            onDone={() => setOpen(false)}
            onRemove={() => {
              setOpen(false);
              onRemove();
            }}
          />
        )}
      </Popover>
    </>
  );
}

function RangePicker({ a, update, imageRoom, pics, onPath, onDone, onRemove }: CardProps & { onDone: () => void }) {
  const block = buildBlock(a, pics);
  const body = block.text ? block.text.slice(block.text.indexOf("\n") + 1, block.text.lastIndexOf("\n</")) : "";
  return (
    <div className="pop-body att-pick">
      <div className="att-head">
        <FileName name={a.name} />
        <span className="att-sub">
          {kindLabel(a.kind)}
          {a.pageCount ? ` · ${a.pageCount} 页` : ""}
          {a.sheets ? ` · ${a.sheets.length} 张工作表` : ""}
        </span>
      </div>
      {a.status === "failed" && <div className="att-msg is-bad">{a.error || "读不出来"}</div>}
      {a.notes.map((n, i) => (
        <div key={i} className="att-msg is-warn">
          {n}
        </div>
      ))}
      {a.status !== "failed" && a.status !== "reading" && (
        <>
          {a.kind === "pdf" && <PdfPick a={a} update={update} imageRoom={imageRoom} pics={pics} />}
          {a.kind === "docx" && <DocPick a={a} update={update} />}
          {a.kind === "pptx" && <PptxPick a={a} update={update} imageRoom={imageRoom} />}
          {(a.kind === "sheet" || a.kind === "csv") && <SheetPick a={a} update={update} />}
          {a.kind === "text" && <TextPick a={a} update={update} />}
          <div className="att-label">
            <span>将发送</span>
            <span className="att-count">
              {block.error ? "—" : fmtChars(block.chars)}
              {block.range ? ` · ${block.range}` : ""}
            </span>
          </div>
          {block.error ? (
            <div className="att-msg is-bad">{block.error}</div>
          ) : (
            <pre className="att-preview" tabIndex={0}>
              {body.length > PREVIEW_MAX
                ? body.slice(0, PREVIEW_MAX) + `\n…（预览到这里，后面还有 ${fmtChars(body.length - PREVIEW_MAX)}）`
                : body}
            </pre>
          )}
        </>
      )}
      <div className="att-foot">
        <button type="button" className="p-btn danger" onClick={onRemove}>
          移除
        </button>
        {onPath && (
          <button
            type="button"
            className="p-btn"
            title="去掉附件，在输入框写上文件路径，让 Claude 自己打开"
            onClick={onPath}
          >
            改成只给路径
          </button>
        )}
        <span className="grow" />
        <button type="button" className="p-btn primary" onClick={onDone}>
          完成
        </button>
      </div>
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="att-field">
      <span className="att-label">{label}</span>
      {children}
      {hint && <span className="att-hint">{hint}</span>}
    </label>
  );
}

function PdfPick({ a, update, imageRoom, pics }: Pick<CardProps, "a" | "update" | "imageRoom" | "pics">) {
  const max = a.pageCount ?? 0;
  const want = parseSpec(a.pageSpec ?? "", max);
  const pages = a.pages ?? [];
  const todo = ocrTodo(a),
    running = ocrPending(a);
  const low = lowPages(a).filter((n) => want?.includes(n));
  const failed = pages.filter((p) => p.ocrErr && want?.includes(p.page));
  const n = want?.length ?? 0;
  const auto = a.autoImages !== false;
  return (
    <>
      <Field label="页码" hint={want ? `选了 ${n} 页` : "写法：1-3, 5, 8-（空着 = 全部）"}>
        <input
          className="dlg-input att-input"
          value={a.pageSpec ?? ""}
          placeholder={`全部（共 ${max} 页），例如 1-3, 5`}
          spellCheck={false}
          onChange={(e) => {
            const v = e.target.value;
            update((x) => ({ ...x, pageSpec: v }));
          }}
        />
      </Field>
      {todo.length > 0 && (
        <div className="att-row">
          <span className="att-hint">
            {running
              ? `正在识别文字…（已完成 ${pages.filter((p) => p.ocr !== undefined).length} 页）`
              : `${todo.length} 页没有文字层，可以用系统的文字识别（中文、英文）读出来`}
          </span>
          {running ? (
            <button type="button" className="p-btn" onClick={() => update((x) => ({ ...x, ocrRun: false }))}>
              停止
            </button>
          ) : (
            <button type="button" className="p-btn primary" onClick={() => update((x) => ({ ...x, ocrRun: true }))}>
              识别文字（{todo.length} 页）
            </button>
          )}
        </div>
      )}
      {low.length > 0 && (
        <div className="att-msg is-warn">
          第 {pageList(low)} 页识别可能有错或没认出字（发出去的文字里会标明）。关键数字请核对原文，附了图 Claude
          也可能看错小字。
        </div>
      )}
      {failed.length > 0 && (
        <div className="att-msg is-bad">
          第 {pageList(failed.map((p) => p.page))} 页识别失败：{failed[0].ocrErr}
        </div>
      )}
      {(a.status === "scan" || low.length > 0 || failed.length > 0) && !a.withImages && (
        <label className="att-check">
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => {
              const v = e.target.checked;
              update((x) => ({ ...x, autoImages: v }));
            }}
          />
          <span>自动附图{auto && pics.length ? `：第 ${pageList(pics)} 页` : ""}</span>
          <span className="att-hint">页数少的扫描件全附；放不下时只附识别得差的页，让 Claude 对着原图看</span>
        </label>
      )}
      <label className="att-check">
        <input
          type="checkbox"
          checked={!!a.withImages}
          disabled={!want || (!imageRoom && !a.withImages)}
          onChange={(e) => {
            const v = e.target.checked;
            update((x) => ({ ...x, withImages: v }));
          }}
        />
        <span>
          同时附上这几页的图
          {want && n > imageRoom
            ? a.withImages
              ? `（名额不够，附第 ${pageList(pics)} 页）`
              : `（最多附 ${imageRoom} 页）`
            : ""}
        </span>
        <span className="att-hint">图片最多 {IMAGE_LIMIT} 张，和输入框里的图片共用；表格、图表多的页附图更准</span>
      </label>
    </>
  );
}

function PptxPick({ a, update, imageRoom }: { a: Att; update: (fn: (a: Att) => Att) => void; imageRoom: number }) {
  const slides = a.slides ?? [];
  const max = slides.length;
  const want = parseSpec(a.pageSpec ?? "", max);
  const on = new Set(want ?? []);
  const setSel = (sel: number[]) => update((x) => ({ ...x, pageSpec: sel.length === max ? "" : pageList(sel) }));
  const imgs = pptxImageCount(a);
  const anyNotes = slides.some((s) => s.noteChars > 0);
  return (
    <>
      <Field label="页码" hint={want ? `选了 ${want.length} 页` : "写法：1-3, 5, 8-（空着 = 全部）"}>
        <input
          className="dlg-input att-input"
          value={a.pageSpec ?? ""}
          placeholder={`全部（共 ${max} 页），例如 1-3, 5`}
          spellCheck={false}
          onChange={(e) => {
            const v = e.target.value;
            update((x) => ({ ...x, pageSpec: v }));
          }}
        />
      </Field>
      {max > 1 && (
        <>
          <div className="att-label">
            <span>按页选</span>
            <span className="grow" />
            {want?.length !== max && (
              <button type="button" className="att-link" onClick={() => setSel(slides.map((s) => s.n))}>
                全选
              </button>
            )}
          </div>
          <div className="att-list" role="group" aria-label="幻灯片">
            {slides.map((s) => {
              const checked = on.has(s.n);
              return (
                <label key={s.n} className="att-check att-sec">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={checked && on.size === 1}
                    onChange={(e) => {
                      const v = e.target.checked;
                      setSel(slides.map((t) => t.n).filter((n) => (n === s.n ? v : on.has(n))));
                    }}
                  />
                  <span className="att-sec-t">
                    {s.n}. {s.title || (s.images.length ? "（只有图片）" : "（无标题）")}
                    {s.hidden ? "（隐藏）" : ""}
                  </span>
                  <span className="att-hint">
                    {[s.chars ? fmtChars(s.chars) : "", s.images.length ? `${s.images.length} 图` : ""]
                      .filter(Boolean)
                      .join(" · ") || "空页"}
                  </span>
                </label>
              );
            })}
          </div>
        </>
      )}
      {anyNotes && (
        <label className="att-check">
          <input
            type="checkbox"
            checked={!!a.withNotes}
            onChange={(e) => {
              const v = e.target.checked;
              update((x) => ({ ...x, withNotes: v }));
            }}
          />
          <span>带上演讲者备注</span>
          <span className="att-hint">每页正文后面单独标「备注」</span>
        </label>
      )}
      {imgs > 0 && (
        <label className="att-check">
          <input
            type="checkbox"
            checked={!!a.withImages}
            disabled={!imageRoom && !a.withImages}
            onChange={(e) => {
              const v = e.target.checked;
              update((x) => ({ ...x, withImages: v }));
            }}
          />
          <span>
            附上这几页里的图片（{imgs} 张{imgs > imageRoom ? `，只附前 ${imageRoom} 张` : ""}）
          </span>
          <span className="att-hint">
            图片最多 {IMAGE_LIMIT} 张，和输入框里的图片共用；小图标和 EMF 矢量图会跳过。只发嵌在页里的图片，不是整页截图
          </span>
        </label>
      )}
    </>
  );
}

function DocPick({ a, update }: { a: Att; update: (fn: (a: Att) => Att) => void }) {
  const secs = a.sections ?? [];
  const picked = a.picked ?? secs.map(() => true);
  const set = (fn: (p: boolean[]) => boolean[]) =>
    update((x) => ({ ...x, picked: fn(x.picked ?? secs.map(() => true)) }));
  if (secs.length <= 1) return <div className="att-hint">这份文档没有用 Word 的标题样式分段，整份一起发。</div>;
  return (
    <>
      <div className="att-label">
        <span>按标题选段落</span>
        <span className="grow" />
        <button type="button" className="att-link" onClick={() => set((p) => p.map(() => true))}>
          全选
        </button>
        <button type="button" className="att-link" onClick={() => set((p) => p.map(() => false))}>
          全不选
        </button>
      </div>
      <div className="att-list" role="group" aria-label="段落">
        {secs.map((s, i) => (
          <label key={i} className="att-check att-sec" style={{ paddingLeft: 4 + Math.max(0, s.level - 1) * 14 }}>
            <input
              type="checkbox"
              checked={picked[i] !== false}
              onChange={(e) => {
                const v = e.target.checked;
                set((p) => p.map((x, j) => (j === i ? v : x)));
              }}
            />
            <span className="att-sec-t">{s.title}</span>
            <span className="att-hint">{fmtChars(s.chars)}</span>
          </label>
        ))}
      </div>
    </>
  );
}

function SheetPick({ a, update }: { a: Att; update: (fn: (a: Att) => Att) => void }) {
  const off = officeNow();
  const sheets = a.sheets ?? [];
  const info = sheets.find((s) => s.name === a.sheet);
  const r = off && info ? off.normRange(a.range ?? "", info.ref) : null;
  return (
    <>
      {sheets.length > 1 && (
        <Field label="工作表">
          <select
            className="dlg-input att-input"
            value={a.sheet}
            onChange={(e) => {
              const name = e.target.value,
                ref = sheets.find((s) => s.name === name)?.ref ?? null;
              update((x) => ({ ...x, sheet: name, range: off?.defaultRange(ref) ?? "" }));
            }}
          >
            {sheets.map((s) => (
              <option key={s.name} value={s.name} disabled={!s.ref}>
                {s.name}
                {s.hidden ? "（隐藏）" : ""}
                {s.ref ? `  ${s.ref}` : "  空表"}
              </option>
            ))}
          </select>
        </Field>
      )}
      {info?.ref && (
        <Field
          label="区域"
          hint={
            r
              ? `${r === info.ref ? "整张表" : r}（整张表 ${info.ref}，${info.rows} 行 × ${info.cols} 列）`
              : "写法：A1:F200、B:D（整列）、1:50（整行）"
          }
        >
          <span className="att-row">
            <input
              className="dlg-input att-input"
              value={a.range ?? ""}
              placeholder={`整张表 ${info.ref}`}
              spellCheck={false}
              onChange={(e) => {
                const v = e.target.value;
                update((x) => ({ ...x, range: v }));
              }}
            />
            {a.range !== info.ref && (
              <button type="button" className="p-btn" onClick={() => update((x) => ({ ...x, range: info.ref! }))}>
                整张表
              </button>
            )}
          </span>
        </Field>
      )}
      {info && (info.merges > 0 || info.formulas > 0) && (
        <div className="att-hint">
          {info.formulas > 0 && `有 ${info.formulas} 个公式，按「值（=公式）」发送。`}
          {info.merges > 0 && `有 ${info.merges} 处合并单元格，值只在左上角那格，合并范围列在表后。`}
        </div>
      )}
    </>
  );
}

function TextPick({ a, update }: { a: Att; update: (fn: (a: Att) => Att) => void }) {
  const lines = (a.text ?? "").split(/\r?\n/).length;
  const want = parseSpec(a.lineSpec ?? "", lines);
  return (
    <Field label="行号" hint={want ? `选了 ${want.length} 行` : "写法：1-200, 350-（空着 = 全部）"}>
      <input
        className="dlg-input att-input"
        value={a.lineSpec ?? ""}
        placeholder={`全部（共 ${lines} 行），例如 1-200`}
        spellCheck={false}
        onChange={(e) => {
          const v = e.target.value;
          update((x) => ({ ...x, lineSpec: v }));
        }}
      />
    </Field>
  );
}

/** 历史消息和重来时带回来的附件：一排卡，点一张在下面展开它发出去的文字。 */
export function SentAttachments({
  list,
  onRemove,
  note,
}: {
  list: SentAttachment[];
  onRemove?: (i: number) => void;
  note?: string;
}) {
  const [openAt, setOpenAt] = useState<number | null>(null);
  const cur = openAt !== null ? list[openAt] : null;
  return (
    <div className="att-sent" data-auto={note ? "" : undefined}>
      {note && <div className="att-auto-note">{note}</div>}
      <div className="att-tray">
        {list.map((s, i) => (
          <AttTile
            key={i}
            name={s.name}
            badge={badgeOf(s.name, s.type)}
            expanded={openAt === i}
            {...sentMeta(s)}
            onOpen={() => setOpenAt(openAt === i ? null : i)}
            onRemove={
              onRemove &&
              (() => {
                setOpenAt(null);
                onRemove(i);
              })
            }
          />
        ))}
      </div>
      {cur && (
        <div className="att-sent-body">
          <div className="att-label">
            <span title={cur.path}>{cur.name}</span>
            <span className="att-count">
              {cur.range}
              {cur.truncated ? ` · ${cur.truncated}` : ""}
            </span>
          </div>
          <pre className="att-preview" tabIndex={0}>
            {cur.body.length > PREVIEW_MAX * 3
              ? cur.body.slice(0, PREVIEW_MAX * 3) + `\n…（后面还有 ${fmtChars(cur.body.length - PREVIEW_MAX * 3)}）`
              : cur.body}
          </pre>
        </div>
      )}
    </div>
  );
}

/** 阶段 4.2：预览里点选的元素卡片（源码位置 / 元素文字 / 局部截图 / 可编辑说明）。 */
export function PickedCard({
  p,
  update,
  onRemove,
}: {
  p: PickedElement;
  update: (patch: Partial<PickedElement>) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const title = p.src || (p.text ? p.text.slice(0, 28) : p.url.replace(/^https?:\/\//, "").slice(0, 32));
  const meta = p.src
    ? [p.shared ? "这是使用处，组件定义在别处" : p.tag ? `<${p.tag}>` : "", p.text ? p.text.slice(0, 24) : ""]
        .filter(Boolean)
        .join(" · ")
    : "无行号（仅截图与地址）";
  return (
    <div ref={anchor} className="att-wrap">
      <div className="att-card pick-card" data-open={open || undefined}>
        <button
          type="button"
          className="att-main"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          title={p.src ? `${p.src} — ${p.url}` : p.url}
        >
          {p.png ? (
            <img className="pick-thumb" src={`data:image/png;base64,${p.png}`} alt="" />
          ) : (
            <span className="att-badge">元素</span>
          )}
          <span className="att-info">
            <span className="att-name">{title}</span>
            <span className="att-meta">{meta}</span>
          </span>
        </button>
        <button type="button" className="att-x" onClick={onRemove} aria-label={`移除 ${title}`} title="移除">
          <CloseIcon size={12} />
        </button>
      </div>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} side="above" className="att-pop">
        <div className="att-pop-head">
          <div className="att-pop-title" title={p.url}>
            {p.src || "页面位置（无行号）"}
          </div>
          <div className="att-pop-sub">{p.url}</div>
        </div>
        {p.shared && (
          <div className="att-hint">
            这是使用处，组件定义在别处（点选到共用组件 <code>&lt;{p.inspTag}&gt;</code>）。
          </div>
        )}
        {!p.src && <div className="att-hint">该页面未接入 Vite 点选插件，只发送页面地址和截图，不附源码行号。</div>}
        {p.png && (
          <div className="pick-shot-wrap">
            <img className="pick-shot" src={`data:image/png;base64,${p.png}`} alt="元素局部截图" />
          </div>
        )}
        {(p.tag || p.text) && (
          <div className="att-hint">
            {p.tag && (
              <>
                元素：<code>&lt;{p.tag}&gt;</code>
                {p.selector ? ` (${p.selector})` : ""}
              </>
            )}
            {p.text && (
              <>
                <br />
                文字：{p.text}
              </>
            )}
          </div>
        )}
        <label className="att-field">
          <span className="att-label">补充说明（可编辑）</span>
          <input
            className="dlg-input att-input"
            value={p.note}
            placeholder="例如：把这个按钮改成主色、文字加粗"
            onChange={(e) => update({ note: e.target.value })}
          />
        </label>
        {p.png && (
          <label className="att-check">
            <input type="checkbox" checked={p.withImage} onChange={(e) => update({ withImage: e.target.checked })} />
            <span>随消息附上这张局部截图</span>
          </label>
        )}
      </Popover>
    </div>
  );
}
