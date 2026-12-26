import Foundation
import MatterSupport

/**
 * What iOS calls while it sets up a Matter device for Whombat Home. iOS has put the device on the home's network and
 * made a new pairing code; this passes it to the app, which gives it to the Home box in the person's session, and
 * waits for the answer, so iOS's sheet shows how it really ended. It has no connection to the Home box of its own and
 * logs nothing.
 */
final class WhombatMatterRequestHandler: MatterAddDeviceExtensionRequestHandler {
  enum Refused: Error {
    /** The app isn't adding a device now. */
    case nobodyAsked
    /** The code couldn't be passed on. */
    case notPassedOn
    /** The Home box couldn't add it; the app says why. */
    case notAdded
  }

  private let mailbox = WhombatMatterMailbox()

  /** The device being added in the app now, or nil when nobody is or it was too long ago. */
  private func attempt() -> String? {
    guard let request = mailbox?.read(.request), let attempt = request["attempt"],
          let until = request["until"].flatMap(TimeInterval.init), until > Date().timeIntervalSince1970
    else { return nil }
    return attempt
  }

  override func validateDeviceCredential(_ deviceCredential: DeviceCredential) async throws {
    // iOS checks the device's certificate and warns the person itself; Whombat Home asks nothing more of it.
  }

  override func selectWiFiNetwork(from wifiScanResults: [WiFiScanResult]) async throws -> WiFiNetworkAssociation {
    .defaultSystemNetwork
  }

  override func selectThreadNetwork(from threadScanResults: [ThreadScanResult]) async throws
    -> ThreadNetworkAssociation
  {
    .defaultSystemNetwork
  }

  override func commissionDevice(
    in home: MatterAddDeviceRequest.Home?,
    onboardingPayload: String,
    commissioningID: UUID
  ) async throws {
    guard let mailbox, let attempt = attempt() else { throw Refused.nobodyAsked }
    guard mailbox.put(.code, ["attempt": attempt, "code": onboardingPayload]) else { throw Refused.notPassedOn }
    let end = Date().addingTimeInterval(Self.answerWithin)
    defer { mailbox.remove(.code) }
    while Date() < end {
      if let answer = mailbox.take(.answer, attempt: attempt) {
        guard answer["added"] == "yes" else { throw Refused.notAdded }
        return
      }
      try await Task.sleep(nanoseconds: 300_000_000)
    }
    throw Refused.notAdded
  }

  /** None: the person chooses the room in the app, where the home's rooms are. */
  override func rooms(in home: MatterAddDeviceRequest.Home?) async -> [MatterAddDeviceRequest.Room] {
    []
  }

  override func configureDevice(named name: String, in room: MatterAddDeviceRequest.Room?) async {
    guard let attempt = attempt() else { return }
    mailbox?.put(.name, ["attempt": attempt, "name": name])
  }

  /** Longer than the Home box may take to find and add a device (100 s). */
  private static let answerWithin: TimeInterval = 170
}
