import {
  CardIcon,
  ClockIcon,
  CloseIcon,
  CloudIcon,
  FileIcon,
  HistoryIcon,
  McpIcon,
  PackageIcon,
  PaletteIcon,
  SlidersIcon,
  SupportIcon,
  TerminalIcon,
  UserIcon,
  ZapIcon,
  type Icon,
} from "./icons";
import { useLayoutEffect, useRef } from "react";
import { isCoreMode } from "../bridge";
import { cloudOn, useC2, type SettingsTab } from "../store";
import { SchedulesTab } from "./CoreAuto";
import { useModalLayer } from "../modal-layer";
import { useHasDraft } from "../edit-drafts";
import { DraftDot } from "./DraftBar";
import { CloudTab, PluginsTab } from "./CloudSettings";
import { SubscriptionTab, SupportTab } from "./CloudBilling";
import { unreadOf, useBilling } from "../cloud/billing";
import { GeneralTab } from "./settings/GeneralTab";
import { AppearanceTab } from "./settings/AppearanceTab";
import { SnapshotsTab } from "./settings/SnapshotsTab";
import { ClaudeTab } from "./settings/ClaudeTab";
import { InstructionsTab } from "./settings/InstructionsTab";
import { McpTab } from "./settings/McpTab";
import { SnippetsTab } from "./settings/SnippetsTab";
import { AccountTab } from "./settings/AccountTab";

const TABS: { id: SettingsTab; label: string; group: string; icon: Icon }[] = [
  { id: "general", label: "通用与权限", group: "基本", icon: SlidersIcon },
  { id: "appearance", label: "外观与动效", group: "基本", icon: PaletteIcon },
  { id: "snapshots", label: "工作区快照", group: "基本", icon: HistoryIcon },
  { id: "claude", label: "Claude Code", group: "Claude", icon: TerminalIcon },
  { id: "instructions", label: "长期指令", group: "Claude", icon: FileIcon },
  { id: "snippets", label: "提示片段", group: "Claude", icon: ZapIcon },
  ...(isCoreMode ? [{ id: "schedules" as const, label: "定时任务", group: "Claude", icon: ClockIcon }] : []),
  { id: "mcp", label: "MCP 扩展", group: "扩展", icon: McpIcon },
  { id: "plugins", label: "插件", group: "扩展", icon: PackageIcon },
  { id: "cloud", label: "云端与登录", group: "账号", icon: CloudIcon },
  { id: "subscription", label: "订阅", group: "账号", icon: CardIcon },
  { id: "support", label: "支持", group: "账号", icon: SupportIcon },
  { id: "account", label: "账号与用量", group: "账号", icon: UserIcon },
];
/** 只有 C2 Cloud 才有的页 */
const CLOUD_TABS = new Set<SettingsTab>(["cloud", "plugins", "subscription", "support"]);

// ---- 设置中心主容器 ----
export function SettingsModal() {
  const tab = useC2((s) => s.settingsTab);
  const target = useC2((s) => s.settingsTarget);
  const cloud = useC2((s) => cloudOn(s));
  const { openSettings, closeSettings } = useC2.getState();
  const scrollRef = useRef<HTMLDivElement>(null);
  const supportOn = useBilling((b) => !!b.tickets?.on); // 服务器开了工单才有「支持」
  const unread = useBilling(unreadOf);
  const tabs = TABS.filter((t) => (cloud || !CLOUD_TABS.has(t.id)) && (t.id !== "support" || supportOn));

  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box || !tab || !target?.title) return;
    let found: HTMLElement | undefined;
    const locate = () => {
      const nodes = [...box.querySelectorAll<HTMLElement>(".set-t, h3, label")];
      const find = (wanted: string) =>
        nodes.find((el) => {
          const t = el.textContent?.trim() || "";
          return t === wanted || t.startsWith(wanted + "（");
        });
      const hit = find(target.title) ?? (target.fallback ? find(target.fallback) : undefined);
      if (!hit) return;
      const row = hit.closest<HTMLElement>(".set-row, .set-block, section") ?? hit;
      row.scrollIntoView({ block: "center" });
      row.setAttribute("data-set-found", "");
      found = row;
    };
    locate();
    if (found) return () => found?.removeAttribute("data-set-found");
    // 条件行可能在子页切换或偏好加载后才出现。只观察当前页，避免用户已经翻走后再抢位置。
    const observer = new MutationObserver(() => {
      locate();
      if (found) observer.disconnect();
    });
    observer.observe(box, { childList: true, subtree: true, characterData: true });
    const timer = window.setTimeout(() => observer.disconnect(), 3000);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      found?.removeAttribute("data-set-found");
    };
  }, [tab, target]);

  const modal = useRef<HTMLDivElement>(null);
  useModalLayer(modal, { open: !!tab, onEscape: closeSettings });
  const account = useC2((s) => s.prefs.active);
  const instDraft = useHasDraft(`${account}::inst`);
  const cloudMemoryDraft = useHasDraft(`${account}::mem::`);
  const mcpbDraft = useHasDraft("mcpb");

  if (!tab) return null;

  return (
    <div
      className="set-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeSettings();
      }}
    >
      <div ref={modal} className="set-modal" role="dialog" aria-modal="true" aria-label="设置中心">
        <aside className="set-nav">
          <div className="set-nav-title">设置</div>
          {[...new Set(tabs.map((t) => t.group))].map((g) => (
            <div key={g} className="set-nav-grp" role="group" aria-label={g}>
              <div className="set-nav-label" aria-hidden="true">
                {g}
              </div>
              {tabs
                .filter((t) => t.group === g)
                .map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={"set-nav-item" + (tab === t.id ? " cur" : "")}
                    aria-current={tab === t.id ? "page" : undefined}
                    onClick={() => openSettings(t.id)}
                  >
                    <t.icon />
                    {t.label}
                    {t.id === "support" && unread > 0 ? ` (${unread})` : ""}
                    {t.id === "instructions" && instDraft && <DraftDot />}
                    {t.id === "mcp" && mcpbDraft && <DraftDot />}
                    {t.id === "cloud" && cloudMemoryDraft && <DraftDot />}
                  </button>
                ))}
            </div>
          ))}
        </aside>
        <section className="set-main">
          <header className="set-top">
            <h2>{TABS.find((t) => t.id === tab)?.label}</h2>
            <button type="button" className="ghost icon" onClick={closeSettings} aria-label="关闭设置">
              <CloseIcon />
            </button>
          </header>
          <div className="set-scroll" key={tab} ref={scrollRef}>
            {tab === "general" && <GeneralTab />}
            {tab === "appearance" && <AppearanceTab />}
            {tab === "snapshots" && <SnapshotsTab />}
            {tab === "claude" && <ClaudeTab />}
            {tab === "instructions" && <InstructionsTab />}
            {tab === "mcp" && <McpTab />}
            {tab === "snippets" && <SnippetsTab />}
            {isCoreMode && tab === "schedules" && <SchedulesTab />}
            {cloud && tab === "cloud" && <CloudTab />}
            {cloud && tab === "plugins" && <PluginsTab />}
            {cloud && tab === "subscription" && <SubscriptionTab />}
            {cloud && tab === "support" && <SupportTab />}
            {tab === "account" && <AccountTab />}
          </div>
        </section>
      </div>
    </div>
  );
}
