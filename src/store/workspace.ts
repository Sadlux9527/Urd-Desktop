import { transport } from "../bridge";
import * as native from "../native";
import { IS_WIN } from "../paths";
import { normKey } from "../sidebar/tree";
import type { C2State, SetC2, GetC2 } from "./types";
import { persistToC2 } from "./settings";

export function createWorkspaceActions(
  set: SetC2,
  get: GetC2,
): Pick<C2State, "createWorktree" | "addAllowedFolder" | "removeAllowedFolder" | "pickWorkspace"> {
  const { invoke } = transport;
  let pickingFolder = false;
  // 和侧栏分组用同一个键认「是不是同一个文件夹」，不然侧栏当成两组的，这里会当成一个一起移掉
  const same = (a: string, b: string) => normKey(a) === normKey(b);
  let queue: Promise<unknown> = Promise.resolve();
  /** 改工作区列表：存盘、告诉内核、更新界面。一笔一笔来，每一笔都从最新的列表算，挨得近的两次不会互相盖掉 */
  const changeFolders = (next: (now: string[]) => string[]) => {
    const job = queue.then(async () => {
      const prev = get().prefs.folders,
        folders = next(prev);
      // 先存盘：存不下就什么都没变。内核没收到，就把盘上的改回去
      await persistToC2(get, { folders });
      try {
        await invoke("set_folders", { folders });
      } catch (e) {
        await persistToC2(get, { folders: prev }).catch(() => {});
        throw e;
      }
      set((st) => ({ prefs: { ...st.prefs, folders } }));
      return folders;
    });
    queue = job.catch(() => {});
    return job;
  };
  /** 把文件夹加到工作区列表最前面 */
  const allowFolder = (path: string) => changeFolders((now) => [path, ...now.filter((f) => !same(f, path))]);
  return {
    async createWorktree(root) {
      if (!root) {
        get().localNote("请先选择一个项目文件夹再建 worktree", "warn");
        return;
      }
      try {
        const path = await invoke<string>("new_worktree", { root }, 20000);
        if (!path) return;
        await allowFolder(path);
        get().setPick({ folder: path });
        get().newChat();
        const { applyWorktreeInclude, formatWorktreeIncludeNote } = await import("../worktree");
        const inc = await applyWorktreeInclude(root, path).catch(() => null);
        const incNote = inc ? formatWorktreeIncludeNote(inc) : "";
        const tone = inc && (inc.error || inc.failed.length) ? "warn" : undefined;
        get().localNote(`已新建 Git Worktree：${path}${incNote ? `（${incNote}）` : ""}`, tone);
      } catch (e: any) {
        get().localNote(`新建 worktree 失败：${e?.message || e}`, "err");
      }
    },
    async addAllowedFolder(folderPath, quiet = false) {
      const clean = folderPath.trim();
      if (!clean) return;
      try {
        await allowFolder(clean);
        if (quiet) return;
        // 新对话：直接选中，按钮上的名字会变，不用再提示。对话中：当前工作区不变，告诉 Claude 多了一个能用的文件夹
        if (!get().current) get().setPick({ folder: clean });
        else get().insertDraft(`另外你也可以访问这个文件夹：${clean} `);
      } catch (e: any) {
        get().localNote(`添加工作区失败：${e?.message || e}`, "err");
      }
    },
    async removeAllowedFolder(folderPath) {
      try {
        const folders = await changeFolders((now) => now.filter((f) => !same(f, folderPath)));
        if (same(get().folder, folderPath)) get().setPick({ folder: folders[0] || "" });
      } catch (e: any) {
        get().localNote(`移除工作区失败：${e?.message || e}`, "err");
      }
    },
    async pickWorkspace() {
      if (pickingFolder) return;
      pickingFolder = true;
      try {
        const r = await native.pickFiles({ dirsOnly: true, title: "选择工作区文件夹" });
        if (r.status === "unavailable") {
          get().localNote("打不开选文件夹窗口：原生通道不可用", "err");
          return;
        }
        if (r.status !== "picked") return;
        const p = r.paths[0];
        // 内核和会话里的文件夹在 Windows 上都是反斜杠，换成一样的写法，免得同一个文件夹出现两次
        if (p) await get().addAllowedFolder(IS_WIN ? p.replace(/\//g, "\\") : p);
      } catch (e: any) {
        get().localNote(`打不开选文件夹窗口：${e?.message || e}`, "err");
      } finally {
        pickingFolder = false;
      }
    },
  };
}
