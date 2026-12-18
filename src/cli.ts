// 输入框的补全数据：项目文件（@）、项目命令和技能（/）、展开项目命令。
// 照原版 c2-frontend/app.js（crawl）和 cli.js（customCommands、expandCustom）的规则。
import { transport } from "./bridge";

const { invoke } = transport;
type Entry = [string, boolean];

// ---- @ 文件：每个文件夹爬一次（广度优先，最多 3000 个文件、400 个目录、5 层）----
const fileLists = new Map<string, Promise<string[]>>();
/** 文件可能变了，下次重新爬 */
export const forgetFiles = (root: string) => {
  fileLists.delete(root);
};
export function crawl(root: string): Promise<string[]> {
  let p = fileLists.get(root);
  if (!p) {
    p = (async () => {
      const out: string[] = [];
      const queue = [""];
      let n = 0;
      while (queue.length && out.length < 3000 && n++ < 400) {
        const rel = queue.shift()!;
        let entries: Entry[] = [];
        try {
          entries = await invoke<Entry[]>("list_dir", { root, rel });
        } catch {
          continue;
        }
        for (const [name, dir] of entries) {
          const p = rel ? rel + "/" + name : name;
          if (dir) {
            if (p.split("/").length <= 5) queue.push(p);
          } else out.push(p);
        }
      }
      return out;
    })();
    fileLists.set(root, p);
    p.catch(() => fileLists.delete(root));
  }
  return p;
}

/** 文件名开头匹配最前，其次文件名包含，再次路径包含；同档短路径在前。 */
export function matchFiles(files: string[], q: string, max = 12): string[] {
  q = q.toLowerCase();
  const score = (p: string) => {
    const l = p.toLowerCase(),
      b = l.split("/").pop()!;
    return b.startsWith(q) ? 0 : b.includes(q) ? 1 : l.includes(q) ? 2 : -1;
  };
  return files
    .map((p) => [score(p), p] as const)
    .filter(([s]) => s >= 0)
    .sort((a, b) => a[0] - b[0] || a[1].length - b[1].length)
    .slice(0, max)
    .map(([, p]) => p);
}

// ---- / 项目命令和技能：.claude/commands/<名>.md（子文件夹记作 文件夹:名）和 .claude/skills/<名>/SKILL.md ----
export interface Custom {
  name: string;
  kind: "cmd" | "skill";
  rel: string;
  desc: string;
  body: string;
}
const customCache = new Map<string, { at: number; list: Promise<Custom[]> }>();
export function customCommands(root: string): Promise<Custom[]> {
  if (!root) return Promise.resolve([]);
  const c = customCache.get(root);
  if (c && Date.now() - c.at < 30_000) return c.list;
  const list = (async () => {
    const list: Custom[] = [];
    const walk = async (rel: string, prefix: string, depth: number) => {
      let entries: Entry[] = [];
      try {
        entries = await invoke<Entry[]>("list_dir", { root, rel });
      } catch {
        return;
      }
      for (const [name, dir] of entries) {
        if (dir && depth < 2) await walk(rel + "/" + name, prefix + name + ":", depth + 1);
        else if (!dir && /\.md$/i.test(name))
          list.push({
            name: prefix + name.replace(/\.md$/i, ""),
            kind: "cmd",
            rel: rel + "/" + name,
            desc: "",
            body: "",
          });
      }
    };
    await walk(".claude/commands", "", 0);
    let skills: Entry[] = [];
    try {
      skills = await invoke<Entry[]>("list_dir", { root, rel: ".claude/skills" });
    } catch {
      /* 没有技能 */
    }
    for (const [name, dir] of skills)
      if (dir) list.push({ name, kind: "skill", rel: ".claude/skills/" + name + "/SKILL.md", desc: "", body: "" });
    await Promise.all(
      list.map(async (it) => {
        try {
          const { meta, body } = frontMatter(await invoke<string>("read_text", { root, rel: it.rel }));
          it.desc = meta.description || firstLine(body);
          it.body = body;
        } catch {
          /* 读不了就不带说明 */
        }
      }),
    );
    return list;
  })();
  customCache.set(root, { at: Date.now(), list });
  return list;
}

function frontMatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  m[1].split(/\r?\n/).forEach((l) => {
    const k = /^([\w-]+):\s*(.*)$/.exec(l);
    if (k) meta[k[1]] = k[2].replace(/^["']|["']$/g, "");
  });
  return { meta, body: text.slice(m[0].length) };
}
const firstLine = (s: string) => (s.split(/\r?\n/).find((l) => l.trim()) || "").replace(/^#+\s*/, "").slice(0, 100);

/** 输入是项目命令或技能时返回它展开后的文字，否则 null。$ARGUMENTS 和 $1…$9 用命令名后面的内容填。 */
export async function expandCustom(text: string, root: string): Promise<string | null> {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!m || !root) return null;
  const it = (await customCommands(root)).find((c) => c.name === m[1]);
  if (!it) return null;
  const args = (m[2] || "").trim();
  if (it.kind === "skill") return `请使用「${it.name}」技能。` + (args ? "\n\n" + args : "");
  const pos = args.split(/\s+/).filter(Boolean);
  let body = it.body.replace(/\$ARGUMENTS|\$([1-9])/g, (_, k) => (k ? pos[+k - 1] || "" : args));
  if (args && !/\$ARGUMENTS|\$[1-9]/.test(it.body)) body += "\n\n" + args;
  return body.trim();
}
