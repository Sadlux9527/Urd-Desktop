// 能力 D：GitHub PR / CI 状态读取（通过写死的安全 gh 命令 + 文件夹级缓存）与端口识别、代码审查结果解析。
import { useSyncExternalStore } from "react";
import { transport } from "./bridge";
import { IS_WIN } from "./paths";

export interface PrCheck {
  name: string;
  status: string;
  conclusion: string;
}

export interface PrInfo {
  number: number;
  title: string;
  url: string;
  state: string;
  mergeable?: string;
  checks: PrCheck[];
  summary: "pass" | "pending" | "fail" | "none";
  fetchedAt: number;
}

const prCache = new Map<string, { info: PrInfo | null; at: number }>();
export function clearPrCacheForTest() {
  prCache.clear();
}
const PR_TTL = 60_000;
const prSubs = new Set<() => void>();

function subscribePr(fn: () => void) {
  prSubs.add(fn);
  return () => {
    prSubs.delete(fn);
  };
}

export function usePrInfo(folder: string) {
  return useSyncExternalStore(subscribePr, () => prCache.get(folder)?.info ?? null);
}

function savePr(root: string, info: PrInfo | null) {
  prCache.set(root, { info, at: Date.now() });
  prSubs.forEach((fn) => fn());
  return info;
}

export async function fetchPrInfo(root: string, force = false): Promise<PrInfo | null> {
  if (!root) return null;
  const cached = prCache.get(root);
  if (!force && cached && Date.now() - cached.at < PR_TTL) return cached.info;

  try {
    const cmd = `gh pr view --json number,title,url,state,mergeable,statusCheckRollup 2>${IS_WIN ? "NUL" : "/dev/null"}`;
    const r = await transport.invoke<{ code: number | null; out: string }>("run_shell", { root, command: cmd }, 8000);
    if (!r || r.code !== 0 || !r.out?.trim()) {
      return savePr(root, null);
    }
    const raw = JSON.parse(r.out);
    if (!raw || !raw.number) {
      return savePr(root, null);
    }
    const rollup: any[] = Array.isArray(raw.statusCheckRollup) ? raw.statusCheckRollup : [];
    const checks: PrCheck[] = rollup.map((c) => ({
      name: String(c.name || c.context || "Check"),
      status: String(c.status || c.state || "").toUpperCase(),
      conclusion: String(c.conclusion || c.state || "").toUpperCase(),
    }));
    let summary: PrInfo["summary"] = "none";
    if (checks.length) {
      if (checks.some((c) => /FAIL|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED/.test(c.conclusion))) summary = "fail";
      else if (checks.some((c) => /PENDING|IN_PROGRESS|QUEUED|EXPECTED/.test(c.status) || !c.conclusion))
        summary = "pending";
      else summary = "pass";
    }
    const info: PrInfo = {
      number: Number(raw.number),
      title: String(raw.title || `PR #${raw.number}`),
      url: String(raw.url || ""),
      state: String(raw.state || "OPEN"),
      mergeable: raw.mergeable ? String(raw.mergeable) : undefined,
      checks,
      summary,
      fetchedAt: Date.now(),
    };
    return savePr(root, info);
  } catch {
    return savePr(root, null);
  }
}

/** 从命令输出中提取本机开发服务器地址（仅限 localhost / 127.0.0.1 / [::1]）。 */
export function extractLocalUrls(text: string): string[] {
  if (!text) return [];
  const rx = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{2,5}(?:\/[^\s"'<>)]*)?/gi;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(rx)) {
    const clean = m[0].replace(/[.,;:!?)]+$/, "");
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/** 预览能开的地址：本机（localhost、127.x、::1、*.localhost）和局域网（10.x、172.16–31.x、192.168.x、*.local）。 */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost") || h === "[::1]" || h.endsWith(".local")) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

export function isSafeLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && isLocalHost(u.hostname);
  } catch {
    return false;
  }
}

export interface ReviewFinding {
  severity: "high" | "medium" | "info";
  severityLabel: string;
  file: string;
  line: number;
  message: string;
}

/** 解析 /code-review 输出中的 `- [严重|建议|提示] \`file:line\` — 问题` 结构化条目。 */
export function parseReviewFindings(markdown: string): ReviewFinding[] {
  if (!markdown || !markdown.includes(":")) return [];
  const findings: ReviewFinding[] = [];
  const lines = markdown.split("\n");
  // 匹配列表行：可选 [严重|警告|建议|提示|高|中|低]，接着 `path:line` 或 path:line，再接 — / - / : 和问题描述
  const rx =
    /^\s*(?:[-*+]|\d+\.)\s+(?:\[([^\]]+)\]\s*)?(\*\*)?(`)?((?:[A-Za-z]:[\\/])?[^`:\n]+):(\d+)\3\2\s*(?:—|–|--|:|-)\s*(.+)$/;
  for (const raw of lines) {
    const m = raw.match(rx);
    if (!m) continue;
    const rawSev = (m[1] || "").trim();
    const file = m[4].trim();
    const line = Number(m[5]);
    const message = m[6].trim();
    if (m[1] && !/^(严重|警告|建议|提示|高|中|低|bug|error|critical|high|warning|medium|info|nit|low)$/i.test(rawSev))
      continue;
    // 反引号允许目录带空格，但命令、地址和版本号仍不是文件名。
    if (file.includes("://") || /\s--/.test(file) || (!m[3] && /\s/.test(file))) continue;
    if (
      /^[a-z][\w.-]*\s/i.test(file) ||
      /^[\w.-]+\.(com|org|net|io|cn|dev|app|local|localhost|co|ai|me|xyz|cloud)$/i.test(file)
    )
      continue;
    if (
      !/\.\p{L}[\p{L}\p{N}]*$/u.test(file) &&
      !/(^|[\\/])(Makefile|Dockerfile|Jenkinsfile|Gemfile|Rakefile|LICENSE|README)$/i.test(file)
    )
      continue;
    if (!Number.isSafeInteger(line) || line < 1 || !message) continue;
    let severity: ReviewFinding["severity"] = "medium";
    let severityLabel = rawSev || "建议";
    if (/严重|高|bug|error|critical|high/i.test(rawSev)) {
      severity = "high";
      severityLabel = rawSev || "严重";
    } else if (/提示|低|info|nit|low/i.test(rawSev)) {
      severity = "info";
      severityLabel = rawSev || "提示";
    }
    findings.push({ severity, severityLabel, file, line, message });
  }
  return findings;
}

export const CODE_REVIEW_PROMPT = `请对当前项目最近的改动（结合 git status / git diff）进行代码审查，重点检查边界条件、竞态、安全隐患与回归风险。

请先给出一句总体结论，然后严格按以下格式逐条列出具体问题（每行一条，方便界面解析成可跳转审查卡片）：
- [严重|建议|提示] \`相对路径/文件名:行号\` — 问题描述与修复建议`;
