// 收起后的 52px 快捷图标轨（从 Sidebar.tsx 拆出；读取统一 useUiPrefs 与 useTheme）。
import {
  ClockIcon,
  FolderPlusIcon,
  KeyboardIcon,
  PlusIcon,
  ProjectIcon,
  SearchIcon,
  SettingsIcon,
  ZapIcon,
} from "./icons";
import { UrdMark } from "./Brand";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode } from "../bridge";
import { useProject } from "../project/store";
import { folderOf, useC2 } from "../store";
import { useUiPrefs } from "../ui-prefs";
import { useTheme } from "../theme";
import { keys } from "../paths";
import { isHandedTask } from "../cloud/subtasks";

export function SidebarRail({
  onExpand,
  onPeekEnter,
  onPeekLeave,
}: {
  onExpand: () => void;
  onPeekEnter?: () => void;
  onPeekLeave?: () => void;
}) {
  const entries = useUiPrefs((s) => s.sidebarEntries);
  const { unreadCount, awaitingCount, runningCount } = useC2(
    useShallow((s) => ({
      // 别的对话交来的任务在侧栏里收着，未读只在「子任务」行上数，这里不算
      unreadCount: s.sessions.reduce(
        (n, c) => n + (s.unreadSessions[c.id] && c.id !== s.current && !isHandedTask(c.title) ? 1 : 0),
        0,
      ),
      awaitingCount: Object.keys(s.awaitingSessions).length + (s.consents.length > 0 ? 1 : 0),
      runningCount: s.sessions.reduce((n, c) => n + (c.running ? 1 : 0), 0),
    })),
  );
  const curFolder = useC2(folderOf);
  const { newChat, openSearch, setShortcutsOpen, openSettings, pickWorkspace } = useC2.getState();
  const brandTheme = useTheme();
  const brandMode = brandTheme.brandMode || "default";

  return (
    <aside className="side-rail" aria-label="收起的侧栏快捷轨">
      <div className="side-rail-top">
        {brandMode !== "hidden" && (
          <button
            type="button"
            className="rail-btn rail-brand"
            onClick={onExpand}
            title="展开侧栏"
            aria-label="展开侧栏"
          >
            {brandMode === "custom" && brandTheme.brandIcon ? (
              <img className="brand-custom-img" src={brandTheme.brandIcon} alt="" />
            ) : (
              <UrdMark />
            )}
          </button>
        )}
        <button
          type="button"
          className="rail-btn"
          onClick={newChat}
          title={keys("新对话（Cmd+N）")}
          aria-label="新对话"
        >
          <PlusIcon size={17} />
        </button>
        {entries.search && (
          <button
            type="button"
            className="rail-btn"
            onClick={() => openSearch("all")}
            title={keys("搜索（Cmd+K）")}
            aria-label="搜索"
          >
            <SearchIcon />
          </button>
        )}
        {entries.skills && (
          <button
            type="button"
            className="rail-btn"
            onClick={() => openSearch("skills")}
            title="技能与命令"
            aria-label="技能与命令"
          >
            <ZapIcon />
          </button>
        )}
        {entries.shortcuts && (
          <button
            type="button"
            className="rail-btn"
            onClick={() => setShortcutsOpen(true)}
            title={keys("快捷键（Cmd+/）")}
            aria-label="快捷键"
          >
            <KeyboardIcon />
          </button>
        )}
        {entries.project && curFolder && (
          <button
            type="button"
            className="rail-btn"
            onClick={() => useProject.getState().openPage(curFolder)}
            title="项目资料"
            aria-label="项目资料"
          >
            <ProjectIcon />
          </button>
        )}
        {isCoreMode && entries.schedules && (
          <button
            type="button"
            className="rail-btn"
            onClick={() => openSettings("schedules")}
            title="定时任务"
            aria-label="定时任务"
          >
            <ClockIcon />
          </button>
        )}
        <button
          type="button"
          className="rail-btn"
          onClick={() => void pickWorkspace()}
          title="添加工作区…"
          aria-label="添加工作区"
        >
          <FolderPlusIcon />
        </button>
      </div>
      <div
        className="side-rail-mid"
        onPointerEnter={onPeekEnter}
        onPointerLeave={onPeekLeave}
        onClick={onExpand}
        title="点击展开侧栏"
      >
        {awaitingCount > 0 ? (
          <span className="st-dot st-await" title="有对话等待你的确认" />
        ) : runningCount > 0 ? (
          <span className="run" title={`${runningCount} 个对话运行中`} />
        ) : unreadCount > 0 ? (
          <span className="st-dot st-unread" title={`${unreadCount} 个对话有新回复`} />
        ) : null}
      </div>
      <div className="side-rail-foot">
        <button
          type="button"
          className="rail-btn"
          onClick={() => openSettings("general")}
          title={keys("设置中心（Cmd+,）")}
          aria-label="设置中心"
        >
          <SettingsIcon />
        </button>
      </div>
    </aside>
  );
}
