import { expect, test } from "vitest";
import { displayTitle, listTitle, titleFromItems } from "../../src/title";

test.each([
  // 附件：有正文显示正文，没有就显示文件名；标签会被截断在任何地方
  ['<c2-attachment name="修改说明-第二版.pptx" type="pptx" path="/Users/me/x.pptx">', "修改说明-第二版.pptx"],
  ['<c2-attachment name="修改说明-第二版.pptx" type="pptx" path="/Users/me/doc', "修改说明-第二版.pptx"],
  ['<c2-attachment name="很长很长的文件名被截', "很长很长的文件名被截"],
  ['<c2-attachment name="a &amp; b &quot;x&quot;.pdf" type="pdf">第一页</c2-attachment>', 'a & b "x".pdf'],
  ['<c2-attachment name="a>b.md" type="text">正文\n</c2-attachment>\n\n帮我改一下', "帮我改一下"],
  [
    '<c2-attachment name="a.md">1</c2-attachment>\n<c2-attachment name="b.md">2</c2-attachment>\n对比这两份',
    "对比这两份",
  ],
  ['<c2-attachment name="a.md">1</c2-attachment>\n<c2-attachment name="b.m', "a.md"],
  ['<c2-attachment name="a.md">1</c2-attachment>\n/Users/me/work/b.md 也看看', "b.md 也看看"],
  ["<c2-attachment ", "<c2-attachment"],
  // 路径
  ["/Users/me/work/shop/docs/接续提示词.md 你来接着做", "接续提示词.md 你来接着做"],
  ["/Users/me/work/我的 方案.md 看看", "我的 方案.md 看看"],
  ["/Users/me/shop 里的 src/a.ts 报错", "shop 里的 src/a.ts 报错"],
  ["/Users/me/shop/ 看看这个项目", "shop/ 看看这个项目"],
  ["C:\\Users\\me\\docs\\方案.md 你觉得呢", "方案.md 你觉得呢"],
  ["C:/Users/me/docs/方案.md 你觉得呢", "方案.md 你觉得呢"],
  ["@电池组二维码标签方案.md 你觉得怎么样", "电池组二维码标签方案.md 你觉得怎么样"],
  ["@src/components/a.tsx 报错", "a.tsx 报错"],
  ['@"my docs/新 方案.md" 看看', "新 方案.md 看看"],
  ['"/Users/me/my docs/新 方案.md" 看看', "新 方案.md 看看"],
  // 只发了图片：服务器的标题就一个 🖼
  ["🖼", "图片"],
  ["🖼️", "图片"],
  ["🖼 这张图哪里不对", "🖼 这张图哪里不对"],
  // 认不出的原样
  ["首页加载慢，看看原因", "首页加载慢，看看原因"],
  ["/goal 把测试修好", "/goal 把测试修好"],
  ["@小王 说的那个问题", "@小王 说的那个问题"],
  ['"引用一句话" 是什么意思', '"引用一句话" 是什么意思'],
  ["https://example.com/a/b 打不开", "https://example.com/a/b 打不开"],
  ["", "（无标题）"],
  [null, "（无标题）"],
])("%s", (raw, shown) => {
  expect(displayTitle(raw)).toBe(shown);
});

// 别的对话交来的任务：服务器把标题截到 60 个字，只剩英文开头
test.each([
  ["(A task handed to you by Claude, from another conversation o", "Claude 交来的任务"],
  ["(A review asked of you by Claude, from another conversation ", "Claude 请你复核"],
  ["(A task handed to you by ChatGPT, from another conversation ", "ChatGPT 交来的任务"],
  ["(A task handed to you by Gemini, from another conversation of this user. Do it here) 审一下", "Gemini 交来的任务"],
  // 截在认得出之前、改过名的、普通的：照 displayTitle
  ["(A task handed to you by Claude", "(A task handed to you by Claude"],
  ["(A task) 帮我看看", "(A task) 帮我看看"],
  ["/Users/me/work/a.md 看看", "a.md 看看"],
  [null, "（无标题）"],
])("listTitle %s", (raw, shown) => {
  expect(listTitle(raw)).toBe(shown);
});

const user = (text: string) => ({ k: "user", id: 1, text, at: 0 }) as const;
const ai = (text: string) => ({ k: "ai", id: 2, text, streaming: false, at: 0 }) as const;
test.each([
  [
    "只发图：用第一段回复的头一句",
    [user(""), ai("我正在核查全球站**后台**有没有这篇文章。现在先登录。")],
    "我正在核查全球站后台有没有这篇文章",
  ],
  ["图后面补了一句话：用那句话", [user(""), user("看看这个报错"), ai("好的。")], "看看这个报错"],
  [
    "网址和文件名里的点不断句",
    [user(""), ai("absen.com 的 [首页](https://absen.com) 打不开")],
    "absen.com 的 首页 打不开",
  ],
  ["太长就截断", [user(""), ai("长".repeat(80))], "长".repeat(40) + "…"],
  ["还没有回复", [user("")], ""],
])("%s", (_name, items, title) => {
  expect(titleFromItems(items)).toBe(title);
});
