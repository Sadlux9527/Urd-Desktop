// .worktreeinclude 支持：new_worktree 成功后，按源项目根目录的 .worktreeinclude（gitignore 语法）
// 挑出被 git 忽略的匹配文件复制到新 worktree。目标已存在则跳过并列出，绝不覆盖。
import * as native from "./native";
import { requireCompleteGitCandidates } from "./rewind/git-candidates";

export interface WorktreeIncludeReport {
  hasInclude: boolean;
  matched: string[];
  copied: string[];
  skippedExisting: string[];
  skippedSymlink: { path: string; reason: string }[];
  failed: { path: string; reason: string }[];
  error?: string;
}

const EMPTY_REPORT = (hasInclude: boolean, error?: string): WorktreeIncludeReport => ({
  hasInclude,
  matched: [],
  copied: [],
  skippedExisting: [],
  skippedSymlink: [],
  failed: [],
  ...(error ? { error } : {}),
});

/** 校验来自 git 的相对路径是否安全（不含空段、..、绝对路径或 .git 目录）。 */
function isSafeRelPath(rel: string): boolean {
  if (!rel || rel.startsWith("/") || rel.includes("\0")) return false;
  const parts = rel.split("/");
  if (parts[0] === ".git") return false;
  return parts.every((p) => p.length > 0 && p !== "." && p !== "..");
}

/** 解析 git -z 输出为非空相对路径数组。 */
function parseZeroList(out: string): string[] {
  if (!out) return [];
  return out.split("\0").filter((s) => s.length > 0 && isSafeRelPath(s));
}

/**
 * 将单条 gitignore 风格的否定规则（去掉前导 ! 后）转为 RegExp，
 * 用于兜底处理 git ls-files --exclude-from 在父目录剪枝后未能评估子文件 ! 排除项的场景
 * （例如规则写了 `nested/**` 随后写了 `!nested/sub/skip.json`）。
 */
function negPatternToRegExp(pat: string): RegExp | null {
  let p = pat.trim();
  if (!p) return null;
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  const anchored = p.startsWith("/") || p.includes("/");
  if (p.startsWith("/")) p = p.slice(1);
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*" && p[i + 1] === "*") {
      if (p[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") {
      re += "[^/]*";
    } else if (c === "?") {
      re += "[^/]";
    } else if ("\\^$+?.()|[]{}".includes(c)) {
      re += "\\" + c;
    } else {
      re += c;
    }
  }
  const prefix = anchored ? "^" : "(?:^|/)";
  const suffix = dirOnly ? "/.*$" : "(?:/.*)?$";
  try {
    return new RegExp(prefix + re + suffix);
  } catch {
    return null;
  }
}

/**
 * 读取 .worktreeinclude 里的规则序列，对已经被 git 选中的候选路径再按顺序核对
 * 嵌套目录里的 `!` 否定排除项（保留「后写覆盖先写」语义）。
 */
function applyTrailingNegations(paths: string[], rawInclude: string): string[] {
  const rules: { neg: boolean; re: RegExp }[] = [];
  for (const rawLine of rawInclude.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const neg = line.startsWith("!");
    const pat = neg ? line.slice(1) : line;
    const re = negPatternToRegExp(pat);
    if (re) rules.push({ neg, re });
  }
  if (!rules.some((r) => r.neg)) return paths;
  return paths.filter((p) => {
    let keep = true;
    for (const r of rules) {
      if (r.re.test(p)) keep = !r.neg;
    }
    return keep;
  });
}

/**
 * 根据源项目根目录的 .worktreeinclude，把被 git 忽略且匹配规则的文件复制到新 worktree。
 */
export async function applyWorktreeInclude(sourceRoot: string, targetRoot: string): Promise<WorktreeIncludeReport> {
  const h = await native.hello();
  if (!h) return EMPTY_REPORT(false, "原生通道不可用，跳过 .worktreeinclude");

  const srcSt = await native.stat(sourceRoot).catch(() => null);
  const dstSt = await native.stat(targetRoot).catch(() => null);
  if (!srcSt?.exists || srcSt.type !== "dir") return EMPTY_REPORT(false, "源项目目录不存在");
  if (!dstSt?.exists || dstSt.type !== "dir") return EMPTY_REPORT(false, "目标 worktree 目录不存在");
  const srcReal = srcSt.realpath || srcSt.path;
  const dstReal = dstSt.realpath || dstSt.path;
  if (srcReal === dstReal) return EMPTY_REPORT(false, "源目录与目标目录相同");

  const incPath = `${srcReal}/.worktreeinclude`;
  const incSt = await native.stat(incPath).catch(() => null);
  if (!incSt?.exists || incSt.type !== "file") return EMPTY_REPORT(false);

  const incText = await native.readText(incPath, 512 * 1024).catch(() => "");
  // 1. 拿被 git 忽略的未跟踪文件集合
  const ignRes = await native.runGit(["ls-files", "-z", "--others", "--ignored", "--exclude-standard"], {
    cwd: srcReal,
    maxOutput: 4 * 1024 * 1024,
  });
  try {
    requireCompleteGitCandidates(ignRes, "读取 git 忽略清单失败");
  } catch (e) {
    return EMPTY_REPORT(true, e instanceof Error ? e.message : String(e));
  }
  const ignoredSet = new Set(parseZeroList(ignRes.stdout));

  // 2. 按 .worktreeinclude 拿匹配清单
  const incRes = await native.runGit(["ls-files", "-z", "--others", "--ignored", "--exclude-from=.worktreeinclude"], {
    cwd: srcReal,
    maxOutput: 4 * 1024 * 1024,
  });
  try {
    requireCompleteGitCandidates(incRes, "解析 .worktreeinclude 失败");
  } catch (e) {
    return EMPTY_REPORT(true, e instanceof Error ? e.message : String(e));
  }
  const incList = parseZeroList(incRes.stdout);

  // 3. 只保留同时被 git 忽略的文件，并兜底应用嵌套目录的 ! 排除项
  const candidates = applyTrailingNegations(
    incList.filter((p) => ignoredSet.has(p)),
    incText,
  );
  if (!candidates.length) return EMPTY_REPORT(true);

  try {
    const r = await native.call<
      Pick<WorktreeIncludeReport, "copied" | "skippedExisting" | "skippedSymlink" | "failed">
    >("fs.copyFiles", { from: srcReal, to: dstReal, files: candidates }, 120_000);
    return { hasInclude: true, matched: candidates, ...r };
  } catch (e: any) {
    return { ...EMPTY_REPORT(true, `复制文件失败：${e?.message || String(e)}`), matched: candidates };
  }
}

/** 格式化为聊天提示条文本。 */
export function formatWorktreeIncludeNote(r: WorktreeIncludeReport): string {
  if (!r.hasInclude) return "";
  if (r.error) return `.worktreeinclude 处理失败：${r.error}`;
  const parts: string[] = [];
  if (r.copied.length) parts.push(`已按 .worktreeinclude 复制 ${r.copied.length} 个被忽略文件`);
  if (r.skippedExisting.length) {
    const sample =
      r.skippedExisting.slice(0, 5).join("、") +
      (r.skippedExisting.length > 5 ? ` 等 ${r.skippedExisting.length} 个` : "");
    parts.push(`目标已存在跳过：${sample}`);
  }
  if (r.skippedSymlink.length) {
    const sample = r.skippedSymlink
      .slice(0, 3)
      .map((x) => `${x.path}（${x.reason}）`)
      .join("、");
    parts.push(`跳过符号链接：${sample}`);
  }
  if (r.failed.length) {
    const sample = r.failed
      .slice(0, 3)
      .map((x) => `${x.path}（${x.reason}）`)
      .join("、");
    parts.push(`未复制：${sample}`);
  }
  if (!parts.length) return ".worktreeinclude 没有匹配到需要复制的被忽略文件";
  return parts.join("；");
}
