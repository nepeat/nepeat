import Foundation
import ProtocolKit

/// Completes a pairing after the NFC scan: runs the full
/// certificate/ephemeral handshake over an established BLE transport with the
/// installed app identity and returns the Phase 5 key (`kAuth`) the sensor now
/// caches, ready for `ReaderCredentials` and cached reconnect.
///
/// A full handshake replaces the sensor's cached Phase 5 key: the
/// manufacturer app loses its link until it rescans NFC. Takeover (`0xA8`)
/// also rotates the sensor's BLE PIN.
public enum BLEPairing {
  public enum PairingError: Error, Equatable, LocalizedError {
    case identityMissing
    case identityMissingForFamily

    public var errorDescription: String? {
      switch self {
      case .identityMissing:
        return "The app pairing credential is not available, so pairing cannot continue."
      case .identityMissingForFamily:
        return "No installed app pairing credential serves this sensor family."
      }
    }
  }

  /// Run the full command-gated authorization handshake over `transport` and
  /// return the 16-byte `kAuth` that authorized this session. Requires
  /// `AppIdentities.install` to have run with an identity serving `.sensor`.
  public static func authorize(
    transport: any PairingTransport,
    credentials: ReaderCredentials,
    commandTimeout: TimeInterval = 2
  ) async throws -> Data {
    guard AppIdentities.isInstalled else { throw PairingError.identityMissing }
    guard try AppIdentities.identity(for: .sensor) != nil else {
      throw PairingError.identityMissingForFamily
    }
    let strategy = FullHandshakeStrategy(family: .sensor)
    let outcome = try await strategy.fullHandshake(
      transport: transport, credentials: credentials, commandTimeout: commandTimeout)
    return outcome.kAuth
  }
}
