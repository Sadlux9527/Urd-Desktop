// 一个文件在右侧文件页怎么显示，按扩展名分。
import { kindOf } from "./attach/extract";
import { extOf } from "./paths";

export const IMAGE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "avif",
  "heic",
  "bmp",
  "ico",
  "tif",
  "tiff",
]);
/** 肯定不是文本、这里也显示不了的：交给默认程序 */
const OPAQUE = new Set([
  "doc",
  "ppt",
  "pps",
  "key",
  "pages",
  "numbers",
  "epub",
  "mp3",
  "mp4",
  "mov",
  "wav",
  "m4a",
  "zip",
  "gz",
  "tar",
  "dmg",
  "pkg",
  "app",
  "exe",
  "msi",
]);

export type ViewKind = "pdf" | "docx" | "pptx" | "sheet" | "csv" | "image" | "md" | "text" | "none";
export function viewKind(name: string): ViewKind {
  const e = extOf(name),
    k = kindOf(name);
  if (IMAGE_EXTS.has(e)) return "image";
  if (e === "md" || e === "markdown") return "md";
  if (k && k !== "image" && k !== "text") return k;
  return OPAQUE.has(e) ? "none" : "text";
}
