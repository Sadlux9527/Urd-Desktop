// 核心给鼠标键盘每一步写的英文说明（官方 crates/core/src/desktop.rs 的 summary）翻成中文。
// 要打的字、要放进剪贴板的字原样保留（核心不转义，里面可以有换行和引号），确认卡片上要让人看清。
// 认不出的原样返回。
const DIR: Record<string, string> = { up: "向上", down: "向下", left: "向左", right: "向右" };
const NUM = String.raw`(-?\d+)`;
const HOW: Record<string, string> = { click: "点击", "double-click": "双击", "right-click": "右键点击" };
// 核心把 AX/UIA 的角色转成小写英文（plain_role），常见的翻一下，其余原样
const ROLE: Record<string, string> = {
  button: "按钮",
  link: "链接",
  text: "文字",
  "text field": "输入框",
  "text area": "文本框",
  "search field": "搜索框",
  "secure text field": "密码框",
  "check box": "复选框",
  "radio button": "单选按钮",
  "pop up button": "下拉按钮",
  "combo box": "下拉框",
  "menu item": "菜单项",
  "menu bar item": "菜单",
  "menu button": "菜单按钮",
  tab: "标签",
  "tab item": "标签",
  "list item": "列表项",
  cell: "单元格",
  row: "行",
  image: "图片",
  document: "文档",
};
const role = (r: string) => ROLE[r] ?? ` ${r}`;

export function desktopText(raw: string): string {
  let m = raw.match(new RegExp(String.raw`^(click|double-click|right-click) at ${NUM}, ${NUM}$`));
  if (m) return `${HOW[m[1]]} ${m[2]}, ${m[3]}`;
  // 按 desktop_read 的编号点（0.1.60）：`click button "Save" in TextEdit`、`click text field in Notes`、读不到时 `click [n]`
  m = raw.match(/^(click|double-click|right-click) ([a-z][a-z ]*) "([\s\S]*)" in ([\s\S]+)$/);
  if (m) return `${HOW[m[1]]} ${m[4]} 里的${role(m[2])}“${m[3]}”`;
  m = raw.match(/^(click|double-click|right-click) ([a-z][a-z ]*) in ([\s\S]+)$/);
  if (m) return `${HOW[m[1]]} ${m[3]} 里的${role(m[2])}`;
  m = raw.match(/^(click|double-click|right-click) \[(\d+)\]$/);
  if (m) return `${HOW[m[1]]}控件 [${m[2]}]`;
  m = raw.match(/^type "([\s\S]*)"$/);
  if (m) return `输入“${m[1]}”`;
  m = raw.match(/^press (.+)$/);
  if (m) return `按键 ${m[1]}`;
  m = raw.match(new RegExp(String.raw`^scroll (up|down|left|right) at ${NUM}, ${NUM}$`));
  if (m) return `在 ${m[2]}, ${m[3]} ${DIR[m[1]]}滚动`;
  m = raw.match(/^bring ([\s\S]+) to the front$/);
  if (m) return `切换到 ${m[1]}`;
  m = raw.match(/^put "([\s\S]*)" on the clipboard$/);
  if (m) return `把“${m[1]}”放进剪贴板`;
  if (raw === "read the clipboard") return "读取剪贴板";
  return raw;
}
