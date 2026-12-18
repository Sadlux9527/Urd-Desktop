import type { Prefs } from "./store";

export type PrefKey =
  | "consent"
  | "denyAsk"
  | "writesInFolder"
  | "net"
  | "hooks"
  | "keepRunning"
  | "askFirst"
  | "filesPlace"
  | "exportWork"
  | "editor"
  | "snippets"
  | "desktop";
export const KERNEL_CMD: { [K in PrefKey]?: (v: Prefs[K]) => [cmd: string, args: Record<string, unknown>] } = {
  consent: (mode) => ["set_consent", { mode }],
  denyAsk: (on) => ["set_consent_deny", { on }],
  writesInFolder: (on) => ["set_writes_in_folder", { on }],
  net: (allowed) => ["set_network", { allowed }],
  hooks: (on) => ["set_hooks", { on }],
  keepRunning: (on) => ["set_keep_running", { on }],
  desktop: (on) => ["set_desktop", { on }],
};

/** 官方存的设置里这边也能改的几项，补上默认值 */
export const officialPrefs = (p: any): Pick<Prefs, PrefKey> => ({
  snippets: (Array.isArray(p.snippets) ? p.snippets : []).filter(
    (x: any) => x && typeof x.n === "string" && typeof x.v === "string" && x.n && x.v,
  ),
  editor: String(p.editor || "vscode"),
  consent: p.consent === "exec" || p.consent === "all" ? p.consent : "skip",
  denyAsk: !!p.denyAsk,
  writesInFolder: !!p.writesInFolder,
  net: p.net !== false,
  hooks: !!p.hooks,
  keepRunning: !!p.keepRunning,
  askFirst: !!p.askFirst,
  filesPlace: p.filesPlace === "cloud" ? "cloud" : p.filesPlace === "pc" ? "pc" : "",
  exportWork: !!p.exportWork,
  desktop: p.desktop !== false,
});
