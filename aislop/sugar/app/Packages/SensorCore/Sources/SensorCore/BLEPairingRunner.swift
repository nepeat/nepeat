import Foundation
import ProtocolKit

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
    public var connectTimeout: TimeInterval
    public var commandTimeout: TimeInterval

    public init(
      scanWindow: TimeInterval = 20, connectTimeout: TimeInterval = 30,
      commandTimeout: TimeInterval = 2
    ) {
      self.scanWindow = scanWindow
      self.connectTimeout = connectTimeout
      self.commandTimeout = commandTimeout
    }

    /// Scan for `paired.bleAddress`, connect, run the full handshake with the
    /// installed identity, and return the 16-byte `kAuth`. No key material is
    /// logged; transport logging is left off.
    ///
    /// The temporary credentials only carry the NFC PIN (the Phase 5 tail);
    /// `kAuth` is derived by the handshake itself and returned to the caller.
    public func authorize(paired: PairedSensor, accountID: String) async throws -> Data {
      let localName = NFCPairingPlanner.bleLocalName(addressDisplay: paired.bleAddress)
      guard !localName.isEmpty else {
        throw NFCActivationError.scanFailed("no BLE address from NFC")
      }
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
        throw NFCActivationError.scanFailed("sensor not found over Bluetooth")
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
