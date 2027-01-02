import Foundation
import ProtocolKit
import XCTest

@testable import SensorCore

final class BackfillDrainTests: XCTestCase {
  private let t0 = Date(timeIntervalSince1970: 1_000_000)

  func testPlanMatchesTheBackfillCommandConditions() {
    XCTAssertNil(BackfillDrain.plan(currentLifeCount: -1, anchor: BackfillAnchor()))
    XCTAssertNil(BackfillDrain.plan(currentLifeCount: 20, anchor: BackfillAnchor()))
    let full = BackfillDrain.plan(currentLifeCount: 2044, anchor: BackfillAnchor(), now: t0)
    XCTAssertEqual(full?.from, 5)
    XCTAssertEqual(full?.target, 2025)
    XCTAssertEqual(full?.coveredThrough, 0)
    let resumed = BackfillDrain.plan(
      currentLifeCount: 2044, anchor: BackfillAnchor(lastHistoricLifeCount: 360), now: t0)
    XCTAssertEqual(resumed?.from, 360)
    XCTAssertNil(
      BackfillDrain.plan(
        currentLifeCount: 2044, anchor: BackfillAnchor(lastHistoricLifeCount: 2025)))
    // Same condition as the command builder: nothing planned, nothing sent.
    let commands = PatchControlCommand.sensorBackfillCommands(
      currentLifeCount: 2044, lastHistoricLifeCountReceived: 2025, lastLifeCountReceived: nil)
    XCTAssertTrue(commands.isEmpty)
  }

  /// The failure seen on a live sensor: pages 5...360 arrived, then one recent
  /// page (1985...2020). Coverage must stay at 360 so the hole is requested
  /// again instead of being skipped for good.
  func testRecentPageDoesNotHideAnOlderHole() throws {
    var drain = try XCTUnwrap(
      BackfillDrain.plan(currentLifeCount: 2044, anchor: BackfillAnchor(), now: t0))
    var at = t0
    for start in stride(from: 5, through: 335, by: 30) {
      at += 0.2
      XCTAssertTrue(drain.ingest(pageStart: start, pageEnd: start + 25, at: at))
    }
    XCTAssertEqual(drain.coveredThrough, 360)
    XCTAssertFalse(drain.ingest(pageStart: 1985, pageEnd: 2010, at: at + 0.2))
    XCTAssertFalse(drain.ingest(pageStart: 2015, pageEnd: 2020, at: at + 0.4))
    XCTAssertEqual(drain.coveredThrough, 360)
    XCTAssertEqual(drain.state, .draining)
    XCTAssertEqual(drain.pageCount, 14)
  }

  func testQuietStreamIsResumedFromTheCoveredPosition() throws {
    var drain = try XCTUnwrap(
      BackfillDrain.plan(currentLifeCount: 2044, anchor: BackfillAnchor(), now: t0))
    drain.ingest(pageStart: 5, pageEnd: 30, at: t0 + 1)
    XCTAssertEqual(drain.tick(at: t0 + 5), .none)
    XCTAssertEqual(drain.tick(at: t0 + 7), .request(from: 30))
    XCTAssertEqual(drain.requestCount, 2)
    XCTAssertEqual(drain.tick(at: t0 + 8), .none, "one request per quiet interval")
    XCTAssertTrue(drain.ingest(pageStart: 30, pageEnd: 55, at: t0 + 9))
    XCTAssertEqual(drain.coveredThrough, 55)
  }

  func testGivesUpAfterRepeatedSilentRequestsAndKeepsThePosition() throws {
    var drain = try XCTUnwrap(
      BackfillDrain.plan(currentLifeCount: 2044, anchor: BackfillAnchor(), now: t0))
    drain.ingest(pageStart: 5, pageEnd: 30, at: t0)
    XCTAssertEqual(drain.tick(at: t0 + 6), .request(from: 30))
    XCTAssertEqual(drain.tick(at: t0 + 12), .request(from: 30))
    XCTAssertEqual(drain.tick(at: t0 + 18), .request(from: 30))
    XCTAssertEqual(drain.tick(at: t0 + 24), .finished(.stalled))
    XCTAssertEqual(drain.state, .stalled)
    XCTAssertEqual(drain.coveredThrough, 30)
    XCTAssertEqual(drain.tick(at: t0 + 60), .none)
  }

  func testAHoleTheSensorConfirmsTwiceIsAccepted() throws {
    var drain = try XCTUnwrap(
      BackfillDrain.plan(
        currentLifeCount: 2044, anchor: BackfillAnchor(lastHistoricLifeCount: 360), now: t0))
    // First answer starts past the covered position: not trusted yet.
    XCTAssertFalse(drain.ingest(pageStart: 500, pageEnd: 525, at: t0 + 1))
    XCTAssertEqual(drain.coveredThrough, 360)
    XCTAssertEqual(drain.tick(at: t0 + 7), .request(from: 360))
    // The same first page again: the sensor has nothing in between.
    XCTAssertTrue(drain.ingest(pageStart: 500, pageEnd: 525, at: t0 + 8))
    XCTAssertEqual(drain.coveredThrough, 525)
    XCTAssertTrue(drain.ingest(pageStart: 530, pageEnd: 555, at: t0 + 8.2))
    XCTAssertEqual(drain.coveredThrough, 555)
  }

  func testCompletesAtTheTarget() throws {
    var drain = try XCTUnwrap(
      BackfillDrain.plan(
        currentLifeCount: 100, anchor: BackfillAnchor(lastHistoricLifeCount: 50), now: t0))
    XCTAssertEqual(drain.target, 80)
    drain.ingest(pageStart: 50, pageEnd: 75, at: t0 + 1)
    XCTAssertEqual(drain.state, .draining)
    drain.ingest(pageStart: 80, pageEnd: 80, at: t0 + 2)
    XCTAssertEqual(drain.state, .complete)
    XCTAssertEqual(drain.tick(at: t0 + 100), .none)
  }

  func testLinkIsHeldWhileHistoryIsDraining() {
    let policy = CoexistencePolicy.default
    var progress = CaptureProgress(liveSampleCount: 1, historicSampleCount: 72)
    progress.backfillDraining = true
    XCTAssertEqual(policy.decide(progress: progress, elapsed: 25), .keepHolding)
    XCTAssertEqual(
      policy.decide(progress: progress, elapsed: 120), .keepHolding,
      "the capture window does not cut a drain short")
    XCTAssertEqual(
      policy.decide(progress: progress, elapsed: policy.maxBackfillHold),
      .release(.captureWindowElapsed))
    progress.backfillDraining = false
    XCTAssertEqual(policy.decide(progress: progress, elapsed: 25), .release(.captureComplete))
  }

  func testBackfillFraction() {
    var progress = CaptureProgress()
    XCTAssertNil(progress.backfillFraction)
    progress.backfillFrom = 5
    progress.backfillTarget = 2025
    progress.historicCoveredThrough = 1015
    XCTAssertEqual(progress.backfillFraction ?? 0, 0.5, accuracy: 0.001)
    progress.historicCoveredThrough = 4000
    XCTAssertEqual(progress.backfillFraction, 1)
  }
}

/// The sensor publishes a 5-minute point 17 minutes after its life count.
final class BackfillTargetTests: XCTestCase {
  func testAPointIsNotRequestedBeforeTheSensorHasIt() {
    let anchor = BackfillAnchor(lastHistoricLifeCount: 2105, lastLifeCount: 2125)
    for current in [2126, 2127] {
      XCTAssertNil(BackfillDrain.plan(currentLifeCount: current, anchor: anchor))
    }
    XCTAssertEqual(
      PatchControlCommand.sensorBackfillCommands(
        currentLifeCount: 2127, lastHistoricLifeCountReceived: 2105, lastLifeCountReceived: 2126
      ).count, 0)
    XCTAssertEqual(BackfillDrain.plan(currentLifeCount: 2128, anchor: anchor)?.target, 2110)
    XCTAssertEqual(
      PatchControlCommand.sensorBackfillCommands(
        currentLifeCount: 2128, lastHistoricLifeCountReceived: 2105, lastLifeCountReceived: 2127
      ).map(\.label), ["historic >= 2105"])
  }

  private func stalled() throws -> BackfillDrain {
    let start = Date(timeIntervalSince1970: 0)
    var drain = try XCTUnwrap(
      BackfillDrain.plan(
        currentLifeCount: 2128, anchor: BackfillAnchor(lastHistoricLifeCount: 2105), now: start))
    for second in 1...30 { _ = drain.tick(at: start.addingTimeInterval(TimeInterval(second))) }
    XCTAssertEqual(drain.state, .stalled)
    return drain
  }

  func testALatePageEndsAStall() throws {
    var drain = try stalled()
    XCTAssertTrue(drain.ingest(pageStart: 2110, pageEnd: 2110))
    XCTAssertEqual(drain.state, .complete)
  }

  func testALatePointWithARealtimeReadingEndsAStall() throws {
    var drain = try stalled()
    drain.cover(through: 2110)
    XCTAssertEqual(drain.state, .complete)
  }
}

final class PairingRetryClassificationTests: XCTestCase {
  func testLinkDropsDuringTheHandshakeAreRetriedWithTheSamePIN() {
    let evidence = AuthEvidence(
      lastCommandSent: 0x03, lastBytesReceived: nil, elapsed: 1.5, underlying: "notifyStreamEnded")
    XCTAssertTrue(
      BLEPairingRetry.isRetryable(
        PairingFlowError.authenticationInterrupted(phase: .certificateAcceptance, evidence: evidence)
      ))
    XCTAssertTrue(
      BLEPairingRetry.isRetryable(PairingFlowError.writeTimeout(label: "phase5", seconds: 2)))
    XCTAssertFalse(BLEPairingRetry.isRetryable(PairingFlowError.phase6VerificationFailed("tag")))
    XCTAssertFalse(BLEPairingRetry.isRetryable(PairingFlowError.sensorCertificateVerificationFailed))
    #if canImport(CoreBluetooth)
      XCTAssertTrue(BLEPairingRetry.isRetryable(SensorSessionError.disconnected("link dropped")))
      XCTAssertTrue(BLEPairingRetry.isRetryable(SensorSessionError.discoveryFailed("timeout")))
      XCTAssertTrue(
        BLEPairingRetry.isRetryable(SensorSessionTransportError.notifyStreamEnded(have: 0, want: 0)))
      XCTAssertTrue(
        BLEPairingRetry.isRetryable(
          SensorSessionTransportError.notifyTimeout(characteristic: "x", seconds: 10)))
    #endif
    XCTAssertFalse(BLEPairingRetry.isRetryable(BLEPairing.PairingError.identityMissing))
  }

  func testRetryReportsEachFailureAndBacksOff() async throws {
    var attempts: [Int] = []
    var retries: [(Int, TimeInterval)] = []
    var sleeps: [TimeInterval] = []
    let value = try await BLEPairingRetry.run(
      maxAttempts: 5, delay: 5,
      attempt: { index -> String in
        attempts.append(index)
        if index < 4 { throw PairingFlowError.writeTimeout(label: "cert", seconds: 2) }
        return "key"
      },
      onRetry: { index, _, pause in retries.append((index, pause)) },
      sleep: { sleeps.append($0) })
    XCTAssertEqual(value, "key")
    XCTAssertEqual(attempts, [1, 2, 3, 4])
    XCTAssertEqual(retries.map(\.0), [1, 2, 3])
    XCTAssertEqual(sleeps, [5, 10, 20])
    XCTAssertEqual(BLEPairingRetry.backoff(before: 9, delay: 5), 30)
  }

  func testNonRetryableFailureStopsAtOnce() async {
    var attempts = 0
    do {
      _ = try await BLEPairingRetry.run(
        maxAttempts: 5, delay: 5,
        attempt: { _ -> String in
          attempts += 1
          throw PairingFlowError.phase6VerificationFailed("tag mismatch")
        },
        onRetry: { _, _, _ in XCTFail("must not retry") },
        sleep: { _ in })
      XCTFail("expected failure")
    } catch {}
    XCTAssertEqual(attempts, 1)
  }
}

final class ReaderErrorTextTests: XCTestCase {
  /// The bare NSError bridge ("... error 4.") must never reach the UI again.
  func testNoOrdinalOnlyMessages() {
    var errors: [Error] = [
      ReaderEngineError.sensorNotFound(seconds: 90),
      PairingFlowError.writeTimeout(label: "phase5", seconds: 2),
      PairingFlowError.phase6VerificationFailed("tag"),
      PairingFlowError.authenticationInterrupted(
        phase: .challenge,
        evidence: AuthEvidence(
          lastCommandSent: 0x11, lastBytesReceived: Data([0x08]), elapsed: 2, underlying: "timeout")),
      NFCActivationError.sensorNotFound,
      EngineError.uploadFailed("offline"),
      ReaderCredentials.ValidationError.kAuthWrongLength(3),
    ]
    #if canImport(CoreBluetooth)
      errors += [
        SensorSessionError.disconnected("link dropped"),
        SensorSessionError.disconnected(nil),
        SensorSessionError.discoveryFailed("timed out"),
        SensorSessionTransportError.notifyStreamEnded(have: 0, want: 4),
        SensorSessionTransportError.notifyTimeout(characteristic: "x", seconds: 10),
        SensorScannerError.timeout("connect timed out after 75s"),
      ]
    #endif
    for error in errors {
      for text in [
        ReaderErrorText.message(error), ReaderErrorText.detail(error), error.localizedDescription,
      ] {
        XCTAssertNil(
          text.range(of: #"error \d+\.?\)?$"#, options: .regularExpression),
          "ordinal-only text for \(type(of: error)): \(text)")
        XCTAssertFalse(text.contains("couldn’t be completed"), text)
      }
    }
    #if canImport(CoreBluetooth)
      XCTAssertEqual(
        ReaderErrorText.message(SensorSessionError.disconnected("link dropped")),
        "The sensor dropped the Bluetooth link (link dropped).")
    #endif
    XCTAssertTrue(
      ReaderErrorText.message(ReaderEngineError.sensorNotFound(seconds: 90)).contains("90 seconds"))
  }

  func testHandshakeEvidenceBytesStayOutOfTheLog() {
    let error = PairingFlowError.authenticationInterrupted(
      phase: .phase6,
      evidence: AuthEvidence(
        lastCommandSent: 0x08, lastBytesReceived: Data([0xde, 0xad, 0xbe, 0xef]), elapsed: 3,
        underlying: "notifyTimeout"))
    let detail = ReaderErrorText.detail(error)
    XCTAssertTrue(detail.contains("phase6"))
    XCTAssertTrue(detail.contains("0x08"))
    XCTAssertFalse(detail.lowercased().contains("deadbeef"))
    XCTAssertFalse(ReaderErrorText.message(error).lowercased().contains("deadbeef"))
  }

  func testLogSinkReceivesEntriesAndTraceIsNotStored() async {
    final class Box: @unchecked Sendable {
      var lines: [String] = []
    }
    let box = Box()
    let log = ReaderLog(sink: { level, message in box.lines.append("\(level.rawValue) \(message)") })
    await log.append(.info, "kept")
    await log.trace("page detail")
    let stored = await log.all()
    XCTAssertEqual(stored.map(\.message), ["kept"])
    XCTAssertEqual(box.lines, ["info kept", "debug page detail"])
  }
}
