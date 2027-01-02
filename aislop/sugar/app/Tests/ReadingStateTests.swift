import XCTest

@testable import Sugar

final class ReadingStateTests: XCTestCase {
  private func reading(_ value: Double, at measuredAt: Int, lifeCount: Int = 600) -> Reading {
    Reading(
      sensorSerial: "A", valueMgdl: value, measuredAt: measuredAt, kind: "realtime",
      lifeCount: lifeCount)
  }

  private func sensor(
    serial: String = "A", activation: Int = 0, state: String = "active",
    warmup: Int? = 60, wear: Int? = 14
  ) -> Sensor {
    Sensor(
      serial: serial, label: nil, activationTime: activation, state: state, lastReadingAt: nil,
      warmupMinutes: warmup, wearDurationDays: wear)
  }

  private let range = TargetRange()

  // MARK: finding 1: an old reading must not look current

  func testFreshReadingIsCurrent() {
    let now = 10_000
    let display = ReadingDisplay.make(
      sensor: sensor(), latest: reading(103, at: now - 30), now: now, range: range,
      trend: Trend(symbol: "arrow.right", word: "Steady"))
    XCTAssertEqual(display?.kind, .current)
    XCTAssertEqual(display?.headline, "103")
    XCTAssertEqual(display?.slot, "mg/dL")
    XCTAssertEqual(display?.age, "Just now")
    XCTAssertEqual(display?.trend?.word, "Steady")
    XCTAssertNil(display?.caption)
    XCTAssertEqual(display?.accessibility, "103 milligrams per decilitre, steady, just now")
  }

  func testAgingReadingGreysAndPutsAgeInUnitSlot() {
    let now = 10_000
    let latest = reading(117, at: now - 6 * 60)
    let display = ReadingDisplay.make(
      sensor: sensor(), latest: latest, now: now, range: range,
      trend: Trend(symbol: "arrow.right", word: "Steady"))
    XCTAssertEqual(display?.kind, .aging)
    XCTAssertEqual(display?.headline, "117")
    XCTAssertEqual(display?.slot, "6 min ago")
    XCTAssertNil(display?.caption)
    XCTAssertNil(display?.age)
    XCTAssertEqual(display?.trend?.word, "Steady")
    XCTAssertEqual(display?.accessibility, "117 milligrams per decilitre, steady, 6 min ago")
  }

  func testTrendHiddenAfterTenMinutes() {
    let now = 10_000
    let latest = reading(117, at: now - 10 * 60)
    let display = ReadingDisplay.make(
      sensor: sensor(), latest: latest, now: now, range: range,
      trend: Trend(symbol: "arrow.right", word: "Steady"))
    XCTAssertEqual(display?.kind, .aging)
    XCTAssertNil(display?.trend)
    XCTAssertEqual(display?.slot, "10 min ago")
    XCTAssertEqual(display?.accessibility, "117 milligrams per decilitre, 10 min ago")
    let nine = ReadingDisplay.make(
      sensor: sensor(), latest: reading(117, at: now - 9 * 60), now: now, range: range,
      trend: Trend(symbol: "arrow.right", word: "Steady"))
    XCTAssertEqual(nine?.trend?.word, "Steady")
  }

  func testOldReadingShowsDashAndLastValue() {
    let now = 10_000
    let display = ReadingDisplay.make(
      sensor: sensor(), latest: reading(117, at: now - 47 * 60), now: now, range: range,
      trend: Trend(symbol: "arrow.right", word: "Steady"))
    XCTAssertEqual(display?.kind, .old)
    XCTAssertEqual(display?.headline, "—")
    XCTAssertNil(display?.slot)
    XCTAssertNil(display?.age)
    XCTAssertNil(display?.trend)
    XCTAssertEqual(display?.caption, "Last 117 · 47 min ago")
    XCTAssertEqual(
      display?.accessibility, "No current reading. Last 117 milligrams per decilitre, 47 min ago")
  }

  func testAgeText() {
    XCTAssertEqual(ReadingDisplay.ageText(minutes: 0), "Just now")
    XCTAssertEqual(ReadingDisplay.ageText(minutes: 1), "1 min ago")
    XCTAssertEqual(ReadingDisplay.ageText(minutes: 59), "59 min ago")
    XCTAssertEqual(ReadingDisplay.ageText(minutes: 60), "1 hr ago")
    XCTAssertEqual(ReadingDisplay.ageText(minutes: 47 * 60), "1 day ago")
    XCTAssertEqual(ReadingDisplay.ageText(minutes: 1440), "1 day ago")
    XCTAssertEqual(ReadingDisplay.ageText(minutes: 1439), "23 hr ago")
    XCTAssertEqual(ReadingDisplay.ageText(minutes: 2880), "2 days ago")
  }

  // MARK: finding 2: low and high, trend, target range

  func testLowAndHighLevels() {
    let now = 10_000
    let low = ReadingDisplay.make(
      sensor: sensor(), latest: reading(40, at: now), now: now, range: range, trend: nil)
    XCTAssertEqual(low?.level, .low)
    XCTAssertEqual(low?.level.word, "Low")
    XCTAssertEqual(low?.headline, "40")
    XCTAssertTrue(low!.accessibility.contains("low"))
    let high = ReadingDisplay.make(
      sensor: sensor(), latest: reading(254, at: now), now: now, range: range, trend: nil)
    XCTAssertEqual(high?.level, .high)
    XCTAssertEqual(high?.level.word, "High")
    XCTAssertTrue(high!.accessibility.contains("high"))
    let normal = ReadingDisplay.make(
      sensor: sensor(), latest: reading(70, at: now), now: now, range: range, trend: nil)
    XCTAssertEqual(normal?.level, .normal)
    XCTAssertNil(normal?.level.word)
    let top = ReadingDisplay.make(
      sensor: sensor(), latest: reading(180, at: now), now: now, range: range, trend: nil)
    XCTAssertEqual(top?.level, .normal)
  }

  func testCustomTargetRange() {
    let custom = TargetRange(low: 80, high: 140)
    XCTAssertEqual(
      ReadingDisplay.reading(reading(75, at: 0), now: 0, range: custom, trend: nil).level, .low)
    XCTAssertEqual(
      ReadingDisplay.reading(reading(150, at: 0), now: 0, range: custom, trend: nil).level, .high)
    XCTAssertEqual(
      ReadingDisplay.reading(reading(100, at: 0), now: 0, range: custom, trend: nil).level, .normal)
  }

  func testTargetRangeBounds() {
    let range = TargetRange()
    XCTAssertEqual(range.settingLow(60).low, 60)
    XCTAssertEqual(range.settingLow(170).low, 160)
    XCTAssertEqual(range.settingLow(10).low, 40)
    XCTAssertEqual(range.settingHigh(200).high, 200)
    XCTAssertEqual(range.settingHigh(60).high, 90)
    XCTAssertEqual(range.settingHigh(900).high, 400)
    XCTAssertFalse(TargetRange(low: 100, high: 100).valid)
    XCTAssertTrue(TargetRange(low: 70, high: 90).valid)
  }

  func testTargetRangePersists() {
    let defaults = UserDefaults(suiteName: "range-\(UUID())")!
    TargetRange(low: 80, high: 160).save(to: defaults)
    XCTAssertEqual(TargetRange.load(from: defaults), TargetRange(low: 80, high: 160))
    defaults.set(200.0, forKey: TargetRange.lowKey)
    XCTAssertEqual(TargetRange.load(from: defaults), TargetRange())
  }

  func testTrendSteps() {
    func trend(_ delta: Double, minutes: Int = 5) -> Trend? {
      Trend.between(
        latest: reading(100 + delta, at: minutes * 60), previous: reading(100, at: 0))
    }
    XCTAssertEqual(trend(10)?.word, "Rising fast")
    XCTAssertEqual(trend(10)?.symbol, "chevron.up.2")
    XCTAssertEqual(trend(5)?.word, "Rising")
    XCTAssertEqual(trend(4.9)?.word, "Steady")
    XCTAssertEqual(trend(0)?.word, "Steady")
    XCTAssertEqual(trend(-4.9)?.word, "Steady")
    XCTAssertEqual(trend(-5)?.word, "Falling")
    XCTAssertEqual(trend(-10)?.word, "Falling fast")
    XCTAssertEqual(trend(-10)?.symbol, "chevron.down.2")
    XCTAssertNil(trend(10, minutes: 0))
  }

  // MARK: finding 4: warmup, past wear time and ended state in the headline

  func testWarmupShowsStateWhereTheNumberIs() {
    let now = 10_000
    let warming = sensor(activation: now - 20 * 60)
    let display = ReadingDisplay.make(
      sensor: warming, latest: nil, now: now, range: range, trend: nil)
    XCTAssertEqual(display?.kind, .status)
    XCTAssertEqual(display?.headline, "Warming up")
    XCTAssertEqual(display?.detail, "40 min left")
    XCTAssertNil(display?.slot)
    XCTAssertNil(display?.caption)
    XCTAssertEqual(display?.accessibility, "Warming up, 40 min left")
  }

  func testEndedStateAndReadingsPastTheWearTime() {
    let now = 10_000
    let ended = ReadingDisplay.make(
      sensor: sensor(state: "ended"), latest: reading(120, at: now), now: now, range: range,
      trend: nil)
    XCTAssertEqual(ended?.headline, "Sensor ended")
    XCTAssertNil(ended?.slot)
    let old = sensor(activation: now - 15 * 86400)
    let dayAfter = ReadingDisplay.make(
      sensor: old, latest: reading(120, at: now), now: now, range: range, trend: nil)
    XCTAssertEqual(dayAfter?.kind, .current)
    XCTAssertEqual(dayAfter?.headline, "120")
    XCTAssertEqual(old.phase(at: now).title, "Past wear time")
    let pending = ReadingDisplay.make(
      sensor: sensor(activation: now + 600), latest: nil, now: now, range: range, trend: nil)
    XCTAssertEqual(pending?.headline, "Not started")
  }

  func testActiveSensorWithoutReadingSaysNoReadingYet() {
    let now = 10_000
    let active = sensor(activation: now - 3 * 3600)
    let display = ReadingDisplay.make(
      sensor: active, latest: nil, now: now, range: range, trend: nil)
    XCTAssertEqual(display?.kind, .status)
    XCTAssertEqual(display?.headline, "No reading yet")
    XCTAssertNil(display?.detail)
  }

  // MARK: finding 7: reminder cleanup runs once per ended sensor

  func testReminderCleanupOnlyReportsNewlyEndedSensors() {
    var cleanup = ReminderCleanup()
    let active = sensor(serial: "A", activation: 100)
    let ended = sensor(serial: "B", activation: 200, state: "ended")
    XCTAssertEqual(cleanup.newlyEnded([active, ended]), [ended.reminderID])
    XCTAssertEqual(cleanup.newlyEnded([active, ended]), [])
    XCTAssertEqual(cleanup.newlyEnded([active, ended]), [])
    let second = sensor(serial: "C", activation: 300, state: "ended")
    XCTAssertEqual(cleanup.newlyEnded([active, ended, second]), [second.reminderID])
    cleanup.forgetAll()
    XCTAssertEqual(cleanup.newlyEnded([ended]), [ended.reminderID])
  }

  // MARK: finding 3: plain errors

  func testPlainErrorMapsRawServerErrors() {
    XCTAssertEqual(
      PlainError.message(for: API.APIError(code: "internal", message: "database is locked", holder: nil)),
      "Server error")
    XCTAssertEqual(
      PlainError.message(for: API.APIError(code: "unauthorized", message: "unauthorized", holder: nil)),
      "Signed out")
    XCTAssertEqual(
      PlainError.message(for: API.APIError(code: "http_401", message: nil, holder: nil)), "Signed out")
    XCTAssertEqual(
      PlainError.message(for: API.APIError(code: "http_503", message: "upstream", holder: nil)),
      "Server error")
    XCTAssertEqual(
      PlainError.message(for: API.APIError(code: "not_found", message: nil, holder: nil)), "Not found")
    XCTAssertEqual(
      PlainError.message(for: URLError(.cannotConnectToHost)), "Can't reach the server")
    XCTAssertEqual(PlainError.message(for: Problem("Check the sensor details.")), "Check the sensor details.")
    XCTAssertEqual(PlainError.message(for: NSError(domain: "x", code: 1)), "Something went wrong")
  }

  func testReminderMessageIsPlain() {
    XCTAssertEqual(
      PlainError.reminderMessage(for: Problem("Check notification permission and the estimated end date.")),
      "Check notification permission and the estimated end date.")
    XCTAssertEqual(
      PlainError.reminderMessage(for: NSError(domain: "UNErrorDomain", code: 1)),
      "Allow notifications in Settings to set a reminder.")
  }

  // MARK: finding 8: demo data and demo sensors

  func testDemoSummaryCoversStates() {
    let now = 2_000_000
    let normal = Summary.demo(window: .six, now: now)
    XCTAssertEqual(normal.count, 361)
    XCTAssertEqual(normal.readings.last?.measuredAt, now)
    let stale = Model.demoSummary(
      for: Model.demoSensors(now: now).first { $0.serial == "SG-3072" }!, at: now, window: .six)
    XCTAssertEqual(stale.readings.last?.measuredAt, now - 47 * 60)
    XCTAssertEqual(stale.count, 361)
    let low = Model.demoSummary(
      for: Model.demoSensors(now: now).first { $0.serial == "SG-3073" }!, at: now, window: .six)
    XCTAssertLessThan(low.max ?? 999, 70)
    let high = Model.demoSummary(
      for: Model.demoSensors(now: now).first { $0.serial == "SG-3074" }!, at: now, window: .six)
    XCTAssertGreaterThan(high.min ?? 0, 180)
    let warmup = Model.demoSummary(
      for: Model.demoSensors(now: now).first { $0.serial == "SG-4096" }!, at: now, window: .six)
    XCTAssertEqual(warmup.count, 0)
    let ended = Model.demoSummary(
      for: Model.demoSensors(now: now).first { $0.serial == "SG-1024" }!, at: now, window: .six)
    XCTAssertEqual(ended.count, 0)
  }

  func testDemoSensorsCoverEveryState() {
    let now = 2_000_000
    let sensors = Model.demoSensors(now: now)
    let phases = sensors.map { $0.phase(at: now) }
    XCTAssertTrue(phases.contains { if case .warming = $0 { true } else { false } })
    XCTAssertTrue(phases.contains { if case .active = $0 { true } else { false } })
    XCTAssertTrue(phases.contains(.ended))
    XCTAssertEqual(Set(sensors.map(\.serial)).count, sensors.count)
  }

  // MARK: finding 13: Apple Health row wording

  func testHealthStatusWording() {
    XCTAssertEqual(HealthAccess.title(.needsRequest), "Not connected")
    XCTAssertEqual(HealthAccess.title(.denied), "Off")
    let synced = Date(timeIntervalSince1970: 1_800_000_000)
    XCTAssertTrue(
      HealthAccess.status(.writing, syncedAt: synced).hasPrefix("Synced "))
    XCTAssertEqual(HealthAccess.status(.allowed, syncedAt: nil), "On")
    XCTAssertFalse(HealthAccess.showsOnDashboard(.needsRequest))
    XCTAssertTrue(HealthAccess.showsOnDashboard(.denied))
    XCTAssertFalse(HealthAccess.showsOnDashboard(.writing))
  }

  func testCoexistenceLabels() {
    XCTAssertEqual(SetupLabels.coexistence(.connectAndRelease), "Take turns")
    XCTAssertEqual(SetupLabels.coexistence(.hold), "Keep connected")
  }

  @MainActor func testDemoRefreshAssignsSummaryLatestAndPoints() async {
    let defaults = UserDefaults(suiteName: "demo-\(UUID())")!
    let previousDefaults = Model.defaults
    Model.defaults = defaults
    defer { Model.defaults = previousDefaults }
    let model = Model()
    model.demo = true
    model.selected = "SG-2048"
    model.window = .six
    await model.refresh()
    XCTAssertEqual(model.sensors.count, 6)
    XCTAssertEqual(model.summary?.count, 361)
    XCTAssertNotNil(model.latest)
    XCTAssertEqual(model.latest?.measuredAt, model.now)
    XCTAssertFalse(model.points.isEmpty)
    XCTAssertEqual(model.sensor?.serial, "SG-2048")

    // Stale demo sensor: data ends 47 minutes ago.
    model.selected = "SG-3072"
    model.reset()
    await model.refresh()
    XCTAssertEqual(model.latest?.measuredAt, model.now - 47 * 60)
    let stale = ReadingDisplay.make(
      sensor: model.sensor, latest: model.latest, now: model.now, range: model.range,
      trend: model.trend)
    XCTAssertEqual(stale?.kind, .old)

    // Low and high demo sensors cross the default range.
    model.selected = "SG-3073"
    model.reset()
    await model.refresh()
    let low = ReadingDisplay.make(
      sensor: model.sensor, latest: model.latest, now: model.now, range: model.range,
      trend: model.trend)
    XCTAssertEqual(low?.level, .low)
    model.selected = "SG-3074"
    model.reset()
    await model.refresh()
    let high = ReadingDisplay.make(
      sensor: model.sensor, latest: model.latest, now: model.now, range: model.range,
      trend: model.trend)
    XCTAssertEqual(high?.level, .high)

    // Warmup demo sensor: state headline, no data, no readings.
    model.selected = "SG-4096"
    model.reset()
    await model.refresh()
    XCTAssertNil(model.latest)
    XCTAssertEqual(model.summary?.count, 0)
    let warmup = ReadingDisplay.make(
      sensor: model.sensor, latest: model.latest, now: model.now, range: model.range,
      trend: model.trend)
    XCTAssertEqual(warmup?.headline, "Warming up")
    XCTAssertNotNil(warmup?.detail)

    // Ended demo sensor: ended headline.
    model.selected = "SG-1024"
    model.reset()
    await model.refresh()
    let ended = ReadingDisplay.make(
      sensor: model.sensor, latest: model.latest, now: model.now, range: model.range,
      trend: model.trend)
    XCTAssertEqual(ended?.headline, "Sensor ended")
  }

  @MainActor func testDemoSelectionNeverReachesLiveSensors() async {
    let defaults = UserDefaults(suiteName: "selected-\(UUID())")!
    let previousDefaults = Model.defaults
    Model.defaults = defaults
    defer { Model.defaults = previousDefaults }
    let model = Model()
    model.demo = false
    model.selected = "LIVE-1"
    XCTAssertEqual(defaults.string(forKey: Model.selectedKey), "LIVE-1")
    model.demo = true
    model.reset(clearSensors: true)
    await model.refresh()
    model.selected = "SG-1024"
    XCTAssertEqual(defaults.string(forKey: Model.selectedKey), "LIVE-1")
  }

  /// A relaunch without the server shows the last selected sensor with its
  /// saved readings and one short line.
  @MainActor func testOfflineRelaunchShowsSavedSensorAndReading() async {
    let defaults = UserDefaults(suiteName: "offline-\(UUID())")!
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [OfflineStub.self]
    let previous = (Model.defaults, Model.credentials, Model.api)
    let savedSensors = await LocalStore.shared.loadSensors()
    Model.defaults = defaults
    Model.credentials = MemoryCredentials()
    Model.api = { API(server: $0, session: URLSession(configuration: config)) }
    defer { (Model.defaults, Model.credentials, Model.api) = previous }

    let now = Int(Date().timeIntervalSince1970)
    let serial = "OFFLINE-\(UUID())"
    let other = sensor(serial: "OTHER", activation: now - 86400)
    let chosen = sensor(serial: serial, activation: now - 86400)
    await LocalStore.shared.saveSensors([other, chosen])
    await LocalStore.shared.mergeReadings([
      Reading(
        sensorSerial: serial, valueMgdl: 117, measuredAt: now - 20 * 60, kind: "realtime",
        lifeCount: 1420)
    ])
    defaults.set(serial, forKey: Model.selectedKey)

    let model = Model()
    model.demo = false
    model.server = Server(address: "https://example.org", token: "unit")
    await model.refresh()
    await LocalStore.shared.saveSensors(savedSensors)
    XCTAssertEqual(model.sensor?.serial, serial)
    XCTAssertEqual(model.latest?.valueMgdl, 117)
    XCTAssertFalse(model.points.isEmpty)
    XCTAssertTrue(model.offline)
    XCTAssertEqual(model.error, "Offline · saved data")
  }

  @MainActor func testRangeChangePersists() {
    let defaults = UserDefaults(suiteName: "range-model-\(UUID())")!
    let previousDefaults = Model.defaults
    Model.defaults = defaults
    defer { Model.defaults = previousDefaults }
    let model = Model()
    model.setRange(TargetRange(low: 80, high: 160))
    XCTAssertEqual(TargetRange.load(from: defaults), TargetRange(low: 80, high: 160))
    model.setRange(TargetRange(low: 200, high: 100))
    XCTAssertEqual(model.range, TargetRange(low: 80, high: 160))
  }
}

/// Every request fails as it does without a network.
final class OfflineStub: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
  }
}
