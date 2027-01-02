import Foundation
import ProtocolKit

/// How a sensor is authorized before the data plane is opened.
public protocol PairingStrategy: Sendable {
  func handshake(
    transport: any PairingTransport,
    credentials: ReaderCredentials,
    commandTimeout: TimeInterval
  ) async throws -> CachedReconnectHandshakeResult
}

public enum PairingStrategyError: Error, Equatable, LocalizedError {
  /// The app identity resource is missing or invalid, so the full
  /// certificate/ephemeral handshake cannot run. Cached reconnect is unaffected.
  case identityMissing
  /// No installed identity serves the sensor's family.
  case identityMissingForFamily
  case activationOrTakeoverUnavailable

  public var errorDescription: String? {
    switch self {
    case .identityMissing:
      return
        "The app pairing credential is not available. Full pairing is disabled; cached reconnect still works."
    case .identityMissingForFamily:
      return "No installed app pairing credential serves this sensor family."
    case .activationOrTakeoverUnavailable:
      return
        "Fresh activation and takeover are not available in this version. Activate the sensor in the manufacturer’s app first."
    }
  }
}

/// Short reconnect only: 0x11 -> Challenge -> Phase 5 with stored kAuth and
/// blePin -> Phase 6. It never calls the full certificate/ephemeral handshake.
public struct CachedReconnectStrategy: PairingStrategy {
  /// Test seam: pinned R2 for deterministic scripted transports. Production
  /// uses fresh randomness on every handshake.
  private let testR2: Data?

  public init() {
    self.testR2 = nil
  }

  /// Test-only: pin R2 so a scripted sensor can seal Phase 6 with the R2 the
  /// phone sends.
  init(r2: Data) {
    self.testR2 = r2
  }

  public func handshake(
    transport: any PairingTransport,
    credentials: ReaderCredentials,
    commandTimeout: TimeInterval
  ) async throws -> CachedReconnectHandshakeResult {
    let flow = try PairingFlow(
      transport: transport, sensorCertSigningKeys: Patch3PatchSigningKey.known)
    if let testR2 {
      return try await flow.runCachedReconnectHandshake(
        tail4: credentials.blePin,
        phase5RawKey: credentials.kAuth,
        r2Provider: { testR2 },
        commandTimeout: commandTimeout
      )
    }
    return try await flow.runCachedReconnectHandshake(
      tail4: credentials.blePin,
      phase5RawKey: credentials.kAuth,
      commandTimeout: commandTimeout
    )
  }
}

/// Outcome of the full certificate/ephemeral authorization: the ProtocolKit
/// handshake result plus the 16-byte Phase 5 key (`kAuth`) that the sensor now
/// caches for this pairing.
public struct FullHandshakeOutcome: Sendable {
  public let result: CommandGatedAuthorizationHandshakeResult
  public let kAuth: Data
  public let identityLabel: String
}

/// Full certificate/ephemeral authorization: the `0x01`..`0x0f` preamble, then
/// StartAuthorization, Phase 5 (tail = blePin) and Phase 6, keyed by the NIST
/// SP 800-56A concat KDF over both ECDH secrets (`AppIdentity.authKey`).
///
/// Requires `AppIdentities.install` (app identity bootstrap) to have run and
/// to serve the credentials' family. On a live sensor this path replaces the
/// sensor's cached Phase 5 key: the manufacturer app loses its link until it
/// rescans NFC. Prefer `CachedReconnectStrategy` for routine pulls.
public struct FullHandshakeStrategy: PairingStrategy {
  private let explicitIdentity: AppIdentity?
  private let family: SensorFamily
  /// Test seam: pinned ephemeral key and R2 for deterministic scripted
  /// transports. Production uses fresh randomness on every handshake.
  private let testEphemeral: EphemeralKeyPair?
  private let testR2: Data?

  /// Resolves the installed identity for `family` at each handshake.
  public init(family: SensorFamily = .sensor) {
    self.explicitIdentity = nil
    self.family = family
    self.testEphemeral = nil
    self.testR2 = nil
  }

  /// Uses an explicit identity, bypassing the installed set. The sensor
  /// certificate must verify against this identity's patch-signing key.
  public init(identity: AppIdentity) {
    self.explicitIdentity = identity
    self.family = .sensor
    self.testEphemeral = nil
    self.testR2 = nil
  }

  /// Test-only: pin the phone ephemeral key and R2 so a scripted sensor can
  /// seal Phase 6 under the expected `kAuth`.
  init(identity: AppIdentity, ephemeral: EphemeralKeyPair, r2: Data) {
    self.explicitIdentity = identity
    self.family = .sensor
    self.testEphemeral = ephemeral
    self.testR2 = r2
  }

  /// The identity this strategy will pair with. Throws
  /// `PairingStrategyError.identityMissing` when none is installed and
  /// `identityMissingForFamily` when the installed set does not serve `family`.
  public func resolveIdentity() throws -> AppIdentity {
    if let explicitIdentity { return explicitIdentity }
    let identity: AppIdentity?
    do {
      identity = try AppIdentities.identity(for: family)
    } catch AppIdentityError.notInstalled {
      throw PairingStrategyError.identityMissing
    }
    guard let identity else { throw PairingStrategyError.identityMissingForFamily }
    return identity
  }

  /// Run the full command-gated authorization handshake and return the
  /// session material together with the `kAuth` the sensor now caches.
  public func fullHandshake(
    transport: any PairingTransport,
    credentials: ReaderCredentials,
    commandTimeout: TimeInterval
  ) async throws -> FullHandshakeOutcome {
    let identity = try resolveIdentity()
    let signingKeys = PatchSigningKeys.keys(for: family, identities: [identity])
    guard !signingKeys.isEmpty else { throw PairingStrategyError.identityMissingForFamily }
    let flow: PairingFlow
    if let testEphemeral {
      flow = try PairingFlow(
        transport: transport,
        phoneCert: identity.certificate,
        phoneEph: testEphemeral,
        sensorCertSigningKeys: signingKeys
      )
    } else {
      flow = try PairingFlow(
        transport: transport,
        phoneCert: identity.certificate,
        sensorCertSigningKeys: signingKeys
      )
    }
    let keyProvider: (CommandGatedAuthorizationPreambleResult) throws -> Data = {
      [identity] preamble in
      try Self.authKey(identity: identity, preamble: preamble)
    }
    let result: CommandGatedAuthorizationHandshakeResult
    if let testR2 {
      result = try await flow.runCommandGatedAuthorizationHandshake(
        tail4: credentials.blePin,
        phase5RawKeyProvider: keyProvider,
        r2Provider: { testR2 },
        commandTimeout: commandTimeout
      )
    } else {
      // Default r2Provider generates fresh R2 with the system RNG.
      result = try await flow.runCommandGatedAuthorizationHandshake(
        tail4: credentials.blePin,
        phase5RawKeyProvider: keyProvider,
        commandTimeout: commandTimeout
      )
    }
    let kAuth = try Self.authKey(identity: identity, preamble: result.preamble)
    return FullHandshakeOutcome(result: result, kAuth: kAuth, identityLabel: identity.label)
  }

  public func handshake(
    transport: any PairingTransport,
    credentials: ReaderCredentials,
    commandTimeout: TimeInterval
  ) async throws -> CachedReconnectHandshakeResult {
    let outcome = try await fullHandshake(
      transport: transport, credentials: credentials, commandTimeout: commandTimeout)
    let full = outcome.result
    let preamble = CachedReconnectPreambleResult(
      sensorR1Wire: full.preamble.sensorR1Wire,
      sensorR1: full.preamble.sensorR1,
      nonce7: full.preamble.nonce7
    )
    return CachedReconnectHandshakeResult(
      preamble: preamble,
      phase5Sent: full.phase5Sent,
      phase6Raw: full.phase6Raw,
      phase6: full.phase6,
      sessionMaterial: full.sessionMaterial
    )
  }

  static func authKey(
    identity: AppIdentity, preamble: CommandGatedAuthorizationPreambleResult
  ) throws -> Data {
    let handshake = preamble.phaseHandshake
    let sensorStatic = try EphemeralExchange.parsePeerPubkey(handshake.sensorCert.staticPub)
    return try identity.authKey(
      phoneEphemeral: handshake.phoneEph.privateKey,
      sensorEphemeral: handshake.sensorEphPub,
      sensorStatic: sensorStatic
    )
  }
}
