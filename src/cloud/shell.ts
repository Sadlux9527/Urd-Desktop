// 在云端容器里跑一条命令（输入框的 `!`、面板的 Git）：服务器以你的身份在工作文件夹里跑，最长 2 分钟，
// 回一次 shell_done。只发一次、断线也不重发：命令不能跑两遍。规则照原版 cli.js 的 cloudShell / runBang。
import { transport } from "../bridge";
import { create } from "zustand";
import { newId } from "./files";

export interface ShellAnswer {
  code?: number | null;
  out?: string;
  timed_out?: boolean;
  error?: string;
}

/** 服务器 2 分钟停掉命令，再多等 20 秒回答 */
export const SHELL_WAIT = 140_000;
const waits = new Map<string, (a: ShellAnswer) => void>();

export const isShellEvent = (kind: string) => kind === "shell_done";
export function onShellDone(text: string) {
  let a: any;
  try {
    a = JSON.parse(text);
  } catch {
    return;
  }
  const w = waits.get(a?.id);
  if (w) {
    waits.delete(a.id);
    w(a);
  }
}

export function resetCloudShell() {
  for (const end of waits.values()) end({ error: "已切换账号" });
  useGit.setState({ repos: null, at: 0, busy: "", out: "" });
}

function run(command: string, wait: number): Promise<ShellAnswer> {
  const id = newId("s");
  return new Promise((resolve) => {
    const end = (a: ShellAnswer) => {
      clearTimeout(timer);
      waits.delete(id);
      resolve(a);
    };
    const timer = setTimeout(() => end({ error: "服务器没有回应。" }), wait);
    waits.set(id, end);
    transport
      .invoke("control", { msg: { t: "shell_run", id, command } })
      .catch((e) => end({ error: e instanceof Error ? e.message : String(e) }));
  });
}

// 服务器一次只跑一条。自动查东西的小命令（cloudProbe）给用户的让路：用户的在跑就不查；查的在跑，用户的等它回来再发
let probing: Promise<unknown> = Promise.resolve();
let mine = 0;
export async function cloudShell(command: string): Promise<ShellAnswer> {
  mine++;
  try {
    await probing;
    return await run(command, SHELL_WAIT);
  } finally {
    mine--;
  }
}
export function cloudProbe(command: string): Promise<ShellAnswer> {
  if (mine) return Promise.resolve({ error: "正在跑别的命令" });
  const answer = run(command, 10_000);
  probing = answer;
  return answer;
}

/** 单引号包起来给 sh 用 */
export const shq = (s: string) => "'" + String(s).replace(/'/g, "'\\''") + "'";

// ---- Git：工作文件夹和下面两层里的仓库 ----
export interface GitRepo {
  dir: string;
  branch: string;
  files: string[];
}
export const GIT_LIST =
  'for d in . * */*; do [ -e "$d/.git" ] || continue; printf \'### %s\\t%s\\n\' "$d" "$(git -C "$d" branch --show-current 2>/dev/null)"; git -C "$d" status --short 2>/dev/null | head -200; done';

export function parseGitList(out: string): GitRepo[] {
  const repos: GitRepo[] = [];
  for (const line of String(out || "").split("\n")) {
    if (line.startsWith("### ")) {
      const [d, b] = line.slice(4).split("\t");
      repos.push({ dir: d, branch: b || "", files: [] });
    } else if (line.trim() && repos.length) repos[repos.length - 1].files.push(line);
  }
  return repos;
}

export const okBranch = (n: string) => /^[A-Za-z0-9._/-]{1,80}$/.test(n) && !n.startsWith("-") && !n.includes("..");

const git = (dir: string) => "git -C " + shq(dir);
export const gitCmd = {
  branch: (dir: string, name: string) => git(dir) + " switch -c " + shq(name),
  // 还没有提交的仓库没有 HEAD：那就看暂存的和新文件
  diff: (dir: string) => {
    const g = git(dir),
      base = "$(" + g + " rev-parse -q --verify HEAD >/dev/null && echo HEAD || echo --cached)";
    return (
      "b=" +
      base +
      "; " +
      g +
      " diff --stat $b; " +
      g +
      " diff $b | head -c 60000; " +
      g +
      " ls-files --others --exclude-standard | head -50"
    );
  },
  commit: (dir: string, msg: string) => {
    const g = git(dir);
    const who =
      "n=$(" +
      g +
      " config user.name || echo 'C2 Cloud'); e=$(" +
      g +
      " config user.email || echo 'cloud@c2ly.cloud'); ";
    return who + g + " add -A && " + g + ' -c user.name="$n" -c user.email="$e" commit -m ' + shq(msg);
  },
  push: (dir: string) => git(dir) + " push -u origin HEAD 2>&1",
};

/** 云端文件页的 Git 那一块。放模块里：切标签再回来还在 */
interface GitState {
  repos: GitRepo[] | null;
  at: number;
  busy: string;
  out: string;
}
export const useGit = create<GitState>(() => ({ repos: null, at: 0, busy: "", out: "" }));
