import HealthKit
import UserNotifications
import XCTest

@testable import Sugar

final class SugarTests: XCTestCase {
  func testWearBoundariesAndReminder() throws {
    let sensor = Sensor(
      serial: "A", label: nil, activationTime: 0, state: "active", lastReadingAt: nil,
      warmupMinutes: 0)
    XCTAssertEqual(sensor.phase(at: -1), .pending)
    XCTAssertEqual(sensor.phase(at: 3599), .warming(1))
    XCTAssertEqual(sensor.phase(at: 3600), .active(20100))
    XCTAssertEqual(sensor.phase(at: 1_209_599), .active(1))
    XCTAssertEqual(sensor.phase(at: 1_209_600), .expired)
    XCTAssertNil(sensor.reminder(at: sensor.endDate))
    let request = try XCTUnwrap(sensor.reminder(at: sensor.endDate.addingTimeInterval(-90)))
    XCTAssertEqual(request.identifier, sensor.reminderID)
    XCTAssertEqual((request.trigger as? UNTimeIntervalNotificationTrigger)?.timeInterval, 90)
    let ended = Sensor(
      serial: "A", label: nil, activationTime: 0, state: "ended", lastReadingAt: nil)
    XCTAssertEqual(ended.phase(at: 1), .ended)
    XCTAssertNil(ended.reminder(at: Date(timeIntervalSince1970: 1)))
  }

  func testWarmupSuppressionAcrossKinds() {
    let sensor = Sensor(
      serial: "A", label: nil, activationTime: 0, state: "active", lastReadingAt: nil,
      warmupMinutes: 10, wearDurationDays: 1)
    let rows = ["clinical", "historic", "realtime"].flatMap { kind in
      [9, 10, 1439, 1440].map { minute in
        Reading(
          sensorSerial: "A", valueMgdl: minute == 9 ? 200 : 100, measuredAt: minute * 60,
          kind: kind, lifeCount: minute)
      }
    }
    let filtered = sensor.filtered(
      Summary(min: 100, max: 200, avg: 125, count: rows.count, readings: rows), at: 86400)
    XCTAssertEqual(filtered.readings.map(\.lifeCount), [10, 1439])
    XCTAssertEqual(filtered.readings.map(\.kind), ["realtime", "realtime"])
    XCTAssertEqual(filtered.max, 100)
    XCTAssertEqual(filtered.avg, 100)
    XCTAssertFalse(sensor.accepts(point, at: 599))
  }

  func testServerRetry() {
    var poll = PollSchedule()
    for delay in [3, 6, 12, 24, 48, 60, 60] {
      poll.record(success: false)
      XCTAssertEqual(poll.delay, delay)
    }
    poll.record(success: true)
    XCTAssertEqual(poll.delay, 30)
    poll.record(success: false)
    XCTAssertEqual(poll.delay, 3)
  }
  let point = Reading(
    sensorSerial: "A", valueMgdl: 99, measuredAt: 600, kind: "realtime", lifeCount: 10)

  func testHealth() {
    let sample = point.sample
    XCTAssertEqual(sample.startDate, Date(timeIntervalSince1970: 600))
    XCTAssertEqual(sample.endDate, sample.startDate)
    XCTAssertEqual(sample.quantity.doubleValue(for: HKUnit(from: "mg/dL")), 99)
    XCTAssertEqual(sample.metadata?[HKMetadataKeySyncIdentifier] as? String, "A:10")
    XCTAssertEqual(sample.metadata?[HKMetadataKeySyncVersion] as? Int, 1)
  }

  func testHealthAccessState() {
    XCTAssertEqual(
      HealthAccess.state(available: false, asked: true, saveSucceeded: true, saveDenied: false),
      .unavailable)
    XCTAssertEqual(
      HealthAccess.state(available: true, asked: false, saveSucceeded: false, saveDenied: false),
      .needsRequest)
    XCTAssertEqual(
      HealthAccess.state(available: true, asked: true, saveSucceeded: false, saveDenied: false),
      .allowed)
    XCTAssertEqual(
      HealthAccess.state(available: true, asked: true, saveSucceeded: true, saveDenied: false),
      .writing)
    XCTAssertEqual(
      HealthAccess.state(available: true, asked: true, saveSucceeded: false, saveDenied: true),
      .denied)
    XCTAssertEqual(HealthAccess.title(.allowed), "Writes allowed")
    XCTAssertEqual(HealthAccess.title(.writing), "Connected")
    XCTAssertEqual(HealthAccess.title(.denied), "Allow writes in Health settings.")
    XCTAssertNotEqual(HealthAccess.title(.allowed), HealthAccess.title(.needsRequest))
  }

  func testOfflineStoreAndSummary() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "sugar-tests-\(UUID())")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = LocalStore(directory: dir)
    let first = Reading(
      sensorSerial: "A", valueMgdl: 101, measuredAt: 3600, kind: "realtime", lifeCount: 60)
    let second = Reading(
      sensorSerial: "A", valueMgdl: 102, measuredAt: 3660, kind: "realtime", lifeCount: 61)
    await store.enqueue([first])
    await store.enqueue([second])
    let pending = await store.pendingCount()
    XCTAssertEqual(pending, 2)

    let refused = await store.flush { _ in throw Problem("offline") }
    XCTAssertEqual(refused, 0)
    let stillPending = await store.pendingCount()
    XCTAssertEqual(stillPending, 2)

    let accepted = await store.flush { readings in readings.count }
    XCTAssertEqual(accepted, 2)
    let empty = await store.pendingCount()
    XCTAssertEqual(empty, 0)

    let summary = OfflineSummary.make(
      readings: [first, second, Reading(
        sensorSerial: "A", valueMgdl: 99, measuredAt: 120, kind: "realtime", lifeCount: 2)],
      window: .hour, now: 3700, warmup: 60, duration: 20160, activation: 0)
    XCTAssertEqual(summary.readings.map(\.lifeCount), [60, 61])
    XCTAssertEqual(summary.max, 102)
  }

  func testReceiverIDFromAccountID() {
    XCTAssertEqual(NFCPairing.receiverID(accountID: "a421"), 1630810673)
    XCTAssertEqual(NFCPairing.receiverID(accountID: "test-account"), 0x74657374)
    XCTAssertNil(NFCPairing.receiverID(accountID: "abc"))
    XCTAssertNil(NFCPairing.receiverID(accountID: "tést-account"))
  }

  func testSummary() {
    let other = Reading(
      sensorSerial: "A", valueMgdl: 100, measuredAt: 600, kind: "historic", lifeCount: 10)
    let summary = Summary(min: 99, max: 100, avg: 99.5, count: 2, readings: [point, other])
    XCTAssertEqual(summary.points(window: .hour, now: 4200).map(\.valueMgdl), [99])
    XCTAssertTrue(summary.points(window: .hour, now: 4201).isEmpty)
    for period in Window.allCases {
      let demo = Summary.demo(window: period, now: 2_000_000)
      let points = demo.points(window: period, now: 2_000_000)
      XCTAssertLessThanOrEqual(points.count, 541)
      XCTAssertEqual(points.map { Double($0.valueMgdl) }.max(), demo.max)
      XCTAssertEqual(points.last?.measuredAt, 2_000_000)
    }
  }

  func testServer() {
    XCTAssertNil(Server(address: "http://example.com", token: "test").base)
    XCTAssertNil(Server(address: "https://example.com", token: "").base)
    XCTAssertFalse(Enrollment().valid)
  }

  func testAPI() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [Stub.self]
    let api = API(
      server: Server(address: "https://example.org/v1", token: "unit"),
      session: URLSession(configuration: config))
    let summary = try await api.summary("A&B", .six)
    XCTAssertEqual(summary.count, 0)
    let latest = try await api.latest("A")
    XCTAssertNil(latest)
    let receipt = try await api.upload([point])
    XCTAssertEqual(receipt.accepted, 1)
    let input = Enrollment(
      serial: "A", accountID: "test", kAuth: String(repeating: "0", count: 32),
      blePin: String(repeating: "0", count: 8), activationTime: 600)
    let sensor = try await api.add(input)
    let ended = try await api.end("A")
    XCTAssertEqual(ended.state, "ended")
    XCTAssertEqual(sensor.serial, "A")
    let encoded =
      try JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? [String: Any]
    XCTAssertEqual(encoded?["accountId"] as? String, "test")
    do {
      _ = try await api.sensors()
      XCTFail()
    } catch { XCTAssertEqual(error.localizedDescription, "Unauthorized") }
  }
}

final class Stub: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    let url = request.url!
    XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer unit")
    let json: String
    var status = 200
    switch url.path {
    case "/v1/sensors/A":
      XCTAssertEqual(request.httpMethod, "PATCH")
      json = #"{"serial":"A","state":"ended","activationTime":600}"#
    case "/v1/readings/summary":
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
      XCTAssertTrue(items.contains(URLQueryItem(name: "sensor", value: "A&B")))
      XCTAssertTrue(items.contains(URLQueryItem(name: "window", value: "6h")))
      json = #"{"min":null,"max":null,"avg":null,"count":0,"readings":[]}"#
    case "/v1/readings/latest": json = #"{"reading":null}"#
    case "/v1/readings":
      XCTAssertEqual(request.httpMethod, "POST")
      json = #"{"accepted":1,"duplicates":0}"#
    case "/v1/sensors" where request.httpMethod == "POST":
      status = 201
      json = #"{"serial":"A","state":"active","activationTime":600,"lastReadingAt":null}"#
    default:
      status = 401
      json = #"{"error":{"code":"unauthorized","message":"Unauthorized"}}"#
    }
    client?.urlProtocol(
      self,
      didReceive: HTTPURLResponse(
        url: url, statusCode: status, httpVersion: nil, headerFields: nil)!,
      cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(json.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
}
