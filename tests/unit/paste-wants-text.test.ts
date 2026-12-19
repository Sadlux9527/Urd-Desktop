import { expect, test } from "vitest";
import { pasteWantsText } from "../../src/attach/paste";

const png = () => new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" });
function clip(data: { plain?: string; html?: string; files?: File[] }) {
  const d = new DataTransfer();
  if (data.plain !== undefined) d.setData("text/plain", data.plain);
  if (data.html !== undefined) d.setData("text/html", data.html);
  for (const f of data.files ?? []) d.items.add(f);
  return d;
}

const excelHtml =
  '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">' +
  "<body><table><tr><td>名字</td><td>数量</td></tr><tr><td>苹果</td><td>3</td></tr></table></body></html>";

test("截图只有文件：收成附件", () => {
  expect(pasteWantsText(clip({ files: [png()] }))).toBe(false);
});

test("网页里复制图片（只有 <img> 的 HTML 加文件）：收成附件", () => {
  const html = '<meta charset="utf-8"><img src="https://example.com/a.png" alt="">';
  expect(pasteWantsText(clip({ html, files: [png()] }))).toBe(false);
  expect(pasteWantsText(clip({ html, plain: "https://example.com/a.png", files: [png()] }))).toBe(false);
});

test("访达复制文件（文件名文本加文件）：收成附件", () => {
  const files = [new File(["a"], "说明.txt"), new File(["b"], "表\t格.csv")];
  expect(pasteWantsText(clip({ plain: "说明.txt\r表\t格.csv", files }))).toBe(false);
  expect(pasteWantsText(clip({ plain: "/Users/me/说明.txt\n/Users/me/表\t格.csv\n", files }))).toBe(false);
});

test("Excel：制表符文本、<table>、预览图一起来，按文字", () => {
  expect(pasteWantsText(clip({ plain: "名字\t数量\n苹果\t3\n", html: excelHtml, files: [png()] }))).toBe(true);
});

test("表格里那一格写的正好是预览图的名字：仍按文字", () => {
  for (const plain of ["image.png", "assets/image.png"]) {
    expect(pasteWantsText(clip({ plain, html: excelHtml, files: [png()] })), plain).toBe(true);
  }
});

test("访达里同时复制带制表符的文件和文件夹（路径带尾斜杠）：收成附件", () => {
  const files = [new File(["b"], "表\t格.csv"), new File([""], "资料夹")];
  expect(pasteWantsText(clip({ plain: "/u/表\t格.csv\n/u/资料夹/\n", files }))).toBe(false);
});

test("Excel 只复制一格：没有制表符，靠 Office 标记认", () => {
  const html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><body>苹果</body></html>';
  expect(pasteWantsText(clip({ plain: "苹果\n", html, files: [png()] }))).toBe(true);
});

test("只有制表符文本和预览图（没有 HTML 的表格软件）：按文字", () => {
  expect(pasteWantsText(clip({ plain: "a\tb\n1\t2", files: [png()] }))).toBe(true);
});

test("网页里复制带图片的表格：按文字", () => {
  const html = '<table><tr><td><img src="https://example.com/p.png"></td><td>价格</td></tr></table>';
  expect(pasteWantsText(clip({ plain: "价格", html, files: [png()] }))).toBe(true);
});

test("Google 表格只复制一格：没有表格，靠来源标记认", () => {
  expect(pasteWantsText(clip({ plain: "a", html: "<google-sheets-html-origin>a", files: [png()] }))).toBe(true);
});

test("Google 表格：按文字", () => {
  const html =
    '<google-sheets-html-origin><style type="text/css">td{}</style>' +
    '<table dir="ltr"><tbody><tr><td>a</td><td>b</td></tr></tbody></table>';
  expect(pasteWantsText(clip({ plain: "a\tb", html, files: [png()] }))).toBe(true);
});

test("Word 段落：没有表格，靠 generator 认；有没有引号、属性先后都认", () => {
  const plain = "这是一段 Word 里的话。";
  for (const meta of [
    '<meta name=Generator content="Microsoft Word 15">',
    "<meta name=Generator content=Microsoft>",
    '<META CONTENT="Microsoft Word 15" NAME="Generator">',
    "<meta content='Microsoft Word 15' name='generator'>",
  ]) {
    const html = `<html><head>${meta}</head><body><p class=MsoNormal>${plain}</p></body></html>`;
    expect(pasteWantsText(clip({ plain, html, files: [png()] })), meta).toBe(true);
  }
});

test("普通网页文字没有表格信号：不在这里拦（本来也没有文件）", () => {
  expect(pasteWantsText(clip({ plain: "一句话", html: "<p>一句话</p>" }))).toBe(false);
  expect(pasteWantsText(clip({ plain: "  ", html: excelHtml, files: [png()] }))).toBe(false);
  expect(pasteWantsText(clip({ plain: " \n ", html: excelHtml }))).toBe(false);
  expect(pasteWantsText(null)).toBe(false);
});
