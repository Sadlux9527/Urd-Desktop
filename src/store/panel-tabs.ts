export const PANEL_TABS = [
  "changes",
  "files",
  "output",
  "terminal",
  "preview",
  "artifacts",
  "tasks",
  "details",
] as const;
export type PanelTab = (typeof PANEL_TABS)[number];
/** 启动时面板上开着哪些标签。没存过的（新装、从老版本升上来）是改动、文件，加上上次停着的那个 */
export function openTabs(o: { panelTabs?: unknown; panelTab?: unknown }): PanelTab[] {
  const want = Array.isArray(o.panelTabs) ? o.panelTabs : ["changes", "files", o.panelTab];
  return [...new Set(want)].filter((t) => PANEL_TABS.includes(t as PanelTab)) as PanelTab[];
}
