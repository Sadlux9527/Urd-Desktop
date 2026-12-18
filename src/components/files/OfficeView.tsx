// Word 显示排好版的正文，PPT 显示每页的文字、备注和图片。都不还原原来的版式。
import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { loadOffice } from "../../attach/extract";
import { IMAGE_MIME } from "../../attach/image";
import { md } from "../../markdown";
import * as native from "../../native";
import { Loaded, useLoaded, type ViewProps } from "./load";

export function DocxView({ path, rel, size, rev }: ViewProps) {
  const got = useLoaded(async () => {
    const [bytes, off] = await Promise.all([native.readFile(path), loadOffice()]);
    return DOMPurify.sanitize((await off.docxHtml(bytes)).value);
  }, [path, rev]);
  return (
    <Loaded got={got} rel={rel} size={size}>
      {(html) =>
        html ? (
          <div className="fv-scroll fv-doc prose" tabIndex={0} dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <div className="p-empty">文档里没有正文。</div>
        )
      }
    </Loaded>
  );
}

type Deck = ReturnType<(typeof import("../../attach/office"))["pptxToSlides"]>;
export function PptxView({ path, rel, size, rev }: ViewProps) {
  const got = useLoaded(async () => {
    const [bytes, off] = await Promise.all([native.readFile(path), loadOffice()]);
    return off.pptxToSlides(bytes);
  }, [path, rev]);
  return (
    <Loaded got={got} rel={rel} size={size}>
      {(deck) => <Slides deck={deck} />}
    </Loaded>
  );
}

function Slides({ deck }: { deck: Deck }) {
  const [urls, setUrls] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    const out = new Map<string, string>();
    for (const i of deck.slides.flatMap((s) => s.images)) {
      const bytes = deck.files.get(i.path),
        type = IMAGE_MIME[i.ext];
      if (bytes && type && !out.has(i.path))
        out.set(i.path, URL.createObjectURL(new Blob([bytes as BlobPart], { type })));
    }
    setUrls(out);
    return () => {
      for (const url of out.values()) URL.revokeObjectURL(url);
    };
  }, [deck]);
  if (!deck.slides.length) return <div className="p-empty">演示文稿里没有幻灯片。</div>;
  return (
    <div className="fv-scroll fv-deck" tabIndex={0}>
      {deck.slides.map((s) => {
        const lost = s.images.filter((i) => !urls.has(i.path)).length;
        return (
          <section key={s.n} className="fv-slide" aria-label={`第 ${s.n} 页`}>
            <div className="fv-slide-n">
              第 {s.n} 页{s.hidden ? "（隐藏）" : ""}
            </div>
            {s.md ? (
              <div className="prose" dangerouslySetInnerHTML={{ __html: md(s.md, false, { bare: true }) }} />
            ) : (
              !s.images.length && <div className="p-muted">这一页没有文字。</div>
            )}
            {s.images.map((i) => urls.has(i.path) && <img key={i.path} src={urls.get(i.path)} alt="" loading="lazy" />)}
            {lost > 0 && <div className="p-muted">还有 {lost} 张图这里显示不了。</div>}
            {s.notes && (
              <div className="fv-notes">
                <b>备注</b>
                {s.notes}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
