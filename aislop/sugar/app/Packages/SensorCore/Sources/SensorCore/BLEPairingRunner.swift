import Foundation
import ProtocolKit

/// Retry policy for the BLE step of a pairing. The sensor often accepts
/// connections only in roughly minute-spaced windows, and a failed BLE step
/// must not send the user back to NFC: re-tapping `0xA8` rotates the PIN again
/// and invalidates the one already returned. Discovery, connect and link-level
/// failures (including a link that drops in the middle of the handshake) are
/// retried with the same PIN; the handshake restarts from its first command on
/// a new connection. Credential-shaped and configuration failures propagate.
public enum BLEPairingRetry {
  public static let defaultAttempts = 3
  public static let defaultDelay: TimeInterval = 5

  /// Whether an error from the BLE step is worth another attempt with the same
  /// NFC result (same PIN, same address).
  public static func isRetryable(_ error: Error) -> Bool {
    if let nfc = error as? NFCActivationError {
      switch nfc {
      case .sensorNotFound:
        return true
      default:
        return false
      }
    }
    if let flow = error as? PairingFlowError {
      switch flow {
      case .authenticationInterrupted, .writeTimeout:
        return true
      default:
        return false
      }
    }
    #if canImport(CoreBluetooth)
      if let scanner = error as? SensorScannerError {
        switch scanner {
        case .timeout, .connectionFailed: return true
        case .bluetoothUnavailable, .bluetoothPoweredOff, .bluetoothUnauthorized: return false
        }
      }
      // Every session error is a GATT/link fault (see `SensorSessionError`).
      if error is SensorSessionError { return true }
      if let transport = error as? SensorSessionTransportError {
        switch transport {
        case .notifyStreamEnded, .notifyTimeout: return true
        case .unmappedCharacteristic: return false
        }
      }
    #endif
    return false
  }

  /// Pause before attempt `next` (2-based): `delay`, doubling, capped at 30 s.
  public static func backoff(before next: Int, delay: TimeInterval) -> TimeInterval {
    let exponent = max(0, min(next - 2, 6))
    return min(delay * pow(2, Double(exponent)), 30)
  }

  /// Runs `attempt` up to `maxAttempts` times, pausing `delay` seconds between
  /// retryable failures. Non-retryable errors and the last failure propagate.
  public static func run<T>(
    maxAttempts: Int = defaultAttempts,
    delay: TimeInterval = defaultDelay,
    attempt: () async throws -> T,
    sleep: (TimeInterval) async -> Void = BLEPairingRetry.pause
  ) async throws -> T {
    try await run(
      maxAttempts: maxAttempts, attempt: { _ in try await attempt() },
      onRetry: { _, _, _ in }, sleep: { _ in await sleep(delay) })
  }

  /// Same, with the 1-based attempt number passed to `attempt`, a callback
  /// before each pause (`failed attempt, error, pause`), and exponential
  /// backoff from `delay`.
  public static func run<T>(
    maxAttempts: Int = defaultAttempts,
    delay: TimeInterval = defaultDelay,
    attempt: (Int) async throws -> T,
    onRetry: (Int, Error, TimeInterval) async -> Void,
    sleep: (TimeInterval) async -> Void = BLEPairingRetry.pause
  ) async throws -> T {
    let attempts = max(1, maxAttempts)
    var index = 0
    while true {
      index += 1
      do {
        return try await attempt(index)
      } catch {
        guard index < attempts, isRetryable(error), !Task.isCancelled else { throw error }
        let pause = backoff(before: index + 1, delay: delay)
        await onRetry(index, error, pause)
        await sleep(pause)
      }
    }
  }

  public static func pause(_ seconds: TimeInterval) async {
    guard seconds > 0 else { return }
    try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
  }
}

/// Where the BLE step of a pairing is, for the pairing sheet.
public enum BLEPairingProgress: Equatable, Sendable {
  case scanning(attempt: Int, of: Int)
  case connecting(attempt: Int, of: Int)
  case handshaking(attempt: Int, of: Int)
  /// The attempt failed with a retryable error; the next one starts after
  /// `seconds`. `reason` is user-facing text without identifiers.
  case retrying(failedAttempt: Int, of: Int, reason: String, seconds: TimeInterval)
}

/// Result of the BLE step: the key the sensor now caches plus what the reader
/// needs to reconnect without a scan.
public struct BLEPairingResult: Sendable {
  public let kAuth: Data
  public let peripheralID: UUID?
  public let localName: String

  public init(kAuth: Data, peripheralID: UUID?, localName: String) {
    self.kAuth = kAuth
    self.peripheralID = peripheralID
    self.localName = localName
  }
}

/// Completes a pairing after the NFC scan: connects to the sensor over BLE
/// (matching the advertised local name to the NFC-returned address), runs the
/// full certificate/ephemeral handshake with the installed app identity, and
/// returns the Phase 5 key (`kAuth`) the sensor now caches, ready for
/// `ReaderCredentials` and cached reconnect.
///
/// A full handshake replaces the sensor's cached Phase 5 key: the
/// manufacturer app loses its link until it rescans NFC. Takeover (`0xA8`)
/// also rotates the sensor's BLE PIN.
#if canImport(CoreBluetooth) && (os(iOS) || os(macOS))
  public final class BLEPairingRunner: @unchecked Sendable {
    public typealias ProgressHandler = @Sendable (BLEPairingProgress) -> Void

    public var scanWindow: TimeInterval
    /// Bounded connect deadline per attempt. Defaults to 120 s, the scanner's
    /// own default, because sensors connect in roughly minute-spaced windows.
    public var connectTimeout: TimeInterval
    public var commandTimeout: TimeInterval
    /// BLE attempts with the same NFC PIN. Five attempts with a 75 s scan
    /// window cover several of the sensor's minute-spaced connect windows.
    public var attempts: Int
    public var retryDelay: TimeInterval
    private let log: ReaderLog?

    public init(
      scanWindow: TimeInterval = 75, connectTimeout: TimeInterval = 120,
      commandTimeout: TimeInterval = 2, attempts: Int = 5,
      retryDelay: TimeInterval = BLEPairingRetry.defaultDelay, log: ReaderLog? = nil
    ) {
      self.scanWindow = scanWindow
      self.connectTimeout = connectTimeout
      self.commandTimeout = commandTimeout
      self.attempts = attempts
      self.retryDelay = retryDelay
      self.log = log
    }

    /// Scan for `paired.bleAddress`, connect, run the full handshake with the
    /// installed identity, and return the 16-byte `kAuth`. No key material is
    /// logged; transport logging is left off.
    ///
    /// The temporary credentials only carry the NFC PIN (the Phase 5 tail);
    /// `kAuth` is derived by the handshake itself and returned to the caller.
    /// Discovery, connect and link failures are retried up to `attempts` times
    /// with the same `paired` PIN, so the caller never needs another NFC scan
    /// for them.
    public func authorize(paired: PairedSensor, accountID: String) async throws -> Data {
      try await pair(paired: paired, accountID: accountID).kAuth
    }

    /// `authorize` with progress reporting and the reconnect hints.
    public func pair(
      paired: PairedSensor, accountID: String, onProgress: ProgressHandler? = nil
    ) async throws -> BLEPairingResult {
      let localName = NFCPairingPlanner.bleLocalName(addressDisplay: paired.bleAddress)
      guard !localName.isEmpty else {
        throw NFCActivationError.scanFailed("no BLE address from NFC")
      }
      let total = max(1, attempts)
      await log?.protect([accountID, paired.blePinHex, paired.bleAddress, paired.serial, localName])
      do {
        let result = try await BLEPairingRetry.run(
          maxAttempts: total, delay: retryDelay,
          attempt: { index in
            try await self.attempt(
              paired: paired, accountID: accountID, localName: localName, index: index,
              total: total, onProgress: onProgress)
          },
          onRetry: { index, error, pause in
            await self.log?.append(
              .warning,
              "pairing: BLE attempt \(index) of \(total) failed (\(ReaderErrorText.detail(error))); retrying in \(Int(pause))s with the same PIN",
              category: .pairing
            )
            onProgress?(
              .retrying(
                failedAttempt: index, of: total, reason: ReaderErrorText.message(error),
                seconds: pause))
          })
        await log?.append(
          .notice, "pairing: full handshake complete, sensor key replaced", category: .pairing)
        return result
      } catch {
        await log?.append(
          .error, "pairing: BLE step failed: \(ReaderErrorText.detail(error))", category: .pairing)
        throw error
      }
    }

    private func attempt(
      paired: PairedSensor, accountID: String, localName: String, index: Int, total: Int,
      onProgress: ProgressHandler?
    ) async throws -> BLEPairingResult {
      let scanner = SensorScanner(configuration: .foreground)
      try await scanner.waitUntilReady()
      onProgress?(.scanning(attempt: index, of: total))
      await log?.append(
        .notice, "pairing: BLE attempt \(index) of \(total), scanning up to \(Int(scanWindow))s",
        category: .pairing
      )
      let stream = scanner.startScan()
      let found: DiscoveredSensor?
      do {
        found = try await Self.firstMatch(in: stream, window: scanWindow) { candidate in
          candidate.name?.uppercased() == localName
        }
      } catch {
        scanner.stopScan()
        throw error
      }
      scanner.stopScan()
      guard let found else {
        throw NFCActivationError.sensorNotFound
      }
      onProgress?(.connecting(attempt: index, of: total))
      await log?.append(
        .notice, "pairing: sensor found rssi=\(found.rssi), connecting", category: .pairing)
      let session = try await scanner.connect(found.peripheral, timeout: connectTimeout)
      defer { scanner.disconnect(session) }
      onProgress?(.handshaking(attempt: index, of: total))
      await log?.append(
        .notice, "pairing: connected, running the full handshake", category: .pairing)
      let transport = SensorSessionTransport(session: session)
      let credentials = try ReaderCredentials(
        accountID: accountID, kAuthHex: String(repeating: "00", count: 16),
        blePinHex: paired.blePinHex)
      let key = try await BLEPairing.authorize(
        transport: transport, credentials: credentials, commandTimeout: commandTimeout)
      return BLEPairingResult(
        kAuth: key, peripheralID: found.peripheral.identifier, localName: localName)
    }
    static func firstMatch(
      in stream: AsyncStream<DiscoveredSensor>,
      window: TimeInterval,
      where predicate: @escaping @Sendable (DiscoveredSensor) -> Bool
    ) async throws -> DiscoveredSensor? {
      try await withThrowingTaskGroup(of: DiscoveredSensor?.self) { group in
        group.addTask {
          for await sensor in stream where predicate(sensor) { return sensor }
          return nil
        }
        group.addTask {
          try await Task.sleep(nanoseconds: UInt64(max(0, window) * 1_000_000_000))
          return nil
        }
        let first = try await group.next() ?? nil
        group.cancelAll()
        return first
      }
    }
  }
#endif
