import Foundation
import ProtocolKit

/// Parameters for one NFC activation or switch-receiver scan, chosen before
/// the reader session starts so nothing is inferred mid-scan.
public enum NFCActivationMode: Sendable, Equatable {
  /// `0xA0`: pair a sensor that has never been activated (fresh sensors only;
  /// the sensor refuses with `unexpectedSensorState` otherwise).
  case freshActivation
  /// `0xA8` switch-receiver: pair an already active sensor. Rotates the
  /// sensor's BLE PIN and displaces the manufacturer app until it rescans.
  case takeover
  /// Read-only `0xA1` patch info: identity, state and serial, no command.
  case readPatchInfo
}

/// Errors surfaced by the NFC activation flow. `scanFailed` carries the
/// ProtocolKit error description; payloads are never included.
public enum NFCActivationError: Error, Equatable, LocalizedError {
  case readerUnavailable
  case nfcUnsupported
  case scanFailed(String)
  case sensorNotFresh
  case sensorNotActive
  case sensorTerminated
  case sensorNotFound
  case receiverIDRejected
  case unsupportedFamily
  case identityMissing
  case cancelled

  public var errorDescription: String? {
    switch self {
    case .readerUnavailable:
      return "NFC is busy or unavailable. Close other NFC sessions and try again."
    case .nfcUnsupported:
      return "This device has no usable NFC reader."
    case .scanFailed(let reason):
      return "NFC scan failed: \(reason)"
    case .sensorNotFresh:
      return "This sensor is already active. Use takeover instead of fresh activation."
    case .sensorNotActive:
      return "This sensor is not active yet, so it cannot be taken over."
    case .sensorTerminated:
      return "This sensor has ended or been terminated and cannot be paired."
    case .sensorNotFound:
      return "The sensor did not answer over Bluetooth. Bring the iPhone closer and try again."
    case .receiverIDRejected:
      return "The sensor rejected this receiver ID. Check the account ID."
    case .unsupportedFamily:
      return "This sensor type is not supported."
    case .identityMissing:
      return "The app pairing credential is not available, so pairing cannot continue."
    case .cancelled:
      return "NFC scan cancelled."
    }
  }
}

/// The persisted sensor pairing record. `kAuthHex` and `blePinHex` are the
/// per-sensor secrets; they belong only in device-local storage (Keychain) and
/// the user's own backend, never in logs, reports, or the repository.
public struct PairedSensor: Equatable, Sendable, Codable {
  public enum Kind: String, Sendable, Equatable, Codable {
    case patchInfoRead
    case freshActivation
    case takeover
  }

  public var kind: Kind
  public var serial: String
  public var bleAddress: String
  public var blePinHex: String
  public var activationTime: Int
  public var productType: UInt8
  public var securityVersion: UInt16
  public var warmupMinutes: Int
  public var wearDurationMinutes: Int
  /// Receiver ID as big-endian display hex (`0x61343231` → `"61343231"`).
  /// The NFC command body sends the same value little-endian on the wire.
  public var receiverIDHex: String
  /// Phase 5 key cached by the sensor for this pairing, filled once the full
  /// BLE handshake completes. Empty until then.
  public var kAuthHex: String

  public init(
    kind: Kind, serial: String, bleAddress: String, blePinHex: String, activationTime: Int,
    productType: UInt8, securityVersion: UInt16, warmupMinutes: Int, wearDurationMinutes: Int,
    receiverIDHex: String, kAuthHex: String = ""
  ) {
    self.kind = kind
    self.serial = serial
    self.bleAddress = bleAddress
    self.blePinHex = blePinHex
    self.activationTime = activationTime
    self.productType = productType
    self.securityVersion = securityVersion
    self.warmupMinutes = warmupMinutes
    self.wearDurationMinutes = wearDurationMinutes
    self.receiverIDHex = receiverIDHex
    self.kAuthHex = kAuthHex
  }

  /// Whether the result carries the BLE PIN needed to authorize.
  public var hasActivationCredentials: Bool {
    kind != .patchInfoRead && blePinHex.count == 8
  }

  /// Build `ReaderCredentials` for cached reconnect once `kAuthHex` is filled.
  public func readerCredentials(accountID: String) throws -> ReaderCredentials {
    try ReaderCredentials(accountID: accountID, kAuthHex: kAuthHex, blePinHex: blePinHex)
  }
}

/// Pure decision helpers shared by the UI and the NFC activation flow.
///
/// Derivation matches the backend (`deriveReceiverId`) and the recovered
/// manufacturer app behavior (NEPE-494): the first 4 ASCII bytes of the
/// account ID, read big-endian as a `UInt32`.
public enum NFCPairingPlanner {
  public enum PlanError: Error, Equatable {
    case accountIDTooShort(Int)
    case accountIDNotASCII
  }

  /// The 4-byte big-endian receiver ID derived from the account ID.
  public static func receiverID(accountID: String) throws -> UInt32 {
    let bytes = Array(accountID.utf8)
    guard bytes.count >= 4 else { throw PlanError.accountIDTooShort(bytes.count) }
    for byte in bytes.prefix(4) where byte > 0x7F {
      throw PlanError.accountIDNotASCII
    }
    return (UInt32(bytes[0]) << 24) | (UInt32(bytes[1]) << 16) | (UInt32(bytes[2]) << 8)
      | UInt32(bytes[3])
  }

  /// Which NFC command to send: fresh activation (`0xA0`) for a new sensor,
  /// switch-receiver (`0xA8`) for an active one. The sensor's own patch-info
  /// state decides; callers must confirm the mode with the user first.
  /// `nil` for a terminated sensor (state 6 or 8), which must not be written.
  public static func recommendedMode(stateByte: UInt8) -> NFCActivationMode? {
    switch stateByte {
    case 0x01: return .freshActivation
    case 0x06, 0x08: return nil
    default: return .takeover
    }
  }

  /// Gate run on the `0xA1` patch info before any `0xA0`/`0xA8` write.
  public static func validate(
    patchInfo: Patch3NFCPatchInfo, mode: NFCActivationMode, expectedSerial: String? = nil
  ) throws {
    guard patchInfo.family == .sensor else { throw NFCActivationError.unsupportedFamily }
    if let expectedSerial, patchInfo.serialNumber != expectedSerial {
      throw NFCActivationError.scanFailed("Scan the sensor you selected.")
    }
    switch mode {
    case .freshActivation:
      guard patchInfo.recommendedCommandCode == .activate else {
        throw NFCActivationError.sensorNotFresh
      }
    case .takeover:
      guard patchInfo.recommendedCommandCode == .switchReceiver else {
        throw NFCActivationError.sensorNotActive
      }
      guard patchInfo.stateByte != 0x06, patchInfo.stateByte != 0x08 else {
        throw NFCActivationError.sensorTerminated
      }
    case .readPatchInfo:
      break
    }
  }

  /// Uppercase, separator-free BLE local name for an address as displayed
  /// (`CC:22:DF:B8:F9:58` advertises as `CC22DFB8F958`).
  public static func bleLocalName(addressDisplay: String) -> String {
    addressDisplay.replacingOccurrences(of: ":", with: "").uppercased()
  }
}

/// Runs one NFC activation or switch-receiver scan and maps the result to a
/// `PairedSensor`. On iOS this presents the CoreNFC system sheet.
public final class NFCPairingService: @unchecked Sendable {
  public init() {}

  /// Run a scan. On non-iOS platforms this throws
  /// `NFCActivationError.nfcUnsupported`.
  public func run(
    mode: NFCActivationMode, accountID: String, expectedSerial: String? = nil
  ) async throws -> PairedSensor {
    let receiverID = try NFCPairingPlanner.receiverID(accountID: accountID)
    #if os(iOS) && canImport(CoreNFC)
      if #available(iOS 17.0, *) {
        let scanMode: Patch3NFCScanMode
        switch mode {
        case .freshActivation:
          scanMode = .activateFreshSensor(receiverID: receiverID)
        case .takeover:
          scanMode = .switchReceiver(receiverID: receiverID)
        case .readPatchInfo:
          scanMode = .readPatchInfo
        }
        let reader = Patch3NFCActivationReader(patchInfoValidator: { info in
          try NFCPairingPlanner.validate(
            patchInfo: info, mode: mode, expectedSerial: expectedSerial)
        })
        let result: Patch3NFCScanResult
        do {
          result = try await reader.scan(mode: scanMode)
        } catch let error as NFCActivationError {
          throw error
        } catch let error as Patch3NFCError {
          throw Self.map(error)
        } catch let error as Patch3NFCActivationError {
          throw Self.map(error)
        } catch {
          throw NFCActivationError.scanFailed(String(describing: error))
        }
        return try Self.pairedSensor(result: result, mode: mode, receiverID: receiverID)
      } else {
        throw NFCActivationError.nfcUnsupported
      }
    #else
      _ = mode
      throw NFCActivationError.nfcUnsupported
    #endif
  }

  /// Map a completed scan to a `PairedSensor`. Read-only scans have no
  /// activation response, so only the patch-info fields are filled.
  public static func pairedSensor(
    result: Patch3NFCScanResult, mode: NFCActivationMode, receiverID: UInt32
  ) throws -> PairedSensor {
    let info = result.patchInfo
    try NFCPairingPlanner.validate(patchInfo: info, mode: mode)
    let kind: PairedSensor.Kind
    switch (mode, result.activationResponse) {
    case (.readPatchInfo, _): kind = .patchInfoRead
    case (.freshActivation, .some): kind = .freshActivation
    case (.takeover, .some): kind = .takeover
    case (_, .none): throw NFCActivationError.scanFailed("no activation response")
    }
    let response = result.activationResponse
    var activationTime = 0
    if let raw = response?.activationTimeRaw, raw.count == 4 {
      activationTime = raw.enumerated().reduce(0) { $0 | (Int($1.element) << (8 * $1.offset)) }
    }
    return PairedSensor(
      kind: kind,
      serial: info.serialNumber,
      bleAddress: response?.bleAddressDisplay ?? "",
      blePinHex: response.map { Hex.encode($0.blePIN) } ?? "",
      activationTime: activationTime,
      productType: info.productType,
      securityVersion: info.securityVersion,
      warmupMinutes: SensorLifecycle.warmupDurationMinutes(for: info),
      wearDurationMinutes: SensorLifecycle.wearDurationMinutes(for: info),
      receiverIDHex: Patch3ReceiverID(receiverID).bigEndianHex
    )
  }

  static func map(_ error: Patch3NFCError) -> NFCActivationError {
    switch error {
    case .readerUnavailable, .sessionAlreadyActive:
      return .readerUnavailable
    case .noTag, .multipleTags, .nonISO15693Tag, .invalidPatchInfo, .invalidActivationResponse,
      .invalidActivationResponseForPatch, .unexpectedSensorState:
      return .scanFailed(error.description)
    }
  }

  static func map(_ error: Patch3NFCActivationError) -> NFCActivationError {
    if error.isReceiverIDRejected { return .receiverIDRejected }
    return .scanFailed(error.description)
  }
}
