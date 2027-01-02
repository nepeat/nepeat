import Foundation
import SensorCore

/// Pure rules for the per-user sensor account ID (the Lingo account ID from
/// the manufacturer app). The same value is stored on the server (`GET`/`PATCH
/// /me`), edited on the web account page, and cached locally so pairing works
/// offline.
enum AccountIDRule {
  static let maxLength = 64

  static func normalize(_ raw: String) -> String {
    raw.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Empty clears the setting; otherwise 4–64 ASCII characters, with the
  /// first four ASCII characters deriving the receiver ID.
  static func isValid(_ raw: String) -> Bool {
    let text = normalize(raw)
    if text.isEmpty { return true }
    return text.count <= maxLength && (try? NFCPairingPlanner.receiverID(accountID: text)) != nil
  }

  /// The value sent to the server; `nil` clears it.
  static func wire(_ raw: String) -> String? {
    let text = normalize(raw)
    return text.isEmpty ? nil : text
  }

  /// Why the stored account ID cannot be used for pairing, or `nil` when it can.
  static func pairingGate(_ raw: String) -> String? {
    let text = normalize(raw)
    if text.isEmpty { return "Set your account ID in Settings first." }
    guard isValid(text) else { return "Set a valid account ID in Settings first." }
    return nil
  }
}

enum AccountIDSaveState: Equatable {
  case idle
  case saving
  case saved
  case pending
  case failed(String)
}
