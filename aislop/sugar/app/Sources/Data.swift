import Foundation
import HealthKit
import Security
import SensorCore

enum Window: String, CaseIterable {
  case hour = "1h"
  case six = "6h"
  case day = "24h"
  case week = "7d"
  case fortnight = "14d"
  var seconds: Int {
    switch self {
    case .hour: 3600
    case .six: 21600
    case .day: 86400
    case .week: 604800
    case .fortnight: 1_209_600
    }
  }
}

struct Sensor: Codable, Identifiable {
  let serial: String
  let label: String?
  let activationTime: Int
  let state: String
  let lastReadingAt: Int?
  var warmupMinutes: Int?
  var wearDurationDays: Int?
  var accountID: String?
  var kAuth: String?
  var blePin: String?
  enum CodingKeys: String, CodingKey {
    case serial, label, activationTime, state, lastReadingAt, warmupMinutes, wearDurationDays
    case accountID = "accountId"
    case kAuth, blePin
  }
  var id: String { serial }
  var title: String { label.flatMap { $0.isEmpty ? nil : $0 } ?? serial }
}

struct Enrollment: Encodable {
  var serial = "", accountID = "", kAuth = "", blePin = "", label = ""
  enum CodingKeys: String, CodingKey {
    case serial
    case accountID = "accountId"
    case kAuth, blePin, label, activationTime
  }
  var activationTime = Int(Date().timeIntervalSince1970)
  var accountIDValid: Bool {
    accountID.utf8.count >= 4 && accountID.allSatisfy(\.isASCII)
  }
  var valid: Bool {
    !serial.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && accountIDValid
      && kAuth.count == 32 && blePin.count == 8
      && (kAuth + blePin).allSatisfy { $0.isASCII && $0.isHexDigit }
  }
}

struct Reading: Codable, Identifiable {
  let sensorSerial: String
  let valueMgdl: Double
  var displayValue: String { valueMgdl.formatted(.number.precision(.fractionLength(0...1))) }
  let measuredAt: Int
  let kind: String
  let lifeCount: Int
  var quality: Int?
  var id: String { "\(sensorSerial):\(lifeCount)" }
  var date: Date { Date(timeIntervalSince1970: Double(measuredAt)) }
  var sample: HKQuantitySample {
    HKQuantitySample(
      type: HKQuantityType(.bloodGlucose),
      quantity: HKQuantity(unit: HKUnit(from: "mg/dL"), doubleValue: Double(valueMgdl)),
      start: date, end: date,
      metadata: [HKMetadataKeySyncIdentifier: id, HKMetadataKeySyncVersion: 1])
  }

  static func unique(_ values: [Reading]) -> [Reading] {
    Dictionary(
      values.map { ($0.id, $0) },
      uniquingKeysWith: { a, b in
        b.kind == "realtime" ? b : a
      }
    ).values.sorted { $0.measuredAt < $1.measuredAt }
  }
}

struct Summary: Decodable {
  let min, max, avg: Double?
  let count: Int
  let readings: [Reading]

  func points(window: Window, now: Int) -> [Reading] {
    let sorted = Reading.unique(
      readings.filter { (now - window.seconds...now).contains($0.measuredAt) })
    guard sorted.count > 540 else { return sorted }
    let groups = Dictionary(grouping: sorted) {
      ($0.measuredAt - now + window.seconds) * 135 / window.seconds
    }
    return groups.keys.sorted().flatMap { key -> [Reading] in
      guard let bucket = groups[key], let first = bucket.first, let last = bucket.last,
        let low = bucket.min(by: { $0.valueMgdl < $1.valueMgdl }),
        let high = bucket.max(by: { $0.valueMgdl < $1.valueMgdl })
      else { return [] }
      return Reading.unique([first, low, high, last])
    }
  }

  static func demo(window: Window, now: Int) -> Summary {
    makeDemo(
      pattern: .normal, window: window, end: now, now: now, activation: now - 20160 * 60,
      serial: "SG-2048")
  }

  static func makeDemo(
    pattern: DemoPattern, window: Window, end: Int, now: Int, activation: Int, serial: String
  ) -> Summary {
    guard pattern != .none else { return Summary(min: nil, max: nil, avg: nil, count: 0, readings: []) }
    let start = Swift.max(activation + 3600, end - window.seconds)
    guard end >= start else { return Summary(min: nil, max: nil, avg: nil, count: 0, readings: []) }
    var data: [Reading] = []
    var t = end
    while t >= start {
      let minute = (now - t) / 60
      data.append(
        Reading(
          sensorSerial: serial, valueMgdl: demoValue(pattern, minute: minute, now: now),
          measuredAt: t, kind: "realtime", lifeCount: (t - activation) / 60))
      t -= 60
    }
    data.reverse()
    let values = data.map { Double($0.valueMgdl) }
    return Summary(
      min: values.min(), max: values.max(), avg: values.reduce(0, +) / Double(values.count),
      count: data.count, readings: data)
  }

  static func demoValue(_ pattern: DemoPattern, minute: Int, now: Int) -> Double {
    let t = Double(minute) + 5 * sin(Double(now) / 45)
    let wave = 11 * sin(t / 26) - 6 * sin(t / 10) + 2 * cos(t / 3.8)
    let bump = 37 * pow(Swift.max(0, sin((t - 37) / 33)), 4)
    switch pattern {
    case .low: return (48 + 5 * sin(t / 14) + 3 * cos(t / 5)).rounded()
    case .high: return (236 + 12 * sin(t / 18) + 6 * cos(t / 7)).rounded()
    default: return (102 + wave + bump).rounded()
    }
  }
}

enum DemoPattern: Equatable {
  case none, normal, stale, low, high
}

struct Problem: LocalizedError {
  let errorDescription: String?
  init(_ text: String) { errorDescription = text }
}

struct Server: Codable {
  let address, token: String
  /// Expiry of the device sign-in credential, seconds since 1970.
  var expiresAt: Int? = nil
  /// Validates the server address on its own, before a credential exists.
  static func base(_ address: String) -> URL? {
    guard let url = URL(string: address), url.host != nil, url.user == nil, url.password == nil,
      url.query == nil, url.fragment == nil,
      url.scheme == "https"
        || (url.scheme == "http" && ["localhost", "127.0.0.1"].contains(url.host))
    else { return nil }
    return url
  }
  var base: URL? {
    guard !token.isEmpty else { return nil }
    return Self.base(address)
  }
  static var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.nepeat.sugar",
      kSecAttrAccount as String: "server",
    ]
  }
  static func load() -> Server? {
    var query = Self.query
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data
    else { return nil }
    return try? JSONDecoder().decode(Server.self, from: data)
  }
  /// Readable while the phone is locked, once it was unlocked after a restart:
  /// iOS may relaunch the app behind a locked screen to take a reading.
  static let accessibility = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

  /// Moves an item saved by an earlier version to the current accessibility.
  /// Works only while the phone is unlocked.
  static func updateAccessibility() {
    var query = Self.query
    query[kSecReturnAttributes as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
      let item = result as? [String: Any],
      item[kSecAttrAccessible as String] as? String != accessibility as String
    else { return }
    SecItemUpdate(
      Self.query as CFDictionary, [kSecAttrAccessible as String: accessibility] as CFDictionary)
  }

  func save() throws {
    let attributes: [String: Any] = [
      kSecValueData as String: try JSONEncoder().encode(self),
      kSecAttrAccessible as String: Self.accessibility,
    ]
    var status = SecItemUpdate(Self.query as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(Self.query.merging(attributes) { _, new in new } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw Problem("Could not save the server in Keychain.") }
  }
  /// Removes the stored device credential from Keychain.
  static func clear() {
    SecItemDelete(query as CFDictionary)
  }
}

protocol ServerCredentialStore {
  func load() -> Server?
  func save(_ server: Server) throws
  func clear()
}

struct KeychainServerCredentials: ServerCredentialStore {
  func load() -> Server? { Server.load() }
  func save(_ server: Server) throws { try server.save() }
  func clear() { Server.clear() }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

struct API {
  struct Sensors: Decodable { let sensors: [Sensor] }
  struct Latest: Decodable { let reading: Reading? }
  struct Batch: Codable { let readings: [Reading] }
  struct Receipt: Decodable { let accepted, duplicates: Int }
  struct SensorList: Decodable { let sensors: [Sensor] }
  struct ReadingsPage: Decodable { let readings: [Reading] }
  struct LeaseEnvelope: Decodable { let lease: Lease? }
  struct LeaseRequest: Encodable {
    let deviceId, deviceName: String
    let ttlSeconds: Int
  }
  struct ReleaseRequest: Encodable { let deviceId: String }
  struct EndedPatch: Encodable { let state = "ended" }
  struct CredentialPatch: Encodable {
    let kAuth: String
    let blePin: String
    let label: String?
  }
  struct Failure: Decodable {
    struct Detail: Decodable {
      let code: String
      let message: String?
      let holder: Lease?
    }
    let error: Detail
  }
  struct APIError: LocalizedError {
    let code: String
    let message: String?
    let holder: Lease?
    var errorDescription: String? { message ?? code }
    /// The server rejected the device credential (expired, revoked or invalid).
    var isUnauthorized: Bool { code == "unauthorized" || code == "http_401" }
  }
  let server: Server
  private static let transport: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    return URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
  }()
  var session: URLSession = API.transport

  func call<T: Decodable>(
    _ path: String, query: [String: String] = [:], body: Data? = nil, method: String? = nil
  )
    async throws -> T
  {
    guard let base = server.base else {
      throw Problem("Sign in to your server in Settings.")
    }
    var url = base.appending(path: path)
    if !query.isEmpty { url.append(queryItems: query.map(URLQueryItem.init)) }
    var request = URLRequest(
      url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
    request.setValue("Bearer \(server.token)", forHTTPHeaderField: "Authorization")
    request.httpMethod = method ?? (body == nil ? "GET" : "POST")
    request.httpBody = body
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    let (data, response) = try await session.data(for: request)
    guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode)
    else {
      let code = (response as? HTTPURLResponse)?.statusCode ?? 0
      let detail = try? JSONDecoder().decode(Failure.self, from: data).error
      throw APIError(
        code: detail?.code ?? "http_\(code)", message: detail?.message, holder: detail?.holder)
    }
    if response.statusCode == 204 || T.self == EmptyResponse.self {
      return EmptyResponse() as! T
    }
    return try JSONDecoder().decode(T.self, from: data)
  }
  struct EmptyResponse: Decodable {}
  func lease(_ serial: String, deviceId: String, deviceName: String, ttl: Int) async throws -> Lease
  {
    try await call(
      "sensors/\(serial)/lease",
      body: JSONEncoder().encode(
        LeaseRequest(deviceId: deviceId, deviceName: deviceName, ttlSeconds: ttl)))
  }
  func releaseLease(_ serial: String, deviceId: String) async throws {
    let _: EmptyResponse = try await call(
      "sensors/\(serial)/lease", body: JSONEncoder().encode(ReleaseRequest(deviceId: deviceId)),
      method: "DELETE")
  }
  func sensors() async throws -> [Sensor] {
    let result: Sensors = try await call("sensors")
    return result.sensors
  }
  func add(_ input: Enrollment) async throws -> Sensor {
    guard input.valid else { throw Problem("Check the sensor details.") }
    return try await call("sensors", body: JSONEncoder().encode(input))
  }
  /// Saves a pairing: creates the sensor record, or updates the credentials of
  /// an existing record (for example after taking over an already-registered
  /// sensor, where the PIN and kAuth have just changed).
  func enroll(_ input: Enrollment) async throws -> Sensor {
    do {
      return try await add(input)
    } catch let error as APIError where error.code == "exists" {
      do {
        return try await patchCredentials(
          serial: input.serial, kAuth: input.kAuth, blePin: input.blePin,
          label: input.label.isEmpty ? nil : input.label)
      } catch {
        throw Problem(
          "The sensor is already registered and its new credentials could not be saved: \(error.localizedDescription)"
        )
      }
    }
  }
  func patchCredentials(
    serial: String, kAuth: String, blePin: String, label: String? = nil
  ) async throws -> Sensor {
    guard !serial.isEmpty, serial.allSatisfy({ $0.isLetter || $0.isNumber || "-_".contains($0) })
    else { throw Problem("Unsupported sensor serial.") }
    return try await call(
      "sensors/\(serial)",
      body: JSONEncoder().encode(CredentialPatch(kAuth: kAuth, blePin: blePin, label: label)),
      method: "PATCH")
  }
  func end(_ serial: String) async throws -> Sensor {
    guard !serial.isEmpty, serial.allSatisfy({ $0.isLetter || $0.isNumber || "-_".contains($0) })
    else { throw Problem("Unsupported sensor serial.") }
    return try await call(
      "sensors/\(serial)", body: JSONEncoder().encode(EndedPatch()), method: "PATCH")
  }
  func readings(_ serial: String, from: Int, to: Int, limit: Int = 10_000) async throws -> [Reading]
  {
    let page: ReadingsPage = try await call(
      "readings",
      query: ["sensor": serial, "from": String(from), "to": String(to), "limit": String(limit)])
    return page.readings
  }
  func summary(_ serial: String, _ window: Window) async throws -> Summary {
    try await call("readings/summary", query: ["sensor": serial, "window": window.rawValue])
  }
  func latest(_ serial: String) async throws -> Reading? {
    let result: Latest = try await call("readings/latest", query: ["sensor": serial])
    return result.reading
  }
  func upload(_ readings: [Reading]) async throws -> Receipt {
    try await call("readings", body: JSONEncoder().encode(Batch(readings: readings)))
  }

  // Contract v2: per-user key/value store (offline sync mirror).

  struct DataDocument: Decodable {
    var namespace: String
    var key: String
    var version: Int
    var updatedAt: Int
  }

  func putData(namespace: String, key: String, json: Data, ifVersion: Int? = nil) async throws
    -> DataDocument
  {
    var object: [String: Any] = ["value": try JSONSerialization.jsonObject(with: json)]
    if let ifVersion { object["ifVersion"] = ifVersion }
    let body = try JSONSerialization.data(withJSONObject: object)
    return try await call("me/data/\(namespace)/\(key)", body: body, method: "PUT")
  }

  // Contract: the signed-in user's settings (`GET`/`PATCH /me`).

  struct MeEnvelope: Decodable { let user: DeviceSignIn.User }
  struct AccountIDPatch: Encodable {
    let accountId: String?
    enum CodingKeys: String, CodingKey { case accountId }
    func encode(to encoder: Encoder) throws {
      var container = encoder.container(keyedBy: CodingKeys.self)
      if let accountId {
        try container.encode(accountId, forKey: .accountId)
      } else {
        try container.encodeNil(forKey: .accountId)
      }
    }
  }

  func me() async throws -> DeviceSignIn.User {
    let envelope: MeEnvelope = try await call("me")
    return envelope.user
  }

  /// Sets or clears the user's sensor account ID. Returns the updated user.
  func setAccountID(_ accountID: String?) async throws -> DeviceSignIn.User {
    let body = try JSONEncoder().encode(AccountIDPatch(accountId: accountID))
    let envelope: MeEnvelope = try await call("me", body: body, method: "PATCH")
    return envelope.user
  }

  func getData(namespace: String, since: Int? = nil) async throws -> (
    documents: [DataDocument], now: Int
  ) {
    var query = [String: String]()
    if let since { query["since"] = String(since) }
    struct Envelope: Decodable {
      var documents: [DataDocument]
      var now: Int
    }
    let envelope: Envelope = try await call("me/data", query: query)
    return (envelope.documents, envelope.now)
  }
}

