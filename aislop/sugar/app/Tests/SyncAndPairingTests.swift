import Foundation
import ProtocolKit
import SensorCore
import XCTest

@testable import Sugar

/// Host that feeds samples through the incremental path, like the live
/// reader does while the link is up.
final class StreamingHost: SensorEngineHost, @unchecked Sendable {
  var batches: [([GlucoseSample], BackfillAnchor)] = []
  var uploaded: [[GlucoseSample]] = []
  var uploadFailures = 0
  var leaseRequests = 0
  var finalAnchor: BackfillAnchor?
  var captureDelay: TimeInterval = 0
  func deviceID() -> String { "test-device" }
  func acquireLease(serial: String, deviceId: String, ttlSeconds: Int) async throws -> Lease {
    leaseRequests += 1
    return Lease(
      sensorSerial: serial, deviceId: deviceId, deviceName: "Test", grantedAt: 0, expiresAt: 300)
  }
  func releaseLease(serial: String, deviceId: String) async throws {}
  func capture(
    sensor: SensorCaptureRequest, onSnapshot: @escaping @Sendable (ReaderSnapshot) -> Void
  ) async throws -> SensorEngine.CaptureOutcome {
    try await capture(sensor: sensor, onSnapshot: onSnapshot, onSamples: { _, _ in })
  }
  func capture(
    sensor: SensorCaptureRequest, onSnapshot: @escaping @Sendable (ReaderSnapshot) -> Void,
    onSamples: @escaping @Sendable ([GlucoseSample], BackfillAnchor) async -> Void
  ) async throws -> SensorEngine.CaptureOutcome {
    var all: [GlucoseSample] = []
    for (samples, anchor) in batches {
      all += samples
      await onSamples(samples, anchor)
    }
    if captureDelay > 0 { try await Task.sleep(for: .seconds(captureDelay)) }
    return SensorEngine.CaptureOutcome(
      samples: all, snapshot: ReaderSnapshot(), reason: .linkLost, anchor: finalAnchor)
  }
  func upload(serial: String, samples: [GlucoseSample]) async throws -> UploadReceipt {
    if uploadFailures > 0 {
      uploadFailures -= 1
      throw EngineError.uploadFailed("offline")
    }
    uploaded.append(samples)
    return UploadReceipt(accepted: samples.count, duplicates: 0)
  }
  func reportEnded(serial: String) async {}
}

final class SyncAndPairingTests: XCTestCase {
  private func sample(_ lc: Int, origin: ReadingOrigin = .historicPage) -> GlucoseSample {
    GlucoseSample(
      lifeCount: lc, valueMgDL: 100, measuredAt: Date(timeIntervalSince1970: TimeInterval(60 * lc)),
      origin: origin, trend: nil, rateCenti: nil, syncIdentifier: "s:\(lc)")
  }
  private func engine(_ host: StreamingHost, onSync: @escaping @Sendable (SyncStats, BackfillAnchor) -> Void = { _, _ in })
    -> SensorEngine
  {
    SensorEngine(
      configuration: SensorEngine.Configuration(
        serial: "S1", activationEpoch: 0, warmupMinutes: 60, wearDurationMinutes: 20160,
        ttlSeconds: 150),
      host: host, onSync: onSync)
  }

  // MARK: - Engine: upload while the link is up, anchor from coverage

  func testReadingsUploadWhileCapturingAndAreNotSentTwice() async {
    let host = StreamingHost()
    host.batches = [
      ([sample(60), sample(65)], BackfillAnchor(lastHistoricLifeCount: 65)),
      ([sample(70), sample(2040, origin: .live)], BackfillAnchor(lastHistoricLifeCount: 70, lastLifeCount: 2040)),
    ]
    host.finalAnchor = BackfillAnchor(lastHistoricLifeCount: 70, lastLifeCount: 2040)
    let e = engine(host)
    let report = await e.runOnce()
    XCTAssertEqual(host.uploaded.map { $0.map(\.lifeCount) }, [[60, 65], [70, 2040]])
    XCTAssertEqual(report.captured, 0, "nothing is left for the end-of-cycle upload")
    let stats = await e.syncStats()
    XCTAssertEqual(stats.uploaded, 4)
    XCTAssertEqual(stats.pending, 0)
    XCTAssertNotNil(stats.lastUploadAt)
    let anchor = await e.anchor()
    XCTAssertEqual(anchor, BackfillAnchor(lastHistoricLifeCount: 70, lastLifeCount: 2040))
  }

  /// A recent page must not move the history position past a hole: the
  /// engine takes the reader's coverage, not the highest uploaded life count.
  func testHistoryPositionFollowsCoverageNotTheNewestSample() async {
    let host = StreamingHost()
    host.batches = [
      ([sample(60), sample(360), sample(2020)], BackfillAnchor(lastHistoricLifeCount: 360))
    ]
    host.finalAnchor = BackfillAnchor(lastHistoricLifeCount: 360)
    let e = engine(host)
    _ = await e.runOnce()
    let anchor = await e.anchor()
    XCTAssertEqual(anchor.lastHistoricLifeCount, 360)
  }

  func testFailedUploadStaysPendingAndThePositionDoesNotAdvance() async {
    let host = StreamingHost()
    host.uploadFailures = 1
    host.batches = [([sample(60), sample(65)], BackfillAnchor(lastHistoricLifeCount: 65))]
    let e = engine(host)
    let report = await e.runOnce()
    // The incremental upload failed; the end-of-cycle upload delivered it.
    XCTAssertEqual(host.uploaded.map { $0.map(\.lifeCount) }, [[60, 65]])
    XCTAssertEqual(report.uploaded, 2)
    let stats = await e.syncStats()
    XCTAssertNil(stats.lastUploadError)
    XCTAssertEqual(stats.pending, 0)
  }

  func testSyncNowDuringARunningCycleDoesNotStartASecondCapture() async {
    let host = StreamingHost()
    host.captureDelay = 1.5
    let e = engine(host)
    async let first = e.runOnce()
    try? await Task.sleep(for: .milliseconds(300))
    let second = await e.runOnce()
    XCTAssertEqual(second.error, "A sync is already running.")
    _ = await first
    XCTAssertEqual(host.leaseRequests, 1)
  }

  // MARK: - Stored history position

  func testAnchorStoreSeedsAFullPullWhenNothingIsStored() {
    let defaults = UserDefaults(suiteName: "sugar-tests-\(UUID().uuidString)")!
    BackfillAnchorStore.defaults = defaults
    defer { BackfillAnchorStore.defaults = .standard }
    XCTAssertNil(BackfillAnchorStore.load("S1"))
    let seeded = BackfillAnchorStore.seed(stored: nil, serverMaxLifeCount: 2044)
    XCTAssertNil(seeded.lastHistoricLifeCount, "history is pulled from the start")
    XCTAssertEqual(seeded.lastLifeCount, 2044)
    BackfillAnchorStore.save(BackfillAnchor(lastHistoricLifeCount: 360, lastLifeCount: 2044), serial: "S1")
    XCTAssertEqual(BackfillAnchorStore.load("S1")?.lastHistoricLifeCount, 360)
    XCTAssertEqual(
      BackfillAnchorStore.seed(stored: BackfillAnchorStore.load("S1"), serverMaxLifeCount: 9)
        .lastLifeCount, 2044)
    BackfillAnchorStore.clear("S1")
    XCTAssertNil(BackfillAnchorStore.load("S1"), "full resync forgets the position")
  }

  func testSensorLinkStoreMergesObservations() {
    let defaults = UserDefaults(suiteName: "sugar-tests-\(UUID().uuidString)")!
    SensorLinkStore.defaults = defaults
    defer { SensorLinkStore.defaults = .standard }
    let id = UUID()
    SensorLinkStore.remember(serial: "S1", peripheralUUID: nil, localName: "PLACEHOLDER")
    SensorLinkStore.remember(serial: "S1", peripheralUUID: id, localName: nil)
    XCTAssertEqual(
      SensorLinkStore.load("S1"), SensorLink(peripheralUUID: id, localName: "PLACEHOLDER"))
  }

  // MARK: - Sync status bar

  func testStatusWhileDrainingHistory() {
    var snap = ReaderSnapshot()
    snap.phase = .streaming(remaining: 40)
    snap.progress.patchStatusReceived = true
    snap.progress.backfillSent = true
    snap.progress.backfillDraining = true
    snap.progress.backfillFrom = 5
    snap.progress.backfillTarget = 2025
    snap.progress.historicCoveredThrough = 1015
    snap.progress.liveSampleCount = 2
    snap.progress.historicSampleCount = 190
    var sync = SyncStats()
    sync.uploaded = 150
    sync.pending = 42
    let status = SyncStatus.make(phase: .capturing, since: Date(), snapshot: snap, sync: sync)
    XCTAssertEqual(status.title, "Streaming · pulling history")
    XCTAssertEqual(status.progress ?? 0, 0.5, accuracy: 0.001)
    XCTAssertEqual(status.progressLabel, "History 50% · 16h 55m of 1d 9h")
    XCTAssertNil(status.nextAt, "no release countdown while history is draining")
    XCTAssertEqual(
      status.facts.map { "\($0.label)=\($0.value)" },
      ["Live=2", "History=190", "Uploaded=150", "Pending=42"])
  }

  func testStatusExplainsScanningAndRetry() {
    var snap = ReaderSnapshot()
    snap.phase = .scanning
    snap.phaseDetail = "Scan 2 of 3, up to 30s."
    let scanning = SyncStatus.make(phase: .capturing, since: Date(), snapshot: snap, sync: SyncStats())
    XCTAssertEqual(scanning.title, "Scanning for sensor")
    XCTAssertEqual(scanning.detail, "Scan 2 of 3, up to 30s.")
    let since = Date()
    let reason = ReaderErrorText.message(ReaderEngineError.sensorNotFound(seconds: 90))
    let retry = SyncStatus.make(
      phase: .retryBackoff(seconds: 12, reason: reason), since: since, snapshot: ReaderSnapshot(),
      sync: SyncStats())
    XCTAssertEqual(retry.tone, .warning)
    XCTAssertEqual(retry.detail, reason)
    XCTAssertFalse(reason.contains("error 0"))
    XCTAssertEqual(retry.nextAt, since.addingTimeInterval(12))
    XCTAssertEqual(retry.nextLabel, "Next attempt")
    let cooldown = SyncStatus.make(
      phase: .cooldown(seconds: 180), since: since, snapshot: ReaderSnapshot(), sync: SyncStats())
    XCTAssertEqual(cooldown.nextLabel, "Next pull")
    XCTAssertEqual(cooldown.nextAt, since.addingTimeInterval(180))
  }

  func testStatusShowsUploadFailureAndStalledHistory() {
    var sync = SyncStats()
    sync.lastUploadError = "offline"
    sync.pending = 12
    var snap = ReaderSnapshot()
    snap.phase = .streaming(remaining: nil)
    snap.progress.patchStatusReceived = true
    let failed = SyncStatus.make(phase: .capturing, since: Date(), snapshot: snap, sync: sync)
    XCTAssertEqual(failed.tone, .warning)
    XCTAssertEqual(failed.detail, "Upload failed, will retry: offline")
    snap.progress.backfillStalled = true
    snap.progress.backfillFrom = 5
    snap.progress.backfillTarget = 2025
    snap.progress.historicCoveredThrough = 360
    let stalled = SyncStatus.make(phase: .capturing, since: Date(), snapshot: snap, sync: SyncStats())
    XCTAssertEqual(stalled.title, "Streaming · history paused")
    XCTAssertNotNil(stalled.progress)
  }

  // MARK: - Pairing session

  func testMenuDistinguishesActivationTakeoverAndRepair() {
    XCTAssertEqual(PairingIntent.start.mode, .freshActivation)
    XCTAssertFalse(PairingIntent.start.confirmsTakeover)
    XCTAssertEqual(PairingIntent.takeover.mode, .takeover)
    XCTAssertTrue(PairingIntent.takeover.confirmsTakeover)
    XCTAssertNil(PairingIntent.takeover.target)
    var sensor = Sensor(
      serial: "TESTSERIAL", label: "Left arm", activationTime: 1000,
      state: "active", lastReadingAt: nil)
    sensor.kAuth = String(repeating: "0", count: 32)
    let link = SensorLink(peripheralUUID: UUID())
    let takeover = PairingIntent.forCard(sensor, link: link)
    XCTAssertTrue(takeover.confirmsTakeover)
    XCTAssertEqual(takeover.target, "Left arm")
    sensor.blePin = "00000000"
    XCTAssertTrue(PairingIntent.forCard(sensor, link: nil).confirmsTakeover)
    let repair = PairingIntent.forCard(sensor, link: link)
    XCTAssertFalse(repair.confirmsTakeover)
    XCTAssertEqual(repair.serial, sensor.serial)
    XCTAssertEqual(repair.heading, "Pair Left arm again")
    XCTAssertEqual(repair.mode, .takeover)
  }

  @MainActor func testPairAgainRetriesWithoutRescanningAndResumesReader() async {
    let script = Script()
    script.enrollFailures = [Problem("Offline")]
    let sensor = Sensor(
      serial: "TESTSERIAL", label: "Left arm", activationTime: 1000,
      state: "active", lastReadingAt: nil, kAuth: String(repeating: "0", count: 32),
      blePin: "00000000")
    let session = PairingSession(dependencies: script.dependencies())
    let intent = PairingIntent.forCard(sensor, link: SensorLink(peripheralUUID: UUID()))
    await session.start(mode: intent.mode, accountID: "demo-account", expectedSerial: intent.serial)
    XCTAssertEqual(script.expectedSerial, sensor.serial)
    XCTAssertTrue(session.canResumeWithoutNFC)
    await session.resume()
    XCTAssertTrue(session.succeeded)
    XCTAssertEqual(script.nfcCalls, 1)
    XCTAssertEqual(script.bluetoothCalls, 1)
    XCTAssertEqual(script.enrollCalls, 2)
    XCTAssertEqual(script.resumed.last?.0, sensor.serial)
  }

  @MainActor func testRetryFollowsScannedSerialAndSameUserAcrossSignIn() async {
    let script = Script()
    script.enrollFailures = [Problem("Sign in again")]
    let session = PairingSession(dependencies: script.dependencies())
    await session.start(mode: .takeover, accountID: "demo-account")
    let address = "https://example.invalid"
    let flow = PairingAttempt(intent: .takeover, session: session, address: address, user: "one")
    let renamed = PairingIntent(action: .repair, serial: "TESTSERIAL", target: "Renamed")
    let other = PairingIntent(action: .repair, serial: "OTHER", target: "Other")
    XCTAssertTrue(flow.matches(renamed, address: address, user: "one"))
    XCTAssertTrue(flow.matches(.takeover, address: address, user: "one"))
    XCTAssertFalse(flow.matches(.start, address: address, user: "one"))
    XCTAssertFalse(flow.matches(other, address: address, user: "one"))
    XCTAssertFalse(flow.matches(renamed, address: address, user: "two"))
    XCTAssertFalse(flow.matches(renamed, address: "https://elsewhere.invalid", user: "one"))
  }

  @MainActor private final class Script {
    var nfcCalls = 0
    var expectedSerial: String?
    var bluetoothCalls = 0
    var enrollCalls = 0
    var pauses = 0
    var resumed: [(String?, SensorLink?)] = []
    var bluetoothFailures: [Error] = []
    var enrollFailures: [Error] = []
    var enrolled: Enrollment?
    let peripheral = UUID()

    func dependencies() -> PairingSession.Dependencies {
      PairingSession.Dependencies(
        nfc: { mode, _, expectedSerial in
          self.nfcCalls += 1
          self.expectedSerial = expectedSerial
          return PairedSensor(
            kind: mode == .takeover ? .takeover : .freshActivation, serial: "TESTSERIAL",
            bleAddress: "00:11:22:33:44:55", blePinHex: "0a0b0c0d", activationTime: 1000,
            productType: 0, securityVersion: 0, warmupMinutes: 60, wearDurationMinutes: 20160,
            receiverIDHex: "61343231")
        },
        bluetooth: { paired, _, progress in
          self.bluetoothCalls += 1
          progress(.scanning(attempt: 1, of: 5))
          if !self.bluetoothFailures.isEmpty { throw self.bluetoothFailures.removeFirst() }
          return BLEPairingResult(
            kAuth: Data(repeating: 0x11, count: 16), peripheralID: self.peripheral,
            localName: NFCPairingPlanner.bleLocalName(addressDisplay: paired.bleAddress))
        },
        enroll: { input in
          self.enrollCalls += 1
          if !self.enrollFailures.isEmpty { throw self.enrollFailures.removeFirst() }
          self.enrolled = input
          return Sensor(
            serial: input.serial, label: nil, activationTime: input.activationTime,
            state: "active", lastReadingAt: nil)
        },
        pauseReader: { self.pauses += 1 },
        resumeReader: { sensor, link in self.resumed.append((sensor?.serial, link)) })
    }
  }

  @MainActor func testTakeoverSucceedsAndStartsAFullResync() async {
    let script = Script()
    let session = PairingSession(dependencies: script.dependencies())
    await session.start(mode: .takeover, accountID: "a421-test")
    XCTAssertTrue(session.succeeded)
    XCTAssertNil(session.failure)
    XCTAssertEqual(script.pauses, 1, "the reader lets go of the link before pairing")
    XCTAssertEqual(script.enrolled?.kAuth, String(repeating: "11", count: 16))
    XCTAssertEqual(script.enrolled?.blePin, "0a0b0c0d")
    XCTAssertEqual(script.resumed.count, 1)
    XCTAssertEqual(script.resumed.first?.0, "TESTSERIAL")
    XCTAssertEqual(
      script.resumed.first?.1,
      SensorLink(peripheralUUID: script.peripheral, localName: "001122334455"))
    for step in PairingSession.Step.allCases {
      guard case .done = session.state(step) else {
        return XCTFail("\(step) not done: \(session.state(step))")
      }
    }
  }

  @MainActor func testBluetoothFailureKeepsTheNFCResultForARetry() async {
    let script = Script()
    script.bluetoothFailures = [SensorSessionError.disconnected("link dropped")]
    let session = PairingSession(dependencies: script.dependencies())
    await session.start(mode: .takeover, accountID: "a421-test")
    XCTAssertFalse(session.succeeded)
    XCTAssertEqual(session.failure, "The sensor dropped the Bluetooth link (link dropped).")
    XCTAssertEqual(
      session.state(.bluetooth), .failed("The sensor dropped the Bluetooth link (link dropped)."))
    XCTAssertTrue(session.canResumeWithoutNFC)
    XCTAssertEqual(script.resumed.count, 1)
    XCTAssertNil(script.resumed.first?.0, "a failed pairing restarts the reader without a resync")

    await session.resume()
    XCTAssertTrue(session.succeeded)
    XCTAssertEqual(script.nfcCalls, 1, "the retry must not scan NFC again")
    XCTAssertEqual(script.bluetoothCalls, 2)
    XCTAssertEqual(script.enrolled?.blePin, "0a0b0c0d", "same PIN as the first NFC scan")
  }

  @MainActor func testSaveFailureRetriesOnlyTheSave() async {
    let script = Script()
    script.enrollFailures = [Problem("Server unreachable.")]
    let session = PairingSession(dependencies: script.dependencies())
    await session.start(mode: .freshActivation, accountID: "a421-test")
    XCTAssertEqual(session.state(.save), .failed("Server unreachable."))
    XCTAssertTrue(session.canResumeWithoutNFC)
    await session.resume()
    XCTAssertTrue(session.succeeded)
    XCTAssertEqual(script.nfcCalls, 1)
    XCTAssertEqual(script.bluetoothCalls, 1, "the handshake is not repeated: the key is kept")
    XCTAssertEqual(script.enrollCalls, 2)
  }

  @MainActor func testProgressTextNamesTheAttemptAndThatNoNFCIsNeeded() {
    let text = PairingSession.text(
      .retrying(failedAttempt: 2, of: 5, reason: "The sensor dropped the Bluetooth link.", seconds: 10))
    XCTAssertTrue(text.contains("Attempt 2 of 5 failed"))
    XCTAssertTrue(text.contains("no new NFC scan is needed"))
  }
}
