// 对话标题显示成人看得懂的样子。服务器拿第一条消息的开头当标题：先发附件的，标题是一段 <c2-attachment …>；
// 先写路径的，一行里只看得到目录。displayTitle 只管显示，服务器上的标题、重命名框里的都不动；
// 只发了图片的（标题是一个 🖼）显示也没用，由 store 拿 titleFromItems 起的名字改掉服务器上的。

import type { Item } from "./timeline";
import { handedLabel } from "./cloud/subtasks";

// 标签常常被截断在半路，所以引号和尖括号都可能没有结尾
const TAG = /^<c2-attachment\b(?:[^">]|"[^"]*(?:"|$))*(?:>|$)/i;
const END = "</c2-attachment>";
const unesc = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

function dropAttachments(t: string): string {
  let s = t,
    name = "";
  for (let m = TAG.exec(s); m; m = TAG.exec(s)) {
    name ||= unesc(/\bname="([^"]*)/i.exec(m[0])?.[1] ?? "").trim();
    const end = s.toLowerCase().indexOf(END, m[0].length);
    s = end < 0 ? "" : s.slice(end + END.length).trimStart();
  }
  return s || name;
}

// 目录部分：/a/b/ 或 C:\a\b\ 或 C:/a/b/。到第一个空格为止，文件名里有空格不受影响；至少两级，/goal 这种命令不算
const DIRS = /^(?:\/(?:[^/\s"']+\/)+|[a-z]:[\\/](?:[^\\/\s"']+[\\/])*)(?=[^\s\\/])/i;
const last = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;

function dropDirs(t: string): string {
  // @"带 空格/的 路径.md"、"/带 空格/的 路径.md"
  const q = /^(@?)(["'])([^"']+)\2/.exec(t);
  if (q && (q[1] || /^(?:\/|[a-z]:[\\/])/i.test(q[3]))) return last(q[3]) + t.slice(q[0].length);
  // @src/a.ts、@方案.md；@某人 不动
  const at = /^@([^\s"']+)/.exec(t);
  if (at && /[\\/]|\.\w{1,8}$/.test(at[1])) return last(at[1]) + t.slice(at[0].length);
  return t.replace(DIRS, "");
}

/** 第一条消息只有图片没有字：服务器的标题就是一个 🖼 */
export const isPictureTitle = (title: string | null | undefined) => /^🖼\uFE0F?$/u.test((title ?? "").trim());

/** 给只发了图片的对话起名：最先出现的一句话，你后来补的或 Claude 回的都算。还没有字时是空 */
export function titleFromItems(items: readonly Item[]): string {
  for (const it of items) {
    if (it.k !== "user" && it.k !== "ai") continue;
    const text = it.k === "user" ? displayTitle(it.text, "") : it.text;
    const line = text
      .split("\n")
      .map((l) =>
        l
          .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
          .replace(/^\s*[-#>]+\s+|[*`]/g, "")
          .trim(),
      )
      .find(Boolean);
    const said = line?.split(/[。！？]|[.!?](?=\s|$)/)[0].trim() ?? "";
    if (said) return said.length > 40 ? said.slice(0, 40) + "…" : said;
  }
  return "";
}

/** 侧栏、顶栏、分屏、通知、搜索结果里的标题：别的对话交来的任务只剩一句英文开头，换成「Claude 交来的任务」。
 *  导出、引用、发到别的对话仍用 displayTitle，不改用户实际发出去的内容 */
export function listTitle(title: string | null | undefined, none = "（无标题）"): string {
  return handedLabel(title) ?? displayTitle(title, none);
}

/** 显示用的标题；没有标题时是 none */
export function displayTitle(title: string | null | undefined, none = "（无标题）"): string {
  const t = (title ?? "").trim();
  if (isPictureTitle(t)) return "图片";
  return dropDirs(dropAttachments(t)).trim() || t || none;
}
