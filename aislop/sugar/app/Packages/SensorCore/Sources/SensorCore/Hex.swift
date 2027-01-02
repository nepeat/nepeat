import Foundation

public enum HexError: Error, Equatable, CustomStringConvertible {
  case oddLength(Int)
  case invalidCharacter(Character)

  public var description: String {
    switch self {
    case .oddLength(let count): return "hex string has odd length \(count)"
    case .invalidCharacter(let c): return "invalid hex character '\(c)'"
    }
  }
}

public enum Hex {
  /// Decodes hex after stripping whitespace, colons and an optional `0x` prefix.
  public static func decode(_ text: String) throws -> Data {
    var cleaned = text.filter { !$0.isWhitespace && $0 != ":" && $0 != "-" && $0 != "_" }
    if cleaned.hasPrefix("0x") || cleaned.hasPrefix("0X") {
      cleaned.removeFirst(2)
    }
    guard cleaned.count % 2 == 0 else { throw HexError.oddLength(cleaned.count) }
    var out = Data(capacity: cleaned.count / 2)
    var index = cleaned.startIndex
    while index < cleaned.endIndex {
      let next = cleaned.index(index, offsetBy: 2)
      let pair = cleaned[index..<next]
      guard let byte = UInt8(pair, radix: 16) else {
        let bad = pair.first { !$0.isHexDigit } ?? pair.first!
        throw HexError.invalidCharacter(bad)
      }
      out.append(byte)
      index = next
    }
    return out
  }

  public static func encode(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }
}
