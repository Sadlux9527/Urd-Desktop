import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { kindOfLang } from "../artifacts/kind";
import { esc, highlight, HIGHLIGHT_MAX, streamCode, type CodeChunks } from "../highlight";
import { hydrateLocalImages } from "../localpath";
import { codeBar, md, mdStreamParts } from "../markdown";
import { revealHandOff, revealScan } from "../reveal";

/** 流式回答里已经写完的前置顶层 Markdown 块：只解析、高亮、消毒、挂载一次，后续吐字不再动它的 DOM。 */
const StableMdBlock = memo(function StableMdBlock({ raw }: { raw: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => md(raw, false), [raw]);
  useLayoutEffect(() => {
    hydrateLocalImages(ref.current);
  }, [html]);
  return <div className="prose-blk" ref={ref} dangerouslySetInnerHTML={{ __html: html }} />;
});

/** 计划卡片、子任务日志这类自己画 Markdown 的地方：内容变了才重填里面的本机图片，不用整列去扫 */
export const ProseHtml = memo(function ProseHtml({ className, html }: { className: string; html: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    hydrateLocalImages(ref.current);
  }, [html]);
  return <div className={className} ref={ref} dangerouslySetInnerHTML={{ __html: html }} />;
});

/** 整段代码超过上色上限时，定下来的段也跟着不上色，和写完以后整段画出来的一样 */
const paintCode = (code: string, lang: string, plain: boolean) => (plain ? esc(code) : highlight(code, lang));

/** 流式代码块里定下来的一段：只上色、挂载一次 */
const CodeChunk = memo(function CodeChunk({ code, lang, plain }: { code: string; lang: string; plain: boolean }) {
  return <span dangerouslySetInnerHTML={{ __html: paintCode(code, lang, plain) }} />;
});

/**
 * 还在输出的围栏代码块：写完的行按段定下来，每来一批只重新上色、重画后面还在长的那一点。
 * 外框和 md() 画出来的一样，复制、换行、预览成品照常走点击委托。scan 时自己管逐字淡入：只扫还在长的那一段。
 */
function StreamCode({ lang, code, scan, reveal }: { lang: string; code: string; scan: boolean; reveal: boolean }) {
  const last = useRef<CodeChunks | null>(null);
  const chunks = useMemo(() => (last.current = streamCode(last.current, code, lang)), [code, lang]);
  const plain = code.length > HIGHLIGHT_MAX;
  const liveHtml = paintCode(code.slice(chunks.head), lang, plain);
  const art = kindOfLang(lang, code);
  const codeRef = useRef<HTMLElement>(null),
    liveRef = useRef<HTMLSpanElement>(null);
  const handed = useRef<string[]>([]);
  useLayoutEffect(() => {
    if (!scan) return;
    const live = liveRef.current!,
      was = handed.current,
      now = chunks.frozen;
    // 新定下来的段原来是还在长那一段的开头：正在淡入的字跟过去
    if (was.length <= now.length && was.every((c, i) => c === now[i])) {
      for (let i = was.length; i < now.length; i++)
        revealHandOff(live, codeRef.current!.children[i] as HTMLElement, now[i].length);
    }
    handed.current = now;
    revealScan(live, reveal);
  }, [chunks, liveHtml, scan, reveal]);
  return (
    <div className="prose-blk">
      <div className="code" data-art={art ?? undefined}>
        <div className="code-bar" dangerouslySetInnerHTML={{ __html: codeBar(lang, art) }} />
        <pre>
          <code ref={codeRef}>
            {chunks.frozen.map((c, i) => (
              <CodeChunk key={i} code={c} lang={lang} plain={plain} />
            ))}
            <span key="live" ref={liveRef} dangerouslySetInnerHTML={{ __html: liveHtml }} />
          </code>
        </pre>
      </div>
    </div>
  );
}

/** 主区和分屏共用分块渲染。只有主区传入渐显设置和「记到项目」用的正文引用。 */
export const AnswerBody = memo(function AnswerBody({
  text,
  streaming,
  prose,
  reveal,
}: {
  text: string;
  streaming: boolean;
  prose?: RefObject<HTMLDivElement | null>;
  reveal?: boolean;
}) {
  const tailRef = useRef<HTMLDivElement>(null);
  // 分屏、点名其他助手的回复不传 prose，本机图片照样自己填
  const ownProse = useRef<HTMLDivElement>(null);
  const body = prose ?? ownProse;
  const parts = useMemo(() => (streaming ? mdStreamParts(text) : null), [streaming, text]);
  const streamParts = parts && "tail" in parts ? parts : null;
  const code = streamParts?.code;
  const fullHtml = useMemo(() => {
    if (parts && "plainHtml" in parts) return parts.plainHtml;
    return parts ? "" : md(text, streaming);
  }, [parts, text, streaming]);
  // 最后一块是围栏代码时由 StreamCode 自己画
  const tailHtml = useMemo(() => (streamParts && !streamParts.code ? md(streamParts.tail, true) : ""), [streamParts]);
  // innerHTML 刚换完、还没画：新长出来的字排进逐字淡入（分块模式下只扫描末尾活跃块，省去整段遍历和对齐）
  useLayoutEffect(() => {
    if (streamParts) {
      if (prose) {
        revealScan(prose.current, false);
        revealScan(tailRef.current, streaming && !!reveal);
      }
      hydrateLocalImages(tailRef.current);
    } else {
      if (prose) revealScan(prose.current, streaming && !!reveal);
      hydrateLocalImages(body.current);
    }
  }, [streamParts, fullHtml, tailHtml, streaming, reveal, prose, body]);

  return streamParts ? (
    <div key="split" className="prose" ref={body}>
      {streamParts.stable.map((raw, i) => (
        <StableMdBlock key={i} raw={raw} />
      ))}
      {code ? (
        <StreamCode
          key={`c-${streamParts.stable.length}`}
          lang={code.lang}
          code={code.text}
          scan={!!prose}
          reveal={streaming && !!reveal}
        />
      ) : (
        <div
          key={`t-${streamParts.stable.length}`}
          className="prose-blk"
          ref={tailRef}
          dangerouslySetInnerHTML={{ __html: tailHtml }}
        />
      )}
    </div>
  ) : (
    <div key="full" className="prose" ref={body} dangerouslySetInnerHTML={{ __html: fullHtml }} />
  );
});
