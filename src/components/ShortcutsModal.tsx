// Cmd+/ 快捷键总表弹窗（能力 C）。
import { CloseIcon } from "./icons";
import { useEffect } from "react";
import { useC2 } from "../store";
import { IS_WIN, keys } from "../paths";

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: "导航与窗口",
    items: [
      ["⌘ K", "打开全局搜索面板"],
      ["⌘ I", "打开 / 关闭「需要我」收件箱"],
      ["⌘ ⇧ .", "跳到下一条需要处理的事项"],
      ["⌘ N", "开始新对话"],
      ["默认 ⌥⇧Space", "全局快捷输入条（设置 → 通用与权限里开启或改键）"],
      ["⌃ Tab", "切换到下一个对话"],
      ["⌃ ⇧ Tab", "切换到上一个对话"],
      ["⌘ J", "展开 / 收起右侧工作区面板"],
      ["⌘ \\", "开启 / 关闭双窗格分屏"],
      ["⌘ ,", "打开设置中心"],
      ["⌘ /", "打开 / 关闭此快捷键总表"],
      ["⌘ ;", "旁路提问（/btw）"],
      [IS_WIN ? "F5" : "⌘ R", "刷新界面"], // Windows 上输入框里的 Ctrl+R 是搜历史
    ],
  },
  {
    title: "对话与输入",
    items: [
      ["⌘ F", "在当前窗格的对话里查找"],
      ["⌃ O", "切换「对话 / 轨迹」显示模式"],
      ["Enter", "发送消息（中文输入法选词不误发）"],
      ["⇧ Enter", "输入换行"],
      ["⇧ Tab", "开关计划模式"],
      ["Esc", "停止正在生成的回答（连按两次）/ 取消编辑"],
      ["↑ / ↓", "在首尾行翻看历史发送记录"],
      ["⌃ R", "搜索历史发送记录"],
      ["/ · @ · ; · !", "命令技能 · 引用文件 · 片段 · 运行本机命令"],
    ],
  },
];

export function ShortcutsModal() {
  const open = useC2((s) => s.shortcutsOpen);
  const { setShortcutsOpen } = useC2.getState();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setShortcutsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setShortcutsOpen]);

  if (!open) return null;

  return (
    <div
      className="set-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setShortcutsOpen(false);
      }}
    >
      <div className="keys-modal" role="dialog" aria-modal="true" aria-label="键盘快捷键">
        <div className="set-top">
          <h2>键盘快捷键</h2>
          <button type="button" className="ghost icon" onClick={() => setShortcutsOpen(false)} aria-label="关闭">
            <CloseIcon />
          </button>
        </div>
        <div className="keys-grid">
          {GROUPS.map((g) => (
            <section key={g.title} className="keys-sec">
              <h3>{g.title}</h3>
              {g.items.map(([kbd, desc]) => (
                <div key={kbd} className="keys-row">
                  <span>{desc}</span>
                  <kbd>{keys(kbd)}</kbd>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
