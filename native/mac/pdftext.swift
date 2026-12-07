// MaxRace for Mac: the text of a PDF (race documents: notice of race, sailing instructions, notices), for NavigatorAI.
// PDFKit reads the text layer of any PDF (compressed streams, embedded fonts); a page with almost no text (a scan)
// goes through Apple's OCR (Vision) instead. Prints one JSON object on stdout:
//   {"pages": ["text of page 1", ...], "ocr": [page numbers read by OCR], "title": "..."}  or  {"error": "..."}
// Usage: mr-pdftext <file.pdf> [max pages, default 80]
// Built by scripts/build-mac-listen.sh into build/mac/mr-pdftext, shipped in the app's resources.
import Foundation
import PDFKit
import Vision
import AppKit

func out(_ o: [String: Any]) { let d = try! JSONSerialization.data(withJSONObject: o); FileHandle.standardOutput.write(d); print("") }
let a = CommandLine.arguments
guard a.count > 1, let doc = PDFDocument(url: URL(fileURLWithPath: a[1])) else { out(["error": "non è un PDF leggibile"]); exit(1) }
if doc.isLocked && !doc.unlock(withPassword: "") { out(["error": "PDF protetto da password"]); exit(1) }
let maxPages = a.count > 2 ? (Int(a[2]) ?? 80) : 80
var pages: [String] = [], ocr: [Int] = []

func ocrPage(_ p: PDFPage) -> String {
    let b = p.bounds(for: .mediaBox), sc: CGFloat = 2.5
    let w = Int(b.width * sc), h = Int(b.height * sc)
    guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return "" }
    ctx.setFillColor(CGColor(gray: 1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.scaleBy(x: sc, y: sc); p.draw(with: .mediaBox, to: ctx)
    guard let img = ctx.makeImage() else { return "" }
    let req = VNRecognizeTextRequest(); req.recognitionLevel = .accurate; req.usesLanguageCorrection = true
    req.recognitionLanguages = ["it-IT", "en-US", "fr-FR", "es-ES", "de-DE"]
    try? VNImageRequestHandler(cgImage: img, options: [:]).perform([req])
    return (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

for i in 0..<min(doc.pageCount, maxPages) {
    guard let p = doc.page(at: i) else { pages.append(""); continue }
    var t = p.string ?? ""
    if t.trimmingCharacters(in: .whitespacesAndNewlines).count < 40 { let o = ocrPage(p); if o.count > t.count { t = o; ocr.append(i + 1) } }
    pages.append(t)
}
let title = (doc.documentAttributes?[PDFDocumentAttribute.titleAttribute] as? String) ?? ""
out(["pages": pages, "ocr": ocr, "title": title, "page_count": doc.pageCount])
