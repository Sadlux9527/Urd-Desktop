import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { hydrateLocalImages } from "../localpath";
import { md, mdStreamParts } from "../markdown";
import { revealScan } from "../reveal";

/** 流式回答里已经写完的前置顶层 Markdown 块：只解析、高亮、消毒、挂载一次，后续吐字不再动它的 DOM。 */
const StableMdBlock = memo(function StableMdBlock({ raw }: { raw: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => md(raw, false), [raw]);
  useLayoutEffect(() => { hydrateLocalImages(ref.current); }, [html]);
  return <div className="prose-blk" ref={ref} dangerouslySetInnerHTML={{ __html: html }} />;
});

/** 主区和分屏共用分块渲染。只有主区传入渐显设置和「记到项目」用的正文引用。 */
export const AnswerBody = memo(function AnswerBody({ text, streaming, prose, reveal }: {
  text: string;
  streaming: boolean;
  prose?: RefObject<HTMLDivElement | null>;
  reveal?: boolean;
}) {
  const tailRef = useRef<HTMLDivElement>(null);
  const parts = useMemo(() => (streaming ? mdStreamParts(text) : null), [streaming, text]);
  const streamParts = parts && "tail" in parts ? parts : null;
  const fullHtml = useMemo(() => {
    if (parts && "plainHtml" in parts) return parts.plainHtml;
    return parts ? "" : md(text, streaming);
  }, [parts, text, streaming]);
  const tailHtml = useMemo(() => (streamParts ? md(streamParts.tail, true) : ""), [streamParts]);
  // innerHTML 刚换完、还没画：新长出来的字排进逐字淡入（分块模式下只扫描末尾活跃块，省去整段遍历和对齐）
  useLayoutEffect(() => {
    if (!prose) return; // 分屏由外层统一加载本机图片
    if (streamParts) {
      revealScan(prose.current, false);
      revealScan(tailRef.current, streaming && !!reveal);
      hydrateLocalImages(tailRef.current);
    } else {
      revealScan(prose.current, streaming && !!reveal);
      hydrateLocalImages(prose.current);
    }
  }, [streamParts, fullHtml, tailHtml, streaming, reveal, prose]);

  return streamParts ? (
    <div key="split" className="prose" ref={prose}>
      {streamParts.stable.map((raw, i) => <StableMdBlock key={i} raw={raw} />)}
      <div key={`t-${streamParts.stable.length}`} className="prose-blk" ref={tailRef} dangerouslySetInnerHTML={{ __html: tailHtml }} />
    </div>
  ) : (
    <div key="full" className="prose" ref={prose} dangerouslySetInnerHTML={{ __html: fullHtml }} />
  );
});
