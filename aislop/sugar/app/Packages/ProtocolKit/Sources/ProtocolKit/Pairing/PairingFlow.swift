import Foundation
import CryptoKit
import Security

// Drives the Patch 3 BLE pairing handshake (Phases 1..7) over a
// `PairingTransport`. This module contains ONLY the orchestration; the
// per-phase data formats live in `PhoneCert.swift`, `SensorCert.swift`,
// and `EphemeralExchange.swift`, and the transport-side framing lives
// in `BleFraming.swift`.
//
// What runs offline against captured wire bytes (covered by tests):
//   Phase 1  send phone cert (162B → 9 fragmented writes)
//   Phase 2  receive sensor cert (140B notify) + parse
//   Phase 3  send phone ephemeral pubkey (65B padded to 72B / 4 writes)
//   Phase 4  receive sensor ephemeral pubkey (65B notify) + 3DH ECDH math
//   Cached reconnect starts at StartAuthorization (0x11), then Phase 5/6.
//
// First-pair Phase 5 plaintext is pinned as `R1 || R2 || blePIN`. The wire
// driver still accepts an injected raw key; callers can now derive one from
// entropy and have chosen the bundled entry source policy.

public struct PairingHandshakeResult: Sendable {
    public let phoneCert: PhoneCert
    public let sensorCert: SensorCert
    public let sensorCertSigningKeyIndex: Int?
    public let phoneEph: EphemeralKeyPair
    public let sensorEphPub: P256.KeyAgreement.PublicKey
    /// ECDH(phone_eph_priv, sensor_static_pub).
    public let sharedEphStatic: Data
    /// ECDH(phone_eph_priv, sensor_eph_pub).
    public let sharedEphEph: Data
}


/// Result of the command-gated fresh-pair preamble through the sensor's
/// Phase 10 R1 challenge. This intentionally stops before the Phase 5 phone
/// response because the first-pair Phase 5 key-source agreement path is not
/// grounded yet.
public struct FirstPairPreambleResult: Sendable {
    public let phaseHandshake: PairingHandshakeResult
    public let sensorR1Wire: Data
    public let sensorR1: Data
    public let nonce7: Data

    public init(
        phaseHandshake: PairingHandshakeResult,
        sensorR1Wire: Data,
        sensorR1: Data,
        nonce7: Data
    ) {
        self.phaseHandshake = phaseHandshake
        self.sensorR1Wire = sensorR1Wire
        self.sensorR1 = sensorR1
        self.nonce7 = nonce7
    }
}

/// The command-gated authorization preamble is the same wire operation used by
/// first-pair and reconnect after a sensor is already known. The older
/// `FirstPairPreambleResult` name is kept for source compatibility.
public typealias CommandGatedAuthorizationPreambleResult = FirstPairPreambleResult

/// Result of the command-gated fresh-pair handshake through Phase 6. The
/// Phase 5 raw key is supplied by the caller so the BLE state machine remains
/// decoupled from source-builder policy and entropy generation.
public struct FirstPairHandshakeResult: Sendable {
    public let preamble: FirstPairPreambleResult
    public let phase5Sent: Phase5Challenge
    public let phase6Raw: Data
    public let phase6: Phase6Response
    public let sessionMaterial: Phase6SessionMaterial
}

/// The Phase 5/6 command-gated authorization result. This is typealiased to the
/// historical first-pair result shape because the bytes and returned material
/// are identical once the caller supplies the accepted 4-byte Phase 5 tail.
public typealias CommandGatedAuthorizationHandshakeResult = FirstPairHandshakeResult

/// Result of the pristine-style cached/direct reconnect preamble. This starts
/// at `StartAuthorization` and intentionally skips certificate and ephemeral
/// exchange.
public struct CachedReconnectPreambleResult: Sendable {
    public let sensorR1Wire: Data
    public let sensorR1: Data
    public let nonce7: Data

    public init(sensorR1Wire: Data, sensorR1: Data, nonce7: Data) {
        self.sensorR1Wire = sensorR1Wire
        self.sensorR1 = sensorR1
        self.nonce7 = nonce7
    }
}

/// Result of the cached/direct reconnect handshake through Phase 6.
public struct CachedReconnectHandshakeResult: Sendable {
    public let preamble: CachedReconnectPreambleResult
    public let phase5Sent: Phase5Challenge
    public let phase6Raw: Data
    public let phase6: Phase6Response
    public let sessionMaterial: Phase6SessionMaterial

    public init(
        preamble: CachedReconnectPreambleResult,
        phase5Sent: Phase5Challenge,
        phase6Raw: Data,
        phase6: Phase6Response,
        sessionMaterial: Phase6SessionMaterial
    ) {
        self.preamble = preamble
        self.phase5Sent = phase5Sent
        self.phase6Raw = phase6Raw
        self.phase6 = phase6
        self.sessionMaterial = sessionMaterial
    }
}

/// Pairing/handshake errors.
///
/// **Classification note for clients:** living in the *pairing* enum does not
/// make a case a *credential* failure. Classify per case before letting any of
/// these contribute to a terminal / re-pair escalation:
///
/// - **Transport** (retry; do NOT escalate to re-pair): `writeTimeout` — a
///   timed-out GATT write is a link fault, not a bad credential. Treat like the
///   `SensorSessionError` cases.
/// - **Genuinely credential-shaped** (may indicate re-pair, but use a *generous*
///   threshold — a full-handshake fallback has repaired apparently
///   credential-related failures on real hardware): `phase6VerificationFailed`,
///   `sensorCertificateVerificationFailed`.
/// - **Configuration / programmer / data-shape** (a retry loop won't help):
///   `commandTransportRequired`, `phoneCertRequired`, `randomFailed`,
///   `sensorR1WrongSize` / `blePINWrongSize` / `tail4WrongSize`,
///   `unexpectedCommandResponse`, `noTrustedSigningKeys`.
/// - **Interrupted authentication** (`authenticationInterrupted`): the sensor
///   stopped answering, the notify stream ended, or it answered with an
///   unexpected command byte. This is evidence, NOT a classification: it is
///   never reported as a credential rejection. The protocol defines no explicit
///   negative response for a refused app certificate (protocol.md: a sensor
///   that does not accept it "drops the link"), so there is no
///   `certificateRejected` case. See `docs/FORK_RWDK.md` § T-02.
public enum PairingFlowError: Error {
    case commandTransportRequired
    case phoneCertRequired
    case unexpectedCommandResponse(label: String, expectedPrefix: Data, actual: Data)
    case sensorR1WrongSize(Int)
    case blePINWrongSize(Int)
    case tail4WrongSize(Int)
    /// Credential-shaped: Phase 6 verification failed. Use a generous re-pair
    /// threshold — a full-handshake fallback often recovers this.
    case phase6VerificationFailed(String)
    case randomFailed(OSStatus)
    /// Transport: a GATT write timed out during the handshake. Retry — this is a
    /// link fault, NOT a credential failure, despite living in this enum.
    case writeTimeout(label: String, seconds: TimeInterval)
    /// Credential-shaped: the sensor certificate failed verification.
    case sensorCertificateVerificationFailed
    /// Configuration: `PairingFlow` was built with no trusted patch-signing
    /// keys. Upstream RWDK silently skipped sensor-certificate verification in
    /// that case; this fork refuses before any transport use.
    case noTrustedSigningKeys
    /// The handshake stopped in `phase`: the transport reported end of stream
    /// or a notify/command timeout, or the sensor answered with an unexpected
    /// command byte. `evidence` carries what was last sent and received.
    case authenticationInterrupted(phase: AuthPhase, evidence: AuthEvidence)
}

extension PairingFlowError: LocalizedError {
    /// Text for presentation. Never includes key material or received bytes.
    public var errorDescription: String? {
        switch self {
        case .commandTransportRequired, .phoneCertRequired, .noTrustedSigningKeys:
            return "The pairing handshake is not configured correctly in this build."
        case .unexpectedCommandResponse(let label, _, _):
            return "The sensor gave an unexpected answer during the handshake (\(label))."
        case .sensorR1WrongSize, .blePINWrongSize, .tail4WrongSize:
            return "The handshake data had an unexpected size."
        case .phase6VerificationFailed:
            return "The sensor rejected the stored pairing key. Pair the sensor again over NFC."
        case .randomFailed:
            return "The system random number generator failed."
        case .writeTimeout(let label, let seconds):
            return "A Bluetooth write timed out after \(Int(seconds)) seconds (\(label))."
        case .sensorCertificateVerificationFailed:
            return "The sensor certificate could not be verified."
        case .authenticationInterrupted(let phase, let evidence):
            if evidence.linkLost {
                return "The sensor dropped the Bluetooth link during the handshake (\(phase.title))."
            }
            return "The sensor stopped answering during the handshake (\(phase.title))."
        }
    }
}

extension AuthPhase {
    /// Short human-readable name of the handshake phase.
    public var title: String {
        switch self {
        case .certificateLoad: return "sending the app certificate"
        case .certificateAcceptance: return "waiting for the certificate to be accepted"
        case .sensorCertificate: return "reading the sensor certificate"
        case .ephemeral: return "key exchange"
        case .challenge: return "challenge"
        case .phase6: return "final confirmation"
        }
    }
}

/// Handshake phase in which an authentication was interrupted.
public enum AuthPhase: String, Sendable, Equatable {
    /// `0x01`, `0x02`, phone certificate write, `0x03`.
    case certificateLoad
    /// Waiting for `0x04 CertificateAccepted` after `0x03`.
    case certificateAcceptance
    /// `0x09`/`0x0a`, sensor certificate notify, `0x0d`.
    case sensorCertificate
    /// Phone ephemeral write, `0x0e`/`0x0f`, sensor ephemeral notify.
    case ephemeral
    /// `0x11`/`0x08`, R1 challenge notify.
    case challenge
    /// Phase 5 write, `0x08`/`0x08`, Phase 6 notify.
    case phase6
}

/// What the flow observed when an authentication was interrupted. Contains no
/// key material: only command bytes and the last raw command/notify payload
/// received (sensor-originated, e.g. a one-byte command response).
public struct AuthEvidence: Sendable, Equatable {
    /// Last single-byte security command written (or attempted).
    public let lastCommandSent: UInt8?
    /// Last payload received from the sensor (command response or notify).
    public let lastBytesReceived: Data?
    /// Seconds since the authentication attempt started.
    public let elapsed: TimeInterval
    /// `String(describing:)` of the transport/flow error that ended it.
    public let underlying: String
    /// The link went down, as opposed to a timeout or an unexpected answer.
    public let linkLost: Bool

    public init(
        lastCommandSent: UInt8?, lastBytesReceived: Data?, elapsed: TimeInterval, underlying: String,
        linkLost: Bool = false
    ) {
        self.lastCommandSent = lastCommandSent
        self.lastBytesReceived = lastBytesReceived
        self.elapsed = elapsed
        self.underlying = underlying
        self.linkLost = linkLost
    }
}

@usableFromInline
func defaultPhase5R2() throws -> Data {
    try secureRandomData(count: 16)
}

@usableFromInline
func secureRandomData(count: Int) throws -> Data {
    guard count >= 0 else {
        throw PairingFlowError.randomFailed(errSecParam)
    }
    var bytes = [UInt8](repeating: 0, count: count)
    let status = bytes.withUnsafeMutableBytes { rawBuffer in
        guard let baseAddress = rawBuffer.baseAddress else { return errSecParam }
        return SecRandomCopyBytes(kSecRandomDefault, rawBuffer.count, baseAddress)
    }
    guard status == errSecSuccess else {
        throw PairingFlowError.randomFailed(status)
    }
    return Data(bytes)
}

public actor PairingFlow {
    let transport: PairingTransport
    let phoneCert: PhoneCert?
    let phoneEph: EphemeralKeyPair
    let sensorCertSigningKeys: [Data]
    private let eventLogger: (@Sendable (String) -> Void)?

    // Evidence for `authenticationInterrupted`. Reset at the start of each
    // public authentication entry point.
    private var authPhase: AuthPhase = .certificateLoad
    private var lastCommandSent: UInt8?
    private var lastBytesReceived: Data?
    private var authStartedAt = Date()

    /// Create a flow for cached/direct reconnects that do not send a phone
    /// certificate or ephemeral public key. Calling full cert/ephemeral
    /// authorization methods on this instance throws `phoneCertRequired`.
    ///
    /// Throws `PairingFlowError.noTrustedSigningKeys` if
    /// `sensorCertSigningKeys` is empty.
    public init(
        transport: PairingTransport,
        sensorCertSigningKeys: [Data] = Patch3PatchSigningKey.known,
        eventLogger: (@Sendable (String) -> Void)? = nil
    ) throws {
        guard !sensorCertSigningKeys.isEmpty else {
            throw PairingFlowError.noTrustedSigningKeys
        }
        self.transport = transport
        self.phoneCert = nil
        self.phoneEph = EphemeralKeyPair()
        self.sensorCertSigningKeys = sensorCertSigningKeys
        self.eventLogger = eventLogger
    }

    /// Full-handshake flow. Throws `PairingFlowError.noTrustedSigningKeys` if
    /// `sensorCertSigningKeys` is empty: for Protocol pass
    /// `PatchSigningKeys.keys(for: .sensor, identities:)`.
    public init(
        transport: PairingTransport,
        phoneCert: PhoneCert,
        phoneEph: EphemeralKeyPair = EphemeralKeyPair(),
        sensorCertSigningKeys: [Data] = Patch3PatchSigningKey.known,
        eventLogger: (@Sendable (String) -> Void)? = nil
    ) throws {
        try self.init(
            transport: transport,
            phoneCert: phoneCert,
            phoneEph: phoneEph,
            sensorCertSigningKeys: sensorCertSigningKeys,
            eventLogger: eventLogger,
            allowEmptySigningKeysForTesting: false
        )
    }

    /// Test-only: with `allowEmptySigningKeysForTesting == true` an empty key
    /// list is accepted and sensor-certificate verification is skipped
    /// (upstream behaviour). Never reachable from the public API.
    internal init(
        transport: PairingTransport,
        phoneCert: PhoneCert?,
        phoneEph: EphemeralKeyPair = EphemeralKeyPair(),
        sensorCertSigningKeys: [Data],
        eventLogger: (@Sendable (String) -> Void)? = nil,
        allowEmptySigningKeysForTesting: Bool
    ) throws {
        guard allowEmptySigningKeysForTesting || !sensorCertSigningKeys.isEmpty else {
            throw PairingFlowError.noTrustedSigningKeys
        }
        self.transport = transport
        self.phoneCert = phoneCert
        self.phoneEph = phoneEph
        self.sensorCertSigningKeys = sensorCertSigningKeys
        self.eventLogger = eventLogger
    }


    /// Run the command-gated fresh-pair security preamble decoded from
    /// `captures/fresh_pair_2026_04_26/btsnoop_hci.log` and
    /// `findings/PROTOCOL_STATE_MACHINE_2026_05_02.md`.
    ///
    /// The sequence reaches the point where the sensor has emitted its 23B
    /// `R1 || nonce7` challenge. It does not send the Phase 5 phone response;
    /// that remains gated on capturing or deriving the real first-pair Phase 5
    /// key source.
    public func runCommandGatedFirstPairPreamble(
        commandTimeout: TimeInterval = 2
    ) async throws -> FirstPairPreambleResult {
        beginAuthentication(at: .certificateLoad)
        do {
            return try await commandGatedPreamble(commandTimeout: commandTimeout)
        } catch {
            throw interruption(from: error)
        }
    }

    private func commandGatedPreamble(
        commandTimeout: TimeInterval
    ) async throws -> FirstPairPreambleResult {
        guard let phoneCert else {
            throw PairingFlowError.phoneCertRequired
        }
        guard let commandTransport = transport as? CommandPairingTransport else {
            throw PairingFlowError.commandTransportRequired
        }

        func waitFor(_ expectedPrefix: Data, label: String) async throws {
            log("wait \(label) expectedPrefix=\(Self.hex(expectedPrefix))")
            let actual = try await commandTransport.awaitCommandResponse(timeout: commandTimeout)
            lastBytesReceived = actual
            log("got \(label) response=\(Self.hex(actual))")
            guard actual.starts(with: expectedPrefix) else {
                throw PairingFlowError.unexpectedCommandResponse(
                    label: label,
                    expectedPrefix: expectedPrefix,
                    actual: actual
                )
            }
        }

        let writeTimeout: TimeInterval = 2

        log("preamble start")
        log("send StartAuthentication 0x01")
        lastCommandSent = 0x01
        try await withWriteTimeout(writeTimeout, label: "StartAuthentication") {
            try await commandTransport.writeCommand(0x01)
        }
        log("send LoadCertificate 0x02")
        lastCommandSent = 0x02
        try await withWriteTimeout(writeTimeout, label: "LoadCertificate") {
            try await commandTransport.writeCommand(0x02)
        }

        log("send phone cert len=\(phoneCert.raw.count)")
        try await withWriteTimeout(writeTimeout, label: "phoneCertWrite") {
            try await self.transport.write(phoneCert.raw, to: .certHandshake)
        }

        log("send SendCertificateLoadDone 0x03")
        lastCommandSent = 0x03
        try await withWriteTimeout(writeTimeout, label: "SendCertificateLoadDone") {
            try await commandTransport.writeCommand(0x03)
        }
        authPhase = .certificateAcceptance
        try await waitFor(Data([0x04]), label: "CertificateAccepted")

        authPhase = .sensorCertificate

        log("send GetCertificate 0x09")
        lastCommandSent = 0x09
        try await withWriteTimeout(writeTimeout, label: "GetCertificate") {
            try await commandTransport.writeCommand(0x09)
        }
        try await waitFor(Data([0x0a]), label: "CertificateReady")

        log("await sensor cert")
        let sensorCertRaw = try await transport.awaitNotify(on: .certHandshake, exactly: SensorCert.totalSize)
        lastBytesReceived = sensorCertRaw
        let sensorCert = try SensorCert(raw: sensorCertRaw)
        let sensorCertSigningKeyIndex = try verifySensorCertificate(sensorCert)
        log("parsed sensor cert len=\(sensorCertRaw.count)")
        log("sensor static pub=\(Self.hex(sensorCert.staticPub)) certKeyIndex=\(sensorCertSigningKeyIndex.map(String.init) ?? "skipped")")

        log("send ValidateCertificate 0x0d")
        lastCommandSent = 0x0d
        try await withWriteTimeout(writeTimeout, label: "ValidateCertificate") {
            try await commandTransport.writeCommand(0x0d)
        }

        authPhase = .ephemeral
        let phase3Wire = padTo(phoneEph.publicKey65, length: 72)
        log("send phone ephemeral len=\(phase3Wire.count)")
        try await withWriteTimeout(writeTimeout, label: "phoneEphemeralWrite") {
            try await self.transport.write(phase3Wire, to: .certHandshake)
        }

        log("send SendEphemeralDone 0x0e")
        lastCommandSent = 0x0e
        try await withWriteTimeout(writeTimeout, label: "SendEphemeralDone") {
            try await commandTransport.writeCommand(0x0e)
        }
        try await waitFor(Data([0x0f]), label: "EphemeralReady")

        log("await sensor ephemeral")
        let sensorEphRaw = try await transport.awaitNotify(on: .certHandshake, exactly: 65)
        lastBytesReceived = sensorEphRaw
        let sensorEphPub = try EphemeralExchange.parsePeerPubkey(sensorEphRaw)
        log("sensor ephemeral pub=\(Self.hex(sensorEphRaw))")
        let sensorStaticPub = try EphemeralExchange.parsePeerPubkey(sensorCert.staticPub)
        let sharedEphStatic = try EphemeralExchange.sharedSecret(
            privateKey: phoneEph.privateKey,
            peer: sensorStaticPub
        )
        let sharedEphEph = try EphemeralExchange.sharedSecret(
            privateKey: phoneEph.privateKey,
            peer: sensorEphPub
        )
        let p4 = PairingHandshakeResult(
            phoneCert: phoneCert,
            sensorCert: sensorCert,
            sensorCertSigningKeyIndex: sensorCertSigningKeyIndex,
            phoneEph: phoneEph,
            sensorEphPub: sensorEphPub,
            sharedEphStatic: sharedEphStatic,
            sharedEphEph: sharedEphEph
        )
        log("computed ECDH static=\(sharedEphStatic.count)B eph=\(sharedEphEph.count)B")

        authPhase = .challenge
        log("send StartAuthorization 0x11")
        lastCommandSent = 0x11
        try await commandTransport.writeCommand(0x11) // StartAuthorization
        try await waitFor(Data([0x08]), label: "ChallengeLoadDone")

        log("await R1 challenge")
        let r1Wire = try await transport.awaitNotify(on: .challenge, exactly: 23)
        lastBytesReceived = r1Wire
        guard r1Wire.count == 23 else {
            throw PairingFlowError.sensorR1WrongSize(r1Wire.count)
        }
        let sensorR1 = r1Wire.subdata(in: 0..<16)
        let nonce7 = r1Wire.subdata(in: 16..<23)
        log("preamble complete R1=\(Self.hex(sensorR1)) nonce7=\(Self.hex(nonce7))")
        return FirstPairPreambleResult(
            phaseHandshake: p4,
            sensorR1Wire: r1Wire,
            sensorR1: sensorR1,
            nonce7: nonce7
        )
    }

    /// Semantic alias for the command-gated cert/ephemeral/challenge preamble
    /// used by both first-pair candidates and saved-state reconnect/recovery.
    public func runCommandGatedAuthorizationPreamble(
        commandTimeout: TimeInterval = 2
    ) async throws -> CommandGatedAuthorizationPreambleResult {
        try await runCommandGatedFirstPairPreamble(commandTimeout: commandTimeout)
    }

    /// Run the cached/direct reconnect preamble observed in pristine
    /// post-pairing reconnects.
    ///
    /// Wire shape:
    ///   `0x11 StartAuthorization`
    ///   → command notify prefix `0x08`
    ///   → challenge notify `R1_16 || nonce7`.
    ///
    /// This path skips `StartAuthentication`, phone certificate, sensor
    /// certificate, phone ephemeral, and sensor ephemeral. It only succeeds
    /// when the caller already has cached Phase 5 material accepted by the
    /// sensor for the saved receiver/session state.
    public func runCachedReconnectPreamble(
        commandTimeout: TimeInterval = 2
    ) async throws -> CachedReconnectPreambleResult {
        beginAuthentication(at: .challenge)
        do {
            return try await cachedReconnectPreamble(commandTimeout: commandTimeout)
        } catch {
            throw interruption(from: error)
        }
    }

    private func cachedReconnectPreamble(
        commandTimeout: TimeInterval
    ) async throws -> CachedReconnectPreambleResult {
        guard let commandTransport = transport as? CommandPairingTransport else {
            throw PairingFlowError.commandTransportRequired
        }

        func waitFor(_ expectedPrefix: Data, label: String) async throws {
            log("wait \(label) expectedPrefix=\(Self.hex(expectedPrefix))")
            let actual = try await commandTransport.awaitCommandResponse(timeout: commandTimeout)
            lastBytesReceived = actual
            log("got \(label) response=\(Self.hex(actual))")
            guard actual.starts(with: expectedPrefix) else {
                throw PairingFlowError.unexpectedCommandResponse(
                    label: label,
                    expectedPrefix: expectedPrefix,
                    actual: actual
                )
            }
        }

        log("cached reconnect preamble start")
        authPhase = .challenge
        log("send StartAuthorization 0x11")
        lastCommandSent = 0x11
        try await withWriteTimeout(2, label: "StartAuthorization") {
            try await commandTransport.writeCommand(0x11)
        }
        try await waitFor(Data([0x08]), label: "ChallengeLoadDone")

        log("await cached reconnect R1 challenge")
        let r1Wire = try await transport.awaitNotify(on: .challenge, exactly: 23)
        lastBytesReceived = r1Wire
        guard r1Wire.count == 23 else {
            throw PairingFlowError.sensorR1WrongSize(r1Wire.count)
        }
        let sensorR1 = r1Wire.subdata(in: 0..<16)
        let nonce7 = r1Wire.subdata(in: 16..<23)
        log("cached reconnect preamble complete R1=\(Self.hex(sensorR1)) nonce7=\(Self.hex(nonce7))")
        return CachedReconnectPreambleResult(
            sensorR1Wire: r1Wire,
            sensorR1: sensorR1,
            nonce7: nonce7
        )
    }

    /// Run pristine-style cached/direct reconnect through Phase 6.
    ///
    /// This is the shortest observed successful post-pairing reconnect path:
    /// it starts at `StartAuthorization`, sends a Phase 5 response derived from
    /// cached/saved state, then verifies the Phase 6 session material. If the
    /// sensor rejects this path, integrations should fall back to the full
    /// command-gated authorization path.
    public func runCachedReconnectHandshake(
        tail4: Data,
        phase5RawKeyProvider: (CachedReconnectPreambleResult) throws -> Data,
        r2Provider: () throws -> Data = defaultPhase5R2,
        phase5Cipher: (Data) throws -> AESBlockEncrypt = AppIdentity.phase5Cipher,
        commandTimeout: TimeInterval = 2
    ) async throws -> CachedReconnectHandshakeResult {
        guard tail4.count == 4 else {
            throw PairingFlowError.tail4WrongSize(tail4.count)
        }

        beginAuthentication(at: .challenge)
        do {
            return try await cachedReconnectHandshake(
                tail4: tail4,
                phase5RawKeyProvider: phase5RawKeyProvider,
                r2Provider: r2Provider,
                phase5Cipher: phase5Cipher,
                commandTimeout: commandTimeout
            )
        } catch {
            throw interruption(from: error)
        }
    }

    private func cachedReconnectHandshake(
        tail4: Data,
        phase5RawKeyProvider: (CachedReconnectPreambleResult) throws -> Data,
        r2Provider: () throws -> Data,
        phase5Cipher: (Data) throws -> AESBlockEncrypt,
        commandTimeout: TimeInterval
    ) async throws -> CachedReconnectHandshakeResult {
        log("cached reconnect handshake start tail4=\(Self.hex(tail4))")
        let preamble = try await cachedReconnectPreamble(commandTimeout: commandTimeout)
        let phase5R2 = try r2Provider()
        log("generated R2 len=\(phase5R2.count) data=\(Self.hex(phase5R2))")
        guard phase5R2.count == 16 else {
            throw ChallengeError.wrongPlaintextSize(preamble.sensorR1.count + phase5R2.count + tail4.count)
        }

        let phase5RawKey = try phase5RawKeyProvider(preamble)
        log("derived cached reconnect Phase 5 raw key len=\(phase5RawKey.count) data=\(Self.hex(phase5RawKey))")
        guard phase5RawKey.count == 16 else {
            throw ChallengeError.wrongKeySize(phase5RawKey.count)
        }
        let phase5Block = try phase5Cipher(phase5RawKey)
        let phase5Plaintext = preamble.sensorR1 + phase5R2 + tail4
        authPhase = .phase6
        let phase5 = try Phase5Challenge.encrypt(
            plaintext: phase5Plaintext,
            aes: phase5Block,
            nonce: preamble.nonce7
        )
        log("send cached reconnect Phase 5 len=\(phase5.wireBytes.count) data=\(Self.hex(phase5.wireBytes))")
        try await withWriteTimeout(2, label: "cachedReconnectPhase5Write") {
            try await self.transport.write(phase5.wireBytes, to: .challenge)
        }
        try await sendChallengeLoadDoneIfAvailable(commandTimeout: commandTimeout)

        log("await cached reconnect Phase 6")
        let phase6Raw = try await transport.awaitNotify(on: .challenge, exactly: Phase6Response.wireSize)
        lastBytesReceived = phase6Raw
        let phase6 = try Phase6Response.decode(phase6Raw)
        let sessionMaterial = try phase6.decrypt(aes: phase5Block)
        guard sessionMaterial.phoneR2 == phase5R2 else {
            throw PairingFlowError.phase6VerificationFailed("Phase 6 R2 echo mismatch")
        }
        guard sessionMaterial.sensorR1 == preamble.sensorR1 else {
            throw PairingFlowError.phase6VerificationFailed("Phase 6 R1 echo mismatch")
        }

        return CachedReconnectHandshakeResult(
            preamble: preamble,
            phase5Sent: phase5,
            phase6Raw: phase6Raw,
            phase6: phase6,
            sessionMaterial: sessionMaterial
        )
    }

    /// Convenience overload for callers that already have the cached/direct
    /// reconnect Phase 5 raw key.
    public func runCachedReconnectHandshake(
        tail4: Data,
        phase5RawKey: Data,
        r2Provider: () throws -> Data = defaultPhase5R2,
        phase5Cipher: (Data) throws -> AESBlockEncrypt = AppIdentity.phase5Cipher,
        commandTimeout: TimeInterval = 2
    ) async throws -> CachedReconnectHandshakeResult {
        try await runCachedReconnectHandshake(
            tail4: tail4,
            phase5RawKeyProvider: { _ in phase5RawKey },
            r2Provider: r2Provider,
            phase5Cipher: phase5Cipher,
            commandTimeout: commandTimeout
        )
    }

    /// Run the command-gated authorization handshake through Phase 6 using an
    /// injected Phase 5 raw key.
    ///
    /// This is the reusable full authorization wire driver for initial pairing
    /// candidates and saved-state reconnect/recovery fallback. For the shorter
    /// pristine-style saved-state reconnect attempt, use
    /// `runCachedReconnectHandshake(...)`.
    ///
    /// The key provider is called after the cert/ephemeral preamble and the
    /// sensor's `R1 || nonce7` notify, so source derivation can use the sensor
    /// cert, both ECDH secrets, R1, nonce, and the accepted 4-byte Phase 5 tail
    /// without changing this wire driver.
    public func runCommandGatedAuthorizationHandshake(
        tail4: Data,
        phase5RawKeyProvider: (CommandGatedAuthorizationPreambleResult) throws -> Data,
        r2Provider: () throws -> Data = defaultPhase5R2,
        phase5Cipher: (Data) throws -> AESBlockEncrypt = AppIdentity.phase5Cipher,
        commandTimeout: TimeInterval = 2
    ) async throws -> CommandGatedAuthorizationHandshakeResult {
        guard tail4.count == 4 else {
            throw PairingFlowError.tail4WrongSize(tail4.count)
        }

        beginAuthentication(at: .certificateLoad)
        do {
            return try await commandGatedAuthorizationHandshake(
                tail4: tail4,
                phase5RawKeyProvider: phase5RawKeyProvider,
                r2Provider: r2Provider,
                phase5Cipher: phase5Cipher,
                commandTimeout: commandTimeout
            )
        } catch {
            throw interruption(from: error)
        }
    }

    private func commandGatedAuthorizationHandshake(
        tail4: Data,
        phase5RawKeyProvider: (CommandGatedAuthorizationPreambleResult) throws -> Data,
        r2Provider: () throws -> Data,
        phase5Cipher: (Data) throws -> AESBlockEncrypt,
        commandTimeout: TimeInterval
    ) async throws -> CommandGatedAuthorizationHandshakeResult {
        log("authorization handshake start tail4=\(Self.hex(tail4))")
        let preamble = try await commandGatedPreamble(commandTimeout: commandTimeout)
        let phase5R2 = try r2Provider()
        log("generated R2 len=\(phase5R2.count) data=\(Self.hex(phase5R2))")
        guard phase5R2.count == 16 else {
            throw ChallengeError.wrongPlaintextSize(preamble.sensorR1.count + phase5R2.count + tail4.count)
        }

        let phase5RawKey = try phase5RawKeyProvider(preamble)
        log("derived Phase 5 raw key len=\(phase5RawKey.count) data=\(Self.hex(phase5RawKey))")
        guard phase5RawKey.count == 16 else {
            throw ChallengeError.wrongKeySize(phase5RawKey.count)
        }
        let phase5Block = try phase5Cipher(phase5RawKey)
        let phase5Plaintext = preamble.sensorR1 + phase5R2 + tail4
        authPhase = .phase6
        let phase5 = try Phase5Challenge.encrypt(
            plaintext: phase5Plaintext,
            aes: phase5Block,
            nonce: preamble.nonce7
        )
        log("send Phase 5 len=\(phase5.wireBytes.count) data=\(Self.hex(phase5.wireBytes))")
        try await withWriteTimeout(2, label: "authorizationPhase5Write") {
            try await self.transport.write(phase5.wireBytes, to: .challenge)
        }
        try await sendChallengeLoadDoneIfAvailable(commandTimeout: commandTimeout)

        log("await Phase 6")
        let phase6Raw = try await transport.awaitNotify(on: .challenge, exactly: Phase6Response.wireSize)
        lastBytesReceived = phase6Raw
        let phase6 = try Phase6Response.decode(phase6Raw)
        let sessionMaterial = try phase6.decrypt(aes: phase5Block)
        guard sessionMaterial.phoneR2 == phase5R2 else {
            throw PairingFlowError.phase6VerificationFailed("Phase 6 R2 echo mismatch")
        }
        guard sessionMaterial.sensorR1 == preamble.sensorR1 else {
            throw PairingFlowError.phase6VerificationFailed("Phase 6 R1 echo mismatch")
        }

        return FirstPairHandshakeResult(
            preamble: preamble,
            phase5Sent: phase5,
            phase6Raw: phase6Raw,
            phase6: phase6,
            sessionMaterial: sessionMaterial
        )
    }

    /// Backward-compatible first-pair spelling for callers that supply the NFC
    /// BLE PIN as the 4-byte Phase 5 tail.
    public func runCommandGatedFirstPairHandshake(
        blePIN: Data,
        phase5RawKeyProvider: (FirstPairPreambleResult) throws -> Data,
        r2Provider: () throws -> Data = defaultPhase5R2,
        phase5Cipher: (Data) throws -> AESBlockEncrypt = AppIdentity.phase5Cipher,
        commandTimeout: TimeInterval = 2
    ) async throws -> FirstPairHandshakeResult {
        guard blePIN.count == 4 else {
            throw PairingFlowError.blePINWrongSize(blePIN.count)
        }
        log("first-pair handshake start blePIN=\(Self.hex(blePIN))")
        return try await runCommandGatedAuthorizationHandshake(
            tail4: blePIN,
            phase5RawKeyProvider: phase5RawKeyProvider,
            r2Provider: r2Provider,
            phase5Cipher: phase5Cipher,
            commandTimeout: commandTimeout
        )
    }

    private func log(_ message: String) {
        eventLogger?("PairingFlow: \(message)")
    }

    private func beginAuthentication(at phase: AuthPhase) {
        authPhase = phase
        lastCommandSent = nil
        lastBytesReceived = nil
        authStartedAt = Date()
    }

    /// Wrap transport-level interruptions (lost link, end of notify stream, notify or
    /// command-response timeout, unexpected command response) into
    /// `authenticationInterrupted` with the current phase and evidence. Every
    /// other error passes through unchanged, including an already-wrapped one.
    private func interruption(from error: Error) -> Error {
        guard Self.isInterruption(error) else { return error }
        let evidence = AuthEvidence(
            lastCommandSent: lastCommandSent,
            lastBytesReceived: lastBytesReceived,
            elapsed: Date().timeIntervalSince(authStartedAt),
            underlying: String(describing: error),
            linkLost: Self.isLinkLoss(error)
        )
        log("authentication interrupted phase=\(authPhase.rawValue) lastCommand=\(lastCommandSent.map { String(format: "0x%02x", $0) } ?? "none") underlying=\(evidence.underlying)")
        return PairingFlowError.authenticationInterrupted(phase: authPhase, evidence: evidence)
    }

    /// A lost link fails a pending write with `SensorSessionError.disconnected`
    /// and a pending notify with `notifyStreamEnded`.
    nonisolated static func isLinkLoss(_ error: Error) -> Bool {
        #if canImport(CoreBluetooth) && (canImport(UIKit) || canImport(AppKit))
        switch error {
        case SensorSessionError.disconnected, SensorSessionTransportError.notifyStreamEnded:
            return true
        default:
            break
        }
        #endif
        return false
    }

    nonisolated static func isInterruption(_ error: Error) -> Bool {
        if isLinkLoss(error) { return true }
        if case PairingFlowError.unexpectedCommandResponse = error {
            return true
        }
        #if canImport(CoreBluetooth) && (canImport(UIKit) || canImport(AppKit))
        switch error {
        case SensorSessionTransportError.notifyTimeout:
            return true
        default:
            break
        }
        #endif
        return false
    }

    /// Races `work` against a wall-clock timeout. Used to bound BLE
    /// `writeCommand` / `write` calls — those await CoreBluetooth's
    /// didWriteValueFor callback, which never fires on a half-dead link.
    /// Field log captured 10 minutes of foreground silence after
    /// `send StartAuthentication 0x01` was written but the sensor never
    /// acknowledged; without this the awaits park indefinitely.
    private func withWriteTimeout<T: Sendable>(
        _ seconds: TimeInterval,
        label: String,
        _ work: @Sendable @escaping () async throws -> T
    ) async throws -> T {
        let box = WriteTimeoutBox<T>()
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<T, Error>) in
            let workTask = Task.detached {
                do {
                    let value = try await work()
                    box.resume(.success(value), with: cont)
                } catch {
                    box.resume(.failure(error), with: cont)
                }
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + seconds) {
                if box.timeout(with: cont, label: label, seconds: seconds) {
                    workTask.cancel()
                }
            }
        }
    }

    private func verifySensorCertificate(_ sensorCert: SensorCert) throws -> Int? {
        guard !sensorCertSigningKeys.isEmpty else {
            // Only reachable through the internal testing initializer.
            log("sensor cert verification skipped (testing initializer)")
            return nil
        }
        guard let index = try sensorCert.verifiedSigningKeyIndex(in: sensorCertSigningKeys) else {
            throw PairingFlowError.sensorCertificateVerificationFailed
        }
        log("sensor cert verified signingKeyIndex=\(index)")
        return index
    }

    /// Atomic single-resume guard for `withWriteTimeout`. Earlier
    /// `withThrowingTaskGroup` + `Task.sleep` implementation didn't fire
    /// reliably in production logs — possibly an actor-isolation
    /// interaction when called from this actor. This version uses
    /// `Task.detached` + `DispatchQueue.asyncAfter`, both well-tested
    /// primitives that race independently of the cooperative scheduler.
    private final class WriteTimeoutBox<T>: @unchecked Sendable {
        private let lock = NSLock()
        private var resumed = false

        func resume(_ result: Result<T, Error>, with cont: CheckedContinuation<T, Error>) {
            lock.lock()
            let already = resumed
            resumed = true
            lock.unlock()
            guard !already else { return }
            switch result {
            case .success(let v): cont.resume(returning: v)
            case .failure(let e): cont.resume(throwing: e)
            }
        }

        /// Returns true if this is the side that actually resumed (caller
        /// cancels the still-running work task in that case).
        func timeout(
            with cont: CheckedContinuation<T, Error>,
            label: String,
            seconds: TimeInterval
        ) -> Bool {
            lock.lock()
            let already = resumed
            resumed = true
            lock.unlock()
            guard !already else { return false }
            cont.resume(throwing: PairingFlowError.writeTimeout(label: label, seconds: seconds))
            return true
        }
    }

    nonisolated private static func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    private func sendChallengeLoadDoneIfAvailable(commandTimeout: TimeInterval = 2) async throws {
        guard let commandTransport = transport as? CommandPairingTransport else {
            return
        }
        log("send SendChallengeLoadDone 0x08")
        lastCommandSent = 0x08
        try await commandTransport.writeCommand(0x08)
        let actual = try await commandTransport.awaitCommandResponse(timeout: commandTimeout)
        lastBytesReceived = actual
        log("got PatchChallengeLoadDone response=\(Self.hex(actual))")
        guard actual.starts(with: Data([0x08])) else {
            throw PairingFlowError.unexpectedCommandResponse(
                label: "PatchChallengeLoadDone",
                expectedPrefix: Data([0x08]),
                actual: actual
            )
        }
    }
}

@inline(__always) func padTo(_ data: Data, length: Int) -> Data {
    if data.count >= length { return data }
    var out = Data(capacity: length)
    out.append(data)
    out.append(Data(count: length - data.count))
    return out
}
