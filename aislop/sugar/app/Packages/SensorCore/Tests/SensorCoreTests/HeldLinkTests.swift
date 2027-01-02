import Foundation
import ProtocolKit
import XCTest

@testable import SensorCore

private let kAuth = Data((0x40..<0x50).map(UInt8.init))
private let phoneR2 = Data((0x30..<0x40).map(UInt8.init))

/// A sensor on the other end of a scripted link. Values are invented:
/// minute `lc` reads `100 + lc % 50`.
private final class ScriptedSensor: @unchecked Sendable {
  let id = UUID()
  let lock = NSLock()
  var lifeCount = 200
  var refusesHandshake = false
  /// Sends its challenge, then hangs up on the answer.
  var refusesKey = false
  /// Minutes the sensor can still deliver one by one.
  var keepsMinutes = true
  private(set) var handshakes = 0
  private(set) var armed = 0
  private(set) var requests: [Data] = []
  private(set) var requestSequences: [UInt16] = []
  private var link = 0
  private var outgoing: UInt16 = 0
  private(set) var crypto: DataPlaneCrypto?

  static func value(_ lc: Int) -> UInt16 { UInt16(100 + lc % 50) }

  func newKeys() -> (kEnc: Data, ivEnc: Data) {
    link += 1
    outgoing = 0
    let keys = (Data(repeating: UInt8(link), count: 16), Data(repeating: UInt8(link + 100), count: 8))
    crypto = try? DataPlaneCrypto(kEnc: keys.0, ivEnc: keys.1)
    return keys
  }

  func transport() -> any PairingTransport {
    handshakes += 1
    return ScriptedHandshake(sensor: self, fails: refusesHandshake, refuses: refusesKey)
  }

  func arm() { armed += 1 }

  private func frame(_ plaintext: Data, _ kind: DataPlanePacketKind) -> Data {
    outgoing += 1
    return try! crypto!.encrypt(plaintext: plaintext, sequence: outgoing, kind: kind).raw
  }

  private static func le(_ value: Int) -> Data {
    Data([UInt8(value & 0xff), UInt8((value >> 8) & 0xff)])
  }

  /// What the sensor sends by itself each minute.
  func minute(_ lc: Int) -> [LinkNotification] {
    var plain = Data(count: 51)
    let historic = ((lc - 17) / 5) * 5
    plain.replaceSubrange(0..<2, with: Self.le(lc))
    plain.replaceSubrange(2..<4, with: Self.le(historic))
    let word = Self.le(Int(Self.value(lc)))
    let historicWord = Self.le(Int(Self.value(historic)))
    plain.replaceSubrange(4..<6, with: word)
    plain.replaceSubrange(12..<14, with: historicWord)
    plain.replaceSubrange(15..<17, with: word)
    plain.replaceSubrange(17..<19, with: historicWord)
    plain[34] = 0x01
    let raw = frame(plain, .kind3)
    return [
      LinkNotification(channel: .glucoseData, fragment: raw.prefix(15)),
      LinkNotification(channel: .glucoseData, fragment: Data(raw.dropFirst(15))),
    ]
  }

  func status(patchState: UInt8 = 4) -> LinkNotification {
    var plain = Data(count: 14)
    plain[7] = patchState
    plain.replaceSubrange(8..<10, with: Self.le(lifeCount))
    return LinkNotification(channel: .patchStatus, fragment: frame(plain, .kind2))
  }

  func answer(_ raw: Data) -> [LinkNotification] {
    let frame = try! DataFrame.parse(raw)
    let plain = try! crypto!.decrypt(frame, kind: .patchControlWrite)
    requests.append(plain)
    requestSequences.append(frame.sequenceNumber)
    let from = Int(plain[3]) | Int(plain[4]) << 8
    if plain[1] == 0x03 {
      guard keepsMinutes, from <= lifeCount else { return [] }
      return (from...lifeCount).map { lc in
        var record = Data(count: 14)
        record.replaceSubrange(0..<2, with: Self.le(lc | 0x8000))
        record.replaceSubrange(10..<12, with: Self.le(Int(Self.value(lc))))
        record.replaceSubrange(12..<14, with: Self.le(0x8000))
        return LinkNotification(channel: .clinicalData, fragment: self.frame(record, .kind5))
      }
    }
    let last = PatchControlCommand.newestHistoricLifeCount(at: lifeCount)
    return stride(from: from, through: last, by: 30).map { start in
      var page = Self.le(start | 0x8000)
      for lc in stride(from: start, through: min(start + 25, last), by: 5) {
        page += Self.le(Int(Self.value(lc)))
      }
      return LinkNotification(channel: .historicData, fragment: self.frame(page, .kind4))
    }
  }
}

private actor ScriptedHandshake: CommandPairingTransport {
  private var notifies: [Data] = []

  init(sensor: ScriptedSensor, fails: Bool, refuses: Bool) {
    guard !fails else { return }
    let r1 = Data((0x10..<0x20).map(UInt8.init))
    let keys = sensor.newKeys()
    let nonce = Data([0x22, 0x04, 0x00, 0x00, 0x7f, 0x43, 0x8e])
    let (cipher, tag) = try! AESCCM.encrypt(
      nonce: nonce, plaintext: phoneR2 + r1 + keys.kEnc + keys.ivEnc, tagLength: 4,
      aes: AESCCM.commonCryptoBlockEncrypt(key: kAuth))
    notifies = [r1 + Data([0x21, 0x04, 0x00, 0x00, 0x8f, 0x8c, 0x4b]), cipher + tag + nonce]
    if refuses { notifies.removeLast() }
  }

  func write(_ message: Data, to characteristic: BleCharRef) async throws {}
  func awaitNotify(on characteristic: BleCharRef, exactly n: Int) async throws -> Data {
    guard !notifies.isEmpty else { throw SensorSessionError.disconnected("scripted") }
    return notifies.removeFirst()
  }
  func writeCommand(_ command: UInt8) async throws {}
  func awaitCommandResponse(timeout: TimeInterval) async throws -> Data { Data([0x08]) }
}

private final class ScriptedSession: LinkSession, @unchecked Sendable {
  let sensor: ScriptedSensor
  private let stream: AsyncStream<LinkNotification>
  let continuation: AsyncStream<LinkNotification>.Continuation

  init(sensor: ScriptedSensor) {
    self.sensor = sensor
    (stream, continuation) = AsyncStream.makeStream(of: LinkNotification.self)
  }
  func prepare() async throws {}
  func makeTransport() -> any PairingTransport { sensor.transport() }
  func notifications() -> AsyncStream<LinkNotification> { stream }
  func arm() async throws { sensor.arm() }
  func writeControl(_ frame: Data) async throws {
    for notification in sensor.answer(frame) { continuation.yield(notification) }
  }
  func signal() -> Int? { -86 }
  func close() {}
}

/// iOS's side: keeps links and pending connects while the app is gone.
private final class ScriptedCentral: LinkCentral, @unchecked Sendable {
  let sensor: ScriptedSensor
  private let lock = NSLock()
  private var continuation: AsyncStream<LinkCentralEvent>.Continuation?
  private(set) var connects: [TimeInterval] = []
  private(set) var commandsBeforePowerOn = 0
  private(set) var scans = 0
  private var poweredOn = false
  private(set) var pending = false
  private(set) var session: ScriptedSession?
  var known = true

  init(sensor: ScriptedSensor) { self.sensor = sensor }

  func events() -> AsyncStream<LinkCentralEvent> {
    let (stream, continuation) = AsyncStream.makeStream(of: LinkCentralEvent.self)
    self.continuation = continuation
    return stream
  }
  func emit(_ event: LinkCentralEvent) {
    if case .poweredOn = event { poweredOn = true }
    if case .unavailable = event { poweredOn = false; session = nil; pending = false }
    continuation?.yield(event)
  }
  func isKnown(_ id: UUID) async -> Bool { known && id == sensor.id }
  func connect(_ id: UUID, after delay: TimeInterval) async {
    guard poweredOn else { commandsBeforePowerOn += 1; return }
    connects.append(delay)
    pending = true
  }
  func cancel(_ id: UUID) async {
    pending = false
    guard session != nil else { return }
    linkDown()
  }
  func cancelAndWait(_ id: UUID) async { await cancel(id) }
  func startScan() async { scans += 1 }
  var stopScanGate: (() async -> Void)?
  func stopScan() async { await stopScanGate?() }
  func session(for id: UUID) async -> (any LinkSession)? { session }

  func sensorAccepts() {
    pending = false
    session = ScriptedSession(sensor: sensor)
    emit(.connected(sensor.id))
  }
  func linkDown() {
    session?.continuation.finish()
    session = nil
    emit(.disconnected(sensor.id, reason: "scripted"))
  }
  func send(_ notifications: [LinkNotification]) {
    for notification in notifications { session?.continuation.yield(notification) }
  }
  /// iOS ends the app: the link stays, the app's objects do not.
  func appEnded() {
    continuation = nil
    poweredOn = false
    if session != nil { session = ScriptedSession(sensor: sensor) }
  }
}

/// The phone's storage and the server. Outlives the app.
private final class ScriptedHost: HeldLinkHost, @unchecked Sendable {
  var leases: [LeaseResult] = []
  var leaseRequests = 0
  var serverReachable = true
  var queue: [GlucoseSample] = []
  var server: [GlucoseSample] = []
  var uploads = 0
  var attempts = 0
  var anchor = BackfillAnchor()
  var saved: SavedLinkSession?
  var ended = 0
  var openWork = 0
  var uploadGate: (() async -> Void)?
  private let lock = NSLock()

  func lease(ttlSeconds: Int) async -> LeaseResult {
    leaseRequests += 1
    return leases.isEmpty ? .granted(until: .distantFuture) : leases.removeFirst()
  }
  func releaseLease() async {}
  func store(_ samples: [GlucoseSample], anchor: BackfillAnchor) async {
    queue += samples
    self.anchor = anchor
  }
  func pendingCount() async -> Int { queue.count }
  func upload() async -> UploadResult {
    attempts += 1
    guard serverReachable else { return .failed(reason: "offline", pending: queue.count) }
    await uploadGate?()
    let batch = queue
    queue = []
    guard !batch.isEmpty else { return .sent(accepted: 0, duplicates: 0, pending: 0) }
    uploads += 1
    server += batch
    return .sent(accepted: batch.count, duplicates: 0, pending: 0)
  }
  func loadSession() async -> SavedLinkSession? { saved }
  func saveSession(_ session: SavedLinkSession?) async { saved = session }
  func remember(peripheralID: UUID, name: String?) async {}
  func reportEnded() async { ended += 1 }
  func beginBackgroundWork(_ name: String) -> @Sendable () -> Void {
    lock.withLock { openWork += 1 }
    return { self.lock.withLock { self.openWork -= 1 } }
  }
}

private final class Clock: @unchecked Sendable {
  var time = Date(timeIntervalSince1970: 1_800_000_000)
}

final class HeldLinkTests: XCTestCase {
  private let sensor = ScriptedSensor()
  private lazy var central = ScriptedCentral(sensor: sensor)
  private let host = ScriptedHost()
  private let clock = Clock()
  private var diagnostics = LinkDiagnostics()
  private var app: HeldLink?
  private let log = ReaderLog()

  private func launch(foreground: Bool = false, newLink: Bool = false) async throws -> HeldLink {
    let clock = clock
    var configuration = HeldLink.Configuration(
      serial: "TEST", activationEpoch: 1_799_000_000, warmupMinutes: 60,
      wearDurationMinutes: 20160,
      credentials: try ReaderCredentials(
        accountID: "test-account", kAuth: kAuth, blePin: Data([1, 2, 3, 4])),
      peripheralID: sensor.id, expectedName: nil, anchor: host.anchor, diagnostics: diagnostics,
      pairing: CachedReconnectStrategy(r2: phoneR2))
    configuration.dropsRestoredLink = newLink
    let link = HeldLink(
      configuration: configuration, central: central, host: host, log: log, foreground: foreground, now: { clock.time })
    app = link
    await link.start()
    return link
  }

  private func connected(foreground: Bool = false) async throws -> HeldLink {
    let link = try await launch(foreground: foreground)
    central.emit(.poweredOn)
    try await until("connect requested") { self.central.pending }
    central.sensorAccepts()
    try await until("link up") {
      await link.currentStatus().diagnostics.connectedSince != nil && self.host.openWork == 0
    }
    return link
  }

  private func minute(_ lc: Int) async throws {
    sensor.lifeCount = lc
    clock.time += 60
    central.send(sensor.minute(lc))
    try await until("minute \(lc) handled") {
      await self.app?.currentStatus().snapshot.lastLifeCount == lc && self.host.openWork == 0
    }
  }

  /// In the background the newest reading may wait for the next one.
  private func allButTheNewestUploaded() async -> Bool {
    let newest = await app?.currentStatus().snapshot.lastLifeCount
    return host.queue.allSatisfy { $0.lifeCount == newest || $0.origin == .embeddedHistoric }
  }

  private func settle() async throws {
    for _ in 0..<20 { try await Task.sleep(nanoseconds: 1_000_000) }
  }

  private func until(
    _ what: String, file: StaticString = #filePath, line: UInt = #line,
    _ condition: () async -> Bool
  ) async throws {
    for _ in 0..<1000 {
      if await condition() { return }
      try await Task.sleep(nanoseconds: 2_000_000)
    }
    XCTFail("never happened: \(what)", file: file, line: line)
  }

  /// Every minute once, and nothing twice, whether already uploaded or not.
  private func assertMinutes(
    _ range: ClosedRange<Int>, file: StaticString = #filePath, line: UInt = #line
  ) {
    let historic = (host.server + host.queue).filter { $0.origin.uploadKind == "historic" }
    XCTAssertEqual(
      historic.map(\.lifeCount).sorted(),
      Array(stride(from: 60, through: historic.map(\.lifeCount).max() ?? 0, by: 5)),
      "five-minute history without holes or repeats", file: file, line: line)
    let all = (host.server + host.queue).filter { $0.origin.uploadKind != "historic" }
    XCTAssertEqual(all.map(\.lifeCount).sorted(), Array(range), file: file, line: line)
    for sample in all {
      XCTAssertEqual(
        sample.valueMgDL, Int(ScriptedSensor.value(sample.lifeCount)), file: file, line: line)
    }
  }

  func testHoldsOneLinkAndUploadsEachReadingInTheBackground() async throws {
    let link = try await connected()
    for lc in 201...220 { try await minute(lc) }
    try await until("uploads finished") { await self.allButTheNewestUploaded() }
    assertMinutes(201...220)
    XCTAssertEqual(central.connects, [0])
    XCTAssertEqual(sensor.handshakes, 1)
    let slowest = await link.currentStatus().diagnostics.slowestUpload
    XCTAssertEqual(host.uploads, 20, "one upload a minute, not one per message")
    XCTAssertLessThan(slowest, 1, "no reading waits for the next one")
    XCTAssertEqual(central.scans, 0)
    let status = await link.currentStatus()
    XCTAssertNil(status.snapshot.phaseDetail, "the setup text is gone once readings come")
    XCTAssertEqual(status.diagnostics.missedToday(at: clock.time), 0)
    try await until("no background time left open") { self.host.openWork == 0 }
  }

  func testUploadsEveryReadingWhileOpen() async throws {
    _ = try await connected(foreground: true)
    for lc in 201...203 { try await minute(lc) }
    try await until("uploaded") { await self.allButTheNewestUploaded() }
    XCTAssertGreaterThanOrEqual(host.uploads, 3)
  }

  func testDropAndReturnFillsTheGapWithoutDuplicates() async throws {
    let link = try await connected()
    for lc in 201...205 { try await minute(lc) }
    central.linkDown()
    try await until("connect stays with iOS") { self.central.pending }
    XCTAssertEqual(central.connects, [0, 0], "no time limit and no wait after a drop")
    clock.time += 30 * 60
    sensor.lifeCount = 235
    central.sensorAccepts()
    try await until("link back") { await link.currentStatus().diagnostics.connectedSince != nil }
    try await minute(236)
    try await minute(237)
    try await until("uploaded") { await self.allButTheNewestUploaded() }
    assertMinutes(201...237)
    let status = await link.currentStatus()
    XCTAssertEqual(status.anchor.lastLifeCount, 237)
    XCTAssertEqual(status.diagnostics.reconnectsToday(at: clock.time), 1)
    XCTAssertEqual(status.diagnostics.missedToday(at: clock.time), 0)
  }

  /// 2027-01-02: a weak link dropped in the background, iOS suspended the app,
  /// and nine and a half minutes passed until someone opened it.
  func testWeakLinkLostInTheBackgroundComesBackByItself() async throws {
    let link = try await connected()
    for lc in 201...203 { try await minute(lc) }
    central.linkDown()
    try await until("connect left with iOS") {
      self.central.pending && self.host.openWork == 0
    }
    XCTAssertEqual(central.connects, [0, 0])
    // Suspended: no work is open and nothing in the app runs. Only iOS's
    // connect can end this, and nothing may have cancelled it.
    clock.time += 570
    sensor.lifeCount = 212
    try await settle()
    XCTAssertTrue(central.pending)
    XCTAssertEqual(central.scans, 0)
    let inRange = clock.time
    central.sensorAccepts()
    try await until("link back") { await link.currentStatus().diagnostics.connectedSince != nil }
    try await minute(213)
    try await minute(214)
    try await until("uploaded") { await self.allButTheNewestUploaded() }
    assertMinutes(201...214)
    XCTAssertLessThanOrEqual(clock.time.timeIntervalSince(inRange), 120)
    let log = await log.all().map(\.message)
    XCTAssertTrue(
      log.contains { $0.contains("link down") && $0.contains("-86 dBm") && $0.contains("background") })
  }

  func testMinutesTheSensorNoLongerHasAreCountedAndNotAskedForForever() async throws {
    sensor.keepsMinutes = false
    let link = try await connected()
    try await minute(201)
    central.linkDown()
    try await until("connect requested") { self.central.pending }
    central.sensorAccepts()
    try await until("link back") { await link.currentStatus().diagnostics.connectedSince != nil }
    for lc in 211...220 { try await minute(lc) }
    let status = await link.currentStatus()
    XCTAssertEqual(status.diagnostics.missedToday(at: clock.time), 9)
    XCTAssertEqual(status.anchor.lastLifeCount, 220)
    XCTAssertEqual(sensor.requests.filter { $0[1] == 0x03 }.count, 2)
  }

  func testRelaunchTakesUpTheLinkWithoutAHandshake() async throws {
    let first = try await connected()
    for lc in 201...203 { try await minute(lc) }
    diagnostics = await first.currentStatus().diagnostics
    let sequences = sensor.requestSequences.count
    central.appEnded()

    let second = try await launch()
    central.emit(.restored([RestoredPeripheral(id: sensor.id, connected: true)]))
    // The message that made iOS relaunch the app, and one minute was missed.
    sensor.lifeCount = 205
    central.send(sensor.minute(205))
    central.emit(.poweredOn)
    try await until("gap filled") { await second.currentStatus().anchor.lastLifeCount == 205 }
    try await minute(206)
    try await minute(207)
    try await until("uploaded") { await self.allButTheNewestUploaded() }
    assertMinutes(201...207)
    XCTAssertEqual(sensor.handshakes, 1)
    XCTAssertEqual(central.connects, [0])
    XCTAssertEqual(central.commandsBeforePowerOn, 0)
    XCTAssertGreaterThan(sensor.requestSequences.count, sequences)
    XCTAssertEqual(
      Set(sensor.requestSequences).count, sensor.requestSequences.count,
      "a sequence number is never used twice with the same keys")
    let status = await second.currentStatus()
    XCTAssertEqual(status.diagnostics.reconnectsToday(at: clock.time), 0)
  }

  func testRelaunchWithAPendingConnectAsksAgainAfterPowerOn() async throws {
    _ = try await connected()
    try await minute(201)
    central.linkDown()
    try await until("connect requested") { self.central.pending }
    central.appEnded()
    let before = central.connects.count
    _ = try await launch()
    central.emit(.restored([RestoredPeripheral(id: sensor.id, connected: false)]))
    central.emit(.poweredOn)
    try await until("asked again") { self.central.connects.count == before + 1 }
    XCTAssertEqual(central.commandsBeforePowerOn, 0)
    XCTAssertNil(host.saved)
  }

  func testLinkThatCameUpWhileTheAppWasGoneIsSetUp() async throws {
    _ = try await connected()
    try await minute(201)
    central.linkDown()
    try await until("connect requested") { self.central.pending }
    central.appEnded()
    let second = try await launch()
    central.sensorAccepts()
    central.emit(.poweredOn)
    try await until("link up") { await second.currentStatus().diagnostics.connectedSince != nil }
    try await settle()
    XCTAssertEqual(sensor.handshakes, 2)
    XCTAssertNotNil(host.saved, "a further relaunch can take it up")
  }

  func testATestLaunchEndsTheRestoredLinkAndRunsTheHandshake() async throws {
    _ = try await connected()
    try await minute(201)
    central.appEnded()
    let second = try await launch(newLink: true)
    central.emit(.restored([RestoredPeripheral(id: sensor.id, connected: true)]))
    central.emit(.poweredOn)
    try await until("asked again") { self.central.pending }
    central.sensorAccepts()
    try await until("link up") { await second.currentStatus().diagnostics.connectedSince != nil }
    XCTAssertEqual(sensor.handshakes, 2)
  }

  func testLinkLostDuringTheRelaunchIsAskedForAgain() async throws {
    _ = try await connected()
    try await minute(201)
    central.appEnded()
    _ = try await launch()
    central.emit(.restored([RestoredPeripheral(id: sensor.id, connected: true)]))
    central.linkDown()
    central.emit(.poweredOn)
    try await until("asked again") { self.central.pending }
  }

  func testKeysThatNoLongerFitLeadToANewLink() async throws {
    _ = try await connected()
    try await minute(201)
    central.appEnded()
    host.saved?.kEnc = Data(repeating: 0xee, count: 16)
    _ = try await launch()
    central.emit(.restored([RestoredPeripheral(id: sensor.id, connected: true)]))
    central.emit(.poweredOn)
    try await settle()
    for lc in 202...204 {
      sensor.lifeCount = lc
      central.send(sensor.minute(lc))
    }
    try await until("connect requested") { self.central.pending }
    central.sensorAccepts()
    try await until("new keys") { self.sensor.handshakes == 2 }
    try await settle()
    try await minute(205)
    try await minute(206)
    try await minute(207)
    try await minute(208)
    try await until("uploaded") { await self.allButTheNewestUploaded() }
    assertMinutes(201...208)
  }

  func testServerOutageKeepsReadingAndUploadsOnce() async throws {
    host.leases = [.unreachable]
    host.serverReachable = false
    let link = try await connected()
    for lc in 201...230 { try await minute(lc) }
    XCTAssertEqual(host.queue.filter { $0.origin == .live }.count, 30)
    XCTAssertLessThan(host.attempts, 12, "the server is not tried every minute for long")
    host.serverReachable = true
    for lc in 231...240 { try await minute(lc) }
    try await until("uploaded") { self.host.queue.count <= 2 }
    assertMinutes(201...240)
    XCTAssertEqual(sensor.handshakes, 1)
    let status = await link.currentStatus()
    XCTAssertNil(status.sync.lastUploadError)
  }

  func testOutageAndRelaunchLoseNothing() async throws {
    host.serverReachable = false
    let first = try await connected()
    for lc in 201...204 { try await minute(lc) }
    diagnostics = await first.currentStatus().diagnostics
    central.appEnded()
    host.serverReachable = true
    _ = try await launch()
    central.emit(.restored([RestoredPeripheral(id: sensor.id, connected: true)]))
    central.emit(.poweredOn)
    try await settle()
    try await minute(205)
    try await until("uploaded") { await self.allButTheNewestUploaded() }
    assertMinutes(201...205)
  }

  func testRefusedKeyIsTriedEveryFiveMinutesAndAnAcceptedOneClearsTheMessage() async throws {
    sensor.refusesKey = true
    let link = try await launch()
    central.emit(.poweredOn)
    for attempt in 1...4 {
      try await until("connect \(attempt)") {
        self.central.pending && self.central.connects.count == attempt
      }
      central.sensorAccepts()
    }
    try await until("slower") { self.central.connects == [0, 0, 0, 300, 300] }
    guard case .keyRejected(let wait) = await link.currentStatus().phase else {
      return XCTFail("the person is not told")
    }
    XCTAssertEqual(wait, 300)
    await link.setForeground(true)
    try await settle()
    XCTAssertEqual(central.connects.count, 5, "opening the app does not shorten the wait")
    sensor.refusesKey = false
    central.sensorAccepts()
    try await until("link up") { await link.currentStatus().diagnostics.connectedSince != nil }
    let phase = await link.currentStatus().phase
    XCTAssertEqual(phase, .capturing)
  }

  func testAnEndedSensorStaysEndedWhenBluetoothComesBack() async throws {
    _ = try await connected()
    try await minute(201)
    central.send([sensor.status(patchState: 6)])
    try await until("let go") { self.host.ended == 1 && self.central.session == nil }
    let connects = central.connects.count
    central.emit(.unavailable("Bluetooth is off."))
    central.emit(.poweredOn)
    try await settle()
    XCTAssertEqual(central.connects.count, connects)
  }

  func testRepeatedHandshakeFailuresLetIOSWait() async throws {
    sensor.refusesHandshake = true
    _ = try await launch()
    central.emit(.poweredOn)
    for attempt in 1...6 {
      try await until("connect \(attempt)") {
        self.central.pending && self.central.connects.count == attempt
      }
      central.sensorAccepts()
    }
    try await until("last connect") { self.central.connects.count == 7 }
    XCTAssertEqual(central.connects, [0, 0, 0, 60, 60, 60, 60])
    XCTAssertEqual(central.scans, 0)
  }

  func testBluetoothOffAndOnReconnects() async throws {
    let link = try await connected()
    try await minute(201)
    central.emit(.unavailable("Bluetooth is off."))
    try await until("link gone") { await link.currentStatus().diagnostics.connectedSince == nil }
    central.emit(.poweredOn)
    try await until("connect requested") { self.central.pending }
    central.sensorAccepts()
    try await until("link up") { await link.currentStatus().diagnostics.connectedSince != nil }
    XCTAssertEqual(sensor.handshakes, 2)
  }

  func testAnotherDevicesLeaseKeepsUsAway() async throws {
    host.leases = [.denied(until: clock.time.addingTimeInterval(300))]
    let link = try await launch()
    central.emit(.poweredOn)
    try await until("delayed connect") { self.central.connects == [300] }
    host.leases = [.denied(until: clock.time.addingTimeInterval(600))]
    central.sensorAccepts()
    try await until("still away") { self.central.connects == [300, 600] }
    XCTAssertEqual(sensor.handshakes, 0)
    guard case .waitingForLease = await link.currentStatus().phase else {
      return XCTFail("the person is not told")
    }
  }

  func testEndedSensorUploadsItsLastReadingsFirst() async throws {
    let link = try await connected()
    try await minute(201)
    central.send([sensor.status(patchState: 6)])
    try await until("ended") { self.host.ended == 1 }
    XCTAssertTrue(host.queue.isEmpty)
    assertMinutes(201...201)
    try await until("let go") { self.central.session == nil }
    try await settle()
    XCTAssertFalse(central.pending)
    let phase = await link.currentStatus().phase
    XCTAssertEqual(phase, .ended)
  }

  /// The day after its wear time a sensor that still sends is read like any
  /// other. Only its own report ends it.
  func testReadsPastTheWearTimeUntilTheSensorEnds() async throws {
    let dayAfter = 20160 + 1440
    sensor.lifeCount = dayAfter
    host.anchor.lastLifeCount = dayAfter
    host.anchor.lastHistoricLifeCount = dayAfter
    let link = try await connected()
    central.send([sensor.status()])
    for lc in (dayAfter + 1)...(dayAfter + 3) { try await minute(lc) }
    try await until("uploaded") { self.host.queue.isEmpty }
    let minutes = host.server.filter { $0.origin.uploadKind != "historic" }
    XCTAssertEqual(minutes.map(\.lifeCount), Array((dayAfter + 1)...(dayAfter + 3)))
    XCTAssertEqual(host.ended, 0)
    XCTAssertEqual(central.connects, [0])
    let status = await link.currentStatus()
    XCTAssertFalse(status.snapshot.telemetry.ended)

    central.send([sensor.status(patchState: 6)])
    try await until("ended") { self.host.ended == 1 }
  }

  func testOpeningTheAppWhileTheLinkComesUpKeepsTheLink() async throws {
    let link = try await launch()
    central.emit(.poweredOn)
    try await until("connect requested") { self.central.pending }
    let (gate, open) = AsyncStream.makeStream(of: Void.self)
    var waiting = false
    central.stopScanGate = {
      waiting = true
      for await _ in gate { break }
    }
    central.sensorAccepts()
    try await until("setting up") { waiting }
    await link.setForeground(true)
    central.stopScanGate = nil
    open.finish()
    try await until("link up") {
      await link.currentStatus().diagnostics.connectedSince != nil
    }
    XCTAssertEqual(central.connects, [0])
    XCTAssertEqual(sensor.handshakes, 1)
  }

  func testStopLetsGoAndDoesNotReconnect() async throws {
    let link = try await connected()
    try await minute(201)
    await link.stop()
    try await settle()
    XCTAssertNil(central.session)
    XCTAssertFalse(central.pending)
    XCTAssertNil(host.saved)
  }

  func testSilentLinkIsReplacedWhenTheAppOpens() async throws {
    let link = try await connected()
    try await minute(201)
    clock.time += 600
    await link.setForeground(true)
    try await until("asked again") { self.central.connects.count == 2 }
  }

  func testUnknownSensorIsLookedForOnlyWhileOpen() async throws {
    central.known = false
    let link = try await launch()
    central.emit(.poweredOn)
    try await settle()
    XCTAssertEqual(central.scans, 0)
    await link.setForeground(true)
    try await until("scan") { self.central.scans == 1 }
  }
}

final class ReaderLogFileTests: XCTestCase {
  func testLogSurvivesARelaunchWithoutDebugMessagesAndStaysSmall() async throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("log-\(UUID())")
    defer { try? FileManager.default.removeItem(at: file) }
    let first = ReaderLog(limit: 10, file: file)
    await first.append(.info, "link up")
    await first.append(.debug, "a reading")
    await first.append(.warning, "link down")
    let second = ReaderLog(limit: 10, file: file)
    let messages = await second.all().map(\.message)
    XCTAssertEqual(messages, ["link up", "link down"])
    for index in 0..<100 { await second.append(.info, "\(index)") }
    let lines = try String(contentsOf: file, encoding: .utf8).split(separator: "\n").count
    XCTAssertLessThanOrEqual(lines, 40)
    let last = await ReaderLog(limit: 10, file: file).all().last?.message
    XCTAssertEqual(last, "99")
  }
}

final class LogPrivacyTests: XCTestCase {
  private final class Box: @unchecked Sendable {
    var entries: [LogEntry] = []
  }

  func testProtectedValuesReachNeitherTheSystemLogNorTheFile() async throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("log-\(UUID())")
    defer { try? FileManager.default.removeItem(at: file) }
    let box = Box()
    let log = ReaderLog(file: file, sink: { box.entries.append($0) })
    await log.protect(["SERIAL0001", "deadbeef", nil, ""])
    await log.append(.error, "sensors/SERIAL0001/lease failed, pin DEADBEEF", category: .sync)
    await log.trace("serial0001")
    let expected = "sensors/<private>/lease failed, pin <private>"
    XCTAssertEqual(box.entries.map(\.message), [expected, "<private>"])
    XCTAssertEqual(box.entries.first?.category, .sync)
    let stored = await log.all().map(\.message)
    XCTAssertEqual(stored, [expected])
    let text = try String(contentsOf: file, encoding: .utf8).lowercased()
    XCTAssertFalse(text.contains("serial0001") || text.contains("deadbeef"))
  }

  func testEntriesFromBeforeCategoriesAreStillRead() throws {
    let old = #"{"id":"6F9619FF-8B86-D011-B42D-00C04FC964FF","date":0,"level":"info","message":"link up"}"#
    let entry = try JSONDecoder().decode(LogEntry.self, from: Data(old.utf8))
    XCTAssertEqual(entry.message, "link up")
    XCTAssertNil(entry.category)
  }
}

final class MinuteLedgerTests: XCTestCase {
  func testRangesMergeAndCountMissingMinutes() {
    var ledger = MinuteLedger()
    for minute in [10, 12, 11, 15, 14, 20, 10] { ledger.insert(minute) }
    XCTAssertEqual(ledger.ranges, [10...12, 14...15, 20...20])
    XCTAssertEqual(ledger.missing(in: 10...20), 5)
    XCTAssertEqual(ledger.missing(in: 11...14), 1)
    XCTAssertTrue(ledger.contains(15))
    XCTAssertFalse(ledger.contains(16))
  }

  func testDayChangeStartsCountingAgain() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    let day = Date(timeIntervalSince1970: 1_800_000_000)
    var diagnostics = LinkDiagnostics()
    diagnostics.connected(at: day, calendar: calendar)
    diagnostics.connected(at: day, calendar: calendar)
    diagnostics.received(minute: 100, at: day, live: true, calendar: calendar)
    diagnostics.received(minute: 105, at: day, live: true, calendar: calendar)
    XCTAssertEqual(diagnostics.reconnectsToday(at: day, calendar: calendar), 1)
    XCTAssertEqual(diagnostics.missedToday(at: day, calendar: calendar), 4)
    let next = day.addingTimeInterval(86400)
    XCTAssertEqual(diagnostics.missedToday(at: next, calendar: calendar), 0)
    diagnostics.received(minute: 107, at: next, live: true, calendar: calendar)
    XCTAssertEqual(diagnostics.missedToday(at: next, calendar: calendar), 1)
    XCTAssertEqual(diagnostics.reconnectsToday(at: next, calendar: calendar), 0)
  }
}
