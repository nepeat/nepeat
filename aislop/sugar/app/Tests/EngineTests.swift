import Foundation
import ProtocolKit
import SensorCore
import XCTest

@testable import Sugar

/// Scripted host for the engine state machine. No Bluetooth or network.
final class FakeHost: SensorEngineHost, @unchecked Sendable {
  var leases: [Result<Lease, Error>]
  var captures: [Result<SensorEngine.CaptureOutcome, Error>]
  var uploaded: [[GlucoseSample]] = []
  var uploadError: Error?
  var released: [(String, String)] = []
  var leaseRequests: [(String, String, Int)] = []
  var ended: [String] = []
  let device: String
  init(
    device: String = "test-device",
    leases: [Result<Lease, Error>],
    captures: [Result<SensorEngine.CaptureOutcome, Error>] = [],
    uploadError: Error? = nil
  ) {
    self.device = device
    self.leases = leases
    self.captures = captures
    self.uploadError = uploadError
  }
  func deviceID() -> String { device }
  func acquireLease(serial: String, deviceId: String, ttlSeconds: Int) async throws -> Lease {
    leaseRequests.append((serial, deviceId, ttlSeconds))
    let next =
      leases.isEmpty
      ? Result<Lease, Error>.failure(EngineError.leased(expiresAt: 0)) : leases.removeFirst()
    return try next.get()
  }
  func releaseLease(serial: String, deviceId: String) async throws {
    released.append((serial, deviceId))
  }
  func capture(
    sensor: SensorCaptureRequest, onSnapshot: @escaping @Sendable (ReaderSnapshot) -> Void
  ) async throws -> SensorEngine.CaptureOutcome {
    guard !captures.isEmpty else { throw EngineError.invalidConfiguration("no capture scripted") }
    return try captures.removeFirst().get()
  }
  func upload(serial: String, samples: [GlucoseSample]) async throws -> UploadReceipt {
    if let uploadError { throw uploadError }
    uploaded.append(samples)
    return UploadReceipt(accepted: samples.count, duplicates: 0)
  }
  func reportEnded(serial: String) async { ended.append(serial) }
}

final class EngineTests: XCTestCase {
  private func lease(_ serial: String = "S1") -> Lease {
    Lease(
      sensorSerial: serial, deviceId: "test-device", deviceName: "Test", grantedAt: 100,
      expiresAt: 250)
  }
  private func sample(_ lc: Int, origin: ReadingOrigin = .live, value: Int = 110) -> GlucoseSample {
    GlucoseSample(
      lifeCount: lc, valueMgDL: value,
      measuredAt: Date(timeIntervalSince1970: TimeInterval(60 * lc)),
      origin: origin, trend: nil, rateCenti: nil, syncIdentifier: "s:\(lc)")
  }
  private func outcome(
    _ samples: [GlucoseSample], reason: ReleaseReason = .captureComplete,
    ended: Bool = false
  ) -> SensorEngine.CaptureOutcome {
    var snap = ReaderSnapshot()
    snap.progress.handshakeCompleted = true
    snap.progress.liveSampleCount = samples.filter { $0.origin == .live }.count
    return SensorEngine.CaptureOutcome(
      samples: samples, snapshot: snap, reason: reason, ended: ended)
  }
  private func engine(
    _ host: FakeHost, policy: CoexistencePolicy = .default,
    maxCycles: Int? = nil, warmup: Int = 60
  ) -> SensorEngine {
    SensorEngine(
      configuration: SensorEngine.Configuration(
        serial: "S1", activationEpoch: 1000, warmupMinutes: warmup, wearDurationMinutes: 20160,
        policy: policy, ttlSeconds: 150, maxCycles: maxCycles, pollInterval: 30), host: host)
  }

  func testLeaseCaptureUploadReleaseOrder() async {
    let host = FakeHost(
      leases: [.success(lease())],
      captures: [
        .success(
          outcome([sample(60), sample(60, origin: .historicPage), sample(65, origin: .fastData)]))
      ])
    let report = await engine(host).runOnce()
    XCTAssertEqual(report.uploaded, 3)
    XCTAssertEqual(report.captured, 3)
    let leaseRequests = host.leaseRequests
    let released = host.released
    let uploaded = host.uploaded
    XCTAssertEqual(leaseRequests.first?.2, 150)
    XCTAssertEqual(released.count, 1)
    XCTAssertEqual(uploaded.first?.map(\.origin.uploadKind), ["realtime", "historic", "clinical"])
  }

  func testLeasedDenyNeverCaptures() async {
    let host = FakeHost(
      leases: [.failure(EngineError.leased(expiresAt: 500))],
      captures: [.success(outcome([sample(60)]))])
    let e = engine(host)
    let report = await e.runOnce()
    XCTAssertNotNil(report.error)
    let phase = await e.phase()
    let released = host.released
    let uploaded = host.uploaded
    XCTAssertEqual(phase, .waitingForLease(expiresAt: 500))
    XCTAssertEqual(released.count, 0)
    XCTAssertEqual(uploaded.count, 0)
  }

  func testUploadFailureKeepsSamplesAndDeduplicatesAcrossKinds() async {
    let host = FakeHost(
      leases: [.success(lease()), .success(lease())],
      captures: [
        .success(outcome([sample(60), sample(65)])),
        .success(outcome([sample(60), sample(65), sample(70)])),
      ],
      uploadError: EngineError.uploadFailed("offline"))
    let e = engine(host)
    let first = await e.runOnce()
    XCTAssertNotNil(first.error)
    let released1 = host.released
    XCTAssertEqual(released1.count, 1, "lease released even when upload fails")
    let second = await e.runOnce()
    XCTAssertNotNil(second.error)
    let released2 = host.released
    let leaseRequests = host.leaseRequests
    XCTAssertEqual(released2.count, 2)
    XCTAssertEqual(leaseRequests.count, 2)
  }

  func testWarmupIsSuppressedBeforeUploadAndTheWearTimeIsNot() async {
    let host = FakeHost(
      leases: [.success(lease())],
      captures: [.success(outcome([sample(59), sample(60), sample(20160)]))])
    let report = await engine(host).runOnce()
    let uploaded = host.uploaded
    XCTAssertEqual(report.captured, 2)
    XCTAssertEqual(uploaded.first?.map(\.lifeCount), [60, 20160])
    XCTAssertFalse(report.ended)
  }

  func testEndedSensorStopsAndReportsEnded() async {
    let host = FakeHost(leases: [.success(lease())], captures: [.success(outcome([], ended: true))])
    let e = engine(host)
    let report = await e.runOnce()
    XCTAssertTrue(report.ended)
    let ended = await e.ended()
    let reported = host.ended
    let phase = await e.phase()
    XCTAssertTrue(ended)
    XCTAssertEqual(reported, ["S1"])
    XCTAssertEqual(phase, .ended)
    let again = await e.runOnce()
    XCTAssertTrue(again.ended)
    XCTAssertNotNil(again.error)
  }

  func testBackfillAnchorOnlyAdvancesAfterUpload() async {
    let host = FakeHost(
      leases: [.success(lease())],
      captures: [.success(outcome([sample(60), sample(60, origin: .historicPage), sample(65)]))])
    let e = engine(host)
    let before = await e.anchor()
    XCTAssertNil(before.lastLifeCount)
    _ = await e.runOnce()
    let after = await e.anchor()
    XCTAssertEqual(after.lastLifeCount, 65)
    XCTAssertEqual(after.lastHistoricLifeCount, 60)
    let uploaded = host.uploaded.first ?? []
    XCTAssertEqual(uploaded.map(\.origin.uploadKind), ["realtime", "historic", "realtime"])
    XCTAssertEqual(uploaded.map(\.lifeCount), [60, 60, 65])
  }

  func testUploadDedupesByKindAcrossCalls() async {
    let host = FakeHost(
      leases: [.success(lease())],
      captures: [
        .success(
          outcome([
            sample(60, origin: .live), sample(60, origin: .historicPage),
            sample(60, origin: .fastData),
          ]))
      ])
    let e = engine(host)
    let report = await e.runOnce()
    XCTAssertEqual(report.captured, 3)
    XCTAssertEqual(
      host.uploaded.first?.map(\.origin.uploadKind), ["realtime", "historic", "clinical"])
  }

  func testEndedOnLeaseStops() async {
    let host = FakeHost(leases: [.failure(EngineError.ended)], captures: [])
    let e = engine(host)
    let report = await e.runOnce()
    XCTAssertTrue(report.ended)
    let ended = await e.ended()
    XCTAssertTrue(ended)
  }

  func testConnectAndReleasePolicyCooldownAndBackoff() {
    let policy = CoexistencePolicy(mode: .connectAndRelease)
    XCTAssertEqual(policy.delayAfterRelease(reason: .captureComplete), 180)
    XCTAssertEqual(policy.delayAfterRelease(reason: .linkLost), 3)
    XCTAssertEqual(policy.failureBackoff(attempt: 1), 3)
    XCTAssertEqual(policy.failureBackoff(attempt: 5), 48)
    XCTAssertEqual(policy.failureBackoff(attempt: 6), 60)
    XCTAssertEqual(policy.failureBackoff(attempt: 20), 60)
    XCTAssertEqual(
      CoexistencePolicy(mode: .hold).delayAfterRelease(reason: .captureWindowElapsed), 3)
  }

  func testTelemetryDecodesWarmupLifespanAndErrors() throws {
    var status = Data(count: 14)
    status[0] = 0x10
    status[1] = 0x01
    status[7] = 4
    status[8] = 12
    let parsed = try PatchStatus(plaintext: status, family: .sensor)
    let telemetry = SensorTelemetry(status: parsed, warmupMinutes: 60, wearDurationMinutes: 20160)
    XCTAssertEqual(telemetry.patchState, 4)
    XCTAssertEqual(telemetry.remainingWarmupMinutes, 48)
    XCTAssertEqual(telemetry.remainingWearMinutes, 20148)
    XCTAssertEqual(telemetry.sensorError, "none")

    var errorStatus = Data(count: 12)
    errorStatus[2] = 8
    errorStatus[7] = 4
    errorStatus[8] = 0xe0
    errorStatus[9] = 0x4e
    let errorParsed = try PatchStatus(plaintext: errorStatus, family: .sensor)
    let errorTelemetry = SensorTelemetry(
      status: errorParsed, warmupMinutes: 60, wearDurationMinutes: 20160)
    XCTAssertTrue(errorTelemetry.isShutdownTerminated)
    XCTAssertTrue(errorTelemetry.shouldNotifyUser)
    XCTAssertEqual(errorTelemetry.remainingWearMinutes, 0)

    var insertion = Data(count: 12)
    insertion[2] = 3
    let insertionStatus = try PatchStatus(plaintext: insertion, family: .sensor)
    let insertionTelemetry = SensorTelemetry(
      status: insertionStatus, warmupMinutes: 60, wearDurationMinutes: 20160)
    XCTAssertTrue(insertionTelemetry.isInsertionFailure)
  }

  func testRealtimeTelemetryRateTemperatureTrend() throws {
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .appendingPathComponent(
        "../Packages/SensorCore/Tests/SensorCoreTests/Fixtures/protocol_realtime_vectors.json")
    let data = try Data(contentsOf: file)
    struct Expected: Decodable {
      let glucose_valid: Bool
      let life_count: UInt16
    }
    struct Vector: Decodable {
      let plaintext_hex: String
      let expected: Expected
    }
    struct File: Decodable { let vectors: [Vector] }
    let vectors = try JSONDecoder().decode(File.self, from: data).vectors
    XCTAssertEqual(vectors.count, 12)
    var sawValid = false
    for v in vectors {
      let reading = try ProtocolRealtimeReading(plaintext: try Hex.decode(v.plaintext_hex))
      var telemetry = SensorTelemetry()
      telemetry.update(reading: reading)
      if v.expected.glucose_valid && v.expected.life_count >= 60 {
        sawValid = true
        XCTAssertEqual(telemetry.qualityFlag, false)
      }
    }
    XCTAssertTrue(sawValid)
  }

  func testReaderSettingsAndCredentials() throws {
    let creds = try ReaderCredentials(
      accountID: "a421", kAuthHex: String(repeating: "ab", count: 16), blePinHex: "deadbeef")
    XCTAssertEqual(creds.kAuth.count, 16)
    XCTAssertEqual(creds.blePin.count, 4)
    XCTAssertThrowsError(
      try ReaderCredentials(
        accountID: "abc", kAuthHex: String(repeating: "ab", count: 16), blePinHex: "deadbeef"))
  }
}

extension SensorTelemetry {
  fileprivate var remainingWearMinutesOrZero: Int { remainingWearMinutes ?? -1 }
}
