// ⌘K 全局搜索用的设置项静态清单：名称须与对应设置页里的真实文案一致（有测试防止过期）。
import type { SettingsTab } from "./store/types";

export type AppearanceSubTab = "theme" | "type" | "home" | "side" | "chat";

export interface SettingIndexItem {
  /** 设置页里显示的准确名称 */
  title: string;
  /** 常见叫法 / 别名 */
  aliases: string[];
  /** 所在设置页 */
  tab: SettingsTab;
  /** 所在设置页的名称 */
  tabLabel: string;
  /** 外观与动效页里的子分类 */
  sub?: AppearanceSubTab;
  /** 仅在 C2 Cloud 开启时显示 */
  cloudOnly?: boolean;
  /** 仅在内置核心下显示 */
  coreOnly?: boolean;
  /** 仅在桌面壳下显示 */
  shellOnly?: boolean;
  /** 仅在核心能用鼠标键盘的平台（macOS、Windows）显示 */
  desktopOnly?: boolean;
  /** 整页的结果：只打开那一页，页里没有同名的一项可指 */
  page?: boolean;
  /** 本项被条件隐藏时，滚动定位退回到的标题（如天鹅隐藏时的「天鹅」区块） */
  fallback?: string;
}

export const SETTINGS_INDEX: SettingIndexItem[] = [
  // 通用与权限
  {
    title: "执行前确认方式",
    aliases: ["权限", "权限确认", "自动同意", "跳过确认", "全确认", "安全", "consent"],
    tab: "general",
    tabLabel: "通用与权限",
  },
  { title: "写文件仅限项目文件夹", aliases: ["权限", "目录限制", "安全"], tab: "general", tabLabel: "通用与权限" },
  { title: "允许本机工具访问网络", aliases: ["联网", "网络权限", "本机联网"], tab: "general", tabLabel: "通用与权限" },
  {
    title: "让 Claude 使用鼠标和键盘",
    aliases: ["桌面控制", "鼠标", "键盘"],
    tab: "general",
    tabLabel: "通用与权限",
    desktopOnly: true,
  },
  {
    title: "思考过程显示",
    aliases: ["思考", "思维链", "折叠思考", "逐步", "连续", "thinking"],
    tab: "general",
    tabLabel: "通用与权限",
  },
  { title: "消息导航位置", aliases: ["轮次刻度", "导航", "目录"], tab: "general", tabLabel: "通用与权限" },
  {
    title: "默认外部编辑器",
    aliases: ["编辑器", "VS Code", "Cursor", "Zed", "Windsurf", "IDEA", "editor"],
    tab: "general",
    tabLabel: "通用与权限",
  },
  {
    title: "终端命令 urd",
    aliases: ["cli", "命令行", "终端", "PATH", "urd"],
    tab: "general",
    tabLabel: "通用与权限",
    shellOnly: true,
  },
  {
    title: "关闭窗口后保持运行",
    aliases: ["关窗口后继续运行", "后台运行", "常驻", "托盘", "keep running"],
    tab: "general",
    tabLabel: "通用与权限",
  },
  {
    title: "全局快捷输入条",
    aliases: ["快速输入", "全局快捷键", "热键", "quick entry"],
    tab: "general",
    tabLabel: "通用与权限",
    shellOnly: true,
  },
  {
    title: "运行本机任务时阻止休眠",
    aliases: ["防睡眠", "休眠", "保持唤醒", "keep awake"],
    tab: "general",
    tabLabel: "通用与权限",
    shellOnly: true,
  },
  {
    title: "后台系统通知",
    aliases: ["通知", "提醒", "桌面通知", "系统通知", "notification"],
    tab: "general",
    tabLabel: "通用与权限",
  },
  {
    title: "额度快用完时提醒",
    aliases: ["额度", "用量", "限额", "quota", "80%", "95%"],
    tab: "general",
    tabLabel: "通用与权限",
  },
  {
    title: "提示音音量",
    aliases: ["提示音", "声音", "音效", "铃声", "静音", "sound"],
    tab: "general",
    tabLabel: "通用与权限",
  },
  {
    title: "天鹅位置",
    aliases: ["天鹅", "吉祥物", "宠物", "隐藏天鹅", "mascot"],
    tab: "general",
    tabLabel: "通用与权限",
  },
  {
    title: "天鹅头顶像素气泡",
    aliases: ["天鹅", "天鹅气泡", "吉祥物", "气泡", "额度气泡", "mascot"],
    tab: "general",
    tabLabel: "通用与权限",
    fallback: "天鹅",
  },
  {
    title: "Urd 版本",
    aliases: ["检查更新", "更新", "升级", "版本", "update"],
    tab: "general",
    tabLabel: "通用与权限",
    shellOnly: true,
  },

  // 外观与动效
  {
    title: "外观模式",
    aliases: ["深色", "浅色", "暗黑", "夜间", "主题", "跟随系统", "dark", "light"],
    tab: "appearance",
    tabLabel: "外观与动效",
    sub: "theme",
  },
  {
    title: "配色方案",
    aliases: ["配色", "主题", "颜色", "皮肤", "Urd", "Claude", "palette", "theme"],
    tab: "appearance",
    tabLabel: "外观与动效",
    sub: "theme",
  },
  {
    title: "字体",
    aliases: ["正文字体", "界面字体", "代码字体", "衬线", "无衬线", "宋体", "font"],
    tab: "appearance",
    tabLabel: "外观与动效",
    sub: "type",
  },
  {
    title: "页面缩放",
    aliases: ["缩放", "放大", "缩小", "比例", "zoom"],
    tab: "appearance",
    tabLabel: "外观与动效",
    sub: "type",
  },
  {
    title: "界面字号",
    aliases: ["字号", "字体大小", "文字大小", "font size"],
    tab: "appearance",
    tabLabel: "外观与动效",
    sub: "type",
  },
  {
    title: "动效档位",
    aliases: ["动画", "减弱动效", "motion"],
    tab: "appearance",
    tabLabel: "外观与动效",
    sub: "home",
  },
  {
    title: "对话宽度",
    aliases: ["文字宽度", "留白", "窄", "宽", "铺满"],
    tab: "appearance",
    tabLabel: "外观与动效",
    sub: "chat",
  },
  {
    title: "输入框 Markdown 与公式实时预览",
    aliases: ["Markdown 预览", "公式预览", "实时预览", "markdown"],
    tab: "appearance",
    tabLabel: "外观与动效",
    sub: "chat",
  },

  // 其他设置页
  {
    title: "工作区快照",
    aliases: ["快照", "还原", "恢复点", "磁盘", "snapshot"],
    tab: "snapshots",
    tabLabel: "工作区快照",
    page: true,
  },
  {
    title: "长期指令",
    aliases: ["CLAUDE.md", "全局指令", "系统提示", "memory", "instructions"],
    tab: "instructions",
    tabLabel: "长期指令",
    page: true,
  },
  {
    title: "提示片段",
    aliases: ["常用片段", "快捷短语", "分号", "模板", "snippet"],
    tab: "snippets",
    tabLabel: "提示片段",
    page: true,
  },
  {
    title: "定时任务",
    aliases: ["定时", "计划任务", "自动执行", "cron", "schedule"],
    tab: "schedules",
    tabLabel: "定时任务",
    coreOnly: true,
    page: true,
  },
  {
    title: "本机 MCP 服务器",
    aliases: ["MCP", "MCP 扩展", "工具服务器", "扩展"],
    tab: "mcp",
    tabLabel: "MCP 扩展",
    page: true,
  },
  {
    title: "插件",
    aliases: ["官方插件", "插件目录", "扩展插件", "plugin"],
    tab: "plugins",
    tabLabel: "插件",
    cloudOnly: true,
    page: true,
  },
  {
    title: "代理",
    aliases: ["网络代理", "HTTP 代理", "SOCKS", "翻墙", "proxy"],
    tab: "account",
    tabLabel: "账号与用量",
    coreOnly: true,
  },
];
