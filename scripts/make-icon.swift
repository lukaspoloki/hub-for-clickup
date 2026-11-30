// Draws build/icon.png (1024px) and build/icon.icns. Run: swift scripts/make-icon.swift
import AppKit

let S: CGFloat = 1024
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(S), pixelsHigh: Int(S), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                           bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext
func rgb(_ h: UInt32, _ a: CGFloat = 1) -> NSColor {
  NSColor(srgbRed: CGFloat((h >> 16) & 255) / 255, green: CGFloat((h >> 8) & 255) / 255, blue: CGFloat(h & 255) / 255, alpha: a)
}

// macOS icon grid: 824pt body centred in 1024 with a soft drop shadow.
let body = NSRect(x: 100, y: 100, width: 824, height: 824)
let shape = NSBezierPath(roundedRect: body, xRadius: 186, yRadius: 186)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -12), blur: 28, color: NSColor(white: 0, alpha: 0.35).cgColor)
rgb(0x1B1C20).setFill(); shape.fill()
ctx.restoreGState()

ctx.saveGState()
shape.addClip()
NSGradient(starting: rgb(0x2A2B31), ending: rgb(0x141518))!.draw(in: body, angle: -90)

// The rail.
let railW: CGFloat = 250
rgb(0x0F1013).setFill(); NSRect(x: body.minX, y: body.minY, width: railW, height: body.height).fill()

// Content side: a calm "task list".
let lineX = body.minX + railW + 78
for (i, w) in [380.0, 300.0, 340.0, 230.0].enumerated() {
  let y = body.maxY - 200 - CGFloat(i) * 120
  rgb(0xFFFFFF, i == 0 ? 0.9 : 0.22).setFill()
  NSBezierPath(roundedRect: NSRect(x: lineX + 70, y: y, width: CGFloat(w) - 70, height: 36), xRadius: 18, yRadius: 18).fill()
  rgb(0xFFFFFF, i == 0 ? 0.9 : 0.22).setStroke()
  let c = NSBezierPath(ovalIn: NSRect(x: lineX, y: y - 4, width: 44, height: 44)); c.lineWidth = 8; c.stroke()
}
ctx.restoreGState()

// Workspace tiles in the rail; the active one gets a ring and the side indicator.
let tiles: [(UInt32, Bool)] = [(0x7B68EE, true), (0xF2513A, false), (0x1DB954, false)]
let tile: CGFloat = 132
let cx = body.minX + railW / 2
for (i, t) in tiles.enumerated() {
  let y = body.maxY - 150 - tile - CGFloat(i) * (tile + 58)
  let r = NSRect(x: cx - tile / 2, y: y, width: tile, height: tile)
  if t.1 {
    rgb(0xFFFFFF).setFill()
    NSBezierPath(roundedRect: NSRect(x: body.minX, y: r.midY - 50, width: 16, height: 100), xRadius: 8, yRadius: 8).fill()
    let ring = NSBezierPath(roundedRect: r.insetBy(dx: -17, dy: -17), xRadius: 52, yRadius: 52)
    ring.lineWidth = 9; rgb(t.0).setStroke(); ring.stroke()
  }
  rgb(t.0, t.1 ? 1 : 0.55).setFill()
  NSBezierPath(roundedRect: r, xRadius: 38, yRadius: 38).fill()
}

NSGraphicsContext.restoreGraphicsState()
let out = URL(fileURLWithPath: "build/icon.png")
try! rep.representation(using: .png, properties: [:])!.write(to: out)
print("wrote build/icon.png")
