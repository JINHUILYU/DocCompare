import AppKit
import CoreGraphics

let size = 1024
let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: size,
    pixelsHigh: size,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
)!

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext

// Clear transparent canvas
ctx.clear(CGRect(x: 0, y: 0, width: size, height: size))

// macOS squircle-like rounded rect base (100..924 -> 824x824 with subtle drop shadow)
let baseRect = CGRect(x: 100, y: 100, width: 824, height: 824)
let basePath = NSBezierPath(roundedRect: baseRect, xRadius: 185, yRadius: 185)

ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -18), blur: 36, color: NSColor(calibratedWhite: 0, alpha: 0.28).cgColor)
NSColor(calibratedRed: 0.10, green: 0.32, blue: 0.82, alpha: 1.0).setFill()
basePath.fill()
ctx.restoreGState()

// Rich blue-cyan gradient fill
let gradient = NSGradient(colors: [
    NSColor(calibratedRed: 0.09, green: 0.25, blue: 0.72, alpha: 1.0),
    NSColor(calibratedRed: 0.15, green: 0.48, blue: 0.94, alpha: 1.0),
    NSColor(calibratedRed: 0.06, green: 0.68, blue: 0.88, alpha: 1.0)
])!
gradient.draw(in: basePath, angle: 55)

// Subtle inner border
NSColor(calibratedWhite: 1.0, alpha: 0.22).setStroke()
basePath.lineWidth = 6
basePath.stroke()

func drawDocCard(rect: CGRect, isRight: Bool) {
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 22, color: NSColor(calibratedWhite: 0, alpha: 0.22).cgColor)
    let cardPath = NSBezierPath(roundedRect: rect, xRadius: 36, yRadius: 36)
    NSColor(calibratedWhite: 1.0, alpha: 0.97).setFill()
    cardPath.fill()
    ctx.restoreGState()

    // Header bar on card
    let headerRect = CGRect(x: rect.minX + 24, y: rect.maxY - 70, width: rect.width - 48, height: 36)
    let headerPath = NSBezierPath(roundedRect: headerRect, xRadius: 10, yRadius: 10)
    if isRight {
        NSColor(calibratedRed: 0.13, green: 0.72, blue: 0.38, alpha: 0.20).setFill()
    } else {
        NSColor(calibratedRed: 0.90, green: 0.24, blue: 0.24, alpha: 0.18).setFill()
    }
    headerPath.fill()

    // Simulated wrapped multiline rows / grid lines inside card
    let rowY: [CGFloat] = [rect.maxY - 130, rect.maxY - 195, rect.maxY - 260, rect.maxY - 325, rect.maxY - 390]
    for (idx, y) in rowY.enumerated() {
        let barRect = CGRect(x: rect.minX + 26, y: y, width: rect.width - (idx % 2 == 1 ? 66 : 48), height: 32)
        let barPath = NSBezierPath(roundedRect: barRect, xRadius: 9, yRadius: 9)
        if idx == 1 || idx == 3 {
            if isRight {
                NSColor(calibratedRed: 0.13, green: 0.74, blue: 0.38, alpha: 0.88).setFill()
            } else {
                NSColor(calibratedRed: 0.92, green: 0.28, blue: 0.28, alpha: 0.86).setFill()
            }
        } else {
            NSColor(calibratedRed: 0.78, green: 0.83, blue: 0.90, alpha: 0.85).setFill()
        }
        barPath.fill()
    }
}

// Left & Right side-by-side comparison cards
drawDocCard(rect: CGRect(x: 175, y: 270, width: 305, height: 480), isRight: false)
drawDocCard(rect: CGRect(x: 544, y: 270, width: 305, height: 480), isRight: true)

// Center circular diff badge with swap/compare arrows
let badgeRect = CGRect(x: 432, y: 432, width: 160, height: 160)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 18, color: NSColor(calibratedWhite: 0, alpha: 0.28).cgColor)
let badgePath = NSBezierPath(ovalIn: badgeRect)
NSColor(calibratedRed: 0.08, green: 0.16, blue: 0.36, alpha: 1.0).setFill()
badgePath.fill()
ctx.restoreGState()

NSColor.white.setStroke()
badgePath.lineWidth = 8
badgePath.stroke()

// Draw crisp bidirectional arrows inside badge
let arrowPath = NSBezierPath()
arrowPath.lineWidth = 14
arrowPath.lineCapStyle = .round
arrowPath.lineJoinStyle = .round

// Top right-pointing arrow
arrowPath.move(to: NSPoint(x: 472, y: 532))
arrowPath.line(to: NSPoint(x: 552, y: 532))
arrowPath.move(to: NSPoint(x: 528, y: 554))
arrowPath.line(to: NSPoint(x: 554, y: 532))
arrowPath.line(to: NSPoint(x: 528, y: 510))

// Bottom left-pointing arrow
arrowPath.move(to: NSPoint(x: 552, y: 490))
arrowPath.line(to: NSPoint(x: 472, y: 490))
arrowPath.move(to: NSPoint(x: 496, y: 512))
arrowPath.line(to: NSPoint(x: 470, y: 490))
arrowPath.line(to: NSPoint(x: 496, y: 468))

NSColor.white.setStroke()
arrowPath.stroke()

NSGraphicsContext.restoreGraphicsState()

let outPath: String = {
    if CommandLine.arguments.count > 1 {
        return CommandLine.arguments[1]
    }
    let scriptDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    return scriptDir.appendingPathComponent("icon_1024.png").path
}()
let pngData = rep.representation(using: .png, properties: [:])!
try! pngData.write(to: URL(fileURLWithPath: outPath))
print("Generated 1024x1024 PNG at \(outPath)")
