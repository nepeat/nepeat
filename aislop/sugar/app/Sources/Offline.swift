import Foundation
import Security

struct SensorSecret: Codable, Equatable {
  var kAuth: String?
  var blePin: String?
}

/// Keys and PINs of the saved sensors, by serial; tests swap in memory.
protocol SensorSecretStore: Sendable {
  func load() -> [String: SensorSecret]
  func save(_ secrets: [String: SensorSecret]) -> Bool
}

/// One Keychain item, readable after the first unlock so that the reader can
/// reconnect while the iPhone is locked. It never leaves this device.
struct KeychainSensorSecrets: SensorSecretStore {
  private var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.nepeat.sugar",
      kSecAttrAccount as String: "sensors",
    ]
  }

  func load() -> [String: SensorSecret] {
    var query = query
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data
    else { return [:] }
    return (try? JSONDecoder().decode([String: SensorSecret].self, from: data)) ?? [:]
  }

  func save(_ secrets: [String: SensorSecret]) -> Bool {
    guard !secrets.isEmpty else {
      let status = SecItemDelete(query as CFDictionary)
      return status == errSecSuccess || status == errSecItemNotFound
    }
    guard let data = try? JSONEncoder().encode(secrets) else { return false }
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil)
    }
    return status == errSecSuccess
  }
}

/// Local cache and upload queue so the app keeps working when the server is
/// unreachable. The server stays the source of truth when online; this only
/// mirrors what was last seen and holds readings captured offline until they
/// upload. Sensor keys and PINs never go into its files: they are kept in the
/// Keychain and put back when the saved sensors are loaded.
actor LocalStore {
  struct PendingBatch: Codable, Identifiable {
    var id = UUID()
    var readings: [Reading]
  }

  static let shared = LocalStore()

  private let queueFile: URL
  private let sensorsFile: URL
  private let readingsFile: URL
  private let secrets: any SensorSecretStore
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()
  private let queueCap = 20_000
  private let historyCap = 10_000

  private var queue: [PendingBatch] = []
  private var loaded = false

  static func directory() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
      .first ?? URL(fileURLWithPath: NSTemporaryDirectory())
    let dir = base.appendingPathComponent("Sugar", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  init(directory: URL? = nil, secrets: any SensorSecretStore = KeychainSensorSecrets()) {
    self.secrets = secrets
    let dir = directory ?? Self.directory()
    queueFile = dir.appending(path: "upload-queue.json")
    sensorsFile = dir.appending(path: "sensors.json")
    readingsFile = dir.appending(path: "readings.json")
  }

  private func loadIfNeeded() {
    guard !loaded else { return }
    loaded = true
    queue = (try? decoder.decode([PendingBatch].self, from: Data(contentsOf: queueFile))) ?? []
  }

  private func persistQueue() {
    try? encoder.encode(queue).write(to: queueFile, options: .atomic)
  }

  /// Queues a batch for upload. The server deduplicates on
  /// (sensorSerial, lifeCount, kind), so retries are safe.
  func enqueue(_ readings: [Reading]) {
    loadIfNeeded()
    guard !readings.isEmpty else { return }
    queue.append(PendingBatch(readings: readings))
    var total = queue.reduce(0) { $0 + $1.readings.count }
    while total > queueCap, !queue.isEmpty {
      total -= queue.removeFirst().readings.count
    }
    persistQueue()
  }

  /// Uploads everything queued and keeps only the batches the server still
  /// refuses, so a retry never loses or duplicates readings. Returns the
  /// number of readings accepted.
  func flush(upload: ([Reading]) async throws -> Int) async -> Int {
    loadIfNeeded()
    var accepted = 0
    var refused: [PendingBatch] = []
    for batch in queue {
      do {
        accepted += try await upload(batch.readings)
      } catch {
        refused.append(batch)
      }
    }
    queue = refused
    persistQueue()
    return accepted
  }

  func pendingReadings() -> [Reading] {
    loadIfNeeded()
    return queue.flatMap(\.readings)
  }

  func pendingCount() -> Int {
    loadIfNeeded()
    return queue.reduce(0) { $0 + $1.readings.count }
  }

  func saveSensors(_ sensors: [Sensor]) {
    var kept: [String: SensorSecret] = [:]
    let stripped = sensors.map { sensor in
      if sensor.kAuth != nil || sensor.blePin != nil {
        kept[sensor.serial] = SensorSecret(kAuth: sensor.kAuth, blePin: sensor.blePin)
      }
      var copy = sensor
      copy.kAuth = nil
      copy.blePin = nil
      return copy
    }
    _ = secrets.save(kept)
    try? encoder.encode(stripped).write(to: sensorsFile, options: .atomic)
  }

  func loadSensors() -> [Sensor] {
    let saved =
      (try? decoder.decode([Sensor].self, from: Data(contentsOf: sensorsFile))) ?? []
    // Files of earlier versions held the values themselves; move them out.
    if saved.contains(where: { $0.kAuth != nil || $0.blePin != nil }) {
      saveSensors(saved)
      return saved
    }
    let kept = secrets.load()
    return saved.map { sensor in
      var copy = sensor
      copy.kAuth = kept[sensor.serial]?.kAuth
      copy.blePin = kept[sensor.serial]?.blePin
      return copy
    }
  }

  /// Merges readings into the per-sensor history cache (newest last, capped).
  func mergeReadings(_ readings: [Reading]) {
    guard !readings.isEmpty else { return }
    var cache = loadReadings()
    for (serial, rows) in Dictionary(grouping: readings, by: \.sensorSerial) {
      let merged = Reading.unique((cache[serial] ?? []) + rows)
      cache[serial] = Array(merged.suffix(historyCap))
    }
    try? encoder.encode(cache).write(to: readingsFile, options: .atomic)
  }

  func loadReadings() -> [String: [Reading]] {
    (try? decoder.decode([String: [Reading]].self, from: Data(contentsOf: readingsFile))) ?? [:]
  }

  func clear() {
    queue = []
    loaded = true
    _ = secrets.save([:])
    try? FileManager.default.removeItem(at: queueFile)
    try? FileManager.default.removeItem(at: sensorsFile)
    try? FileManager.default.removeItem(at: readingsFile)
  }

  // MARK: server-side mirror (contract v2 /me/data, namespaces queue/anchors)

  /// Uploads everything queued and mirrors the pending metadata to the
  /// server's `queue` namespace; readings themselves are idempotent.
  func flushAndSync(
    upload: ([Reading]) async throws -> Int, put: (String, String, Any) async -> Void
  ) async -> Int {
    let accepted = await flush(upload: upload)
    let pending = pendingReadings()
    if !pending.isEmpty {
      let meta = pending.map { ["s": $0.sensorSerial, "lc": $0.lifeCount, "k": $0.kind] }
      await put("queue", "pending", meta)
    } else {
      await put("queue", "pending", [String]())
    }
    return accepted
  }
}

enum OfflineSummary {
  /// Builds a local summary for a window from cached and queued readings.
  static func make(
    readings: [Reading], window: Window, now: Int, warmup: Int, duration: Int, activation: Int
  ) -> Summary {
    let rows = Reading.unique(
      readings.filter { reading in
        (now - window.seconds...now).contains(reading.measuredAt)
          && reading.measuredAt >= activation + warmup * 60
          && reading.lifeCount >= warmup && reading.lifeCount < duration
          && reading.valueMgdl > 0
      })
    let values = rows.map(\.valueMgdl)
    return Summary(
      min: values.min(), max: values.max(),
      avg: rows.isEmpty ? nil : values.reduce(0, +) / Double(values.count),
      count: rows.count, readings: rows)
  }
}
