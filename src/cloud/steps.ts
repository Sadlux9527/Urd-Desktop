// C2 Cloud 的时间线新事件（step / step_done / file / notes_sync / resume_at）怎么读、怎么说。
// 只有纯逻辑，不碰界面和桥，node 里能直接测。规则照原版 app.js 的 render()（c2-frontend-cloud）。

/** Claude Code 在云端容器里自己做的一步。按 id 配对：step_done 可能在这组收起之后才到。 */
export interface CloudStep {
  k: "cc";
  id: string;
  /** Claude Code 的工具名：Bash、Edit、mcp__x__y… */
  name: string;
  /** 一行说明，例如 `Bash(npm test)` */
  title: string;
  command?: string;
  old?: string;
  new?: string;
  path?: string;
  added?: number;
  removed?: number;
  input?: string;
  running: boolean;
  /** 收到了 step_done（没收到而一轮结束的，只是不再算运行中） */
  done?: boolean;
  text?: string;
  /** 输出里没传过来的行数 */
  lines?: number;
  summary?: string;
  err: boolean;
  /** 开始的时间（毫秒），面板的改动 / 输出按它排、显示 */
  at?: number;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);
/** 读不出来、或者不是对象，都当空的 */
export const json = (text: string): any => {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

export function parseStep(text: string): CloudStep {
  const a = json(text);
  const input = a.input == null ? undefined : typeof a.input === "string" ? a.input : JSON.stringify(a.input, null, 2);
  return {
    k: "cc",
    id: String(a.id ?? ""),
    name: String(a.name || ""),
    title: String(a.title || a.name || ""),
    command: str(a.command),
    old: str(a.old),
    new: str(a.new),
    path: str(a.path),
    added: num(a.added),
    removed: num(a.removed),
    input: input || undefined,
    running: true,
    err: false,
  };
}

export function finishStep(s: CloudStep, text: string): CloudStep {
  const a = json(text);
  return {
    ...s,
    running: false,
    done: true,
    text: str(a.text) || undefined,
    lines: num(a.lines),
    summary: str(a.summary) || undefined,
    err: !!a.error,
  };
}
export const stepDoneId = (text: string) => String(json(text).id ?? "");

/** 和 step-display.toolKind 同一套分类，图标和收起后的摘要共用。 */
export function cloudKind(name: string) {
  return name === "Bash"
    ? "run"
    : /^(Read|Glob|Grep|LS)$/.test(name)
      ? "read"
      : /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)
        ? "edit"
        : /^Web/.test(name)
          ? "web"
          : name.startsWith("mcp__")
            ? "mcp"
            : "other";
}

/** `Bash(npm test)` → ["Bash", "(npm test)"]；MCP 的名字里自带一对括号：`读表 (MCP)(…)`。 */
export function splitTitle(title: string): [string, string] {
  const mcp = title.indexOf(" (MCP)(");
  const cut = mcp >= 0 ? mcp + 6 : title.indexOf("(");
  return cut > 0 ? [title.slice(0, cut), title.slice(cut)] : [title, ""];
}

/** 标题下那几行：摘要；没有摘要就是输出的前三行，再加还有多少行。 */
export function stepUnder(s: CloudStep): string {
  if (!s.done) return "";
  if (s.summary) return s.summary;
  if (cloudKind(s.name) === "edit" && !s.err && s.new !== undefined) return ""; // 有 +n −n 和改动可看
  const all = (s.text || "").split("\n");
  if (!s.text) return s.err ? "失败" : "（没有输出）";
  const head = all.slice(0, 3).map((l) => (l.length > 160 ? l.slice(0, 160) + "…" : l));
  const more = all.length - head.length + (s.lines || 0);
  return head.join("\n") + (more > 0 ? `\n… 还有 ${more} 行` : "");
}

/** 展开后的完整输出。编辑成功的只看改动；和标题下一样的不重复。 */
export function stepOutput(s: CloudStep): string {
  if (!s.done || !s.text) return "";
  if (cloudKind(s.name) === "edit" && !s.err && s.new !== undefined) return "";
  const full = s.text + (s.lines ? `\n… 还有 ${s.lines} 行` : "");
  return full === stepUnder(s) ? "" : full;
}

/** 容器里的相对路径才能下载（绝对路径在工作文件夹之外，服务器不给）。 */
export const cloudDownloadable = (path?: string) => !!path && !/^[/~]/.test(path) && !path.split("/").includes("..");

export interface DiffLine {
  t: " " | "-" | "+";
  s: string;
}
/** 一处改动：去掉相同的头尾，各留三行上下文。 */
export function stepDiff(before: string, after: string, context = 3): DiffLine[] {
  const a = before === "" ? [] : before.split("\n"),
    b = after === "" ? [] : after.split("\n");
  if (before.endsWith("\n") && after.endsWith("\n")) {
    a.pop();
    b.pop();
  } // 两边都以换行结尾：最后那个空行不画
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  return [
    ...a.slice(Math.max(0, p - context), p).map((s) => ({ t: " " as const, s })),
    ...a.slice(p, a.length - q).map((s) => ({ t: "-" as const, s })),
    ...b.slice(p, b.length - q).map((s) => ({ t: "+" as const, s })),
    ...b.slice(b.length - q, b.length - q + context).map((s) => ({ t: " " as const, s })),
  ];
}

export function sz(n: number) {
  return n >= 2 ** 30
    ? (n / 2 ** 30).toFixed(1) + " GB"
    : n >= 2 ** 20
      ? (n / 2 ** 20).toFixed(1) + " MB"
      : n >= 1024
        ? Math.round(n / 1024) + " KB"
        : n + " B";
}

export function notesSync(text: string): { text: string; err: boolean } | null {
  const a = json(text),
    f = String(a.name || "");
  switch (a.kind) {
    case "to_cloud":
      return { text: `电脑上的 ${f} 已同步到云端。`, err: false };
    case "to_computer":
      return { text: `云端改过的 ${f} 已同步回电脑的项目文件夹。`, err: false };
    case "conflict":
      return {
        text: `${f} 在电脑和云端都改过：保留了电脑上的；云端的版本另存为电脑上的 ${f.replace(/\.md$/, ".cloud.md")}，请看一下要不要合并。`,
        err: true,
      };
    case "failed":
      return { text: `${f} 没能同步：${String(a.error || "")}`, err: true };
    default:
      return null;
  }
}

/** 额度重置后自动继续：同一天只写时分，隔天带星期。 */
export function resumeText(at: number, now = Date.now()) {
  const d = new Date(at * 1000);
  const same = d.toDateString() === new Date(now).toDateString();
  const t = d.toLocaleString(
    "zh-CN",
    same ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" },
  );
  return `Claude 额度用完了，${t} 额度重置后会自动继续。`;
}

export const FILES_MARK = "[uploaded files]";
/** 用户消息末尾那一行 `[uploaded files] a | b`：正文和云端文件路径分开。 */
export function splitFiles(text: string): { rest: string; files: string[]; tail: string } {
  const i = text.lastIndexOf("\n" + FILES_MARK + " ");
  const at = i >= 0 ? i + 1 : text.startsWith(FILES_MARK + " ") ? 0 : -1;
  if (at < 0 || text.indexOf("\n", at) >= 0) return { rest: text, files: [], tail: "" };
  const files = text
    .slice(at + FILES_MARK.length + 1)
    .split(" | ")
    .map((s) => s.trim())
    .filter(Boolean);
  return { rest: text.slice(0, at).trimEnd(), files, tail: text.slice(at) };
}
