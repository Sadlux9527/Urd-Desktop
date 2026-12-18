// 现做的小样例文件，够让真的解析库打开。
import * as XLSX from "xlsx";

const enc = new TextEncoder();
const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** 每页一行英文字的 PDF，带文字层 */
export function textPdf(pages: string[]): Uint8Array {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [i, t] of pages.entries()) {
    const draw = `BT /F1 40 Tf 60 700 Td (${t}) Tj ET`;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`,
    );
  }
  let out = "%PDF-1.4\n";
  const at = objs.map((o, i) => {
    const pos = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return pos;
  });
  const xref = out.length;
  return enc.encode(
    out +
      `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`,
  );
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b: Uint8Array) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
/** 不压缩的 zip */
function zip(files: Record<string, string | Uint8Array>): Uint8Array {
  const body: Uint8Array[] = [],
    dir: Uint8Array[] = [];
  let at = 0;
  const rec = (sig: number, nums: [number, 2 | 4][]) => {
    const b = new Uint8Array(4 + nums.reduce((n, [, w]) => n + w, 0)),
      v = new DataView(b.buffer);
    v.setUint32(0, sig, true);
    let o = 4;
    for (const [n, w] of nums) {
      if (w === 2) v.setUint16(o, n, true);
      else v.setUint32(o, n, true);
      o += w;
    }
    return b;
  };
  for (const [name, data] of Object.entries(files)) {
    const n = enc.encode(name),
      d = typeof data === "string" ? enc.encode(data) : data,
      c = crc(d);
    const common: [number, 2 | 4][] = [
      [20, 2],
      [0x800, 2],
      [0, 2],
      [0, 2],
      [0x21, 2],
      [c, 4],
      [d.length, 4],
      [d.length, 4],
      [n.length, 2],
      [0, 2],
    ];
    const head = rec(0x04034b50, common);
    dir.push(rec(0x02014b50, [[20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]]), n);
    body.push(head, n, d);
    at += head.length + n.length + d.length;
  }
  const size = dir.reduce((s, b) => s + b.length, 0),
    count = Object.keys(files).length;
  return join([
    ...body,
    ...dir,
    rec(0x06054b50, [
      [0, 2],
      [0, 2],
      [count, 2],
      [count, 2],
      [size, 4],
      [at, 4],
      [0, 2],
    ]),
  ]);
}
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const OFF = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (list: [string, string, string][]) =>
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, to]) => `<Relationship Id="${id}" Type="${OFF}/${type}" Target="${to}"/>`).join("")}</Relationships>`;

/** 一个标题、一段带粗体的正文 */
export const docx = (title: string, bold: string) =>
  zip({
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    "_rels/.rels": rels([["r1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": rels([["r1", "styles", "styles.xml"]]),
    "word/styles.xml": `${XML}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style></w:styles>`,
    "word/document.xml": `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>${title}</w:t></w:r></w:p><w:p><w:r><w:t>金额是</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>${bold}</w:t></w:r></w:p></w:body></w:document>`,
  });

const A = "http://schemas.openxmlformats.org/drawingml/2006/main",
  P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const sp = (type: string, text: string) =>
  `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
const tree = (tag: string, inner: string) =>
  `${XML}<p:${tag} xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${OFF}"><p:cSld><p:spTree>${inner}</p:spTree></p:cSld></p:${tag}>`;
/** 一页：标题、正文、备注、一张图 */
export const pptx = (title: string, body: string, notes: string, png: Uint8Array) =>
  zip({
    "ppt/presentation.xml": `${XML}<p:presentation xmlns:p="${P}" xmlns:r="${OFF}"><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels([["r1", "slide", "slides/slide1.xml"]]),
    "ppt/slides/slide1.xml": tree(
      "sld",
      sp("title", title) + sp("body", body) + '<p:pic><p:blipFill><a:blip r:embed="r2"/></p:blipFill></p:pic>',
    ),
    "ppt/slides/_rels/slide1.xml.rels": rels([
      ["r1", "notesSlide", "../notesSlides/notesSlide1.xml"],
      ["r2", "image", "../media/image1.png"],
    ]),
    "ppt/notesSlides/notesSlide1.xml": tree("notes", sp("body", notes)),
    "ppt/media/image1.png": png,
  });

export function xlsx(sheets: Record<string, unknown[][]>, formulas: Record<string, string> = {}): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets))
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  const first = wb.Sheets[wb.SheetNames[0]];
  for (const [at, f] of Object.entries(formulas)) (first[at] as XLSX.CellObject).f = f;
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

/** 纯色图片 */
export async function png(w: number, h: number, color = "#c33"): Promise<Uint8Array> {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = color;
  g.fillRect(0, 0, w, h);
  const blob = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}
