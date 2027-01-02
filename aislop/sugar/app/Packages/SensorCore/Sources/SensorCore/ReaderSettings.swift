import Foundation

/// The three values the cached reconnect needs. `kAuth` and `blePin` come from
/// the Protocol app's storage (see the project report for the input format); they
/// are never bundled with the app and never logged.
public struct ReaderCredentials: Equatable, Sendable {
  public let accountID: String
  public let kAuth: Data
  public let blePin: Data

  public enum ValidationError: Error, Equatable, CustomStringConvertible, LocalizedError {
    public var errorDescription: String? { description }

    case accountIDInvalid(String)
    case kAuthNotHex(String)
    case kAuthWrongLength(Int)
    case blePinNotHex(String)
    case blePinWrongLength(Int)

    public var description: String {
      switch self {
      case .accountIDInvalid(let detail): return "Protocol ID invalid: \(detail)"
      case .kAuthNotHex(let detail): return "kAuth is not hex: \(detail)"
      case .kAuthWrongLength(let count):
        return "kAuth must be 16 bytes (32 hex chars), got \(count) bytes"
      case .blePinNotHex(let detail): return "blePin is not hex: \(detail)"
      case .blePinWrongLength(let count):
        return "blePin must be 4 bytes (8 hex chars), got \(count) bytes"
      }
    }
  }

  public init(accountID: String, kAuth: Data, blePin: Data) throws {
    let trimmedID = accountID.trimmingCharacters(in: .whitespacesAndNewlines)
    do {
      _ = try ReceiverID.derive(fromAccountID: trimmedID)
    } catch {
      throw ValidationError.accountIDInvalid(String(describing: error))
    }
    guard kAuth.count == 16 else { throw ValidationError.kAuthWrongLength(kAuth.count) }
    guard blePin.count == 4 else { throw ValidationError.blePinWrongLength(blePin.count) }
    self.accountID = trimmedID
    self.kAuth = kAuth
    self.blePin = blePin
  }

  public init(accountID: String, kAuthHex: String, blePinHex: String) throws {
    let kAuth: Data
    do {
      kAuth = try Hex.decode(kAuthHex)
    } catch {
      throw ValidationError.kAuthNotHex(String(describing: error))
    }
    let blePin: Data
    do {
      blePin = try Hex.decode(blePinHex)
    } catch {
      throw ValidationError.blePinNotHex(String(describing: error))
    }
    try self.init(accountID: accountID, kAuth: kAuth, blePin: blePin)
  }

  public var receiverID: UInt32 {
    (try? ReceiverID.derive(fromAccountID: accountID)) ?? 0
  }
}

/// Everything the app persists. Secrets live in the Keychain via `kAuthHex` /
/// `blePinHex` (the app stores those two fields separately from the rest).
public struct ReaderSettings: Equatable, Sendable, Codable {
  public var accountID: String
  public var activationEpoch: Int64?
  public var sessionID: String
  public var mode: CoexistenceMode
  public var healthWriteEnabled: Bool
  public var warmupMinutes: Int
  public var peripheralUUID: String?
  public var lastHistoricLifeCount: Int?
  public var lastLifeCount: Int?

  public static let warmupDefault = 60

  public init(
    accountID: String = "",
    activationEpoch: Int64? = nil,
    sessionID: String = ReaderSettings.newSessionID(),
    mode: CoexistenceMode = .connectAndRelease,
    healthWriteEnabled: Bool = true,
    warmupMinutes: Int = ReaderSettings.warmupDefault,
    peripheralUUID: String? = nil,
    lastHistoricLifeCount: Int? = nil,
    lastLifeCount: Int? = nil
  ) {
    self.accountID = accountID
    self.activationEpoch = activationEpoch
    self.sessionID = sessionID
    self.mode = mode
    self.healthWriteEnabled = healthWriteEnabled
    self.warmupMinutes = warmupMinutes
    self.peripheralUUID = peripheralUUID
    self.lastHistoricLifeCount = lastHistoricLifeCount
    self.lastLifeCount = lastLifeCount
  }

  public static func newSessionID() -> String {
    UUID().uuidString.lowercased()
  }

  /// Parsed form of the non-secret settings; `nil` when the Protocol ID is unusable.
  public var accountIDTrimmed: String {
    accountID.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  public var receiverID: UInt32? {
    try? ReceiverID.derive(fromAccountID: accountIDTrimmed)
  }

  public var activationDate: Date? {
    activationEpoch.map { Date(timeIntervalSince1970: TimeInterval($0)) }
  }
}
