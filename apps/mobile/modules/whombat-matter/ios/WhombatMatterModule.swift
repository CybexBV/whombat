import ExpoModulesCore
import MatterSupport

/**
 * `WhombatMatter` (iOS): iOS's own Matter setup (MatterSupport) scans the device's code, sets it up over Bluetooth on
 * the home's Wi-Fi or Thread, and makes a new pairing code for the Home box. The app's extension
 * (`extension/WhombatMatterRequestHandler.swift`) gets that code and leaves it here (`WhombatMatterMailbox`).
 * `modules/whombat-matter/index.ts` says what the app does with it; the calls are the same as Android's.
 *
 * - `status()`: `ready` or `unavailable`.
 * - `start(attempt, home)`: opens iOS's sheet and resolves when it closes: `{done, status, name}`. iOS documents no
 *   reasons, so `status` is always null.
 * - event `onWindow`: `{attempt, code}`, a one-time pairing code: never log it.
 * - `answer(attempt, added)`: whether the Home box has it, which iOS's sheet then shows.
 * - `cancel(attempt)`.
 */
public final class WhombatMatterModule: Module {
  private var running: (attempt: String, task: Task<Void, Never>)?

  public func definition() -> ModuleDefinition {
    Name("WhombatMatter")

    Events("onWindow")

    AsyncFunction("status") { () -> String in
      Self.supported ? "ready" : "unavailable"
    }

    AsyncFunction("start") { (attempt: String, home: String, promise: Promise) in
      self.start(attempt: attempt, home: home, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("answer") { (attempt: String, added: Bool) in
      guard self.running?.attempt == attempt else { return }
      WhombatMatterMailbox()?.put(.answer, ["attempt": attempt, "added": added ? "yes" : "no"])
    }.runOnQueue(.main)

    AsyncFunction("cancel") { (attempt: String) in
      guard self.running?.attempt == attempt else { return }
      self.running?.task.cancel()
    }.runOnQueue(.main)

    OnDestroy {
      DispatchQueue.main.async { self.running?.task.cancel() }
    }
  }

  private static var supported: Bool {
    guard WhombatMatterMailbox() != nil else { return false }
    if #available(iOS 17, *) { return MatterAddDeviceRequest.isSupported }
    return true
  }

  private func start(attempt: String, home: String, promise: Promise) {
    guard running == nil else {
      promise.reject("busy", "Another device is being added.")
      return
    }
    guard Self.supported, let mailbox = WhombatMatterMailbox() else {
      promise.reject("unavailable", "This iPhone can't set up Matter devices now.")
      return
    }
    mailbox.clear()
    let until = Date().addingTimeInterval(Self.requestLasts).timeIntervalSince1970
    guard mailbox.put(.request, ["attempt": attempt, "until": String(until)]) else {
      promise.reject("unavailable", "This iPhone can't set up Matter devices now.")
      return
    }
    let task = Task { @MainActor [weak self] in
      // iOS keeps the app running behind its sheet, so it can look for the extension's note meanwhile.
      let watch = Task { @MainActor [weak self] in
        while !Task.isCancelled {
          if let code = mailbox.take(.code, attempt: attempt)?["code"] {
            self?.sendEvent("onWindow", ["attempt": attempt, "code": code])
          }
          try? await Task.sleep(nanoseconds: Self.lookEvery)
        }
      }
      let request = MatterAddDeviceRequest(
        topology: .init(ecosystemName: "Whombat Home", homes: [.init(displayName: home)]),
        shouldScanNetworks: true
      )
      var done = false
      do {
        try await request.perform()
        done = true
      } catch {
        // Nothing of the error goes on: iOS documents none of its reasons.
      }
      watch.cancel()
      // A code left just as the sheet closed still counts.
      if let code = mailbox.take(.code, attempt: attempt)?["code"] {
        self?.sendEvent("onWindow", ["attempt": attempt, "code": code])
      }
      let name = mailbox.take(.name, attempt: attempt)?["name"]
      mailbox.clear()
      self?.running = nil
      promise.resolve(["done": done, "status": nil, "name": name] as [String: Any?])
    }
    running = (attempt, task)
  }

  private static let lookEvery: UInt64 = 300_000_000
  /** A person can take a while to find the device and its code. */
  private static let requestLasts: TimeInterval = 30 * 60
}
