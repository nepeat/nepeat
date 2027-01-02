import Foundation
import ProtocolKit
import XCTest

@testable import SensorCore

final class HexTests: XCTestCase {
  func testDecodeStripsSeparatorsAndPrefix() throws {
    XCTAssertEqual(try Hex.decode("0xde:ad be-ef_01"), Data([0xde, 0xad, 0xbe, 0xef, 0x01]))
    XCTAssertEqual(try Hex.decode(""), Data())
  }

  func testDecodeRejectsBadInput() {
    XCTAssertThrowsError(try Hex.decode("abc"))
    XCTAssertThrowsError(try Hex.decode("zz"))
    XCTAssertEqual(try Hex.encode(Data([0x00, 0x0a, 0xff])), "000aff")
  }
}

final class ReceiverIDTests: XCTestCase {
  func testFirstFourASCIIBytesBigEndian() throws {
    XCTAssertEqual(try ReceiverID.derive(fromAccountID: "a421"), 0x6134_3231)
    XCTAssertEqual(try ReceiverID.derive(fromAccountID: "a421XYZ"), 0x6134_3231)
    XCTAssertEqual(try ReceiverID.derive(fromAccountID: "a421"), 1_630_810_673)
    XCTAssertEqual(try ReceiverID.derive(fromAccountID: "ABCD"), 0x4142_4344)
  }

  func testRejectsShortOrNonASCII() {
    XCTAssertThrowsError(try ReceiverID.derive(fromAccountID: "abc"))
    XCTAssertThrowsError(try ReceiverID.derive(fromAccountID: "é421"))
  }
}

final class ReaderCredentialsTests: XCTestCase {
  func testAcceptsValidHex() throws {
    let creds = try ReaderCredentials(
      accountID: "a421", kAuthHex: String(repeating: "ab", count: 16), blePinHex: "deadbeef")
    XCTAssertEqual(creds.kAuth.count, 16)
    XCTAssertEqual(creds.blePin, Data([0xde, 0xad, 0xbe, 0xef]))
    XCTAssertEqual(creds.receiverID, 0x6134_3231)
  }

  func testRejectsWrongLengthsAndBadID() {
    XCTAssertThrowsError(
      try ReaderCredentials(accountID: "a421", kAuthHex: "abcd", blePinHex: "deadbeef"))
    XCTAssertThrowsError(
      try ReaderCredentials(
        accountID: "a421", kAuthHex: String(repeating: "ab", count: 16), blePinHex: "dead"))
    XCTAssertThrowsError(
      try ReaderCredentials(
        accountID: "ab", kAuthHex: String(repeating: "ab", count: 16), blePinHex: "deadbeef"))
    XCTAssertThrowsError(
      try ReaderCredentials(accountID: "a421", kAuthHex: "nothex", blePinHex: "deadbeef"))
  }
}

final class CoexistencePolicyTests: XCTestCase {
  func testConnectAndReleaseReleasesOnWindow() {
    let policy = CoexistencePolicy(
      mode: .connectAndRelease, captureWindow: 90, minimumHold: 20, cooldown: 180)
    XCTAssertEqual(policy.decide(progress: CaptureProgress(), elapsed: 10), .keepHolding)
    XCTAssertEqual(
      policy.decide(progress: CaptureProgress(), elapsed: 90), .release(.captureWindowElapsed))
  }

  func testConnectAndReleaseReleasesEarlyWhenCaptureComplete() {
    let policy = CoexistencePolicy(
      mode: .connectAndRelease, captureWindow: 90, minimumHold: 20, cooldown: 180)
    let progress = CaptureProgress(liveSampleCount: 1, historicSampleCount: 1)
    XCTAssertEqual(
      policy.decide(progress: progress, elapsed: 5), .keepHolding, "minimum hold still applies")
    XCTAssertEqual(policy.decide(progress: progress, elapsed: 20), .release(.captureComplete))
    XCTAssertEqual(
      policy.decide(progress: CaptureProgress(liveSampleCount: 1), elapsed: 25), .keepHolding)
  }

  func testHoldNeverReleases() {
    let policy = CoexistencePolicy(mode: .hold, captureWindow: 90, minimumHold: 20, cooldown: 180)
    XCTAssertEqual(
      policy.decide(
        progress: CaptureProgress(liveSampleCount: 5, historicSampleCount: 9), elapsed: 100_000),
      .keepHolding)
  }

  func testDelays() {
    let policy = CoexistencePolicy(
      mode: .connectAndRelease, captureWindow: 90, minimumHold: 20, cooldown: 180,
      reconnectBackoff: 3, maxReconnectBackoff: 60)
    XCTAssertEqual(policy.delayAfterRelease(reason: .captureComplete), 180)
    XCTAssertEqual(policy.delayAfterRelease(reason: .captureWindowElapsed), 180)
    XCTAssertEqual(policy.delayAfterRelease(reason: .linkLost), 3)
    XCTAssertEqual(policy.delayAfterRelease(reason: .stoppedByUser), 0)
    XCTAssertEqual(policy.failureBackoff(attempt: 1), 3)
    XCTAssertEqual(policy.failureBackoff(attempt: 2), 6)
    XCTAssertEqual(policy.failureBackoff(attempt: 10), 60)
  }
}

final class GlucoseSampleMapperTests: XCTestCase {
  private struct Expected: Decodable {
    let glucose_channel: Int?
    let life_count: UInt16
    let historic_life_count: UInt16
    let glucose_valid: Bool
    let uncapped_mgdl: UInt16?
    let historic_uncapped_mgdl: UInt16?
  }
  private struct Vector: Decodable {
    let id: String
    let plaintext_hex: String
    let expected: Expected
  }
  private struct File: Decodable { let vectors: [Vector] }

  private func loadVectors() throws -> [Vector] {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .appendingPathComponent("Fixtures/protocol_realtime_vectors.json")
    return try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).vectors
  }

  func testAllTwelvePublicVectorsMapConsistently() throws {
    let activation: Int64 = 1_700_000_000
    let mapper = GlucoseSampleMapper(
      sessionID: "sess-1", activationEpoch: activation, warmupMinutes: 60)
    let vectors = try loadVectors()
    XCTAssertEqual(vectors.count, 12)
    for vector in vectors {
      let reading = try ProtocolRealtimeReading(plaintext: try Hex.decode(vector.plaintext_hex))
      let samples = mapper.live(from: reading)
      let live = samples.first { $0.origin == .live }
      if vector.expected.glucose_valid, let expected = vector.expected.uncapped_mgdl,
        vector.expected.life_count >= 60, (39...501).contains(Int(expected))
      {
        let sample = try XCTUnwrap(live, vector.id)
        XCTAssertEqual(sample.valueMgDL, Int(expected), vector.id)
        XCTAssertEqual(sample.lifeCount, Int(vector.expected.life_count), vector.id)
        XCTAssertEqual(
          sample.measuredAt,
          Date(
            timeIntervalSince1970: TimeInterval(activation + 60 * Int64(vector.expected.life_count))
          ), vector.id)
        XCTAssertEqual(sample.syncIdentifier, "sess-1:\(vector.expected.life_count)", vector.id)
      } else {
        XCTAssertNilOrWarmup(live, vector)
      }
      if let historic = samples.first(where: { $0.origin == .embeddedHistoric }) {
        XCTAssertEqual(
          historic.valueMgDL, Int(try XCTUnwrap(vector.expected.historic_uncapped_mgdl)), vector.id)
        XCTAssertEqual(historic.lifeCount, Int(vector.expected.historic_life_count), vector.id)
      }
    }
  }

  private func XCTAssertNilOrWarmup(
    _ sample: GlucoseSample?, _ vector: Vector, file: StaticString = #filePath, line: UInt = #line
  ) {
    if vector.expected.life_count < 60 {
      XCTAssertNil(
        sample, "warm-up vector \(vector.id) must not produce a sample", file: file, line: line)
    } else if !vector.expected.glucose_valid {
      XCTAssertNil(
        sample, "flagged vector \(vector.id) must not produce a sample", file: file, line: line)
    }
  }

  func testRejectsQualityFlaggedWordAndOutOfRange() {
    let mapper = GlucoseSampleMapper(sessionID: "s", activationEpoch: 0, warmupMinutes: 60)
    XCTAssertNil(
      mapper.make(
        lifeCount: 100, word: ProtocolReadingWord(raw: 0x80C8), origin: .live, trend: nil,
        rateCenti: nil))
    XCTAssertNil(
      mapper.make(
        lifeCount: 100, word: ProtocolReadingWord(raw: 600), origin: .live, trend: nil,
        rateCenti: nil))
    XCTAssertNil(
      mapper.make(
        lifeCount: 100, word: ProtocolReadingWord(raw: 20), origin: .live, trend: nil,
        rateCenti: nil))
    XCTAssertEqual(
      mapper.make(
        lifeCount: 100, word: ProtocolReadingWord(raw: 120), origin: .live, trend: 3, rateCenti: 5)?
        .valueMgDL, 120)
    XCTAssertEqual(
      mapper.make(
        lifeCount: 60, word: ProtocolReadingWord(raw: 120), origin: .live, trend: nil,
        rateCenti: nil)?.lifeCount, 60)
    XCTAssertNil(
      mapper.make(
        lifeCount: 59, word: ProtocolReadingWord(raw: 120), origin: .live, trend: nil,
        rateCenti: nil))
  }

  func testHistoricalPageAndFastDataMapping() throws {
    let mapper = GlucoseSampleMapper(sessionID: "s", activationEpoch: 1000, warmupMinutes: 60)
    // start word with bit 15 set: lifeCount 100, values 101, 102, 103, terminator 0
    var page = Data([100 & 0xff, 0x80 | (100 >> 8)])
    for value in [101, 102, 103, 0] {
      page.append(UInt8(value & 0xff))
      page.append(UInt8(value >> 8))
    }
    let parsed = try ProtocolHistoricalPage(plaintext: page)
    let samples = mapper.historic(from: parsed)
    XCTAssertEqual(samples.map(\.lifeCount), [100, 105, 110])
    XCTAssertEqual(samples.map(\.valueMgDL), [101, 102, 103])
    XCTAssertEqual(samples.map(\.syncIdentifier), ["s:100", "s:105", "s:110"])
    XCTAssertTrue(samples.allSatisfy { $0.origin == .historicPage })

    var fast = Data([120 & 0xff, 0x80 | (120 >> 8)])
    fast.append(Data(count: 8))
    fast.append(contentsOf: [0x79, 0x00, 0x6c, 0x00])
    let fastParsed = try ProtocolFastData(plaintext: fast)
    let fastSamples = mapper.fast(from: fastParsed)
    XCTAssertEqual(fastSamples.first?.valueMgDL, 121)
    XCTAssertEqual(fastSamples.first?.lifeCount, 120)
    XCTAssertEqual(fastSamples.last?.valueMgDL, 108)
    XCTAssertEqual(fastSamples.last?.lifeCount, Int(fastParsed.historicLifeCount))
  }

  func testDeduplicatorCollapsesOverlappingSources() {
    var dedupe = SampleDeduplicator()
    let mapper = GlucoseSampleMapper(sessionID: "s", activationEpoch: 0, warmupMinutes: 60)
    let a = mapper.make(
      lifeCount: 100, word: ProtocolReadingWord(raw: 120), origin: .live, trend: nil, rateCenti: nil
    )!
    let b = mapper.make(
      lifeCount: 100, word: ProtocolReadingWord(raw: 120), origin: .historicPage, trend: nil,
      rateCenti: nil)!
    let c = mapper.make(
      lifeCount: 105, word: ProtocolReadingWord(raw: 121), origin: .historicPage, trend: nil,
      rateCenti: nil)!
    XCTAssertEqual(dedupe.take([a, b, c]).map(\.syncIdentifier), ["s:100", "s:105"])
    XCTAssertEqual(dedupe.take([a, c]).count, 0)
    XCTAssertTrue(dedupe.contains("s:100"))
  }

  func testBackfillAnchorTracksHighWaterMarks() {
    var anchor = BackfillAnchor()
    let mapper = GlucoseSampleMapper(sessionID: "s", activationEpoch: 0, warmupMinutes: 60)
    let live = mapper.make(
      lifeCount: 140, word: ProtocolReadingWord(raw: 120), origin: .live, trend: nil, rateCenti: nil
    )!
    let hist = mapper.make(
      lifeCount: 120, word: ProtocolReadingWord(raw: 121), origin: .historicPage, trend: nil,
      rateCenti: nil)!
    anchor.observe([live, hist])
    XCTAssertEqual(anchor.lastLifeCount, 140)
    XCTAssertEqual(anchor.lastHistoricLifeCount, 120)
  }
}

/// Drives the real `PairingFlow.runCachedReconnectHandshake` against a scripted
/// sensor and checks that only the short flow is spoken, then decrypts a sealed
/// Protocol realtime frame and a patch status with the resulting session keys.
final class CachedReconnectTests: XCTestCase {
  private let kAuth = Data((0x40..<0x50).map(UInt8.init))
  private let pin = Data([0xde, 0xad, 0xbe, 0xef])
  private let sensorR1 = Data((0x10..<0x20).map(UInt8.init))
  private let challengeNonce = Data([0x21, 0x04, 0x00, 0x00, 0x8f, 0x8c, 0x4b])
  private let phase6Nonce = Data([0x22, 0x04, 0x00, 0x00, 0x7f, 0x43, 0x8e])
  private let phoneR2 = Data((0x30..<0x40).map(UInt8.init))
  private let kEnc = Data((0x50..<0x60).map(UInt8.init))
  private let ivEnc = Data((0x60..<0x68).map(UInt8.init))

  private func runHandshake() async throws -> (CachedReconnectHandshakeResult, ScriptedTransport) {
    let aes = AESCCM.commonCryptoBlockEncrypt(key: kAuth)
    let phase6Plaintext = phoneR2 + sensorR1 + kEnc + ivEnc
    let (ct, tag) = try AESCCM.encrypt(
      nonce: phase6Nonce, plaintext: phase6Plaintext, tagLength: 4, aes: aes)
    let transport = ScriptedTransport(
      commandResponses: [Data([0x08]), Data([0x08])],
      challengeNotifies: [sensorR1 + challengeNonce, ct + tag + phase6Nonce]
    )
    let flow = try PairingFlow(
      transport: transport, sensorCertSigningKeys: Patch3PatchSigningKey.known)
    let result = try await flow.runCachedReconnectHandshake(
      tail4: pin,
      phase5RawKey: kAuth,
      r2Provider: { self.phoneR2 },
      commandTimeout: 2
    )
    return (result, transport)
  }

  func testShortFlowOnlyAndPhase5UsesStoredKAuthAndPin() async throws {
    let (result, transport) = try await runHandshake()
    let commands = await transport.commandWrites
    let messages = await transport.messageWrites
    XCTAssertEqual(
      commands, [0x11, 0x08],
      "only StartAuthorization + SendChallengeLoadDone; never 0x01/0x02/0x03/0x09/0x0d/0x0e")
    XCTAssertEqual(messages.count, 1)
    XCTAssertEqual(messages.first?.characteristic, .challenge)
    XCTAssertEqual(messages.first?.message.count, 54)
    let plaintext = try result.phase5Sent.decrypt(
      aes: AESCCM.commonCryptoBlockEncrypt(key: kAuth), nonce: challengeNonce)
    XCTAssertEqual(plaintext, sensorR1 + phoneR2 + pin)
    XCTAssertEqual(result.sessionMaterial.kEnc, kEnc)
    XCTAssertEqual(result.sessionMaterial.ivEnc, ivEnc)
  }

  func testWrongKAuthFailsPhase6AndNeverFallsBackToFullHandshake() async throws {
    let aes = AESCCM.commonCryptoBlockEncrypt(key: Data(repeating: 0x99, count: 16))
    let (ct, tag) = try AESCCM.encrypt(
      nonce: phase6Nonce, plaintext: phoneR2 + sensorR1 + kEnc + ivEnc, tagLength: 4, aes: aes)
    let transport = ScriptedTransport(
      commandResponses: [Data([0x08]), Data([0x08])],
      challengeNotifies: [sensorR1 + challengeNonce, ct + tag + phase6Nonce]
    )
    let flow = try PairingFlow(
      transport: transport, sensorCertSigningKeys: Patch3PatchSigningKey.known)
    do {
      _ = try await flow.runCachedReconnectHandshake(
        tail4: pin, phase5RawKey: kAuth, r2Provider: { self.phoneR2 })
      XCTFail("expected phase 6 verification failure")
    } catch {
      // Any failure is terminal for this attempt: the caller drops the link
      // and retries the cached flow later; it never escalates to the full handshake.
      XCTAssertNotNil(error)
    }
    let commands = await transport.commandWrites
    XCTAssertEqual(commands, [0x11, 0x08])
    let messages = await transport.messageWrites
    XCTAssertEqual(messages.count, 1, "only the Phase 5 write; no cert or ephemeral exchange")
    XCTAssertEqual(messages.first?.characteristic, .challenge)
  }

  func testDecryptsSealedRealtimeAndPatchStatusAndStartsOutgoingSequenceAtOne() async throws {
    let (result, _) = try await runHandshake()
    let session = try DataPlaneSession(sessionMaterial: result.sessionMaterial)

    let vector = try loadFirstUsableVector()
    let reading = try ProtocolRealtimeReading(plaintext: vector)
    let glucoseFrame = try session.crypto.encrypt(plaintext: vector, sequence: 7, kind: .kind3)
    let raw = glucoseFrame.raw
    XCTAssertEqual(raw.count, 57)
    // Protocol glucose frames arrive split; feed 15 + 42 bytes like the sensor does.
    XCTAssertNil(session.ingest(fragment: raw.prefix(15), channel: .glucoseData))
    let packet = try XCTUnwrap(session.ingest(fragment: raw.dropFirst(15), channel: .glucoseData))
    guard case .sensorRealtime(let decoded) = packet.payload else {
      return XCTFail("expected sensorRealtime, got \(packet.payload)")
    }
    XCTAssertEqual(decoded, reading)
    XCTAssertEqual(packet.kind, .kind3)

    // A frame under the wrong key must not decode.
    let bogus = try DataPlaneCrypto(kEnc: Data(repeating: 0, count: 16), ivEnc: ivEnc).encrypt(
      plaintext: vector, sequence: 8, kind: .kind3)
    XCTAssertNil(session.ingest(fragment: bogus.raw, channel: .glucoseData))

    var statusPlain = Data(count: 14)
    statusPlain[0] = 0x10
    statusPlain[8] = 140
    statusPlain[7] = 2
    let statusFrame = try session.crypto.encrypt(plaintext: statusPlain, sequence: 1, kind: .kind2)
    let statusPacket = try XCTUnwrap(
      session.ingest(fragment: statusFrame.raw, channel: .patchStatus))
    guard case .patchStatus(let status) = statusPacket.payload else {
      return XCTFail("expected patchStatus, got \(statusPacket.payload)")
    }
    XCTAssertEqual(status.currentLifeCount, 140)

    let first = try session.patchControlFrame(
      for: PatchControlCommand.historicalBackfillGreaterEqual(lifeCount: 120, family: .sensor))
    let second = try session.patchControlFrame(
      for: PatchControlCommand.clinicalBackfillGreaterEqual(lifeCount: 141, family: .sensor))
    XCTAssertEqual(first.sequenceNumber, 1)
    XCTAssertEqual(second.sequenceNumber, 2)
    let decrypted = try session.crypto.decrypt(first, kind: .patchControlWrite)
    XCTAssertEqual(decrypted, Data([0x01, 0x02, 0x01, 120, 0, 0, 0]))
  }

  func testBackfillCommandsRespectAnchors() async throws {
    let (result, _) = try await runHandshake()
    let session = try DataPlaneSession(sessionMaterial: result.sessionMaterial)
    let fresh = session.backfillCommands(
      currentLifeCount: 140, anchor: BackfillAnchor(lastHistoricLifeCount: nil, lastLifeCount: nil))
    XCTAssertEqual(
      fresh.map(\.plaintext), [Data([0x01, 0x02, 0x01, 5, 0, 0, 0])],
      "no clinical request without a live anchor")
    let caughtUp = session.backfillCommands(
      currentLifeCount: 140, anchor: BackfillAnchor(lastHistoricLifeCount: 115, lastLifeCount: 138))
    XCTAssertEqual(
      caughtUp.map(\.plaintext),
      [Data([0x01, 0x02, 0x01, 115, 0, 0, 0]), Data([0x01, 0x03, 0x01, 139, 0, 0, 0])])
    let historicOnly = session.backfillCommands(
      currentLifeCount: 140, anchor: BackfillAnchor(lastHistoricLifeCount: 115, lastLifeCount: 140))
    XCTAssertEqual(historicOnly.map(\.plaintext), [Data([0x01, 0x02, 0x01, 115, 0, 0, 0])])
    let complete = session.backfillCommands(
      currentLifeCount: 140, anchor: BackfillAnchor(lastHistoricLifeCount: 120, lastLifeCount: 140))
    XCTAssertTrue(complete.isEmpty)
  }

  private func loadFirstUsableVector() throws -> Data {
    struct Expected: Decodable {
      let glucose_valid: Bool
      let life_count: UInt16
    }
    struct Vector: Decodable {
      let plaintext_hex: String
      let expected: Expected
    }
    struct File: Decodable { let vectors: [Vector] }
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .appendingPathComponent("Fixtures/protocol_realtime_vectors.json")
    let file = try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
    let v = try XCTUnwrap(
      file.vectors.first { $0.expected.glucose_valid && $0.expected.life_count >= 60 })
    return try Hex.decode(v.plaintext_hex)
  }
}

private actor ScriptedTransport: CommandPairingTransport {
  struct MessageWrite: Equatable {
    let characteristic: BleCharRef
    let message: Data
    var characteristic2: BleCharRef { characteristic }
  }

  private var pendingCommandResponses: [Data]
  private var pendingChallengeNotifies: [Data]
  private(set) var commandWrites: [UInt8] = []
  private(set) var messageWrites: [(characteristic: BleCharRef, message: Data)] = []

  init(commandResponses: [Data], challengeNotifies: [Data]) {
    self.pendingCommandResponses = commandResponses
    self.pendingChallengeNotifies = challengeNotifies
  }

  func write(_ message: Data, to characteristic: BleCharRef) async throws {
    messageWrites.append((characteristic, message))
  }

  func awaitNotify(on characteristic: BleCharRef, exactly n: Int) async throws -> Data {
    guard characteristic == .challenge, !pendingChallengeNotifies.isEmpty else {
      throw ScriptedError.unexpected
    }
    let next = pendingChallengeNotifies.removeFirst()
    guard next.count == n else { throw ScriptedError.unexpected }
    return next
  }

  func writeCommand(_ command: UInt8) async throws {
    commandWrites.append(command)
  }

  func awaitCommandResponse(timeout: TimeInterval) async throws -> Data {
    guard !pendingCommandResponses.isEmpty else { throw ScriptedError.unexpected }
    return pendingCommandResponses.removeFirst()
  }
}

private enum ScriptedError: Error { case unexpected }
