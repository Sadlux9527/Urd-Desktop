import { control, transport } from "../bridge";
import { accountWorkSignal, downloadCloud } from "../cloud/files";
import { cloudUndo } from "../cloud/panel";
import { useUploads } from "../cloud/upload";
import type { CloudDownload, C2State, SetC2, GetC2 } from "./types";

type Slice = Pick<C2State, "fetchCloud" | "undoCloud" | "downloadCloudFile" | "showDownload">;

export function createCloudFilesSlice(set: SetC2, get: GetC2): Slice {
  const { invoke } = transport;
  return {
    fetchCloud() {
      control({ t: "cloud_get" }).catch(() => {});
    },
    async undoCloud(rec, later) {
      if (!rec.ok || rec.undone || rec.running || !rec.path) return false;
      const account = accountWorkSignal();
      const err = await cloudUndo(rec.conv, rec.id);
      if (account.aborted) return false;
      if (err !== null) {
        get().localNoteFor(rec.conv, `${rec.path}：没有撤销（${err}）`, "err");
        return false;
      }
      set((st) => {
        const u = { ...st.cloudUndone, [`${rec.conv}:${rec.id}`]: true as const };
        for (const x of later) u[`${x.conv}:${x.id}`] = true;
        return { cloudUndone: u };
      });
      useUploads.setState((s) => ({ landed: s.landed + 1 })); // 文件面板跟着刷新
      return true;
    },

    async downloadCloudFile(path) {
      const account = accountWorkSignal();
      const put = (d: CloudDownload) => {
        if (!account.aborted) set((st) => ({ downloads: { ...st.downloads, [path]: d } }));
      };
      if (get().downloads[path]?.state === "busy") return;
      put({ state: "busy", got: 0, size: 0 });
      try {
        const local = await downloadCloud(path, (got, size) => put({ state: "busy", got, size }));
        put({ state: "done", got: 0, size: 0, local });
      } catch (e: any) {
        put({ state: "bad", got: 0, size: 0, error: e?.message || String(e) });
      }
    },
    showDownload(path) {
      const account = accountWorkSignal();
      const d = get().downloads[path];
      if (d?.local)
        invoke("download_show", { path: d.local }).catch((e: any) => {
          if (account.aborted) return;
          // 已经被挪走或删了：回到「下载」，能再下一次
          set((st) => {
            const { [path]: _gone, ...rest } = st.downloads;
            return { downloads: rest };
          });
          get().localNote(`打不开文件夹：${e?.message || e}`, "warn");
        });
    },
  };
}
