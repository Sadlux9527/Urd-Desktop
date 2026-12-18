// Urd 自己的更新（官方 C2 Cloud 的在 components/Update.tsx）。
// 读 GitHub 最新 Release 里的 latest.json，有新版只提示；点了才下载，核对签名，装好重启。
import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import { flushDrafts } from "./drafts";
import { choose } from "./components/ui";

const SKIP_KEY = "c2-app-update-skip";
const EVERY = 6 * 3600_000;

interface AppUpdate {
  version: string; // 有新版时是它的版本号
  skipped: string; // 点过「这版先不装」的版本
  busy: "" | "check" | "download" | "install";
  got: number;
  total: number;
  note: string;
  bad: boolean;
}

export const useAppUpdate = create<AppUpdate>(() => ({
  version: "",
  skipped: localStorage.getItem(SKIP_KEY) || "",
  busy: "",
  got: 0,
  total: 0,
  note: "",
  bad: false,
}));
const set = useAppUpdate.setState;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
let found: Update | null = null;

/** manual：在设置里点的，没有新版或没查到也要说一声，跳过的版本也重新提示 */
export async function checkAppUpdate(manual = false) {
  if (useAppUpdate.getState().busy) return;
  set({ busy: "check", ...(manual ? { note: "", bad: false } : {}) });
  try {
    // 超时只管这次查询，下载不限时
    const u = await check({ timeout: 30_000 });
    void found?.close().catch(() => {});
    found = u;
    set({ version: u?.version || "", ...(manual ? { skipped: "", note: u ? "" : "已经是最新版" } : {}) });
  } catch (e) {
    if (manual) set({ note: `没查到更新：${msg(e)}`, bad: true });
  } finally {
    set({ busy: "" });
  }
}

export async function installAppUpdate() {
  if (!found || useAppUpdate.getState().busy) return;
  set({ busy: "download", got: 0, total: 0, note: "", bad: false });
  try {
    await found.download((ev) => {
      if (ev.event === "Started") set({ total: ev.data.contentLength || 0 });
      else if (ev.event === "Progress") set((s) => ({ got: s.got + ev.data.chunkLength }));
    });
    if (
      !flushDrafts() &&
      (await choose({
        title: "有草稿没存下来",
        body: "更新重启后，这些文字可能会丢。可以稍后安装，先把它们留好。",
        ok: "稍后安装",
        extra: "仍然安装",
        cancel: false,
      })) !== "extra"
    ) {
      set({ busy: "" });
      return;
    }
    set({ busy: "install" });
    await found.install(); // Windows 上到这里就退出，由安装程序重新打开
    await invoke("relaunch");
  } catch (e) {
    set({ busy: "", note: `更新没成功：${msg(e)}`, bad: true });
  }
}

export function skipAppUpdate() {
  const { version } = useAppUpdate.getState();
  localStorage.setItem(SKIP_KEY, version);
  set({ skipped: version });
}

/** 打开后过一会儿查一次，之后每 6 小时一次；开发版不查 */
export function watchAppUpdate() {
  if (import.meta.env.DEV) return;
  setTimeout(() => void checkAppUpdate(), 10_000);
  setInterval(() => void checkAppUpdate(), EVERY);
}
