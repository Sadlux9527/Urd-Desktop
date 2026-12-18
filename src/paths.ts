// 路径的小工具，哪里都能引用（这个文件不引用别的模块）。
// 原生层给页面的路径统一用 /（Windows 上是 C:/Users/…）；官方内核给的项目文件夹、模型写的路径在 Windows 上是 C:\Users\…，
// 所以这里两种斜杠都认。传回原生层或内核时用哪种都行。

export const IS_WIN = /^Win/i.test(navigator.platform);
export const isMac = () => /^Mac/i.test(navigator.platform);
export const isWin = () => /^Win/i.test(navigator.platform);
/** 官方核心能让 Claude 用鼠标键盘的平台（0.1.59 起 macOS 和 Windows） */
export const hasDesktop = () => isMac() || isWin();
/** 文件管理器在界面文字里叫什么 */
export const FILE_MANAGER = IS_WIN ? "资源管理器" : "访达";
/** 界面文字里的快捷键一律按 mac 写（⌘N、⌃ ⇧ Tab、⌥↑、Cmd+J），Windows 上换成 Ctrl+N / Alt+↑ 这种写法 */
export const keys = (s: string) =>
  IS_WIN
    ? s
        .replace(/⇧⌘/g, "Ctrl+Shift+")
        .replace(/[⌘⌃] ?|Cmd\+/g, "Ctrl+")
        .replace(/⌥ ?/g, "Alt+")
        .replace(/⇧ ?/g, "Shift+")
    : s;

const DRIVE = /^[A-Za-z]:[\\/]/;

export const slash = (p: string) => (IS_WIN ? p.replace(/\\/g, "/") : p);
/** 去掉结尾的斜杠 */
export const trimSlash = (p: string) => p.replace(/[\\/]+$/, "");
export const baseName = (p: string) => trimSlash(p).split(/[\\/]/).pop() || p;
/** 小写扩展名，不带点；没有就是空 */
export const extOf = (p: string) => {
  const b = p.split(/[\\/]/).pop() || "";
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i + 1).toLowerCase() : "";
};
/** /x、C:\x、C:/x */
export const isAbs = (p: string) => p.startsWith("/") || (IS_WIN && (DRIVE.test(p) || p.startsWith("\\\\")));
/** rel 是绝对路径就用它自己，否则接在 folder 后面 */
export const joinPath = (folder: string, rel: string) =>
  isAbs(rel) ? rel : `${trimSlash(folder)}/${rel.replace(/^\.[\\/]/, "")}`;
/** 上一级目录；已经到顶（/、C:/）就是空 */
export function parentDir(p: string): string {
  const s = trimSlash(p),
    i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return i <= 0 || (IS_WIN && /^[A-Za-z]:$/.test(s.slice(0, i))) ? "" : s.slice(0, i);
}
/** 工作区列表里每个文件夹怎么显示：只写名字；重名的再带一段刚好能分清的上级目录（照 DSH 的工作区菜单） */
export function folderLabels(folders: string[]): { path: string; name: string; hint: string }[] {
  const parts = folders.map((p) => trimSlash(p).split(/[\\/]/).filter(Boolean));
  return folders.map((path, i) => {
    const same = parts.filter((q, j) => j !== i && q.at(-1) === parts[i].at(-1));
    const tail = (q: string[], n: number) => q.slice(-1 - n, -1).join("/");
    let n = 0;
    while (n < parts[i].length - 1 && same.some((q) => tail(q, n) === tail(parts[i], n))) n++;
    return { path, name: baseName(path), hint: same.length ? tail(parts[i], n) : "" };
  });
}
/** p 在 folder 里面时返回相对路径（用 /），不在就是 null。Windows 不分大小写。 */
export function relTo(folder: string, p: string): string | null {
  const f = slash(trimSlash(folder)) + "/",
    s = slash(p);
  const same = IS_WIN ? s.slice(0, f.length).toLowerCase() === f.toLowerCase() : s.startsWith(f);
  return same ? s.slice(f.length) : null;
}
/** 消息里指一个本机文件：在项目里用相对路径，别处用完整路径；有空格的加引号（Claude Code 的写法） */
export function atPath(folder: string, p: string, dir = false): string {
  const full = slash(trimSlash(p)),
    rel = folder ? relTo(folder, full) : null;
  const v = folder && full === slash(trimSlash(folder)) ? "." : (rel ?? full) + (dir ? "/" : "");
  return /\s/.test(v) ? `@"${v}"` : "@" + v;
}
