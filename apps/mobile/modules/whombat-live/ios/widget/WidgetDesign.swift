import SwiftUI
import UIKit
import WidgetKit

// What every widget of both apps draws with: the token colors and the Whombat mark. Copied into Whombat's and Whombat
// Home's widget extensions by `app.plugin.cjs`.

/// Colors from `@whombat/tokens` (theme `bg` / `sf` / `ink` / `ink2` / `mut` / `logo` / `btn` / `btnfg`,
/// the tone colors and the fixed run-progress color); `statusWidget.test.ts` checks them against the tokens.
enum Palette {
  static let bg = Color(light: 0xFBF9F5, dark: 0x1C1815)
  static let sf = Color(light: 0xFFFDF9, dark: 0x24201C)
  static let sf2 = Color(light: 0xF1ECE4, dark: 0x2E2925)
  static let ink = Color(light: 0x221D18, dark: 0xF1EBE3)
  static let ink2 = Color(light: 0x3D352E, dark: 0xD8CFC4)
  static let mut = Color(light: 0x6E655C, dark: 0xA0958A)
  static let logo = Color(light: 0x2B221D, dark: 0xF5F2ED)
  static let btn = Color(light: 0x221D18, dark: 0xF1EBE3)
  static let btnfg = Color(light: 0xF5F2ED, dark: 0x1C1815)
  static let ok = Color(light: 0x3E7B58, dark: 0x6FCF97)
  static let warn = Color(light: 0x8D6D2D, dark: 0xE0B75E)
  static let bad = Color(light: 0x9F5540, dark: 0xE59A85)
  static let progress = Color(light: 0x5AA37A, dark: 0x5AA37A)

  static func tone(_ tone: String) -> Color {
    switch tone {
    case "ok": return ok
    case "warn": return warn
    case "bad": return bad
    default: return mut
    }
  }
}

extension Color {
  init(light: UInt32, dark: UInt32) {
    self.init(
      uiColor: UIColor { traits in
        let hex = traits.userInterfaceStyle == .dark ? dark : light
        return UIColor(
          red: CGFloat((hex >> 16) & 0xFF) / 255,
          green: CGFloat((hex >> 8) & 0xFF) / 255,
          blue: CGFloat(hex & 0xFF) / 255,
          alpha: 1
        )
      }
    )
  }
}

/// The two small symbols from @whombat/brand, drawn in the widget's theme and tint.
struct WhombatMark: View {
  let color: Color
  var home = false

  var body: some View {
    ProductSymbol(home: home).fill(color, style: FillStyle(eoFill: true))
  }
}

private struct ProductSymbol: Shape {
  let home: Bool

  func path(in rect: CGRect) -> Path {
    var path = Path()
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
    if home {
      path.move(to: pt(16, 61))
      path.addQuadCurve(to: pt(25, 44), control: pt(16, 51))
      path.addLine(to: pt(67, 15))
      path.addQuadCurve(to: pt(93, 15), control: pt(80, 6))
      path.addLine(to: pt(105, 23.3))
      path.addLine(to: pt(105, 17))
      path.addQuadCurve(to: pt(110, 12), control: pt(105, 12))
      path.addLine(to: pt(119, 12))
      path.addQuadCurve(to: pt(124, 17), control: pt(124, 12))
      path.addLine(to: pt(124, 36.4))
      path.addLine(to: pt(135, 44))
      path.addQuadCurve(to: pt(144, 61), control: pt(144, 51))
      path.addLine(to: pt(144, 70))
      path.addCurve(to: pt(112, 101), control1: pt(144, 90), control2: pt(130, 101))
      path.addCurve(to: pt(80, 57), control1: pt(112, 76), control2: pt(101, 57))
      path.addCurve(to: pt(48, 101), control1: pt(59, 57), control2: pt(48, 76))
      path.addCurve(to: pt(16, 70), control1: pt(30, 101), control2: pt(16, 90))
      path.closeSubpath()
      path.addEllipse(in: CGRect(x: 70, y: 25, width: 20, height: 20))
    } else {
      path.move(to: pt(16, 66))
      path.addCurve(to: pt(30, 37), control1: pt(16, 54), control2: pt(22, 45))
      path.addCurve(to: pt(33, 12), control1: pt(25, 25), control2: pt(27, 15))
      path.addCurve(to: pt(55, 23), control1: pt(39, 9), control2: pt(50, 14))
      path.addCurve(to: pt(97, 19), control1: pt(69, 17), control2: pt(85, 16))
      path.addCurve(to: pt(118, 13), control1: pt(104, 11), control2: pt(113, 9))
      path.addCurve(to: pt(122, 29), control1: pt(122, 16), control2: pt(123, 23))
      path.addCurve(to: pt(144, 67), control1: pt(135, 39), control2: pt(144, 54))
      path.addCurve(to: pt(87, 101), control1: pt(144, 90), control2: pt(119, 98))
      path.addCurve(to: pt(16, 66), control1: pt(53, 104), control2: pt(16, 96))
      path.closeSubpath()
      path.addEllipse(in: CGRect(x: 51.75, y: 43.75, width: 14.5, height: 14.5))
      path.addEllipse(in: CGRect(x: 113.4, y: 35.4, width: 13.2, height: 13.2))
      path.move(to: pt(77, 67))
      path.addCurve(to: pt(97, 56), control1: pt(76, 60), control2: pt(83, 57))
      path.addCurve(to: pt(119, 64), control1: pt(112, 55), control2: pt(119, 57))
      path.addCurve(to: pt(101, 83), control1: pt(120, 76), control2: pt(112, 82))
      path.addCurve(to: pt(77, 67), control1: pt(87, 84), control2: pt(78, 77))
      path.closeSubpath()
    }
    let scale = min(rect.width / 128, rect.height / 92)
    return path.applying(CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
      tx: rect.midX - 80 * scale, ty: rect.midY - 56 * scale))
  }
}
