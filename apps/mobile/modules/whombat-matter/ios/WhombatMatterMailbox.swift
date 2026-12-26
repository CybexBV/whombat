import Foundation
import Security

/**
 * How the app and its Matter setup extension talk: small notes in a Keychain group only those two share. iOS runs the
 * extension in a process of its own, and the note it leaves holds a one-time pairing code, so it is encrypted, stays
 * on this phone, is readable only while the phone is unlocked, and is gone once read. A Keychain group needs nothing
 * registered at Apple, unlike an App Group.
 *
 * This file is in both: the app's pod and the extension's target (app.plugin.cjs copies it).
 */
struct WhombatMatterMailbox {
  enum Note: String, CaseIterable {
    /** App → extension: someone is adding a device now, `{attempt, until}`. */
    case request
    /** Extension → app: the device is open for the Home box, `{attempt, code}`. */
    case code
    /** App → extension: whether the Home box has it, `{attempt, added}`. */
    case answer
    /** Extension → app: what the person called it, `{attempt, name}`. */
    case name
  }

  /** The Info.plist key of both bundles that names the group, with the team's prefix filled in when it is signed. */
  static let groupKey = "WhombatMatterKeychainGroup"
  private static let service = "com.whombat.home.matter"

  private let group: String

  init?(bundle: Bundle = .main) {
    guard let group = bundle.object(forInfoDictionaryKey: Self.groupKey) as? String, !group.isEmpty else { return nil }
    self.group = group
  }

  private func query(_ note: Note) -> [CFString: Any] {
    [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: Self.service,
      kSecAttrAccount: note.rawValue,
      kSecAttrAccessGroup: group,
      kSecUseDataProtectionKeychain: true,
    ]
  }

  @discardableResult
  func put(_ note: Note, _ fields: [String: String]) -> Bool {
    guard let data = try? JSONEncoder().encode(fields) else { return false }
    remove(note)
    var item = query(note)
    item[kSecValueData] = data
    item[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    item[kSecAttrSynchronizable] = false
    return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
  }

  func read(_ note: Note) -> [String: String]? {
    var item = query(note)
    item[kSecReturnData] = true
    item[kSecMatchLimit] = kSecMatchLimitOne
    var found: CFTypeRef?
    guard SecItemCopyMatching(item as CFDictionary, &found) == errSecSuccess, let data = found as? Data else {
      return nil
    }
    return try? JSONDecoder().decode([String: String].self, from: data)
  }

  /** Reads a note of this attempt and removes it. */
  func take(_ note: Note, attempt: String) -> [String: String]? {
    guard let fields = read(note), fields["attempt"] == attempt else { return nil }
    remove(note)
    return fields
  }

  func remove(_ note: Note) {
    SecItemDelete(query(note) as CFDictionary)
  }

  func clear() {
    Note.allCases.forEach(remove)
  }
}
