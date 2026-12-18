// 现做一份没有文字层的 PDF（扫描件）：每页涂一种颜色，从图里就能认出是第几页。颜色为 null 的是空白页。
/** scale 缩放整页（A4 × scale），画得快，给只关心流程、不看图的用例 */
export function scanPdf(pages: ([number, number, number] | null)[], scale = 1): Uint8Array {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}] >>`,
  ];
  for (const [i, c] of pages.entries()) {
    const draw = c
      ? `${scale} 0 0 ${scale} 0 0 cm ${c.map((v) => (v / 255).toFixed(4)).join(" ")} rg 60 80 480 680 re f`
      : "";
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${595 * scale} ${842 * scale}] /Contents ${4 + i * 2} 0 R /Resources << >> >>`,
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
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}
