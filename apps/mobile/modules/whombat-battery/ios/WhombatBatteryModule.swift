import ExpoModulesCore
import UIKit

/**
 * `WhombatBattery` (iOS): the phone's own battery level and whether it charges, read once when asked. The person chose
 * to share it with their Home box (`app.sensors`); the app asks only while it is open and in front. iOS says the battery
 * only while monitoring is on, so it is turned on for the read and back off after, as it was: nothing keeps watching.
 * Nothing else about the phone is read.
 */
public final class WhombatBatteryModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WhombatBattery")

    /** `{percent, charging}` as the battery says now; either is null when it doesn't say. Null without a battery. */
    AsyncFunction("read") { () -> [String: Any]? in
      // UIKit's device state is read on the main queue.
      let device = UIDevice.current
      let was = device.isBatteryMonitoringEnabled
      device.isBatteryMonitoringEnabled = true
      defer { device.isBatteryMonitoringEnabled = was }
      let state = device.batteryState
      if state == .unknown { return nil }
      let level = device.batteryLevel
      let percent: Any = level < 0 ? NSNull() : min(100, max(0, Int((level * 100).rounded())))
      return ["percent": percent, "charging": state == .charging || state == .full]
    }
    .runOnQueue(.main)
  }
}
