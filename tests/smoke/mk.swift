// 生成 samples/text.pdf（两页，有文字层）和 samples/text.png。在 samples/ 里跑：swift ../mk.swift
import AppKit
import CoreText

let lines = ["你好，这是一份测试文档。", "Hello World OCR Test 2026", "第二行：永不放弃"]
func draw(_ ctx: CGContext, _ w: CGFloat, _ h: CGFloat, _ page: Int) {
  ctx.setFillColor(NSColor.white.cgColor); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  let font = NSFont(name: "PingFang SC", size: 28) ?? NSFont.systemFont(ofSize: 28)
  for (i, s) in (lines + ["第 \(page) 页"]).enumerated() {
    let a = NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: NSColor.black])
    let line = CTLineCreateWithAttributedString(a)
    ctx.textPosition = CGPoint(x: 60, y: h - 100 - CGFloat(i) * 50)
    CTLineDraw(line, ctx)
  }
}
var box = CGRect(x: 0, y: 0, width: 595, height: 842)
let pdf = CGContext(URL(fileURLWithPath: "text.pdf") as CFURL, mediaBox: &box, nil)!
for p in 1...2 { pdf.beginPDFPage(nil); draw(pdf, 595, 842, p); pdf.endPDFPage() }
pdf.closePDF()
let W = 1190, H = 1684
let bm = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
bm.scaleBy(x: 2, y: 2); draw(bm, 595, 842, 1)
let rep = NSBitmapImageRep(cgImage: bm.makeImage()!)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "text.png"))
