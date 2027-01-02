import HealthKit
import XCTest

@testable import Sugar

final class SugarTests: XCTestCase {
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
    XCTAssertEqual(sensor.serial, "A")
    let encoded =
      try JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? [String: Any]
    XCTAssertEqual(encoded?["lingoId"] as? String, "test")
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
