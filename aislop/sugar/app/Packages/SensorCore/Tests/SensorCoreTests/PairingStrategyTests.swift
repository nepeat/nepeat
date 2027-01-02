import CryptoKit
import Foundation
import ProtocolKit
import XCTest

@testable import SensorCore

/// Strategy selection and the NFC pairing planners. All credentials here are
/// synthetic test values; no real sensor material is used.
final class PairingStrategyTests: XCTestCase {
  private let kAuth = Data((0x40..<0x50).map(UInt8.init))
  private let pin = Data([0xde, 0xad, 0xbe, 0xef])
  private let sensorR1 = Data((0x10..<0x20).map(UInt8.init))
  private let challengeNonce = Data([0x21, 0x04, 0x00, 0x00, 0x8f, 0x8c, 0x4b])
  private let phase6Nonce = Data([0x22, 0x04, 0x00, 0x00, 0x7f, 0x43, 0x8e])
  private let phoneR2 = Data((0x30..<0x40).map(UInt8.init))
  private let kEnc = Data((0x50..<0x60).map(UInt8.init))
  private let ivEnc = Data((0x60..<0x68).map(UInt8.init))

  override func tearDown() {
    AppIdentities.uninstall()
    super.tearDown()
  }

  private func credentials() throws -> ReaderCredentials {
    try ReaderCredentials(
      accountID: "a421", kAuthHex: Hex.encode(kAuth), blePinHex: Hex.encode(pin))
  }

  private func syntheticIdentity(
    label: String = "synthetic", signer: P256.Signing.PrivateKey? = nil
  ) throws -> (AppIdentity, P256.Signing.PrivateKey) {
    let identityKey = P256.KeyAgreement.PrivateKey()
    let signer = signer ?? P256.Signing.PrivateKey()
    var cert = [UInt8](repeating: 0, count: PhoneCert.totalSize)
    cert[0] = 0x03
    cert[1] = 0x01
    cert.replaceSubrange(PhoneCert.pubkeyRange, with: identityKey.publicKey.x963Representation)
    let identity = try AppIdentity(
      label: label, privateKey: identityKey, certificate: PhoneCert(raw: Data(cert)),
      productTypes: [9], securityVersions: [3],
      patchSigningPublicKey: signer.publicKey.x963Representation)
    return (identity, signer)
  }

  func testCachedStrategySpeaksOnlyShortFlow() async throws {
    let aes = AESCCM.commonCryptoBlockEncrypt(key: kAuth)
    let (ct, tag) = try AESCCM.encrypt(
      nonce: phase6Nonce, plaintext: phoneR2 + sensorR1 + kEnc + ivEnc, tagLength: 4, aes: aes)
    let transport = StrategyScriptedTransport(
      commandResponses: [Data([0x08]), Data([0x08])],
      challengeNotifies: [sensorR1 + challengeNonce, ct + tag + phase6Nonce])
    let strategy = CachedReconnectStrategy(r2: phoneR2)
    let result = try await strategy.handshake(
      transport: transport, credentials: try credentials(), commandTimeout: 2)
    let commands = await transport.commands
    XCTAssertEqual(commands, [0x11, 0x08], "only StartAuthorization + SendChallengeLoadDone")
    XCTAssertEqual(result.sessionMaterial.kEnc, kEnc)
  }

  func testFullStrategyWithoutIdentityThrowsBeforeTransportUse() async throws {
    AppIdentities.uninstall()
    let strategy = FullHandshakeStrategy(family: .sensor)
    let transport = StrategyScriptedTransport(commandResponses: [], challengeNotifies: [])
    XCTAssertThrowsError(try strategy.resolveIdentity()) { error in
      XCTAssertEqual(error as? PairingStrategyError, .identityMissing)
    }
    do {
      _ = try await strategy.handshake(
        transport: transport, credentials: try credentials(), commandTimeout: 2)
      XCTFail("expected identityMissing")
    } catch let error as PairingStrategyError {
      XCTAssertEqual(error, .identityMissing)
    }
    let commands = await transport.commands
    XCTAssertTrue(commands.isEmpty, "no transport use without an installed identity")
  }

  func testFullStrategyRejectsFamilyWithoutIdentity() throws {
    // A synthetic identity declaring productTypes [9] serves .sensor.
    let (declared, _) = try syntheticIdentity()
    AppIdentities.install([declared])
    XCTAssertEqual(try FullHandshakeStrategy(family: .sensor).resolveIdentity().label, "synthetic")

    // An identity without productTypes never serves .sensor (legacy shape).
    let plainKey = P256.KeyAgreement.PrivateKey()
    var cert = [UInt8](repeating: 0, count: PhoneCert.totalSize)
    cert.replaceSubrange(
      PhoneCert.pubkeyRange, with: plainKey.publicKey.x963Representation)
    let legacyOnly = try AppIdentity(
      label: "legacy", privateKey: plainKey, certificate: PhoneCert(raw: Data(cert)))
    AppIdentities.uninstall()
    AppIdentities.install([legacyOnly])
    XCTAssertThrowsError(try FullHandshakeStrategy(family: .sensor).resolveIdentity()) { error in
      XCTAssertEqual(error as? PairingStrategyError, .identityMissingForFamily)
    }
  }

  func testFullStrategyRunsCommandGatedSequenceAndReturnsAuthKey() async throws {
    // Pin PairingFlow's ephemeral key so the scripted sensor side can seal
    // Phase 6 under the kAuth the strategy derives from the same identity.
    let (identity, signer) = try syntheticIdentity()
    AppIdentities.uninstall()
    AppIdentities.install([identity])

    let sensorStatic = P256.KeyAgreement.PrivateKey()
    let sensorEphemeral = P256.KeyAgreement.PrivateKey()
    let sensorCert = try Self.sensorCert(staticKey: sensorStatic, signedBy: signer)
    let sensorEphPub = sensorEphemeral.publicKey.x963Representation

    let phoneEphRaw = Data((0x70..<0x90).map(UInt8.init))
    let phoneEph = try P256.KeyAgreement.PrivateKey(rawRepresentation: phoneEphRaw)
    let ephemeral = EphemeralKeyPair(privateKey: phoneEph)
    let expectedKAuth = try identity.authKey(
      phoneEphemeral: phoneEph,
      sensorEphemeral: sensorEphemeral.publicKey,
      sensorStatic: sensorStatic.publicKey)
    let aes = AESCCM.commonCryptoBlockEncrypt(key: expectedKAuth)
    let (ct, tag) = try AESCCM.encrypt(
      nonce: phase6Nonce, plaintext: phoneR2 + sensorR1 + kEnc + ivEnc, tagLength: 4, aes: aes)

    let transport = StrategyScriptedTransport(
      commandResponses: [Data([0x04]), Data([0x0a]), Data([0x0f]), Data([0x08]), Data([0x08])],
      certNotifies: [sensorCert, sensorEphPub],
      challengeNotifies: [sensorR1 + challengeNonce, ct + tag + phase6Nonce]
    )
    let strategy = FullHandshakeStrategy(
      identity: identity, ephemeral: ephemeral, r2: phoneR2)
    let outcome = try await strategy.fullHandshake(
      transport: transport, credentials: try credentials(), commandTimeout: 2)
    XCTAssertEqual(outcome.kAuth, expectedKAuth)
    XCTAssertEqual(outcome.identityLabel, "synthetic")
    XCTAssertEqual(outcome.result.sessionMaterial.kEnc, kEnc)
    XCTAssertEqual(outcome.result.sessionMaterial.ivEnc, ivEnc)

    let commands = await transport.commands
    XCTAssertEqual(
      commands, [0x01, 0x02, 0x03, 0x09, 0x0d, 0x0e, 0x11, 0x08],
      "full command-gated sequence")
    let messages = await transport.messages
    let certWrite = try XCTUnwrap(messages.first { $0.characteristic == .certHandshake })
    XCTAssertEqual(certWrite.message.count, 162, "phone certificate write")
    // Phase 5 write decrypts under the derived kAuth to R1 || R2 || PIN.
    let phase5Write = try XCTUnwrap(messages.last { $0.characteristic == .challenge })
    let phase5 = try Phase5Challenge.decode(phase5Write.message)
    XCTAssertEqual(
      try phase5.decrypt(sessionKey: expectedKAuth, nonce: challengeNonce),
      sensorR1 + phoneR2 + pin)
  }

  func testFullStrategyHandshakeAdapterReturnsCachedShape() async throws {
    let (identity, signer) = try syntheticIdentity()
    AppIdentities.uninstall()
    AppIdentities.install([identity])
    let sensorStatic = P256.KeyAgreement.PrivateKey()
    let sensorEphemeral = P256.KeyAgreement.PrivateKey()
    let sensorCert = try Self.sensorCert(staticKey: sensorStatic, signedBy: signer)
    let phoneEphRaw = Data((0x70..<0x90).map(UInt8.init))
    let phoneEph = try P256.KeyAgreement.PrivateKey(rawRepresentation: phoneEphRaw)
    let ephemeral = EphemeralKeyPair(privateKey: phoneEph)
    let expectedKAuth = try identity.authKey(
      phoneEphemeral: phoneEph, sensorEphemeral: sensorEphemeral.publicKey,
      sensorStatic: sensorStatic.publicKey)
    let aes = AESCCM.commonCryptoBlockEncrypt(key: expectedKAuth)
    let (ct, tag) = try AESCCM.encrypt(
      nonce: phase6Nonce, plaintext: phoneR2 + sensorR1 + kEnc + ivEnc, tagLength: 4, aes: aes)
    let transport = StrategyScriptedTransport(
      commandResponses: [Data([0x04]), Data([0x0a]), Data([0x0f]), Data([0x08]), Data([0x08])],
      certNotifies: [sensorCert, sensorEphemeral.publicKey.x963Representation],
      challengeNotifies: [sensorR1 + challengeNonce, ct + tag + phase6Nonce]
    )
    let result = try await FullHandshakeStrategy(
      identity: identity, ephemeral: ephemeral, r2: phoneR2
    ).handshake(
      transport: transport, credentials: try credentials(), commandTimeout: 2)
    XCTAssertEqual(result.preamble.sensorR1, sensorR1)
    XCTAssertEqual(result.preamble.nonce7, challengeNonce)
    XCTAssertEqual(result.sessionMaterial.kEnc, kEnc)
  }

  func testReceiverIDMatchesBackendDerivation() throws {
    XCTAssertEqual(try NFCPairingPlanner.receiverID(accountID: "a421"), 1_630_810_673)
    XCTAssertEqual(try NFCPairingPlanner.receiverID(accountID: "a421XYZ"), 1_630_810_673)
    XCTAssertEqual(try NFCPairingPlanner.receiverID(accountID: "ABCD"), 0x4142_4344)
    XCTAssertThrowsError(try NFCPairingPlanner.receiverID(accountID: "abc"))
    XCTAssertThrowsError(try NFCPairingPlanner.receiverID(accountID: "é421"))
  }

  func testRecommendedModeFollowsPatchInfoState() {
    XCTAssertEqual(NFCPairingPlanner.recommendedMode(stateByte: 0x01), .freshActivation)
    XCTAssertEqual(NFCPairingPlanner.recommendedMode(stateByte: 0x04), .takeover)
    XCTAssertNil(NFCPairingPlanner.recommendedMode(stateByte: 0x06))
    XCTAssertNil(NFCPairingPlanner.recommendedMode(stateByte: 0x08))
  }

  func testTerminatedSensorIsRejectedBeforeAnySwitchCommand() throws {
    let states: [UInt8] = [0x06, 0x08]
    for state in states {
      let info = try Patch3NFCPatchInfo(raw: Self.sensorPatchInfoFrame(state: state))
      XCTAssertEqual(info.recommendedCommandCode, .switchReceiver)
      XCTAssertThrowsError(
        try NFCPairingPlanner.validate(patchInfo: info, mode: .takeover)
      ) { error in
        XCTAssertEqual(error as? NFCActivationError, .sensorTerminated)
      }
      // The scan-result mapper refuses too, even with a valid activation response.
      let response = try Patch3NFCActivationResponse(
        raw: Data(hexString: "00a50058f9b8df22cc3225ec72102f0000ad06"))
      XCTAssertThrowsError(
        try NFCPairingService.pairedSensor(
          result: Patch3NFCScanResult(patchInfo: info, activationResponse: response),
          mode: .takeover, receiverID: 7)
      ) { error in
        XCTAssertEqual(error as? NFCActivationError, .sensorTerminated)
      }
    }
    // An active sensor still passes.
    let active = try Patch3NFCPatchInfo(raw: Self.sensorPatchInfoFrame(state: 0x04))
    XCTAssertNoThrow(try NFCPairingPlanner.validate(patchInfo: active, mode: .takeover))
  }

  func testPairedSensorReceiverIDIsBigEndianDisplayAndWireIsLittleEndian() throws {
    let response = try Patch3NFCActivationResponse(
      raw: Data(hexString: "00a50058f9b8df22cc3225ec72102f0000ad06"))
    let info = try Patch3NFCPatchInfo(raw: Self.sensorPatchInfoFrame(state: 0x04))
    let receiverID = try NFCPairingPlanner.receiverID(accountID: "a421")
    let paired = try NFCPairingService.pairedSensor(
      result: Patch3NFCScanResult(patchInfo: info, activationResponse: response),
      mode: .takeover, receiverID: receiverID)
    XCTAssertEqual(paired.receiverIDHex, "61343231", "display hex is big-endian")
    XCTAssertEqual(Patch3ReceiverID(receiverID).littleEndianHex, "31323461")
    // The 0xA8 body puts the receiver ID little-endian after the time.
    let body = NFCActivationCommand.metcrc(timeSeconds: 0x69ee_2bfc, receiverID: receiverID)
    XCTAssertEqual(body.prefix(8).hex, "fc2bee6931323461")
  }

  func testBLERetryRepeatsDiscoveryFailuresWithTheSameNFCResult() async throws {
    var attempts = 0
    var sleeps: [TimeInterval] = []
    let value = try await BLEPairingRetry.run(
      maxAttempts: 3, delay: 5,
      attempt: {
        attempts += 1
        if attempts < 3 { throw NFCActivationError.sensorNotFound }
        return Data([0xaa])
      },
      sleep: { sleeps.append($0) })
    XCTAssertEqual(value, Data([0xaa]))
    XCTAssertEqual(attempts, 3)
    XCTAssertEqual(sleeps, [5, 5])
  }

  func testBLERetryStopsOnHandshakeFailure() async {
    var attempts = 0
    var sleeps: [TimeInterval] = []
    do {
      _ = try await BLEPairingRetry.run(
        maxAttempts: 3, delay: 5,
        attempt: { () async throws -> Data in
          attempts += 1
          throw NFCActivationError.identityMissing
        },
        sleep: { sleeps.append($0) })
      XCTFail("expected identityMissing")
    } catch {
      XCTAssertEqual(error as? NFCActivationError, .identityMissing)
    }
    XCTAssertEqual(attempts, 1, "credential/handshake failures are not retried")
    XCTAssertTrue(sleeps.isEmpty)
  }

  func testBLERetryRetriesScannerTimeoutAndGivesUpAfterLastAttempt() async {
    XCTAssertTrue(BLEPairingRetry.isRetryable(SensorScannerError.timeout("30s")))
    XCTAssertTrue(BLEPairingRetry.isRetryable(SensorScannerError.connectionFailed("lost")))
    XCTAssertFalse(BLEPairingRetry.isRetryable(SensorScannerError.bluetoothPoweredOff))
    XCTAssertTrue(BLEPairingRetry.isRetryable(NFCActivationError.sensorNotFound))
    XCTAssertFalse(BLEPairingRetry.isRetryable(NFCActivationError.scanFailed("other")))

    var attempts = 0
    var sleeps: [TimeInterval] = []
    do {
      _ = try await BLEPairingRetry.run(
        maxAttempts: 3, delay: 1,
        attempt: { () async throws -> Data in
          attempts += 1
          throw SensorScannerError.timeout("120s")
        },
        sleep: { sleeps.append($0) })
      XCTFail("expected timeout")
    } catch {
      guard case SensorScannerError.timeout = error else {
        XCTFail("expected timeout, got \(error)")
        return
      }
    }
    XCTAssertEqual(attempts, 3)
    XCTAssertEqual(sleeps, [1, 1])
  }

  func testBLERetryDefaultsAreLongerThanTheOldPairingWindow() {
    // Defaults documented on BLEPairingRunner: 3 attempts, 120 s connect each.
    XCTAssertEqual(BLEPairingRetry.defaultAttempts, 3)
    XCTAssertGreaterThanOrEqual(BLEPairingRetry.defaultDelay, 5)
  }

  func testBleLocalNameStripsSeparators() {
    XCTAssertEqual(
      NFCPairingPlanner.bleLocalName(addressDisplay: "CC:22:DF:B8:F9:58"), "CC22DFB8F958")
  }

  /// Synthetic sensor-family (`productType 9`, `securityVersion 3`) patch
  /// info frame with a valid Abbott CRC, serial `SYNTH0001`. No real sensor.
  private static func sensorPatchInfoFrame(state: UInt8 = 0x04) -> Data {
    // firstnfc body: securityVersion 3, region, generation, wear 20160 min,
    // firmware bytes, productType 9, warmup 60 min (12 x 5), state.
    var body: [UInt8] = [
      0x03, 0x00,  // securityVersion 3
      0x01, 0x00,  // region
      0x01, 0x00,  // generation
      0xC0, 0x4E,  // wear 20160 minutes
      0x01, 0x02, 0x03, 0x04,  // firmware
      0x09,        // productType 9
      0x0C,        // warmup 60 min (raw x5)
      state,
    ]
    body += Array("SYNTH0001".utf8)
    precondition(body.count == 24)
    let crc = NFCActivationCommand.sensorCRC16(Data(body))
    return Data([0x00, 0xa5, 0x00] + body + [UInt8(crc & 0xff), UInt8(crc >> 8)])
  }

  func testCardScanRejectsAnotherSensorBeforeSwitchingReceiver() throws {
    let info = try Patch3NFCPatchInfo(raw: Self.sensorPatchInfoFrame())
    XCTAssertNoThrow(
      try NFCPairingPlanner.validate(
        patchInfo: info, mode: .takeover, expectedSerial: "SYNTH0001"))
    XCTAssertThrowsError(
      try NFCPairingPlanner.validate(
        patchInfo: info, mode: .takeover, expectedSerial: "SYNTH0002")
    ) { error in
      XCTAssertEqual(error as? NFCActivationError, .scanFailed("Scan the sensor you selected."))
    }
  }

  func testPairedSensorFromActivationResponse() throws {
    // Synthetic 19-byte activation response (same shape as the ProtocolKit
    // fixture vectors): address, PIN, activation time, trailing CRC.
    let response = try Patch3NFCActivationResponse(
      raw: Data(hexString: "00a50058f9b8df22cc3225ec72102f0000ad06"))
    let info = try Patch3NFCPatchInfo(raw: Self.sensorPatchInfoFrame(state: 0x04))
    XCTAssertEqual(info.family, .sensor)
    let result = Patch3NFCScanResult(
      patchInfo: info, commandCode: .switchReceiver, commandParameters: Data(),
      activationResponse: response)
    let paired = try NFCPairingService.pairedSensor(
      result: result, mode: .takeover,
      receiverID: try NFCPairingPlanner.receiverID(accountID: "a421"))
    XCTAssertEqual(paired.kind, .takeover)
    XCTAssertEqual(paired.serial, "SYNTH0001")
    XCTAssertEqual(paired.bleAddress, "CC:22:DF:B8:F9:58")
    XCTAssertEqual(paired.blePinHex, "3225ec72")
    XCTAssertEqual(paired.activationTime, 12048)
    XCTAssertEqual(paired.productType, 9)
    XCTAssertEqual(paired.securityVersion, 3)
    XCTAssertEqual(paired.warmupMinutes, 60)
    XCTAssertEqual(paired.wearDurationMinutes, 20160)
    XCTAssertTrue(paired.hasActivationCredentials)
    XCTAssertEqual(paired.receiverIDHex, "61343231")
    var withKey = paired
    withKey.kAuthHex = Hex.encode(kAuth)
    let creds = try withKey.readerCredentials(accountID: "a421")
    XCTAssertEqual(creds.blePin, Data([0x32, 0x25, 0xec, 0x72]))
    XCTAssertEqual(creds.kAuth, kAuth)
  }

  func testPairedSensorRejectsUnsupportedFamily() throws {
    // Patch 3 (productType 4) is not served by the app identity.
    let info = try Patch3NFCPatchInfo(
      raw: Data(hexString: "00a50001000200010060541e020401040c04305252433938394151c6ca"))
    XCTAssertEqual(info.family, .patch3)
    XCTAssertThrowsError(
      try NFCPairingService.pairedSensor(
        result: Patch3NFCScanResult(patchInfo: info), mode: .takeover, receiverID: 7)
    ) { error in
      XCTAssertEqual(error as? NFCActivationError, .unsupportedFamily)
    }
  }

  func testReadPatchInfoScanYieldsNoCredentials() throws {
    let info = try Patch3NFCPatchInfo(raw: Self.sensorPatchInfoFrame(state: 0x04))
    let result = Patch3NFCScanResult(patchInfo: info)
    let paired = try NFCPairingService.pairedSensor(
      result: result, mode: .readPatchInfo, receiverID: 7)
    XCTAssertEqual(paired.kind, .patchInfoRead)
    XCTAssertFalse(paired.hasActivationCredentials)
  }

  private static func sensorCert(
    staticKey: P256.KeyAgreement.PrivateKey, signedBy signer: P256.Signing.PrivateKey
  ) throws -> Data {
    var payload = Data(repeating: 0x5a, count: SensorCert.headerRange.count)
    payload.append(staticKey.publicKey.x963Representation)
    let signature = try signer.signature(for: payload).rawRepresentation
    return payload + signature
  }
}

private extension Data {
  init(hexString: String) {
    var data = Data(capacity: hexString.count / 2)
    var idx = hexString.startIndex
    while idx < hexString.endIndex {
      let next = hexString.index(idx, offsetBy: 2)
      if let byte = UInt8(hexString[idx..<next], radix: 16) { data.append(byte) }
      idx = next
    }
    self = data
  }

  var hex: String { map { String(format: "%02x", $0) }.joined() }
}


private actor StrategyScriptedTransport: CommandPairingTransport {
  struct MessageWrite: Equatable {
    let characteristic: BleCharRef
    let message: Data
  }

  private var pendingCommandResponses: [Data]
  private var pendingCertNotifies: [Data]
  private var pendingChallengeNotifies: [Data]
  private(set) var commands: [UInt8] = []
  private(set) var messages: [MessageWrite] = []

  init(
    commandResponses: [Data], certNotifies: [Data] = [], challengeNotifies: [Data]
  ) {
    self.pendingCommandResponses = commandResponses
    self.pendingCertNotifies = certNotifies
    self.pendingChallengeNotifies = challengeNotifies
  }

  func write(_ message: Data, to characteristic: BleCharRef) async throws {
    messages.append(MessageWrite(characteristic: characteristic, message: message))
  }

  func awaitNotify(on characteristic: BleCharRef, exactly n: Int) async throws -> Data {
    switch characteristic {
    case .certHandshake:
      guard !pendingCertNotifies.isEmpty else { throw StrategyScriptedError.unexpected }
      let next = pendingCertNotifies.removeFirst()
      guard next.count == n else { throw StrategyScriptedError.unexpected }
      return next
    case .challenge:
      guard !pendingChallengeNotifies.isEmpty else { throw StrategyScriptedError.unexpected }
      let next = pendingChallengeNotifies.removeFirst()
      guard next.count == n else { throw StrategyScriptedError.unexpected }
      return next
    }
  }

  func writeCommand(_ command: UInt8) async throws {
    commands.append(command)
  }

  func awaitCommandResponse(timeout: TimeInterval) async throws -> Data {
    guard !pendingCommandResponses.isEmpty else { throw StrategyScriptedError.unexpected }
    return pendingCommandResponses.removeFirst()
  }
}

private enum StrategyScriptedError: Error { case unexpected }
