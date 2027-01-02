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
    XCTAssertEqual(sensor.phase(at: 1_209_600), .overtime)
    XCTAssertTrue(sensor.isReading(at: 1_209_600 + 86400))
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
    XCTAssertEqual(
      filtered.readings.map(\.lifeCount), [10, 1439, 1440], "the wear time drops no reading")
    XCTAssertEqual(filtered.readings.map(\.kind), ["realtime", "realtime", "realtime"])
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
    XCTAssertEqual(HealthAccess.title(.allowed), "On")
    XCTAssertEqual(HealthAccess.title(.writing), "Synced")
    XCTAssertEqual(HealthAccess.title(.denied), "Off")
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
      window: .hour, now: 3700, warmup: 60, activation: 0)
    XCTAssertEqual(summary.readings.map(\.lifeCount), [60, 61])
    XCTAssertEqual(summary.max, 102)

    let dayAfter = 15 * 1440
    let late = OfflineSummary.make(
      readings: [
        Reading(
          sensorSerial: "A", valueMgdl: 104, measuredAt: dayAfter * 60, kind: "realtime",
          lifeCount: dayAfter)
      ],
      window: .hour, now: dayAfter * 60 + 30, warmup: 60, activation: 0)
    XCTAssertEqual(late.readings.map(\.lifeCount), [dayAfter])
  }

  func testDeviceFlowStateMachine() {
    let confirm = DeviceSignIn.Poll.pendingConfirmation(
      confirmUrl: URL(string: "https://s.example/auth/device/confirm?id=d1")!,
      deviceName: "test", expiresIn: 300, tokenExpiresInDays: 90)
    // happy path: pending → pending_confirmation → ok
    var interval = 5
    for poll in [DeviceSignIn.Poll.pending, .pending, confirm, .pending] {
      (interval, _) = DeviceSignIn.nextStep(after: poll, interval: interval)
      XCTAssertEqual(interval, 5)
    }
    (interval, _) = DeviceSignIn.nextStep(
      after: .ok(
        token: "sgr_x", tokenId: "t", expiresAt: 4_102_444_800,
        user: .init(id: "u", email: nil, name: nil, role: nil)),
      interval: interval)
    XCTAssertEqual(interval, 5)

    // slow_down backs the interval off, capped
    interval = 5
    for expected in [10, 15, 20, 25, 30, 30] {
      (interval, _) = DeviceSignIn.nextStep(after: .slowDown, interval: interval)
      XCTAssertEqual(interval, expected)
    }

    // non-terminal states keep polling
    XCTAssertEqual(
      DeviceSignIn.nextStep(after: confirm, interval: 5).action, .awaitConfirmation)

    // terminal states map to their actions
    for (poll, action) in [
      (DeviceSignIn.Poll.expired, DeviceSignIn.Action.restart),
      (DeviceSignIn.Poll.denied, DeviceSignIn.Action.showDenied),
      (DeviceSignIn.Poll.rateLimited, DeviceSignIn.Action.showRateLimited),
      (DeviceSignIn.Poll.providerUnavailable, DeviceSignIn.Action.showUnavailable),
    ] {
      XCTAssertEqual(DeviceSignIn.nextStep(after: poll, interval: 5).action, action)
    }
  }

  func testDeviceFlowRunOkAndDenied() async throws {
    actor Scripted: DeviceSignIn.Transport {
      let script: [DeviceSignIn.Poll]
      var index = 0
      var startedWith: (deviceName: String, client: String)?
      var confirmationsOpened: Int = 0
      init(_ script: [DeviceSignIn.Poll]) { self.script = script }
      func start(base: URL, deviceName: String, client: String) async throws -> DeviceSignIn.Start {
        startedWith = (deviceName, client)
        return DeviceSignIn.Start(
          deviceCode: "dc", userCode: "ABCD-EFGH", verificationUri: "https://s.example/verify",
          verificationUriComplete: nil, expiresIn: 600, interval: 1)
      }
      func poll(base: URL, deviceCode: String, deviceName: String) async throws -> DeviceSignIn.Poll {
        defer { index += 1 }
        return script[min(index, script.count - 1)]
      }
    }
    let server = Server(address: "https://s.example", token: "x")
    let user = DeviceSignIn.User(id: "u1", email: "a@b.c", name: "n", role: "admin")
    let ok = try await DeviceSignIn.run(
      server: server,
      transport: Scripted([
        .pending,
        .slowDown,
        .pendingConfirmation(
          confirmUrl: URL(string: "https://s.example/auth/device/confirm?id=d1")!,
          deviceName: "test", expiresIn: 300, tokenExpiresInDays: 90),
        .ok(token: "sgr_t", tokenId: "t1", expiresAt: 4_102_444_800, user: user),
      ]),
      deviceName: "test", sleep: { _ in })
    XCTAssertEqual(ok.token, "sgr_t")
    XCTAssertEqual(ok.expiresAt, 4_102_444_800)
    XCTAssertEqual(ok.user?.id, "u1")

    do {
      _ = try await DeviceSignIn.run(
        server: server, transport: Scripted([.pending, .denied]), deviceName: "test",
        sleep: { _ in })
      XCTFail("expected denial")
    } catch {
      XCTAssertEqual(error.localizedDescription, "Sign-in was not allowed for this account.")
    }

    do {
      _ = try await DeviceSignIn.run(
        server: server, transport: Scripted([.rateLimited]), deviceName: "test",
        sleep: { _ in })
      XCTFail("expected rate limit")
    } catch {
      XCTAssertEqual(error.localizedDescription, "Too many sign-in attempts. Try again later.")
    }

    do {
      _ = try await DeviceSignIn.run(
        server: server, transport: Scripted([.providerUnavailable]), deviceName: "test",
        sleep: { _ in })
      XCTFail("expected unavailable")
    } catch {
      XCTAssertEqual(error.localizedDescription, "Sign-in is unavailable on this server.")
    }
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
    XCTAssertNil(Server.base("http://example.com"))
    XCTAssertNotNil(Server.base("https://example.com"))
    XCTAssertNotNil(Server.base("http://127.0.0.1:8080"))
    XCTAssertNil(Server.base("https://example.com?x=1"))
    XCTAssertFalse(Enrollment().valid)
  }

  func testSensorDecodesAccountIdFromServer() throws {
    let json = #"{"serial":"A","accountId":"a421","receiverId":1630810673,"kAuth":"00112233445566778899aabbccddeeff","blePin":"deadbeef","activationTime":600,"state":"active","lastReadingAt":null,"warmupMinutes":60,"wearDurationDays":14}"#
    let sensor = try JSONDecoder().decode(Sensor.self, from: Data(json.utf8))
    XCTAssertEqual(sensor.accountID, "a421")
    XCTAssertEqual(sensor.kAuth, "00112233445566778899aabbccddeeff")
    XCTAssertEqual(sensor.blePin, "deadbeef")
    // Enrollment and Sensor agree on the wire field name.
    let enrollment = Enrollment(
      serial: "A", accountID: "a421", kAuth: sensor.kAuth ?? "",
      blePin: sensor.blePin ?? "", activationTime: 600)
    let encoded =
      try JSONSerialization.jsonObject(with: JSONEncoder().encode(enrollment)) as? [String: Any]
    XCTAssertEqual(encoded?["accountId"] as? String, "a421")
    XCTAssertNil(encoded?["accountID"])
  }

  func testEnrollPatchesCredentialsWhenTheSensorAlreadyExists() async throws {
    EnrollStub.methods = []
    EnrollStub.patchBody = nil
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [EnrollStub.self]
    let api = API(
      server: Server(address: "https://example.org/v1", token: "unit"),
      session: URLSession(configuration: config))
    let input = Enrollment(
      serial: "A", accountID: "a421", kAuth: String(repeating: "ab", count: 16),
      blePin: "deadbeef", activationTime: 600)
    let sensor = try await api.enroll(input)
    XCTAssertEqual(sensor.serial, "A")
    XCTAssertEqual(sensor.kAuth, String(repeating: "ab", count: 16))
    XCTAssertEqual(sensor.blePin, "deadbeef")
    XCTAssertEqual(EnrollStub.methods, ["POST", "PATCH"])
    let patch = try XCTUnwrap(EnrollStub.patchBody)
    XCTAssertEqual(patch["kAuth"] as? String, String(repeating: "ab", count: 16))
    XCTAssertEqual(patch["blePin"] as? String, "deadbeef")
  }

  func testEnrollSurfacesPatchFailure() async throws {
    EnrollStub.methods = []
    EnrollStub.patchBody = nil
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [EnrollStub.self]
    let api = API(
      server: Server(address: "https://example.org/v1", token: "unit"),
      session: URLSession(configuration: config))
    let input = Enrollment(
      serial: "FAIL", accountID: "a421", kAuth: String(repeating: "ab", count: 16),
      blePin: "deadbeef", activationTime: 600)
    do {
      _ = try await api.enroll(input)
      XCTFail("expected a credential-save error")
    } catch {
      XCTAssertTrue(error.localizedDescription.contains("could not be saved"))
    }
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

  @MainActor func testUnauthorizedClearsCredentialAndPromptsSignIn() async throws {
    let defaults = UserDefaults(suiteName: "sugar-tests-\(UUID())")!
    let credentials = MemoryCredentials()
    let now = Int(Date().timeIntervalSince1970)
    let saved = Server(
      address: "https://example.org/v1", token: "sgr_device", expiresAt: now + 86_400)
    try credentials.save(saved)
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [UnauthorizedStub.self]
    let previousDefaults = Model.defaults
    let previousCredentials = Model.credentials
    let previousAPI = Model.api
    Model.defaults = defaults
    Model.credentials = credentials
    Model.api = { API(server: $0, session: URLSession(configuration: config)) }
    defer {
      Model.defaults = previousDefaults
      Model.credentials = previousCredentials
      Model.api = previousAPI
    }
    let model = Model()
    model.demo = false
    model.server = saved
    model.user = DeviceSignIn.User(id: "u1", email: "a@b.c", name: "n", role: "admin")
    // A 401 on GET /sensors clears the stored credential and prompts sign-in;
    // the dashboard shows only the sign-in panel, not an error panel too.
    await model.refresh()
    XCTAssertNil(credentials.stored)
    XCTAssertNil(model.server)
    XCTAssertNil(model.user)
    XCTAssertTrue(model.signedOut)
    XCTAssertEqual(model.signInPrompt, "Sign in to your server in Settings to see readings.")
    XCTAssertNil(model.error)
    // Refreshing while signed out keeps a single prompt and no error.
    await model.refresh()
    XCTAssertNil(model.error)
    XCTAssertTrue(model.signedOut)
    XCTAssertFalse(model.handleUnauthorized(Problem("offline")))
    // Expired credential is cleared before any request is made.
    try credentials.save(saved)
    model.server = saved
    model.signInPrompt = nil
    model.expireCredentialIfNeeded(at: now + 90_000)
    XCTAssertNil(credentials.stored)
    XCTAssertNil(model.server)
    XCTAssertTrue(model.signedOut)
    XCTAssertEqual(model.signInPrompt, "Your sign-in expired. Sign in again in Settings.")
    XCTAssertNil(model.error)
    // Sign-in stores the device credential again and clears the prompt.
    try model.signedIn(
      server: saved, user: DeviceSignIn.User(id: "u1", email: nil, name: nil, role: nil))
    XCTAssertEqual(credentials.stored?.token, "sgr_device")
    XCTAssertNil(model.signInPrompt)
    XCTAssertFalse(model.signedOut)
  }
}

/// In-memory stand-in for the Keychain credential store.
final class MemoryCredentials: ServerCredentialStore, @unchecked Sendable {
  var stored: Server?
  func load() -> Server? { stored }
  func save(_ server: Server) throws { stored = server }
  func clear() { stored = nil }
}

/// Every request answers 401 unauthorized, as an expired or revoked credential does.
final class UnauthorizedStub: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    let url = request.url!
    let json = #"{"error":{"code":"unauthorized","message":"missing or invalid bearer token"}}"#
    client?.urlProtocol(
      self,
      didReceive: HTTPURLResponse(
        url: url, statusCode: 401, httpVersion: nil, headerFields: nil)!,
      cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(json.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
}

/// Simulates a server that already has the sensor (`409 exists` on POST) and
/// accepts a credential PATCH; serial `FAIL` rejects the PATCH too.
final class EnrollStub: URLProtocol {
  static var methods: [String] = []
  static var patchBody: [String: Any]?

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}

  override func startLoading() {
    let url = request.url!
    let method = request.httpMethod ?? "GET"
    EnrollStub.methods.append(method)
    var body: Data?
    if let stream = request.httpBodyStream {
      stream.open()
      var data = Data()
      var buffer = [UInt8](repeating: 0, count: 4096)
      while stream.hasBytesAvailable {
        let read = stream.read(&buffer, maxLength: buffer.count)
        if read <= 0 { break }
        data.append(buffer, count: read)
      }
      stream.close()
      body = data
    } else {
      body = request.httpBody
    }
    let json: String
    let status: Int
    if method == "POST" {
      status = 409
      json = #"{"error":{"code":"exists","message":"a sensor with this serial already exists"}}"#
    } else if url.path.hasSuffix("/FAIL") {
      status = 404
      json = #"{"error":{"code":"not_found","message":"sensor not found"}}"#
    } else {
      status = 200
      if let body {
        EnrollStub.patchBody = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
      }
      json = #"{"serial":"A","accountId":"a421","state":"active","activationTime":600,"kAuth":"abababababababababababababababab","blePin":"deadbeef"}"#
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
