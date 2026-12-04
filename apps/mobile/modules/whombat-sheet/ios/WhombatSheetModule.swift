import ExpoModulesCore
import UIKit

/**
 * `WhombatSheet` (iOS): the app's sheets as iOS draws its own (docs/app/decisions/ios-native.md). The view is a sheet's
 * panel inside a React Native `Modal` presented as a form sheet. It makes that sheet as tall as the panel (the system
 * adds the home indicator's room under it), shows the system's grabber, and paints the sheet in the app's colour, light
 * or dark as the app is, so it slides up, drags down and dims the screen as iOS's own sheets do. Where the window is
 * wide (the open iPhone Duo) the sheet is a card a phone's width. It says how much of the modal's content doesn't
 * show on each side (`onSides`), for the panel to keep clear of it: under the system's own things (the closed Duo's
 * bar under the clock), and past the sheet's edges.
 */
public final class WhombatSheetModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WhombatSheet")

    View(WhombatSheetView.self) {
      Events("onSides")

      /** The sheet's surface (`bg` or `sf`). */
      Prop("color") { (view: WhombatSheetView, color: UIColor?) in
        view.color = color
        view.fit()
      }

      /** The app's theme is dark: the grabber, the keyboard and the dimming follow it, not the phone's. */
      Prop("dark") { (view: WhombatSheetView, dark: Bool?) in
        view.dark = dark ?? false
        view.fit()
      }

      /** The card's width on a wide window. Not `width`: React would read that as the panel's own layout width. */
      Prop("cardWidth") { (view: WhombatSheetView, width: Double?) in
        view.width = CGFloat(width ?? 560)
        view.fit()
      }
    }
  }
}

final class WhombatSheetView: ExpoView {
  let onSides = EventDispatcher()
  var color: UIColor?
  var dark = false
  var width: CGFloat = 560

  private static let fitting = UISheetPresentationController.Detent.Identifier("whombat.fit")
  /** The panel's height, which the sheet's one detent follows. */
  private var height: CGFloat = 0
  private weak var sheet: UISheetPresentationController?

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    fit()
  }

  /** The keyboard raises the sheet to the window's full width, where it no longer floats inside its edges. */
  private var keyboard: NSObjectProtocol?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil, keyboard == nil {
      keyboard = NotificationCenter.default.addObserver(
        forName: UIResponder.keyboardDidChangeFrameNotification, object: nil, queue: .main
      ) { [weak self] _ in self?.reportSides() }
    } else if window == nil, let keyboard {
      NotificationCenter.default.removeObserver(keyboard)
      self.keyboard = nil
    }
    reportSides()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    fit()
    reportSides()
  }

  private var sides: (left: CGFloat, right: CGFloat)?

  /**
   * How much of the panel's parent (the modal's content) doesn't show on each side, in the parent's own points: under
   * the window's unsafe sides, or past the sheet's own edges. Found in the window: a sheet doesn't hand the window's
   * side insets (the closed Duo's bar under the clock) to what it presents, and from iOS 26 a sheet below full height
   * floats inside the window's edges with its content drawn smaller to fit. Measured on the parent, not the panel, so
   * the panel keeping clear of it changes nothing here.
   */
  private func reportSides() {
    guard let window, let parent = superview else { return }
    let box = parent.convert(parent.bounds, to: window)
    var part = box.intersection(window.bounds.inset(by: window.safeAreaInsets))
    if let card = controller()?.sheetPresentationController?.presentedView, card.window === window {
      part = part.intersection(card.convert(card.bounds, to: window))
    }
    // Whatever clips the panel on its way up to the window is an edge too.
    var view: UIView? = parent
    while let current = view, current !== window {
      if current.clipsToBounds || current.layer.masksToBounds {
        part = part.intersection(current.convert(current.bounds, to: window))
      }
      view = current.superview
    }
    guard !part.isNull, part.width > 0 else { return }
    let inParent = parent.convert(part, from: window)
    let next = (
      left: max(0, inParent.minX - parent.bounds.minX),
      right: max(0, parent.bounds.maxX - inParent.maxX)
    )
    if let sides, abs(sides.left - next.left) < 0.5, abs(sides.right - next.right) < 0.5 { return }
    sides = next
    onSides(["left": next.left, "right": next.right])
  }

  /** The modal's controller: the one whose own view holds the panel. */
  private func controller() -> UIViewController? {
    var view = superview
    while let current = view {
      if let controller = current.next as? UIViewController { return controller }
      view = current.superview
    }
    return nil
  }

  /** Before the sheet shows (React puts the panel in its controller first) and whenever the panel's height changes. */
  func fit() {
    guard let controller = controller() else { return }
    controller.view.backgroundColor = color
    controller.overrideUserInterfaceStyle = dark ? .dark : .light
    // From iOS 26 a sheet below full height draws what it holds a little smaller, to float inside the window's edges:
    // the sheet is as tall as the panel is drawn.
    let tall = window.map { convert(bounds, to: $0).height } ?? bounds.height
    let size = CGSize(width: width, height: tall)
    if controller.preferredContentSize != size { controller.preferredContentSize = size }
    guard let sheet = controller.sheetPresentationController else { return }
    if self.sheet !== sheet {
      self.sheet = sheet
      height = tall
      sheet.prefersGrabberVisible = true
      sheet.detents = [
        .custom(identifier: Self.fitting) { [weak self] context in
          guard let height = self?.height, height > 0 else { return context.maximumDetentValue }
          return min(height, context.maximumDetentValue)
        },
      ]
      // The sheet's edges and size are settled once it is up: measure the panel against them again.
      controller.transitionCoordinator?.animate(alongsideTransition: nil) { [weak self] _ in
        self?.fit()
        self?.reportSides()
      }
      return
    }
    guard tall > 0, abs(tall - height) > 0.5 else { return }
    height = tall
    sheet.animateChanges { sheet.invalidateDetents() }
    // A taller sheet can reach the window's edges, where it no longer floats inside them.
    reportSides()
  }
}
