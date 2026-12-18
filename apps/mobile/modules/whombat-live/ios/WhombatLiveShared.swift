import Foundation

/// Which app this is, as the config plugin built it (`WhombatLiveProduct` in the Info.plist of the app and of its widget
/// extension): Whombat (live activities, the status widget) or Whombat Home (the Home widget). Anything else is Whombat.
/// Each app opens only its own links, so every link here uses the product's own scheme.
///
/// Compiled into the app (the WhombatLive pod) and into each widget extension (copied there by `app.plugin.cjs`).
enum LiveProduct: String {
  case whombat
  case home

  static let infoKey = "WhombatLiveProduct"
  /// Info.plist key naming the App Group the app shares with its widget; the plugin sets it only when the group is on.
  static let appGroupInfoKey = "WhombatStatusWidgetAppGroup"

  static var current: LiveProduct {
    let value = (Bundle.main.object(forInfoDictionaryKey: infoKey) as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return value == LiveProduct.home.rawValue ? .home : .whombat
  }

  /// The scheme of this app's own links: `whombat` or `whombat-home`.
  var scheme: String { self == .home ? "whombat-home" : "whombat" }

  /// The App Group this product's app and widget share when none is named.
  var defaultAppGroup: String { self == .home ? "group.com.whombat.home" : "group.com.whombat.mobile" }

  /// The App Group from the Info.plist, or nil while it is off (the default build).
  static var appGroup: String? {
    guard let value = Bundle.main.object(forInfoDictionaryKey: appGroupInfoKey) as? String else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }

  /// Where a widget reads what the app saved: the named App Group, else this product's own.
  static var sharedDefaults: UserDefaults? {
    UserDefaults(suiteName: appGroup ?? current.defaultAppGroup)
  }
}

enum LiveWidgetLocale {
  static let key = "com.whombat.live.locale"

  static var shared: String? {
    LiveProduct.sharedDefaults?.string(forKey: key) ?? Locale.preferredLanguages.first
  }

  static func languageCode(_ tag: String?) -> String {
    Locale(identifier: tag ?? "en-GB").language.languageCode?.identifier ?? "en"
  }
}
