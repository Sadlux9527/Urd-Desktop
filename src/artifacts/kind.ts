// 轻量成品类型识别（从 artifacts/build.ts 拆出，避免 markdown.ts 把 sheet-runtime / frame-runtime 拉进首屏主包）。
import type { ArtKind } from "./store";

/** 代码块的语言 → 成品类型；不支持的返回 null。 */
export function kindOfLang(lang: string, code = ""): ArtKind | null {
  const l = lang.trim().toLowerCase();
  if (l === "html" || l === "htm" || l === "xhtml") return "html";
  if (l === "svg" || ((l === "xml" || l === "") && /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(code))) return "svg";
  if (l === "markdown" || l === "md") return "markdown";
  if (l === "jsx" || l === "react") return "jsx";
  if (l === "tsx") return "tsx";
  if (l === "csv" || l === "tsv") return "sheet";
  return null;
}

export const KIND_LABEL: Record<ArtKind, string> = {
  html: "HTML",
  svg: "SVG",
  markdown: "Markdown",
  jsx: "JSX",
  tsx: "TSX",
  sheet: "表格",
};
