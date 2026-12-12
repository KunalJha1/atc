// Renders the kunal-cmux icon. Usage: swift main.swift <out.png> <pixels> [light|dark]
import AppKit

let args = CommandLine.arguments
let out = args[1], px = Int(args[2])!
let light = args.count > 3 && args[3] == "light"

let space = CGColorSpace(name: CGColorSpace.sRGB)!
let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
ctx.interpolationQuality = .high
ctx.scaleBy(x: CGFloat(px) / 1024, y: CGFloat(px) / 1024)

func rgb(_ hex: Int) -> CGColor {
    CGColor(colorSpace: space, components: [CGFloat(hex >> 16 & 255) / 255, CGFloat(hex >> 8 & 255) / 255, CGFloat(hex & 255) / 255, 1])!
}

// macOS icon grid: 824pt body centered in 1024.
let body = CGPath(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 186, cornerHeight: 186, transform: nil)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -10 * CGFloat(px) / 1024), blur: 24 * CGFloat(px) / 1024,
              color: CGColor(gray: 0, alpha: 0.3))
ctx.addPath(body); ctx.setFillColor(rgb(0x101216)); ctx.fillPath()
ctx.restoreGState()
ctx.saveGState()
ctx.addPath(body); ctx.clip()
let colors = light ? [rgb(0xFFFFFF), rgb(0xE4E8EE)] : [rgb(0x2A2E37), rgb(0x0C0D11)]
ctx.drawLinearGradient(CGGradient(colorsSpace: space, colors: colors as CFArray, locations: [0, 1])!,
                       start: CGPoint(x: 512, y: 924), end: CGPoint(x: 512, y: 100), options: [])
ctx.restoreGState()

// Top-down jet, nose up, centered on the origin; mirrored from the right half.
let jet = CGMutablePath()
func side(_ s: CGFloat) {
    let p = CGMutablePath()
    p.move(to: CGPoint(x: 0, y: 300))
    p.addCurve(to: CGPoint(x: 33 * s, y: 190), control1: CGPoint(x: 22 * s, y: 284), control2: CGPoint(x: 33 * s, y: 236))
    p.addLine(to: CGPoint(x: 33 * s, y: 78))
    p.addLine(to: CGPoint(x: 278 * s, y: -82))
    p.addQuadCurve(to: CGPoint(x: 296 * s, y: -112), control: CGPoint(x: 296 * s, y: -94))
    p.addLine(to: CGPoint(x: 296 * s, y: -134))
    p.addLine(to: CGPoint(x: 34 * s, y: -44))
    p.addLine(to: CGPoint(x: 24 * s, y: -196))
    p.addLine(to: CGPoint(x: 102 * s, y: -246))
    p.addLine(to: CGPoint(x: 102 * s, y: -286))
    p.addLine(to: CGPoint(x: 0, y: -254))
    p.closeSubpath()
    jet.addPath(p)
}
side(1); side(-1)
ctx.translateBy(x: 548, y: 548)
ctx.rotate(by: -.pi / 4)
ctx.setFillColor(light ? rgb(0x14161B) : rgb(0xF7F8FA))
ctx.setStrokeColor(light ? rgb(0x14161B) : rgb(0xF7F8FA))
ctx.setLineWidth(10); ctx.setLineJoin(.round)
ctx.addPath(jet); ctx.drawPath(using: .fillStroke)

let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
