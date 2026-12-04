import ExpoModulesCore
import UIKit

/**
 * `WhombatSheet` (iOS): the app's sheets as iOS draws its own (docs/app/decisions/ios-native.md). The view is a sheet's
 * panel inside a React Native `Modal` presented as a form sheet. It makes that sheet as tall as the panel (the system
 * adds the home indicator's room under it), shows the system's grabber, and paints the sheet in the app's colour, light
 * or dark as the app is, so it slides up, drags down and dims the screen as iOS's own sheets do. Where the window is
 * wide (the open iPhone Duo) the sheet is a card a phone's width. It says how much of the modal's content doesn't
 * show on each side (`onSides`), for the panel to keep clear of it: under the system's own things (the closed Duo's
 * bar under the clock), and past the sheet's edges. While the keyboard is up it makes room under it in the panel's
 * scroll views, only as much as the keyboard covers once iOS has lifted the sheet, and keeps the field being typed in
 * where it shows.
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

  /**
   * The keyboard and the fields: the keyboard raises the sheet to the window's full width, where it no longer floats
   * inside its edges, and covers what of the panel iOS couldn't lift above it.
   */
  private var observers: [NSObjectProtocol] = []
  /** Where the keyboard is in the window while it is up; nil while it is down. */
  private var keyboardFrame: CGRect?
  /** The room made under the keyboard, per scroll view, to give back when it goes down. */
  private var rooms: [ObjectIdentifier: KeyboardRoom] = [:]

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil, observers.isEmpty {
      let center = NotificationCenter.default
      observers = [
        center.addObserver(forName: UIResponder.keyboardDidChangeFrameNotification, object: nil, queue: .main) {
          [weak self] note in self?.keyboardMoved(note)
        },
        // Another field while the keyboard stays up.
        center.addObserver(forName: UITextField.textDidBeginEditingNotification, object: nil, queue: .main) {
          [weak self] _ in self?.makeKeyboardRoom()
        },
        center.addObserver(forName: UITextView.textDidBeginEditingNotification, object: nil, queue: .main) {
          [weak self] _ in self?.makeKeyboardRoom()
        },
      ]
    } else if window == nil, !observers.isEmpty {
      observers.forEach(NotificationCenter.default.removeObserver)
      observers = []
      // The sheet is gone with its scroll views: nothing to give back.
      keyboardFrame = nil
      rooms.removeAll()
    }
    reportSides()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    fit()
    reportSides()
    if keyboardFrame != nil { makeKeyboardRoom() }
  }

  /** Once the keyboard and the sheet have settled: before that the sheet may not have risen yet. */
  private func keyboardMoved(_ note: Notification) {
    if let window, let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect {
      let frame = window.convert(end, from: window.screen.coordinateSpace)
      keyboardFrame = frame.height > 0 && frame.intersects(window.bounds) ? frame : nil
    }
    reportSides()
    makeKeyboardRoom()
  }

  /**
   * Room under the keyboard where it covers the panel, and the field being typed in moved into what shows. iOS lifts a
   * sheet above the keyboard as far as the window lets it, so a short sheet needs no room at all and a tall one only
   * what stays under the keyboard; React Native's own keyboard insets are counted before the sheet rises, so they
   * would make the room twice.
   */
  private func makeKeyboardRoom() {
    guard let window else { return }
    let top = keyboardFrame?.minY
    for scroll in scrollViews(in: self) {
      let key = ObjectIdentifier(scroll)
      guard let top else {
        rooms[key]?.set(0)
        continue
      }
      let room = rooms[key] ?? KeyboardRoom(scroll)
      rooms[key] = room
      // In the scroll view's own points: from iOS 26 a sheet below full height is drawn a little smaller.
      let line = scroll.convert(CGPoint(x: 0, y: top), from: window).y
      let covered = min(scroll.bounds.height, max(0, scroll.bounds.maxY - line))
      room.set(covered)
      if covered > 0, let field = firstResponder(in: scroll) { reveal(field, in: scroll, covered: covered) }
    }
    if top == nil { rooms.removeAll() }
  }

  /**
   * Scrolls so the field shows above the keyboard with what follows it (its hint and its button) as far as there is
   * room, and never past its top.
   */
  private func reveal(_ field: UIView, in scroll: UIScrollView, covered: CGFloat) {
    let box = field.convert(field.bounds, to: scroll)
    let shown = scroll.bounds.height - covered
    let below = max(16, min(72, shown - box.height - 16))
    var y = scroll.contentOffset.y
    if box.maxY + below > y + shown { y = box.maxY + below - shown }
    if box.minY - 16 < y { y = box.minY - 16 }
    let inset = scroll.adjustedContentInset
    let most = max(-inset.top, scroll.contentSize.height + inset.bottom - scroll.bounds.height)
    y = min(max(y, -inset.top), most)
    if abs(y - scroll.contentOffset.y) > 0.5 {
      scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: y), animated: true)
    }
  }

  /** The panel's outermost scroll views that scroll up and down: not a field's own text view, nor a row of chips. */
  private func scrollViews(in view: UIView) -> [UIScrollView] {
    var found: [UIScrollView] = []
    for sub in view.subviews {
      if let scroll = sub as? UIScrollView, !(scroll is UITextView) {
        if scroll.contentSize.width <= scroll.bounds.width + 0.5 { found.append(scroll) }
      } else {
        found += scrollViews(in: sub)
      }
    }
    return found
  }

  private func firstResponder(in view: UIView) -> UIView? {
    if view.isFirstResponder { return view }
    for sub in view.subviews {
      if let found = firstResponder(in: sub) { return found }
    }
    return nil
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

/** A scroll view's bottom insets before the keyboard came, and the room added to them under it. */
private final class KeyboardRoom {
  private weak var view: UIScrollView?
  private let content: CGFloat
  private let indicator: CGFloat

  init(_ view: UIScrollView) {
    self.view = view
    content = view.contentInset.bottom
    indicator = view.verticalScrollIndicatorInsets.bottom
  }

  func set(_ room: CGFloat) {
    guard let view else { return }
    if abs(view.contentInset.bottom - (content + room)) > 0.5 { view.contentInset.bottom = content + room }
    view.verticalScrollIndicatorInsets.bottom = indicator + room
  }
}
