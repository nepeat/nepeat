import Foundation

/// Receiver ID derivation used by the Protocol app (NEPE-494): the first four ASCII
/// bytes of the user's Protocol ID, read big-endian as a UInt32. The value is only
/// an NFC-layer gate (`0xA0`/`0xA8`); the cached BLE reconnect never transmits it.
public enum ReceiverID {
  public enum DerivationError: Error, Equatable, CustomStringConvertible {
    case tooShort(Int)
    case nonASCII(Character)

    public var description: String {
      switch self {
      case .tooShort(let count):
        return "Protocol ID has \(count) bytes; need at least 4 ASCII bytes"
      case .nonASCII(let c): return "Protocol ID contains a non-ASCII character '\(c)'"
      }
    }
  }

  public static func derive(fromAccountID accountID: String) throws -> UInt32 {
    let bytes = Array(accountID.utf8)
    guard bytes.count >= 4 else { throw DerivationError.tooShort(bytes.count) }
    for byte in bytes.prefix(4) where byte > 0x7F {
      throw DerivationError.nonASCII(Character(UnicodeScalar(byte)))
    }
    return (UInt32(bytes[0]) << 24) | (UInt32(bytes[1]) << 16) | (UInt32(bytes[2]) << 8)
      | UInt32(bytes[3])
  }

  public static func isValidAccountID(_ accountID: String) -> Bool {
    (try? derive(fromAccountID: accountID)) != nil
  }
}
