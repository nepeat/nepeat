import Foundation
import ProtocolKit
import SensorCore
import XCTest

@testable import Sugar

/// The sensor behind every launch: it accepts one key and survives the app.
final class SensorWorld: @unchecked Sendable {
  private let lock = NSLock()
  private var _key: String
  private var _attempts: [String] = []
  init(key: String) { _key = key }
  var key: String {
    get { lock.withLock { _key } }
    set { lock.withLock { _key = newValue } }
  }
  var attempts: [String] { lock.withLock { _attempts } }
  func connect(with key: String) throws {
    try lock.withLock {
      _attempts.append(key)
      guard key == _key else {
        throw PairingFlowError.authenticationInterrupted(
          phase: .phase6,
          evidence: AuthEvidence(
            lastCommandSent: 0x08, lastBytesReceived: nil, elapsed: 0.3, underlying: "disconnected",
            linkLost: true))
      }
    }
  }
}

final class WorldHost: SensorEngineHost, @unchecked Sendable {
  let world: SensorWorld
  let key: String
  init(world: SensorWorld, key: String) {
    self.world = world
    self.key = key
  }
  func deviceID() -> String { "test-device" }
  func acquireLease(serial: String, deviceId: String, ttlSeconds: Int) async throws -> Lease {
    Lease(
      sensorSerial: serial, deviceId: deviceId, deviceName: "Test", grantedAt: 0, expiresAt: 300)
  }
  func releaseLease(serial: String, deviceId: String) async throws {}
  func capture(
    sensor: SensorCaptureRequest, onSnapshot: @escaping @Sendable (ReaderSnapshot) -> Void
  ) async throws -> SensorEngine.CaptureOutcome {
    try world.connect(with: key)
    var snapshot = ReaderSnapshot()
    snapshot.progress.handshakeCompleted = true
    return SensorEngine.CaptureOutcome(samples: [], snapshot: snapshot, reason: .captureComplete)
  }
  func upload(serial: String, samples: [GlucoseSample]) async throws -> UploadReceipt {
    UploadReceipt(accepted: samples.count, duplicates: 0)
  }
  func reportEnded(serial: String) async {}
}

@MainActor final class ReconnectTests: XCTestCase {
  private let old = String(repeating: "ab", count: 16)
  private let new = String(repeating: "cd", count: 16)
  private var suite = ""

  override func setUp() async throws {
    suite = "reconnect-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    RejectedKeyStore.defaults = defaults
    BackfillAnchorStore.defaults = defaults
    SensorLinkStore.defaults = defaults
    BackfillAnchorStore.save(BackfillAnchor(lastHistoricLifeCount: 60), serial: "S1")
  }

  override func tearDown() async throws {
    UserDefaults.standard.removePersistentDomain(forName: suite)
    UserDefaults.standard.removeObject(forKey: "bleMode")
    RejectedKeyStore.defaults = .standard
    BackfillAnchorStore.defaults = .standard
    SensorLinkStore.defaults = .standard
  }

  /// A launch: a new runner that knows only what the device stored and the
  /// record the server returns.
  private func launch(
    _ world: SensorWorld, key: String, rejectedRetry: TimeInterval = 300
  ) -> SensorRunner {
    let runner = SensorRunner()
    runner.mode = .connectAndRelease
    runner.enabled = true
    runner.reconnectBackoff = 0
    runner.rejectedRetryInterval = rejectedRetry
    runner.makeHost = { _, sensor, _, _ in WorldHost(world: world, key: sensor.kAuth ?? "") }
    open(runner, key: key)
    return runner
  }

  private func open(_ runner: SensorRunner, key: String) {
    let server = Server(address: "https://example.invalid", token: "t")
    let sensor = Sensor(
      serial: "S1", label: nil, activationTime: 0, state: "active", lastReadingAt: nil,
      accountID: "a421", kAuth: key, blePin: "deadbeef")
    runner.remember(server: server, sensor: sensor, demo: false)
    runner.configure(server: server, sensor: sensor, demo: false)
  }

  private func quit(_ runner: SensorRunner) async {
    await runner.beginPairing()
  }

  private func wait(_ what: String, until done: () -> Bool) async {
    for _ in 0..<500 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
    XCTAssertTrue(done(), what)
  }

  private func rejected(_ phase: EnginePhase) -> Bool {
    if case .keyRejected = phase { return true }
    return false
  }

  private func streaming(_ runner: SensorRunner) -> Bool {
    if case .cooldown = runner.phase { return true }
    return false
  }

  func testRefusedKeyWaitsAfterThreeTriesAndARelaunchTriesOnce() async {
    let world = SensorWorld(key: new)
    let first = launch(world, key: old)
    await wait("stops") { rejected(first.phase) }
    XCTAssertEqual(world.attempts.count, 3)
    open(first, key: old)
    try? await Task.sleep(for: .milliseconds(100))
    XCTAssertEqual(world.attempts.count, 3, "no further attempt before the wait ends")
    await quit(first)

    let second = launch(world, key: old)
    await wait("relaunch stops") { rejected(second.phase) }
    XCTAssertEqual(world.attempts.count, 4)

    second.reconnect()
    await wait("try again") { world.attempts.count == 5 && rejected(second.phase) }
    await quit(second)
  }

  func testNewPairingReconnectsAndKeepsWorkingOverFiveRelaunches() async {
    let world = SensorWorld(key: new)
    let refused = launch(world, key: old)
    await wait("stops") { rejected(refused.phase) }

    open(refused, key: new)
    await wait("reads with the new key") { streaming(refused) }
    await quit(refused)

    for _ in 1...5 {
      let before = world.attempts.count
      let runner = launch(world, key: new)
      await wait("reconnects") { streaming(runner) }
      XCTAssertEqual(world.attempts.count, before + 1)
      XCTAssertEqual(world.attempts.last, new)
      await quit(runner)
    }
  }

  func testASensorThatAcceptsTheKeyAgainIsReadWithoutAnyone() async {
    let world = SensorWorld(key: new)
    let runner = launch(world, key: old, rejectedRetry: 0.3)
    await wait("waits") { rejected(runner.phase) }
    world.key = old
    await wait("reads again") { streaming(runner) }
    await quit(runner)
  }

  func testASuccessForgetsAnEarlierRefusal() async {
    let world = SensorWorld(key: new)
    let refused = launch(world, key: old)
    await wait("stops") { rejected(refused.phase) }
    await quit(refused)
    world.key = old
    let accepted = launch(world, key: old)
    await wait("reads") { streaming(accepted) }
    XCTAssertFalse(
      RejectedKeyStore.contains(
        RejectedKeyStore.digest(kAuth: old, blePin: "deadbeef"), serial: "S1"))
    await quit(accepted)
  }

  private func stop(after captures: [Result<SensorEngine.CaptureOutcome, Error>], refusedBefore: Bool)
    async -> Int
  {
    let host = FakeHost(
      leases: captures.map { _ in
        .success(
          Lease(
            sensorSerial: "S1", deviceId: "test-device", deviceName: "Test", grantedAt: 0,
            expiresAt: 300))
      }, captures: captures)
    let engine = SensorEngine(
      configuration: SensorEngine.Configuration(
        serial: "S1", activationEpoch: 0,
        policy: CoexistencePolicy(mode: .hold, reconnectBackoff: 0), pollInterval: 0,
        refusedBefore: refusedBefore), host: host)
    await engine.start()
    for _ in 0..<800 {
      if rejected(await engine.phase()) { break }
      try? await Task.sleep(for: .milliseconds(10))
    }
    let phase = await engine.phase()
    XCTAssertTrue(rejected(phase))
    await engine.stopAndWait()
    return host.released.count
  }

  private var refusal: Result<SensorEngine.CaptureOutcome, Error> {
    .failure(PairingFlowError.phase6VerificationFailed("test"))
  }

  func testOnlyRefusalsInARowCount() async {
    let notFound: Result<SensorEngine.CaptureOutcome, Error> = .failure(
      SensorScannerError.timeout("test"))
    let cycles = await stop(
      after: [refusal, refusal, notFound, refusal, refusal, notFound, refusal, refusal, refusal],
      refusedBefore: false)
    XCTAssertEqual(cycles, 9)
  }

  func testASuccessAfterAnEarlierRefusalRestoresAllThreeTries() async {
    let success: Result<SensorEngine.CaptureOutcome, Error> = .success(
      SensorEngine.CaptureOutcome(samples: [], snapshot: ReaderSnapshot(), reason: .linkLost))
    let cycles = await stop(after: [success, refusal, refusal, refusal], refusedBefore: true)
    XCTAssertEqual(cycles, 4)
  }

  func testStatusTellsWhatToDo() {
    let status = SyncStatus.make(
      phase: .keyRejected(retryIn: 300), since: Date(), snapshot: ReaderSnapshot(), sync: SyncStats())
    XCTAssertEqual(status.title, "Sensor won't connect")
    XCTAssertEqual(status.tone, .warning)
    XCTAssertNotNil(status.nextAt)
  }
}

private final class MemorySecrets: SensorSecretStore, @unchecked Sendable {
  var saved: [String: SensorSecret] = [:]
  var writes = 0
  var refuses = false
  func load() -> [String: SensorSecret] { saved }
  func save(_ secrets: [String: SensorSecret]) -> Bool {
    writes += 1
    guard !refuses else { return false }
    saved = secrets
    return true
  }
}

final class SavedSensorTests: XCTestCase {
  private let key = String(repeating: "ab", count: 16)
  private var directory = URL(fileURLWithPath: "/")
  private var file: URL { directory.appending(path: "sensors.json") }

  override func setUpWithError() throws {
    directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try FileManager.default.removeItem(at: directory)
  }

  private var sensor: Sensor {
    Sensor(
      serial: "S1", label: "Test", activationTime: 0, state: "active", lastReadingAt: nil,
      accountID: "a421", kAuth: key, blePin: "deadbeef")
  }

  private func assertNoSecretInTheFile() throws {
    let text = try String(contentsOf: file, encoding: .utf8)
    XCTAssertTrue(text.contains("S1"))
    XCTAssertFalse(text.contains(key))
    XCTAssertFalse(text.contains("deadbeef"))
  }

  func testKeyAndPinStayOutOfTheFileAndComeBackAfterARelaunch() async throws {
    let secrets = MemorySecrets()
    await LocalStore(directory: directory, secrets: secrets).saveSensors([sensor])
    try assertNoSecretInTheFile()
    let loaded = await LocalStore(directory: directory, secrets: secrets).loadSensors()
    XCTAssertEqual(loaded.first?.kAuth, key)
    XCTAssertEqual(loaded.first?.blePin, "deadbeef")
  }

  func testKeysStayInTheFileUntilTheKeychainTakesThem() async throws {
    let secrets = MemorySecrets()
    secrets.refuses = true
    await LocalStore(directory: directory, secrets: secrets).saveSensors([sensor])
    let store = LocalStore(directory: directory, secrets: secrets)
    let early = await store.loadSensors()
    XCTAssertEqual(early.first?.kAuth, key)
    secrets.refuses = false
    let late = await store.loadSensors()
    XCTAssertEqual(late.first?.kAuth, key)
    XCTAssertEqual(secrets.saved["S1"]?.kAuth, key)
    try assertNoSecretInTheFile()
  }

  func testTheKeychainIsWrittenOnlyForNewKeysAndEmptiedOnSignOut() async throws {
    let secrets = MemorySecrets()
    let store = LocalStore(directory: directory, secrets: secrets)
    await store.saveSensors([sensor])
    await store.saveSensors([sensor])
    XCTAssertEqual(secrets.writes, 1)
    await store.forgetKeys()
    XCTAssertEqual(secrets.saved, [:])
    let loaded = await store.loadSensors()
    XCTAssertEqual(loaded.map(\.serial), ["S1"])
    XCTAssertNil(loaded.first?.kAuth)
    await store.saveSensors([sensor])
    XCTAssertEqual(secrets.saved["S1"]?.kAuth, key)
  }

  func testAnOldFileIsCleanedOnTheFirstLoad() async throws {
    let secrets = MemorySecrets()
    try JSONEncoder().encode([sensor]).write(to: file)
    let loaded = await LocalStore(directory: directory, secrets: secrets).loadSensors()
    XCTAssertEqual(loaded.first?.kAuth, key)
    XCTAssertEqual(secrets.saved["S1"]?.blePin, "deadbeef")
    try assertNoSecretInTheFile()
  }
}
