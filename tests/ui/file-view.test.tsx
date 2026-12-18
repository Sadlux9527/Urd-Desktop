// 右侧文件页：看各种文件、改文件。文件在假硬盘上，解析和显示都是真的。
import { conv, history, list, push, show } from "./mount";
import * as XLSX from "xlsx";
import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Chat } from "../../src/components/Chat";
import { RightPanel } from "../../src/components/Panel";
import { draftRels, setDraft } from "../../src/file-save";
import * as native from "../../src/native";
import { useC2 } from "../../src/store";
import { put, reads, textOf, useDisk } from "./disk";
import { docx, png, pptx, textPdf, xlsx } from "./samples";

const st = () => useC2.getState();
const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });

beforeEach(async () => {
  useDisk();
  for (const r of draftRels("/work")) setDraft("/work", r, null);
  await list(conv("a", "甲", { folder: "/work", on_computer: true }));
  st().open("a");
  st().setPanel(true);
  st().setPanelTab("files");
});
/** 打开项目里的一个文件 */
const open = async (rel: string, line?: number) => {
  await show(<RightPanel />);
  await st().openPanelFile(rel, line);
};

test("编辑：没保存的改动留着，再打开接着改，保存写进文件", async () => {
  put("/work/a.txt", "一\n二\n");
  await open("a.txt");
  await userEvent.click(button("编辑"));
  const area = page.getByRole("textbox", { name: "编辑 a.txt" });
  await userEvent.fill(area, "一\n三\n");
  await userEvent.click(button("返回"));
  await expect.element(page.getByText("未保存")).toBeVisible();
  await userEvent.click(page.getByText("a.txt"));
  await expect.element(area).toHaveValue("一\n三\n");
  await userEvent.click(button("保存"));
  await expect.poll(() => textOf("/work/a.txt")).toBe("一\n三\n");
  await userEvent.click(button("完成"));
  await expect.element(page.getByText("三", { exact: true })).toBeVisible();
});

test("编辑期间文件被改了：先问，不直接盖掉", async () => {
  put("/work/a.txt", "旧");
  await open("a.txt");
  await userEvent.click(button("编辑"));
  const area = page.getByRole("textbox", { name: "编辑 a.txt" });
  await userEvent.fill(area, "我改的");
  put("/work/a.txt", "Claude 改的");
  await userEvent.click(button("保存"));
  await expect.element(page.getByText(/在你编辑期间被改过/)).toBeVisible();
  expect(textOf("/work/a.txt")).toBe("Claude 改的");
});

// ---- 各种文件 ----
const text = (t: string | RegExp) => page.getByText(t, { exact: typeof t === "string" });
const scroller = () => document.querySelector<HTMLElement>(".fv-scroll")!;
const drawn = () =>
  [...document.querySelectorAll<HTMLCanvasElement>(".fv-page canvas")].filter((c) => c.width > 0).length;
const pages = (n: number, word = "Page") => textPdf(Array.from({ length: n }, (_, i) => `${word} ${i + 1}`));
/** Claude 改了一个文件 */
const claudeEdits = (path: string) =>
  push("c2ly-activity", { tool: "fs_write", path, old: "", new: "x", ok: true, at: Date.now(), root: "/work" });

test("PDF：文字能选，滚到哪画到哪，离远了就放掉", async () => {
  put("/work/合同.pdf", pages(40));
  await open("合同.pdf");
  await expect.element(text("Page 1")).toBeVisible();
  getSelection()!.selectAllChildren(text("Page 1").element());
  expect(getSelection()!.toString()).toBe("Page 1");
  await expect.poll(drawn).toBeGreaterThan(0);
  expect(drawn()).toBeLessThan(8);
  await expect.element(text("1 / 40")).toBeVisible();
  scroller().scrollTop = scroller().scrollHeight;
  await expect.element(text("Page 40")).toBeVisible();
  await expect.element(text("40 / 40")).toBeVisible();
  await expect.element(text("Page 1")).not.toBeInTheDocument();
  expect(drawn()).toBeLessThan(8);
});

test("看着一份 PDF 时在输入框加另一份，两边都正常", async () => {
  put("/work/看.pdf", pages(30));
  put("/u/附.pdf", pages(2, "Other"));
  await open("看.pdf");
  await expect.element(text("Page 1")).toBeVisible();
  expect((await native.pdfInfo("/u/附.pdf", { text: true })).pages[1].text).toContain("Other 2");
  scroller().scrollTop = scroller().scrollHeight;
  await expect.element(text("Page 30")).toBeVisible();
  expect((await native.pdfInfo("/u/附.pdf", { text: true })).pageCount).toBe(2);
});

test("Word：排好版的正文", async () => {
  put("/work/合同.docx", docx("采购合同", "三万元"));
  await open("合同.docx");
  await expect.element(page.getByRole("heading", { name: "采购合同" })).toBeVisible();
  expect(getComputedStyle(text("三万元").element()).fontWeight).toMatch(/[6-9]00/);
});

test("Excel：切工作表，点单元格看公式", async () => {
  put(
    "/work/账.xlsx",
    xlsx(
      {
        一月: [
          ["项目", "金额"],
          ["房租", 3000],
          ["合计", 3000],
        ],
        二月: [["水电", 120]],
      },
      { B3: "SUM(B2:B2)" },
    ),
  );
  await open("账.xlsx");
  await expect.element(page.getByRole("cell", { name: "房租" })).toBeVisible();
  await userEvent.click(page.getByRole("cell", { name: "3000" }).last());
  await expect.element(text("=SUM(B2:B2)")).toBeVisible();
  await userEvent.click(page.getByRole("tab", { name: "二月" }));
  await expect.element(page.getByRole("cell", { name: "水电" })).toBeVisible();
  await expect.element(page.getByRole("cell", { name: "房租" })).not.toBeInTheDocument();
});

test("表格里合并的单元格占满它的范围，后面的格子不串位", async () => {
  const bytes = xlsx({
    表: [
      ["标题", "", "右"],
      ["", "", "下"],
      ["甲", "乙", "丙"],
    ],
  });
  const wb = XLSX.read(bytes, { type: "array" });
  wb.Sheets["表"]["!merges"] = [XLSX.utils.decode_range("A1:B2")];
  put("/work/合并.xlsx", new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" })));
  await open("合并.xlsx");
  const cell = (n: string) => page.getByRole("cell", { name: n, exact: true }).element().getBoundingClientRect();
  await expect.element(page.getByRole("cell", { name: "标题" })).toBeVisible();
  expect(Math.round(cell("标题").right)).toBe(Math.round(cell("乙").right));
  expect(Math.round(cell("下").left)).toBe(Math.round(cell("丙").left));
});

test("几万行的 CSV：只画看得见的几段，滚到哪都有", async () => {
  put("/work/大.csv", "编号,名字\n" + Array.from({ length: 20_000 }, (_, i) => `${i + 1},第${i + 1}个`).join("\n"));
  await open("大.csv");
  const drawn = () => document.querySelectorAll(".fv-sheet tbody th").length;
  await expect.element(text("第1个")).toBeVisible();
  expect(drawn()).toBeLessThan(400);
  scroller().scrollTop = scroller().scrollHeight / 2;
  await expect.element(text("第10000个")).toBeVisible();
  scroller().scrollTop = scroller().scrollHeight;
  await expect.element(text("第20000个")).toBeVisible();
  expect(drawn()).toBeLessThan(400);
  scroller().scrollTop = 0;
  await expect.element(text("第1个")).toBeVisible();
  await expect.element(text(/共 20001 行/)).toBeVisible();
});

test("看着长表格的末尾，文件被改短：还看得到内容", async () => {
  const rows = (n: number) => "编号\n" + Array.from({ length: n }, (_, i) => `第${i + 1}行`).join("\n");
  put("/work/长.csv", rows(5000));
  await open("长.csv");
  await expect.element(text("第1行")).toBeVisible();
  scroller().scrollTop = scroller().scrollHeight;
  await expect.element(text("第5000行")).toBeVisible();
  put("/work/长.csv", rows(60));
  await claudeEdits("长.csv");
  await expect.element(text(/共 61 行/)).toBeVisible();
  // 当场就有，不是一段段慢慢退回来
  expect(text("第60行").query()).not.toBeNull();
});

test("PPT：每页的文字、备注和图片", async () => {
  put("/work/汇报.pptx", pptx("季度汇报", "销量涨了两成", "这里停一下", await png(80, 60)));
  await open("汇报.pptx");
  await expect.element(page.getByRole("heading", { name: "季度汇报" })).toBeVisible();
  await expect.element(text("销量涨了两成")).toBeVisible();
  await expect.element(text(/这里停一下/)).toBeVisible();
  await expect.poll(() => document.querySelector<HTMLImageElement>(".fv-slide img")?.naturalWidth).toBe(80);
});

test("图片：先适应宽度，点一下看原尺寸", async () => {
  put("/work/大图.png", await png(1600, 400));
  await open("大图.png");
  const img = page.getByRole("img", { name: "大图.png" });
  await expect.element(img).toBeInTheDocument();
  const image = img.element() as HTMLImageElement;
  await image.decode();
  expect(image.naturalWidth).toBe(1600);
  expect(img.element().clientWidth).toBeLessThan(600);
  await userEvent.click(button("原尺寸"));
  await expect.poll(() => img.element().clientWidth).toBe(1600);
  await userEvent.click(button("适应宽度"));
  await expect.poll(() => img.element().clientWidth).toBeLessThan(600);
});

test("Markdown：排好版，能看源码；里面的相对链接和图片按它自己的文件夹找", async () => {
  put("/work/docs/说明.md", "# 用法\n\n看[细节](细节.md)\n\n![图](img/a.png)\n");
  put("/work/docs/细节.md", "# 第二页");
  put("/work/docs/img/a.png", await png(30, 30));
  await open("docs/说明.md");
  await expect.element(page.getByRole("heading", { name: "用法" })).toBeVisible();
  await expect.poll(() => document.querySelector<HTMLImageElement>(".fv-md img")?.naturalWidth).toBe(30);
  await userEvent.click(button("源码"));
  await expect.element(text("# 用法")).toBeVisible();
  await userEvent.click(button("排版"));
  await userEvent.click(page.getByText("细节", { exact: true }));
  await expect.element(page.getByRole("heading", { name: "第二页" })).toBeVisible();
});

test("跳到某一行时，Markdown 直接显示源码", async () => {
  put("/work/a.md", "# 一\n\n二\n");
  await open("a.md", 3);
  await expect.poll(() => document.querySelector(".is-focus")?.textContent).toBe("3二");
});

test("GBK 的文本能看；编码不是 UTF-8 的不给编辑", async () => {
  put("/work/旧.txt", new Uint8Array([0xc4, 0xe3, 0xba, 0xc3])); // 你好
  await open("旧.txt");
  await expect.element(text("你好")).toBeVisible();
  await expect.element(button("编辑")).not.toBeInTheDocument();
});

test("超过 512 KB 的文本：显示开头一段，说清楚没显示完", async () => {
  put("/work/大.log", "开头第一行\n" + "中间的字".repeat(20).concat("\n").repeat(4000));
  await open("大.log");
  await expect.element(text("开头第一行")).toBeVisible();
  await expect.element(text(/只显示开头 512 KB/)).toBeVisible();
  await expect.element(button("编辑")).not.toBeInTheDocument();
  expect(document.querySelector(".p-code")!.textContent).not.toContain("�");
});

test("打不开的：写出文件名和大小，可以用默认应用打开", async () => {
  const opened: string[] = [];
  useDisk({
    "ws.classify": (a) => ({ action: "open", path: a.path }),
    "ws.open": (a) => {
      opened.push(a.path);
      return {};
    },
  });
  put("/work/数据.bin", new Uint8Array(2048));
  put("/work/坏.pdf", "不是 PDF");
  await open("数据.bin");
  await expect.element(text(/2 KB/)).toBeVisible();
  await userEvent.click(button("用默认应用打开").last()); // 正文里那颗；工具栏的图标按钮同名
  await expect.poll(() => opened).toEqual(["/work/数据.bin"]);
  await st().openPanelFile("坏.pdf");
  await expect.element(text(/不是 PDF 或打不开/)).toBeVisible();
  await userEvent.click(button("用默认应用打开").last()); // 正文里那颗；工具栏的图标按钮同名
  await expect.poll(() => opened).toHaveLength(2);
});

// ---- 自动刷新 ----
test("Claude 改了正在看的文件：自动换成新内容，滚动位置不动；没改就不重读", async () => {
  const body = (head: string) => head + "\n" + "一行\n".repeat(300);
  put("/work/a.txt", body("旧的"));
  await open("a.txt");
  await expect.element(text("旧的")).toBeVisible();
  scroller().scrollTop = 1000;
  const n = reads.length;
  await claudeEdits("别的.txt");
  put("/work/a.txt", body("新的"));
  await claudeEdits("a.txt");
  await expect.element(text("新的")).toBeInTheDocument();
  expect(scroller().scrollTop).toBe(1000);
  expect(reads.length).toBe(n + 1);
});

test("窗口重新获得焦点、一轮结束时也会看文件有没有变", async () => {
  put("/work/a.txt", "一");
  await open("a.txt");
  await expect.element(text("一")).toBeVisible();
  put("/work/a.txt", "二");
  window.dispatchEvent(new Event("focus"));
  await expect.element(text("二")).toBeVisible();
  await list(conv("a", "甲", { folder: "/work", on_computer: true, running: true }));
  put("/work/a.txt", "三");
  await list(conv("a", "甲", { folder: "/work", on_computer: true }));
  await expect.element(text("三")).toBeVisible();
});

test("正在编辑时不自动换掉", async () => {
  put("/work/a.txt", "旧");
  await open("a.txt");
  await userEvent.click(button("编辑"));
  const area = page.getByRole("textbox", { name: "编辑 a.txt" });
  await userEvent.fill(area, "我改的");
  put("/work/a.txt", "Claude 改的");
  await claudeEdits("a.txt");
  window.dispatchEvent(new Event("focus"));
  await new Promise((r) => setTimeout(r, 200));
  await expect.element(area).toHaveValue("我改的");
});

// ---- 回答里的链接 ----
test("点回答里的文件：项目里的在右侧打开，项目外的用默认应用打开", async () => {
  const opened: string[] = [];
  useDisk({
    "ws.classify": (a) => ({ action: "open", path: a.path }),
    "ws.open": (a) => {
      opened.push(a.path);
      return {};
    },
  });
  put("/work/报告.pdf", pages(1, "Report"));
  put("/tmp/外面.pdf", pages(1));
  await history("a", [
    { kind: "text", text: "写好了：[报告](/work/报告.pdf)，另一份在 [外面](/tmp/外面.pdf)" },
  ] as never);
  st().setPanel(false);
  await show(
    <div style={{ display: "flex", height: "100%" }}>
      <Chat />
      <RightPanel />
    </div>,
  );
  await userEvent.click(text("报告"));
  await expect.element(text("Report 1")).toBeVisible();
  expect(opened).toEqual([]);
  await userEvent.click(text("外面"));
  await expect.poll(() => opened).toEqual(["/tmp/外面.pdf"]);
  await userEvent.click(text("报告"), { button: "right" });
  await userEvent.click(page.getByText("用默认应用打开"));
  await expect.poll(() => opened).toEqual(["/tmp/外面.pdf", "/work/报告.pdf"]);
});

test("Markdown 文件里的未闭合强调符号按原文显示", async () => {
  put("/work/符号.md", "已完成 *后续说明");
  await open("符号.md");
  await expect.element(page.getByText("已完成 *后续说明", { exact: true })).toBeVisible();
});

test("工具栏只占一排：返回、路径、切换和打开方式在同一行；面板最窄时换行也不挤出去", async () => {
  put("/work/src/说明.md", "# 用法\n");
  const rowOf = (el: Element) => {
    const r = el.getBoundingClientRect();
    return [r.top, r.bottom];
  };
  const sameRow = (a: Element, b: Element) => {
    const [t1, b1] = rowOf(a),
      [t2, b2] = rowOf(b);
    return t1 < b2 && t2 < b1;
  };
  await open("src/说明.md");
  const back = button("返回"),
    src = button("源码"),
    reveal = page.getByRole("button", { name: /访达|资源管理器/ });
  await expect.element(reveal).toBeVisible();
  for (const b of [
    src,
    reveal,
    page.getByRole("button", { name: /^@$|插入到输入框/ }),
    page.getByRole("button", { name: /默认应用/ }),
  ])
    expect(sameRow(back.element(), b.element())).toBe(true);

  // 面板最窄的宽度：东西可以换到第二行，但每颗按钮都在面板里、字装得下
  const panel = document.querySelector<HTMLElement>(".rpanel")!;
  panel.style.width = getComputedStyle(panel).minWidth;
  await expect.poll(() => panel.getBoundingClientRect().width).toBe(parseFloat(getComputedStyle(panel).minWidth));
  const box = document.querySelector(".p-fileview")!.getBoundingClientRect();
  for (const b of document.querySelectorAll<HTMLElement>(".p-fileview > .p-toolbar button")) {
    const r = b.getBoundingClientRect();
    expect(r.left, b.textContent || b.title).toBeGreaterThanOrEqual(box.left);
    expect(r.right, b.textContent || b.title).toBeLessThanOrEqual(box.right);
    expect(b.scrollWidth, b.textContent || b.title).toBeLessThanOrEqual(b.clientWidth);
  }
});
