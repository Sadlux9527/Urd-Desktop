// 粘贴进来的是文字还是附件。要在 paste 事件里当场决定要不要 preventDefault，所以只看同步拿得到的东西。
// 表格软件、Word 复制时除了文字还会带一张预览图；判成文字就放给浏览器自己插，光标、选区、撤销都是原生的。
import { baseName } from "../paths";

const OFFICE_HTML = [
  /urn:schemas-microsoft-com:office/i,
  /google-sheets-html-origin/i,
  // <meta name="Generator" content="Microsoft Word 15">：有没有引号、name 和 content 谁在前都认
  /<meta\b[^>]*\bname\s*=\s*["']?generator\b[^>]*\bcontent\s*=\s*["']?microsoft/i,
  /<meta\b[^>]*\bcontent\s*=\s*["']?microsoft[^>]*\bname\s*=\s*["']?generator\b/i,
];

/** 访达、资源管理器复制文件时 text/plain 里只是这几个文件的名字 */
function onlyFileNames(plain: string, files: FileList) {
  if (!files.length) return false;
  const names = new Set([...files].map((f) => f.name.normalize()));
  const lines = plain.split(/\r\n|\r|\n/).filter(Boolean);
  return lines.every((l) => names.has(baseName(l).normalize()));
}

/** 这次粘贴应当按文字处理（交给浏览器插入），不收成附件 */
export function pasteWantsText(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  const plain = dt.getData("text/plain");
  if (!plain.trim()) return false;
  // 网页里复制图片：HTML 只有 <img>，文字最多是图片地址，下面哪条都不中
  const html = dt.getData("text/html");
  if (/<table\b/i.test(html) || OFFICE_HTML.some((re) => re.test(html))) return true;
  // 访达复制文件时文本只是文件名，文件名里可能有制表符
  return plain.includes("\t") && !onlyFileNames(plain, dt.files);
}
