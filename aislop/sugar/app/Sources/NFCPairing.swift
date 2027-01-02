import CoreNFC
import Foundation
import ProtocolKit

/// Runs the ProtocolKit NFC activation reader and maps its results to the
/// values the Add-sensor flow needs. One scan per call; the sensor decides
/// between activation (0xA0, fresh sensor) and switch-receiver (0xA8,
/// takeover) unless the caller forces a command.
enum NFCPairing {
  struct Outcome: Equatable {
    var serial: String
    var isTakeover: Bool
    var blePinHex: String
    var activationTime: Int
    var wearDurationMinutes: Int
    var warmupMinutes: Int
  }

  enum Failure: LocalizedError {
    case unavailable
    case unknownFamily(String)
    case rejected(String)

    var errorDescription: String? {
      switch self {
      case .unavailable:
        "NFC is not available right now. Hold the phone unlocked and try again."
      case .unknownFamily(let serial):
        "Sensor \(serial) is not a supported type. Nothing was written."
      case .rejected(let text):
        text
      }
    }
  }

  /// Contract: receiverId = first 4 ASCII bytes of the account ID read
  /// big-endian. Matches the server's `deriveReceiverId` exactly.
  static func receiverID(accountID: String) -> UInt32? {
    let bytes = Array(accountID.utf8.prefix(4))
    guard bytes.count == 4, bytes.allSatisfy({ $0 < 0x80 }) else { return nil }
    return UInt32(bytes[0]) << 24 | UInt32(bytes[1]) << 16 | UInt32(bytes[2]) << 8 | UInt32(bytes[3])
  }

  /// Scans the sensor. `force` picks 0xA0 or 0xA8 explicitly; nil lets the
  /// sensor's state decide (fresh -> activate, active -> switch receiver).
  static func scan(
    accountID: String,
    force: NFCActivationCommandCode? = nil
  ) async throws -> Outcome {
    guard NFCTagReaderSession.readingAvailable else { throw Failure.unavailable }
    guard let receiverID = Self.receiverID(accountID: accountID) else {
      throw Failure.rejected("Account ID must start with at least 4 ASCII characters.")
    }
    let mode: Patch3NFCScanMode
    switch force {
    case .activate: mode = .activateFreshSensor(receiverID: receiverID)
    case .switchReceiver: mode = .switchReceiver(receiverID: receiverID)
    case nil: mode = .activateOrSwitchReceiver(receiverID: receiverID)
    default: mode = .activateOrSwitchReceiver(receiverID: receiverID)
    }
    let reader = Patch3NFCActivationReader()
    let result = try await reader.scan(mode: mode)
    let info = result.patchInfo
    guard let family = mapFamily(info), family != .unknown else {
      throw Failure.unknownFamily(info.serialNumber)
    }
    guard let activation = result.activationResponse else {
      throw Failure.rejected("The sensor did not accept the command. Nothing was changed.")
    }
    return Outcome(
      serial: info.serialNumber,
      isTakeover: result.commandCode == .switchReceiver,
      blePinHex: activation.blePIN.map { String(format: "%02x", $0) }.joined(),
      activationTime: Int(Date().timeIntervalSince1970),
      wearDurationMinutes: Int(info.wearDurationMinutes),
      warmupMinutes: Int(info.warmupMinutes))
  }

  static func mapFamily(_ info: Patch3NFCPatchInfo) -> SensorFamily? {
    SensorFamily(productType: info.productType, securityVersion: info.securityVersion)
  }
}
