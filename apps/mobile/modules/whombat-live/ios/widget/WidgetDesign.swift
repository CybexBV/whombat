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

/// The Whombat face mark from `@whombat/brand`, drawn as silhouette minus eye/muzzle cutouts so it stays crisp
/// in light, dark and tinted widget modes without requiring an asset catalog in the extension.
struct WhombatMark: View {
  let color: Color

  var body: some View {
    ZStack {
      WhombatSilhouette().fill(color)
      WhombatCutouts().fill(Color.black).blendMode(.destinationOut)
    }
    .compositingGroup()
  }
}

private struct WhombatSilhouette: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    let sx = rect.width / 114.0
    let sy = rect.height / 90.0
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
      CGPoint(x: rect.minX + (x - 3.0) * sx, y: rect.minY + (y - 8.0) * sy)
    }
    func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect {
      CGRect(x: rect.minX + (x - 3.0) * sx, y: rect.minY + (y - 8.0) * sy, width: w * sx, height: h * sy)
    }
    path.addEllipse(in: box(11, 8, 28, 28))
    path.addEllipse(in: box(81, 8, 28, 28))
    path.move(to: pt(60, 14))
    path.addCurve(to: pt(117, 60), control1: pt(94, 14), control2: pt(117, 32))
    path.addCurve(to: pt(60, 98), control1: pt(117, 86), control2: pt(94, 98))
    path.addCurve(to: pt(3, 60), control1: pt(26, 98), control2: pt(3, 86))
    path.addCurve(to: pt(60, 14), control1: pt(3, 32), control2: pt(26, 14))
    path.closeSubpath()
    return path
  }
}

private struct WhombatCutouts: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    let sx = rect.width / 114.0
    let sy = rect.height / 90.0
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
      CGPoint(x: rect.minX + (x - 3.0) * sx, y: rect.minY + (y - 8.0) * sy)
    }
    func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect {
      CGRect(x: rect.minX + (x - 3.0) * sx, y: rect.minY + (y - 8.0) * sy, width: w * sx, height: h * sy)
    }
    path.addEllipse(in: box(25.5, 36.5, 15, 15))
    path.addEllipse(in: box(79.5, 36.5, 15, 15))
    path.move(to: pt(60, 51))
    path.addCurve(to: pt(35, 65.48), control1: pt(43, 51), control2: pt(35, 53.17))
    path.addCurve(to: pt(60, 87.21), control1: pt(35, 79.24), control2: pt(45, 87.21))
    path.addCurve(to: pt(85, 65.48), control1: pt(75, 87.21), control2: pt(85, 79.24))
    path.addCurve(to: pt(60, 51), control1: pt(85, 53.17), control2: pt(77, 51))
    path.closeSubpath()
    return path
  }
}
