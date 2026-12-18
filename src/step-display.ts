import { json } from "./cloud/steps";
import { previewSnapshot, tabLabel } from "./preview";

// ---- 工具调用的一行说明（原版 toolLine 的中文） ----
export function toolLine(raw: string) {
  const m = raw.match(/^([\w-]+)\(([\s\S]*)\)$/);
  if (!m) return raw;
  const a = json(m[2]);
  if (m[1].includes("__")) {
    const parts = m[1].split("__");
    const tool = parts[parts.length - 1];
    const srv = parts.slice(0, -1).join("__");
    if (
      /(?:^|__)(?:c2[_-]preview|device)$/i.test(srv) &&
      /^preview_(?:tabs|console|snapshot|text|click|fill|eval)$/.test(tool)
    ) {
      const hit = typeof a.tabId === "string" ? previewSnapshot().tabs.find((t) => t.id === a.tabId) : undefined;
      const tab = hit
        ? `${tabLabel(hit)} (${hit.url.replace(/^https?:\/\//, "")})`
        : a.tabId
          ? `标签 ${a.tabId}`
          : "当前项目预览标签";
      if (tool === "preview_tabs") return "读取预览：标签列表";
      if (tool === "preview_console") return `读取预览控制台（${tab}）`;
      if (tool === "preview_snapshot")
        return a.selector ? `读取预览截图（${tab} · ${a.selector}）` : `读取预览截图（${tab}）`;
      if (tool === "preview_text") return `读取预览页面文字（${tab}）`;
      if (tool === "preview_click") return `在预览里点击 ${a.selector ?? ""}（${tab}）`;
      if (tool === "preview_fill") return `在预览里填写 ${a.selector ?? ""}（${tab}）`;
      if (tool === "preview_eval") {
        const code = typeof a.code === "string" ? a.code.replace(/\s+/g, " ").trim() : "";
        return `在预览里执行 JS：${code.length > 60 ? code.slice(0, 60) + "…" : code}（${tab}）`;
      }
    }
    return `MCP ${srv}：${tool}`;
  }
  const p = a.path || "";
  switch (m[1]) {
    case "desktop_apps":
      return "查看打开的窗口";
    case "desktop_read":
      return `读取${a.app ? ` ${a.app} 的` : "窗口里的"}控件${a.find ? `（找“${a.find}”）` : ""}`;
    case "desktop_click": {
      const how = a.button === "right" ? "右键点击" : a.double ? "双击" : "点击";
      return a.ref != null ? `${how}控件 [${a.ref}]` : `${how} ${Math.round(a.x || 0)},${Math.round(a.y || 0)}`;
    }
    case "desktop_type":
      return `输入“${String(a.text || "").slice(0, 40)}”`;
    case "desktop_key":
      return `按键 ${a.keys || ""}`;
    case "desktop_scroll":
      return `${({ up: "向上", left: "向左", right: "向右" } as Record<string, string>)[a.direction] || "向下"}滚动`;
    case "desktop_focus":
      return `切换到 ${a.app || ""}`;
    case "desktop_clipboard":
      return a.text != null ? "写入剪贴板" : "读取剪贴板";
    case "fs_read":
      return a.offset ? `读取 ${p}（从第 ${a.offset} 行）` : `读取 ${p}`;
    case "fs_edit":
      return `修改 ${p}`;
    case "fs_write":
      return `写入 ${p}`;
    case "fs_search":
      return p ? `在 ${p} 中搜索“${a.pattern || ""}”` : `搜索“${a.pattern || ""}”`;
    case "fs_glob":
      return p ? `在 ${p} 中查找文件 ${a.pattern || ""}` : `查找文件 ${a.pattern || ""}`;
    case "fs_list":
      return `列出 ${p || "."}`;
    case "exec":
      return `${a.background ? "后台运行" : "运行"} ${a.command || [a.cmd].concat(a.args || []).join(" ")}`;
    case "read_bytes":
      return `查看 ${p}`;
    case "browser_open":
      return `打开网页 ${a.url || ""}`;
    case "browser_read":
      return a.scroll ? "滚动并读取网页" : "读取网页";
    case "browser_click":
      return `点击网页元素 [${a.ref}]`;
    case "browser_type":
      return `在 [${a.ref}] 输入“${String(a.text || "").slice(0, 40)}”`;
    case "browser_screenshot":
      return "网页截图";
    case "browser_close":
      return "关闭浏览器";
    case "screen_capture":
      return "查看屏幕";
    case "job_output":
      return `查看后台任务 ${a.job}`;
    case "job_kill":
      return `停止后台任务 ${a.job}`;
    default:
      return m[1];
  }
}

export function toolKind(name: string) {
  return /^fs_(read|list|search|glob)$|^read_bytes$/.test(name)
    ? "read"
    : /^fs_(edit|write)$/.test(name)
      ? "edit"
      : /^(exec|job_)/.test(name)
        ? "run"
        : /^browser_/.test(name)
          ? "web"
          : /^desktop_/.test(name)
            ? "desktop"
            : name === "screen_capture"
              ? "screen"
              : name.includes("__")
                ? "mcp"
                : "other";
}
