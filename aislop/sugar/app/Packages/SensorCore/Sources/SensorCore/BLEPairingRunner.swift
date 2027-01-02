import Foundation
import ProtocolKit

/// Retry policy for the BLE step of a pairing. The sensor often accepts
/// connections only in roughly minute-spaced windows, and a failed BLE step
/// must not send the user back to NFC: re-tapping `0xA8` rotates the PIN again
/// and invalidates the one already returned. Only discovery/connect failures
/// are retried; handshake and credential failures propagate immediately.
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
    #if canImport(CoreBluetooth)
      if let scanner = error as? SensorScannerError {
        switch scanner {
        case .timeout, .connectionFailed: return true
        case .bluetoothUnavailable, .bluetoothPoweredOff, .bluetoothUnauthorized: return false
        }
      }
    #endif
    return false
  }

  /// Runs `attempt` up to `maxAttempts` times, pausing `delay` seconds between
  /// retryable failures. Non-retryable errors and the last failure propagate.
  public static func run<T>(
    maxAttempts: Int = defaultAttempts,
    delay: TimeInterval = defaultDelay,
    attempt: () async throws -> T,
    sleep: (TimeInterval) async -> Void = BLEPairingRetry.pause
  ) async throws -> T {
    let attempts = max(1, maxAttempts)
    var index = 0
    while true {
      index += 1
      do {
        return try await attempt()
      } catch {
        guard index < attempts, isRetryable(error) else { throw error }
        await sleep(delay)
      }
    }
  }

  public static func pause(_ seconds: TimeInterval) async {
    guard seconds > 0 else { return }
    try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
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
    public var scanWindow: TimeInterval
    /// Bounded connect deadline per attempt. Defaults to 120 s, the scanner's
    /// own default, because sensors connect in roughly minute-spaced windows.
    public var connectTimeout: TimeInterval
    public var commandTimeout: TimeInterval
    public var attempts: Int
    public var retryDelay: TimeInterval

    public init(
      scanWindow: TimeInterval = 30, connectTimeout: TimeInterval = 120,
      commandTimeout: TimeInterval = 2, attempts: Int = BLEPairingRetry.defaultAttempts,
      retryDelay: TimeInterval = BLEPairingRetry.defaultDelay
    ) {
      self.scanWindow = scanWindow
      self.connectTimeout = connectTimeout
      self.commandTimeout = commandTimeout
      self.attempts = attempts
      self.retryDelay = retryDelay
    }

    /// Scan for `paired.bleAddress`, connect, run the full handshake with the
    /// installed identity, and return the 16-byte `kAuth`. No key material is
    /// logged; transport logging is left off.
    ///
    /// The temporary credentials only carry the NFC PIN (the Phase 5 tail);
    /// `kAuth` is derived by the handshake itself and returned to the caller.
    /// Discovery/connect failures are retried up to `attempts` times with the
    /// same `paired` PIN, so the caller can retry without another NFC scan.
    public func authorize(paired: PairedSensor, accountID: String) async throws -> Data {
      let localName = NFCPairingPlanner.bleLocalName(addressDisplay: paired.bleAddress)
      guard !localName.isEmpty else {
        throw NFCActivationError.scanFailed("no BLE address from NFC")
      }
      return try await BLEPairingRetry.run(
        maxAttempts: attempts, delay: retryDelay,
        attempt: { try await self.attempt(paired: paired, accountID: accountID, localName: localName) }
      )
    }

    private func attempt(
      paired: PairedSensor, accountID: String, localName: String
    ) async throws -> Data {
      let scanner = SensorScanner(configuration: .foreground)
      try await scanner.waitUntilReady()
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
      let session = try await scanner.connect(found.peripheral, timeout: connectTimeout)
      defer { scanner.disconnect(session) }
      let transport = SensorSessionTransport(session: session)
      let credentials = try ReaderCredentials(
        accountID: accountID, kAuthHex: String(repeating: "00", count: 16),
        blePinHex: paired.blePinHex)
      return try await BLEPairing.authorize(
        transport: transport, credentials: credentials, commandTimeout: commandTimeout)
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
