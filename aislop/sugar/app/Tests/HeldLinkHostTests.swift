import Foundation
import SensorCore
import XCTest

@testable import Sugar

/// A central that only notes what it is asked for.
private final class QuietCentral: LinkCentral, @unchecked Sendable {
  private let lock = NSLock()
  private var _connects: [UUID] = []
  private var _cancels = 0
  var connects: [UUID] { lock.withLock { _connects } }
  var cancels: Int { lock.withLock { _cancels } }
  func events() -> AsyncStream<LinkCentralEvent> {
    AsyncStream { $0.yield(.poweredOn) }
  }
  func isKnown(_ id: UUID) async -> Bool { true }
  func connect(_ id: UUID, after delay: TimeInterval) async {
    lock.withLock { _connects.append(id) }
  }
  func cancel(_ id: UUID) async { lock.withLock { _cancels += 1 } }
  func cancelAndWait(_ id: UUID) async { await cancel(id) }
  func startScan() async {}
  func stopScan() async {}
  func session(for id: UUID) async -> (any LinkSession)? { nil }
}

final class HeldLinkHostTests: XCTestCase {
  private var directory = URL(fileURLWithPath: "/")

  override func setUpWithError() throws {
    directory = FileManager.default.temporaryDirectory.appending(path: "held-\(UUID())")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  override func tearDown() {
    try? FileManager.default.removeItem(at: directory)
  }

  private func reading(_ lifeCount: Int) -> Reading {
    Reading(
      sensorSerial: "TEST", valueMgdl: 100, measuredAt: lifeCount * 60, kind: "realtime",
      lifeCount: lifeCount)
  }

  /// Without it iOS never wakes the app for the sensor, whatever the code does.
  func testTheBuiltAppDeclaresTheBluetoothBackgroundMode() {
    let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String]
    XCTAssertEqual(modes, ["bluetooth-central"])
  }

  func testReadingsStoredDuringAnUploadAreKept() async {
    let store = LocalStore(directory: directory)
    await store.enqueue([reading(100)])
    let report = await store.flushQueue { readings in
      XCTAssertEqual(readings.map(\.lifeCount), [100])
      await store.enqueue([self.reading(101)])
      return UploadReceipt(accepted: readings.count, duplicates: 0)
    }
    XCTAssertEqual(report.accepted, 1)
    let left = await store.pendingReadings().map(\.lifeCount)
    XCTAssertEqual(left, [101])
    let onDisk = await LocalStore(directory: directory).pendingReadings().map(\.lifeCount)
    XCTAssertEqual(onDisk, [101])
  }

  func testABacklogGoesUpInOneRequest() async {
    let store = LocalStore(directory: directory)
    for lifeCount in 100..<160 { await store.enqueue([reading(lifeCount)]) }
    var requests: [Int] = []
    _ = await store.flushQueue { readings in
      requests.append(readings.count)
      return UploadReceipt(accepted: readings.count, duplicates: 0)
    }
    XCTAssertEqual(requests, [60])
  }

  func testWithoutAConnectionOneRequestIsEnough() async {
    let store = LocalStore(directory: directory)
    await store.enqueue((0..<500).map(reading))
    await store.enqueue((500..<1000).map(reading))
    var requests = 0
    let report = await store.flushQueue { _ in
      requests += 1
      throw URLError(.notConnectedToInternet)
    }
    XCTAssertNotNil(report.error)
    XCTAssertEqual(requests, 1)
    let pending = await store.pendingCount()
    XCTAssertEqual(pending, 1000)
  }

  func testAClosedSensorDoesNotHoldUpTheNextOne() async {
    let store = LocalStore(directory: directory)
    let next = Reading(
      sensorSerial: "NEXT", valueMgdl: 100, measuredAt: 0, kind: "realtime", lifeCount: 100)
    await store.enqueue([reading(100)])
    await store.enqueue([next])
    let upload: ([Reading]) async throws -> UploadReceipt = { readings in
      if readings.contains(where: { $0.sensorSerial == "TEST" }) {
        throw API.APIError(code: "ended", message: nil, holder: nil)
      }
      return UploadReceipt(accepted: readings.count, duplicates: 0)
    }
    let report = await store.flushQueue(upload: upload)
    XCTAssertEqual(report.accepted, 1)
    XCTAssertNil(report.error)
    XCTAssertEqual(report.closedSensors, ["TEST"])
    let next0 = await store.pendingCount(serial: "NEXT")
    let closed = await store.pendingCount(serial: "TEST")
    XCTAssertEqual(next0, 0)
    XCTAssertEqual(closed, 1, "kept on the phone")
  }

  /// After a change of account the old sensor's readings stay, but do not make
  /// the new sensor's uploads look failed.
  func testReadingsOfAnotherAccountsSensorAreNoFailure() async {
    let store = LocalStore(directory: directory)
    await store.enqueue([reading(100)])
    await store.enqueue([
      Reading(sensorSerial: "NEXT", valueMgdl: 100, measuredAt: 0, kind: "realtime", lifeCount: 100)
    ])
    var refused = 0
    let upload: ([Reading]) async throws -> UploadReceipt = { readings in
      if readings.contains(where: { $0.sensorSerial == "TEST" }) {
        refused += 1
        throw API.APIError(code: "unknown_sensor", message: nil, holder: nil)
      }
      return UploadReceipt(accepted: readings.count, duplicates: 0)
    }
    let report = await store.flushQueue(reader: "NEXT", upload: upload)
    XCTAssertEqual(report.accepted, 1)
    XCTAssertNil(report.error)
    _ = await store.flushQueue(reader: "NEXT", upload: upload)
    XCTAssertEqual(refused, 1, "asked once")
    let kept = await store.pendingCount(serial: "TEST")
    XCTAssertEqual(kept, 1, "kept on the phone")
    let own = await store.flushQueue(reader: "TEST", upload: upload)
    XCTAssertNotNil(own.error, "the sensor being read must not fail silently")
    XCTAssertEqual(refused, 2)
  }

  func testASecondFlushSaysThatItDidNothing() async {
    let store = LocalStore(directory: directory)
    await store.enqueue([reading(100)])
    var inner: LocalStore.FlushReport?
    _ = await store.flushQueue { readings in
      inner = await store.flushQueue { _ in
        XCTFail("sent twice")
        return UploadReceipt(accepted: 0, duplicates: 0)
      }
      return UploadReceipt(accepted: readings.count, duplicates: 0)
    }
    XCTAssertEqual(inner?.busy, true)
  }

  func testUploadedReadingsSurviveTheEndOfTheApp() async {
    await LocalStore(directory: directory).enqueue([reading(100)])
    _ = await LocalStore(directory: directory).flush { $0.count }
    let history = await LocalStore(directory: directory).loadReadings()["TEST"]?.map(\.lifeCount)
    XCTAssertEqual(history, [100])
  }

  func testUploadedReadingsReachTheLocalHistory() async {
    let store = LocalStore(directory: directory)
    await store.enqueue([reading(100)])
    _ = await store.flush { $0.count }
    let history = await store.loadReadings()["TEST"]?.map(\.lifeCount)
    XCTAssertEqual(history, [100])
  }

  func testLinkSessionIsKeptInTheKeychainUntilTheLinkEnds() {
    let serial = "TEST-\(UUID())"
    let session = SavedLinkSession(
      peripheralID: UUID(), kEnc: Data(repeating: 1, count: 16), ivEnc: Data(repeating: 2, count: 8),
      lastSequence: 3, connectedAt: Date(timeIntervalSince1970: 1_800_000_000))
    LinkSessionStore.save(session, serial: serial)
    XCTAssertEqual(LinkSessionStore.load(serial), session)
    LinkSessionStore.save(nil, serial: serial)
    XCTAssertNil(LinkSessionStore.load(serial))
  }

  func testStatusLineForAHeldLink() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    var diagnostics = LinkDiagnostics()
    diagnostics.connected(at: now)
    diagnostics.connected(at: now)
    diagnostics.received(minute: 100, at: now, live: true)
    diagnostics.received(minute: 103, at: now, live: true)
    let status = SyncStatus.make(
      phase: .capturing, since: now, snapshot: ReaderSnapshot(), sync: SyncStats(),
      diagnostics: diagnostics, now: now)
    XCTAssertEqual(
      status.facts.map(\.label), ["Connected", "Last reading", "Reconnects today", "Missed minutes"])
    XCTAssertEqual(status.facts[0].value, "no")
    XCTAssertEqual(status.facts[2].value, "1")
    XCTAssertEqual(status.facts[3].value, "2")
  }
}

@MainActor final class HeldRunnerTests: XCTestCase {
  private var suite = ""

  override func setUp() async throws {
    suite = "held-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    RejectedKeyStore.defaults = defaults
    BackfillAnchorStore.defaults = defaults
    SensorLinkStore.defaults = defaults
    LinkDiagnosticsStore.defaults = defaults
    BackfillAnchorStore.save(BackfillAnchor(lastHistoricLifeCount: 60), serial: "S1")
  }

  override func tearDown() async throws {
    UserDefaults.standard.removePersistentDomain(forName: suite)
    UserDefaults.standard.removeObject(forKey: "bleSerial")
    UserDefaults.standard.removeObject(forKey: "bleMode")
    RejectedKeyStore.defaults = .standard
    BackfillAnchorStore.defaults = .standard
    SensorLinkStore.defaults = .standard
    LinkDiagnosticsStore.defaults = .standard
  }

  private func wait(_ what: String, until done: () -> Bool) async {
    for _ in 0..<1000 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
    XCTAssertTrue(done(), what)
  }

  func testOneConnectPerReaderAndAPairingWaitsForTheLinkToEnd() async {
    let central = QuietCentral()
    let peripheral = UUID()
    SensorLinkStore.remember(serial: "S1", peripheralUUID: peripheral, localName: nil)
    let runner = SensorRunner()
    runner.mode = .hold
    runner.central = central
    runner.enabled = true
    // Nothing listens on this port, so the server is out of reach.
    let server = Server(address: "http://127.0.0.1:9", token: "t")
    let sensor = Sensor(
      serial: "S1", label: nil, activationTime: 0, state: "active", lastReadingAt: nil,
      accountID: "a421", kAuth: String(repeating: "ab", count: 16), blePin: "deadbeef")
    runner.configure(server: server, sensor: sensor, demo: false)
    await wait("connects without the server") { central.connects == [peripheral] }
    runner.configure(server: server, sensor: sensor, demo: false)
    try? await Task.sleep(for: .milliseconds(100))
    XCTAssertEqual(central.connects.count, 1, "a refresh leaves the link alone")
    await runner.beginPairing()
    XCTAssertEqual(central.cancels, 1)
    XCTAssertNil(runner.diagnostics)
  }
}
