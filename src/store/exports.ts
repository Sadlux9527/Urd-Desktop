import { control, transport } from "../bridge";
import type { RawEvent } from "../export";
import { localEvents } from "../cloud/convs";
import { displayTitle } from "../title";
import type { ExportFormat, Session, C2State, SetC2, GetC2 } from "./types";

type Actions = Pick<C2State, "exportChat" | "fetchSessionDigest">;
const EXPORT_TIMEOUT_MS = 30_000;

export function createExports(
  set: SetC2,
  get: GetC2,
  isLocal: (id: string) => boolean,
  account: () => string,
  onChat: (event: unknown) => void,
) {
  const { invoke } = transport;
  let exportJob: {
    session: string;
    fmt: ExportFormat;
    events: RawEvent[];
    timer: number;
    controller?: AbortController;
  } | null = null;
  let fullExportJob: { session: string; fmt: "full" | "raw"; parts: string[]; timer: number } | null = null;
  let peekJob: {
    session: string;
    events: RawEvent[];
    resolve: (s: string) => void;
    reject: (e: Error) => void;
    timer: number;
  } | null = null;
  let generation = 0;
  const localControllers = new Set<AbortController>();
  const actions: Actions = {
    async exportChat(fmt) {
      const cur = get().current;
      if (!cur || get().exporting) return;
      if (!isLocal(cur) && get().loading) {
        get().localNote("对话还在加载，加载完成后再导出。", "warn");
        return;
      }
      if (isLocal(cur) && (fmt === "full" || fmt === "raw")) {
        get().localNote(
          "保存在这台电脑上的对话没有完整记录，可以导出 Markdown 或 HTML；要完整记录先送回云端。",
          "warn",
        );
        return;
      }
      set({ exporting: true });
      let ownJob: NonNullable<typeof exportJob> | NonNullable<typeof fullExportJob> | null = null;
      try {
        if (isLocal(cur)) {
          const owner = account(),
            taskGeneration = generation,
            controller = new AbortController();
          localControllers.add(controller);
          ownJob = exportJob = startHistoryJob(cur, fmt, controller);
          const events = await localEvents(owner, cur, controller.signal);
          if (taskGeneration !== generation || account() !== owner || exportJob !== ownJob) return;
          onChat({ t: "history", session: cur, events, more: false });
        } else if (fmt === "full" || fmt === "raw") {
          ownJob = fullExportJob = startTranscriptJob(cur, fmt);
          await control({ t: "chat_transcript", session: cur });
        } else {
          ownJob = exportJob = startHistoryJob(cur, fmt);
          await control({ t: "chat_export", session: cur });
        }
      } catch (e: any) {
        if (ownJob) failJob(ownJob, e?.message || String(e));
        else {
          set({ exporting: false });
          get().localNote(`导出失败：${e?.message || e}`, "err");
        }
      } finally {
        if (ownJob && "controller" in ownJob && ownJob.controller) localControllers.delete(ownJob.controller);
      }
    },
    async fetchSessionDigest(sessionId) {
      if (isLocal(sessionId)) {
        const owner = account(),
          taskGeneration = generation,
          controller = new AbortController();
        localControllers.add(controller);
        let events: RawEvent[];
        try {
          events = await localEvents(owner, sessionId, controller.signal);
        } finally {
          localControllers.delete(controller);
        }
        if (taskGeneration !== generation || account() !== owner) throw new Error("读取对话记录已取消");
        const conv: Partial<Session> = get().sessions.find((c) => c.id === sessionId) || {};
        const { exportToMarkdown } = await import("../export");
        if (taskGeneration !== generation || account() !== owner) throw new Error("读取对话记录已取消");
        return exportToMarkdown(displayTitle(conv.title, "未命名对话"), conv, events).slice(-8000);
      }
      return new Promise<string>((resolve, reject) => {
        if (peekJob) {
          clearTimeout(peekJob.timer);
          peekJob.reject(new Error("已有正在读取的对话"));
          peekJob = null;
        }
        const timer = window.setTimeout(() => {
          if (peekJob?.session === sessionId) {
            peekJob = null;
            reject(new Error("读取对话记录超时"));
          }
        }, 12000);
        peekJob = { session: sessionId, events: [], resolve, reject, timer };
        control({ t: "chat_export", session: sessionId }).catch((e) => {
          if (peekJob?.session === sessionId) {
            clearTimeout(peekJob.timer);
            peekJob = null;
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        });
      });
    },
  };

  function startHistoryJob(session: string, fmt: ExportFormat, controller?: AbortController) {
    const job = { session, fmt, events: [] as RawEvent[], timer: 0, controller };
    job.timer = window.setTimeout(() => failJob(job, "导出超时"), EXPORT_TIMEOUT_MS);
    return job;
  }
  function startTranscriptJob(session: string, fmt: "full" | "raw") {
    const job = { session, fmt, parts: [] as string[], timer: 0 };
    job.timer = window.setTimeout(() => failJob(job, "导出超时"), EXPORT_TIMEOUT_MS);
    return job;
  }
  function failJob(job: NonNullable<typeof exportJob> | NonNullable<typeof fullExportJob>, message: string) {
    if (exportJob === job) exportJob = null;
    else if (fullExportJob === job) fullExportJob = null;
    else return;
    clearTimeout(job.timer);
    if ("controller" in job) job.controller?.abort(new Error(message));
    set({ exporting: false });
    get().localNote(`导出失败：${message}`, "err");
  }
  function reset() {
    generation++;
    for (const controller of localControllers) controller.abort(new Error("导出已取消"));
    localControllers.clear();
    exportJob?.controller?.abort(new Error("导出已取消"));
    if (exportJob) clearTimeout(exportJob.timer);
    if (fullExportJob) clearTimeout(fullExportJob.timer);
    if (peekJob) {
      clearTimeout(peekJob.timer);
      peekJob.reject(new Error("读取对话记录已取消"));
    }
    exportJob = null;
    fullExportJob = null;
    peekJob = null;
    set({ exporting: false });
  }

  function cancelForHistory(session: string) {
    const job = exportJob;
    if (job?.session === session) {
      clearTimeout(job.timer);
      job.controller?.abort(new Error("历史已开始读取，导出已取消"));
      exportJob = null;
      set({ exporting: false });
    }
    const full = fullExportJob;
    if (full?.session === session) {
      clearTimeout(full.timer);
      fullExportJob = null;
      set({ exporting: false });
    }
    if (peekJob?.session === session) {
      const peek = peekJob;
      peekJob = null;
      clearTimeout(peek.timer);
      peek.reject(new Error("历史已开始读取，对话摘要读取已取消"));
    }
  }

  function hasHistoryJob(session: string) {
    return exportJob?.session === session || fullExportJob?.session === session || peekJob?.session === session;
  }

  transport.onConn((conn) => {
    if (conn !== "ready" && conn !== "connecting") reset();
  });

  function consumeTranscript(v: any) {
    if (v.t === "transcript" && fullExportJob && v.session === fullExportJob.session) {
      fullExportJob.parts.push(String(v.text || ""));
      if (!v.done) return true;
      const job = fullExportJob;
      fullExportJob = null;
      clearTimeout(job.timer);
      set({ exporting: false });
      const conv: Partial<Session> = get().sessions.find((c) => c.id === job.session) || {};
      const title = displayTitle(conv.title, "未命名对话");
      const raw = job.parts.join("");
      void import("../export")
        .then(({ fullTranscriptToMarkdown, safeFileName }) => {
          const name = safeFileName(title) + (job.fmt === "raw" ? ".jsonl" : "（完整记录）.md");
          const content = job.fmt === "raw" ? raw : fullTranscriptToMarkdown(title, conv, raw);
          return invoke<string>("save_text", { name, text: content });
        })
        .then((p) => {
          if (p) get().localNote(`已导出到 ${p}`);
        })
        .catch((e: any) => get().localNote(`导出失败：${e?.message || e}`, "err"));
      return true;
    }
    return false;
  }

  function consumeHistory(v: any) {
    if (peekJob && v.session === peekJob.session && v.before == null) {
      // 摘要只取末尾，但服务器余下的导出页也要收完，不能当成首页画出来。
      if (peekJob.events.length < 160) peekJob.events = (v.events || []).concat(peekJob.events);
      if (v.more && v.events?.length) return true;
      const job = peekJob;
      peekJob = null;
      clearTimeout(job.timer);
      const conv: Partial<Session> = get().sessions.find((c) => c.id === job.session) || {};
      void import("../export")
        .then(({ exportToMarkdown }) => {
          const md = exportToMarkdown(displayTitle(conv.title, "未命名对话"), conv, job.events);
          job.resolve(md.length > 8000 ? md.slice(-8000) : md);
        })
        .catch(job.reject);
      return true;
    }
    if (exportJob && v.session === exportJob.session && v.before == null) {
      exportJob.events = (v.events || []).concat(exportJob.events);
      if (v.more && v.events?.length) return true;
      const job = exportJob;
      exportJob = null;
      clearTimeout(job.timer);
      set({ exporting: false });
      const conv: Partial<Session> = get().sessions.find((c) => c.id === job.session) || {};
      const title = displayTitle(conv.title, "未命名对话");
      void import("../export")
        .then(({ exportToHtml, exportToMarkdown, safeFileName }) => {
          if (job.fmt === "copy") {
            return navigator.clipboard
              .writeText(exportToMarkdown(title, conv, job.events))
              .then(() => get().localNote("已复制 Markdown 到剪贴板"));
          }
          const isHtml = job.fmt === "html";
          const name = safeFileName(title) + (isHtml ? ".html" : ".md");
          const text = isHtml ? exportToHtml(title, conv, job.events) : exportToMarkdown(title, conv, job.events);
          return invoke<string>("save_text", { name, text }).then((p) => {
            if (p) get().localNote(`已导出到 ${p}`);
          });
        })
        .catch((e: any) => get().localNote(`${job.fmt === "copy" ? "复制" : "导出"}失败：${e?.message || e}`, "err"));
      return true;
    }
    return false;
  }

  function consumeError(_session: string, _text: string) {
    // Session-scoped event errors have no request identity; they may belong to chat, not export.
    return false;
  }

  return { actions, consumeTranscript, consumeHistory, consumeError, reset, cancelForHistory, hasHistoryJob };
}
