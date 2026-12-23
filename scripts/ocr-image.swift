import Foundation
import Vision
import ImageIO
import CoreGraphics

// Inputs are piped from the server. No disk path, secret or network access.
struct Cell {
    let text: String
    let box: CGRect
}
struct Row {
    var cells: [Cell]
    var center: CGFloat { cells.map { $0.box.midY }.reduce(0, +) / CGFloat(cells.count) }
}

func run() throws {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard !data.isEmpty, data.count <= 10 * 1024 * 1024,
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = props[kCGImagePropertyPixelWidth] as? NSNumber,
          let h = props[kCGImagePropertyPixelHeight] as? NSNumber,
          w.doubleValue > 0, h.doubleValue > 0, w.doubleValue * h.doubleValue <= 60_000_000,
          let original = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 3000,
          ] as CFDictionary) else { exit(2) }
    // Upscale small images so isolated quantities in narrow table cells are
    // less likely to be skipped by the detector. Cap pixel size and memory.
    var image = original
    if max(original.width, original.height) < 1500 {
        let scale = min(3.0, 1700.0 / Double(max(original.width, original.height)))
        let width = Int(Double(original.width) * scale), height = Int(Double(original.height) * scale)
        if let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                               bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                               bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) {
            ctx.interpolationQuality = .high
            ctx.draw(original, in: CGRect(x: 0, y: 0, width: width, height: height))
            image = ctx.makeImage() ?? original
        }
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false // Do not silently "fix" document numbers.
    request.minimumTextHeight = 0.005
    let supported = try request.supportedRecognitionLanguages()
    let languages = ["ru-RU", "en-US"].filter { supported.contains($0) }
    if !languages.isEmpty { request.recognitionLanguages = languages }
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    let cells = (request.results ?? []).compactMap { observation -> Cell? in
        guard let candidate = observation.topCandidates(1).first else { return nil }
        let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : Cell(text: text, box: observation.boundingBox)
    }
    guard !cells.isEmpty, cells.count <= 1500 else { exit(3) }
    let heights = cells.map { $0.box.height }.sorted()
    let tolerance = max(0.005, min(0.022, heights[heights.count / 2] * 0.75))
    var rows: [Row] = []
    for cell in cells.sorted(by: { $0.box.midY > $1.box.midY }) {
        if let i = rows.indices.min(by: { abs(rows[$0].center - cell.box.midY) < abs(rows[$1].center - cell.box.midY) }),
           abs(rows[i].center - cell.box.midY) <= tolerance {
            rows[i].cells.append(cell)
        } else { rows.append(Row(cells: [cell])) }
    }
    for row in rows.sorted(by: { $0.center > $1.center }) {
        print(row.cells.sorted(by: { $0.box.minX < $1.box.minX }).map { $0.text }.joined(separator: " | "))
    }
}

do { try run() } catch { exit(1) }
