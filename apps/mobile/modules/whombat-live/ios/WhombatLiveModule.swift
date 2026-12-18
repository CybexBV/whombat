import ActivityKit
import ExpoModulesCore
import Foundation
import WidgetKit

/// `WhombatLive` (iOS): live activities as ActivityKit activities (`WhombatLiveAttributes`), started and
/// updated by the app while it runs (`upsert` / `end`) and by APNs `liveactivity` pushes to the activity's
/// push token or the push-to-start token. Tokens go to the app as events; it registers them with
/// `devices.registerLiveActivity` and `devices.update({ liveActivityToken })`.
///
/// Both apps have it. What each does is its product's (`LiveProduct`): Whombat has live activities and the status
/// widget, Whombat Home the Home widget. A call for the other app's part does nothing (a clear still clears), so shared
/// JavaScript can call it in either app.
public class WhombatLiveModule: Module {
  /// The tasks below are reached from several threads at once: the functions JavaScript calls run on Swift's
  /// concurrent pool, and `observe` also runs in the `activityUpdates` task. Every read and write of them is
  /// inside `state.withLock`, a whole check-and-change at a time; tasks are cancelled outside it, and it is
  /// never held across an `await`.
  private let state = NSLock()
  private var tokenTasks: [String: TokenTask] = [:]
  private var activityUpdatesTask: Task<Void, Never>?
  private var pushToStartTask: Task<Void, Never>?

  public func definition() -> ModuleDefinition {
    Name("WhombatLive")

    Events("onPush", "onPushToken", "onActivityPushToken", "onPushToStartToken")

    OnStartObserving {
      if Self.hasLiveActivities { self.startObserving() }
    }

    OnStopObserving {
      self.stopObserving()
    }

    /// Live activities: only Whombat has them, where the person allows them.
    Function("isSupported") { () -> Bool in
      Self.hasLiveActivities && ActivityAuthorizationInfo().areActivitiesEnabled
    }

    /// Whombat or Whombat Home, as the config plugin built this app.
    Function("product") { () -> String in
      LiveProduct.current.rawValue
    }

    /// Android keeps tone colors for background pushes; the widget has them built in.
    Function("configure") { (_: String) in }

    Function("setLocale") { (locale: String) in
      guard let group = Self.statusWidgetAppGroup, let defaults = UserDefaults(suiteName: group),
            defaults.string(forKey: LiveWidgetLocale.key) != locale else { return }
      defaults.set(locale, forKey: LiveWidgetLocale.key)
      WidgetCenter.shared.reloadTimelines(ofKind: Self.hasStatusWidget ? Self.statusWidgetKind : Self.homeWidgetKind)
    }

    AsyncFunction("upsert") { (displayJson: String, burrow: String, attributesJson: String?) async throws -> String? in
      guard Self.hasLiveActivities else { return nil }
      let display = try Self.decode(WhombatLiveAttributes.ContentState.self, displayJson)
      let content = ActivityContent(state: display, staleDate: nil)
      if let activity = Self.activity(for: display.key) {
        await activity.update(content)
        return nil
      }
      let attributes = try attributesJson.map { try Self.decode(WhombatLiveAttributes.self, $0) }
        ?? WhombatLiveAttributes(key: display.key, kind: display.kind, number: display.number, burrow: burrow)
      let activity = try Activity.request(attributes: attributes, content: content, pushType: .token)
      self.observe(activity)
      return nil
    }

    AsyncFunction("end") { (key: String, lastJson: String?, _: String) async throws in
      guard let activity = Self.activity(for: key) else { return }
      if let lastJson {
        let last = try Self.decode(WhombatLiveAttributes.ContentState.self, lastJson)
        // The last state stays on the Lock Screen for 30 minutes, like Android's ended notification.
        await activity.end(
          ActivityContent(state: last, staleDate: nil),
          dismissalPolicy: .after(Date().addingTimeInterval(30 * 60))
        )
      } else {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
      self.state.withLock { self.tokenTasks.removeValue(forKey: key) }?.task.cancel()
    }

    AsyncFunction("endAll") { () async in
      for activity in Activity<WhombatLiveAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
      self.takeTokenTasks().forEach { $0.cancel() }
    }

    AsyncFunction("active") { () -> [[String: String]] in
      Activity<WhombatLiveAttributes>.activities
        .filter { $0.activityState == .active }
        .map { ["key": $0.attributes.key, "burrow": $0.attributes.burrow] }
    }

    AsyncFunction("pushToStartToken") { () -> String? in
      guard Self.hasLiveActivities else { return nil }
      if #available(iOS 17.2, *) {
        return Activity<WhombatLiveAttributes>.pushToStartToken.map(Self.hex)
      }
      return nil
    }

    AsyncFunction("setStatusWidget") { (snapshotJson: String) in
      guard Self.hasStatusWidget,
            let group = Self.statusWidgetAppGroup,
            let defaults = UserDefaults(suiteName: group),
            let data = snapshotJson.data(using: .utf8),
            let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            let boxName = (obj["boxName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
            !boxName.isEmpty,
            let status = (obj["status"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
            !status.isEmpty,
            let updatedAt = (obj["updatedAt"] as? NSNumber)?.doubleValue,
            updatedAt.isFinite,
            updatedAt > 0
      else { return }
      let changed = self.state.withLock { () -> Bool in
        if defaults.string(forKey: Self.statusWidgetDefaultsKey) == snapshotJson {
          return false
        }
        defaults.set(snapshotJson, forKey: Self.statusWidgetDefaultsKey)
        return true
      }
      if changed {
        WidgetCenter.shared.reloadTimelines(ofKind: Self.statusWidgetKind)
      }
    }

    /// The Whombat Home widget's snapshot (`apps/mobile/src/live/homeWidget.ts`), in the App Group so the widget reads
    /// it; without the App Group (the default build), and in Whombat, which has no Home widget, these do nothing and the
    /// app sees no snapshot.
    AsyncFunction("setHomeWidget") { (snapshotJson: String) in
      guard Self.hasHomeWidget,
            let group = Self.statusWidgetAppGroup,
            let defaults = UserDefaults(suiteName: group),
            let data = snapshotJson.data(using: .utf8),
            let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            (obj["v"] as? NSNumber)?.intValue == 1,
            let box = obj["box"] as? String, !box.isEmpty
      else { return }
      let changed = self.state.withLock { () -> Bool in
        if defaults.string(forKey: Self.homeWidgetDefaultsKey) == snapshotJson { return false }
        defaults.set(snapshotJson, forKey: Self.homeWidgetDefaultsKey)
        return true
      }
      if changed {
        WidgetCenter.shared.reloadTimelines(ofKind: Self.homeWidgetKind)
      }
    }

    AsyncFunction("clearHomeWidget") { (box: String?) in
      guard let group = Self.statusWidgetAppGroup,
            let defaults = UserDefaults(suiteName: group)
      else { return }
      let changed = self.state.withLock { () -> Bool in
        guard let existing = defaults.string(forKey: Self.homeWidgetDefaultsKey) else { return false }
        let only = box?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !only.isEmpty,
           let data = existing.data(using: .utf8),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let saved = obj["box"] as? String,
           saved != only
        {
          return false
        }
        defaults.removeObject(forKey: Self.homeWidgetDefaultsKey)
        return true
      }
      if changed {
        WidgetCenter.shared.reloadTimelines(ofKind: Self.homeWidgetKind)
      }
    }

    Function("homeWidget") { () -> String? in
      guard Self.hasHomeWidget,
            let group = Self.statusWidgetAppGroup,
            let defaults = UserDefaults(suiteName: group)
      else { return nil }
      return defaults.string(forKey: Self.homeWidgetDefaultsKey)
    }

    AsyncFunction("clearStatusWidget") { (applianceId: String?, source: String?) in
      guard let group = Self.statusWidgetAppGroup,
            let defaults = UserDefaults(suiteName: group)
      else { return }
      let changed = self.state.withLock { () -> Bool in
        guard let existing = defaults.string(forKey: Self.statusWidgetDefaultsKey) else {
          return false
        }
        let filterId = applianceId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let filterSource = source?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !filterId.isEmpty || !filterSource.isEmpty,
           let data = existing.data(using: .utf8),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        {
          if !filterId.isEmpty,
             let savedId = obj["applianceId"] as? String,
             !savedId.isEmpty,
             savedId != filterId
          {
            return false
          }
          if !filterSource.isEmpty {
            let savedSource = (obj["source"] as? String)?
              .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let matches = savedSource == filterSource || (savedSource.isEmpty && filterSource == "cloud")
            if !matches {
              return false
            }
          }
        }
        defaults.removeObject(forKey: Self.statusWidgetDefaultsKey)
        return true
      }
      if changed {
        WidgetCenter.shared.reloadTimelines(ofKind: Self.statusWidgetKind)
      }
    }
  }

  // MARK: - Tokens

  private func startObserving() {
    for activity in Activity<WhombatLiveAttributes>.activities {
      observe(activity)
    }
    // Activities started by a push-to-start push: register their update tokens too.
    let updates = Task { [weak self] in
      for await activity in Activity<WhombatLiveAttributes>.activityUpdates {
        self?.observe(activity)
      }
    }
    var pushToStart: Task<Void, Never>?
    if #available(iOS 17.2, *) {
      pushToStart = Task { [weak self] in
        for await token in Activity<WhombatLiveAttributes>.pushToStartTokenUpdates {
          self?.sendEvent("onPushToStartToken", ["token": Self.hex(token)])
        }
      }
    }
    let earlier = state.withLock { () -> [Task<Void, Never>?] in
      let was = [activityUpdatesTask, pushToStartTask]
      activityUpdatesTask = updates
      pushToStartTask = pushToStart
      return was
    }
    earlier.forEach { $0?.cancel() }
  }

  private func stopObserving() {
    let watching = state.withLock { () -> [Task<Void, Never>?] in
      let was = [activityUpdatesTask, pushToStartTask]
      activityUpdatesTask = nil
      pushToStartTask = nil
      return was
    }
    watching.forEach { $0?.cancel() }
    takeTokenTasks().forEach { $0.cancel() }
  }

  /// Every token task, taken out of the registry: the caller cancels them, outside the lock.
  private func takeTokenTasks() -> [Task<Void, Never>] {
    state.withLock {
      let tasks = tokenTasks.values.map(\.task)
      tokenTasks.removeAll()
      return tasks
    }
  }

  /// A token task and the activity it follows: a newer activity for the same key has a task of its own.
  private struct TokenTask {
    let activityId: String
    let task: Task<Void, Never>
  }

  private func observe(_ activity: Activity<WhombatLiveAttributes>) {
    let key = activity.attributes.key
    let activityId = activity.id
    // The check and the insert are one step: two callers for one activity start one task.
    state.withLock {
      guard tokenTasks[key] == nil else { return }
      tokenTasks[key] = TokenTask(activityId: activityId, task: Task { [weak self] in
        // The updates end with the activity (or the task is cancelled): its entry goes then, so a finished task
        // doesn't stay in the registry or keep a newer activity with the same key from being followed.
        defer { self?.forgetTokenTask(key: key, activityId: activityId) }
        for await token in activity.pushTokenUpdates {
          self?.sendEvent("onActivityPushToken", ["key": key, "token": Self.hex(token)])
        }
      })
    }
  }

  /// Removes the token task of `key` only while it is still this activity's one.
  private func forgetTokenTask(key: String, activityId: String) {
    state.withLock {
      if tokenTasks[key]?.activityId == activityId { tokenTasks.removeValue(forKey: key) }
    }
  }

  // MARK: - Helpers

  private static let statusWidgetDefaultsKey = "com.whombat.live.widget.status"
  private static let statusWidgetKind = "WhombatStatusWidget"
  private static let homeWidgetDefaultsKey = "com.whombat.live.widget.home"
  private static let homeWidgetKind = "WhombatHomeWidget"

  /// Whombat's: runs and approvals on the Lock Screen and the status widget. Whombat Home's: the Home widget.
  private static var hasLiveActivities: Bool { LiveProduct.current == .whombat }
  private static var hasStatusWidget: Bool { LiveProduct.current == .whombat }
  private static var hasHomeWidget: Bool { LiveProduct.current == .home }

  /// The App Group the app shares with its widget (`WhombatStatusWidgetAppGroup`, set by the Expo plugin only when the
  /// iOS App Group is enabled); nil without it.
  private static var statusWidgetAppGroup: String? { LiveProduct.appGroup }

  /// The activity still showing for `key`. An ended one stays in `activities` while its last state is on the Lock
  /// Screen (up to 30 minutes): updating it would show nothing, so a new one is started instead.
  private static func activity(for key: String) -> Activity<WhombatLiveAttributes>? {
    Activity<WhombatLiveAttributes>.activities.first {
      $0.attributes.key == key && ($0.activityState == .active || $0.activityState == .stale)
    }
  }

  private static func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
  }

  private static func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }
}
