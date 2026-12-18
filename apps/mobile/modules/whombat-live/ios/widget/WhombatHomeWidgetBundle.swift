import SwiftUI
import WidgetKit

/// Whombat Home's widget extension: the Home widget only (favourites and All lights off). It has no live activities and
/// no status widget, which are Whombat's (`WhombatLiveWidget.swift`). `app.plugin.cjs` adds it once Home's App Group is on.
@main
struct WhombatHomeWidgetBundle: WidgetBundle {
  var body: some Widget {
    WhombatHomeWidget()
  }
}
