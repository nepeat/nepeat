import Foundation
import ProtocolKit

/// How a sensor is authorized before the data plane is opened. The production
/// strategy only performs cached reconnect; activation/takeover is a separate
/// hardware-gated operation and is not implemented.
public protocol PairingStrategy: Sendable {
  func handshake(
    transport: any PairingTransport,
    credentials: ReaderCredentials,
    commandTimeout: TimeInterval
  ) async throws -> CachedReconnectHandshakeResult
}

public enum PairingStrategyError: Error, Equatable, LocalizedError {
  case activationOrTakeoverDeferred

  public var errorDescription: String? {
    switch self {
    case .activationOrTakeoverDeferred:
      return
        "Fresh activation and takeover are not available in this version. Activate the sensor in the manufacturer’s app first."
    }
  }
}

/// Short reconnect only: 0x11 -> Challenge -> Phase 5 with stored kAuth and
/// blePin -> Phase 6. It never calls the full certificate/ephemeral handshake.
public struct CachedReconnectStrategy: PairingStrategy {
  public init() {}

  public func handshake(
    transport: any PairingTransport,
    credentials: ReaderCredentials,
    commandTimeout: TimeInterval
  ) async throws -> CachedReconnectHandshakeResult {
    let flow = try PairingFlow(
      transport: transport, sensorCertSigningKeys: Patch3PatchSigningKey.known)
    return try await flow.runCachedReconnectHandshake(
      tail4: credentials.blePin,
      phase5RawKey: credentials.kAuth,
      commandTimeout: commandTimeout
    )
  }
}

/// Placeholder for a future NFC activation/takeover path. The protocol is here
/// so a future implementation can plug in without changing the engine; it is
/// deliberately not implemented and never touches NFC.
public struct DeferredActivationStrategy: PairingStrategy {
  public init() {}

  public func handshake(
    transport: any PairingTransport,
    credentials: ReaderCredentials,
    commandTimeout: TimeInterval
  ) async throws -> CachedReconnectHandshakeResult {
    throw PairingStrategyError.activationOrTakeoverDeferred
  }
}
