import Foundation
import Security
import SensorCore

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
  private let uploadedFile: URL
  private let sensorsFile: URL
  private let readingsFile: URL
  private let secrets: any SensorSecretStore
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()
  private let queueCap = 20_000
  private let historyCap = 10_000

  private var queue: [PendingBatch] = []
  private var loaded = false
  private var flushing = false
  /// Uploaded, but not yet in the history file.
  private var unmerged: [Reading] = []
  /// Sensors the server has closed. It refuses their readings, which must not
  /// hold up those of the next sensor; tried again after a relaunch.
  private var closedSensors: Set<String> = []
  /// Sensors the signed-in account does not have, such as those of the account
  /// before. Their readings stay for its return.
  private var unknownSensors: Set<String> = []
  /// What the Keychain holds, once this launch has written it.
  private var savedSecrets: [String: SensorSecret]?
  private let batchSize = 500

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
    uploadedFile = dir.appending(path: "uploaded.json")
    sensorsFile = dir.appending(path: "sensors.json")
    readingsFile = dir.appending(path: "readings.json")
  }

  private func loadIfNeeded() {
    guard !loaded else { return }
    loaded = true
    queue = (try? decoder.decode([PendingBatch].self, from: Data(contentsOf: queueFile))) ?? []
    unmerged = (try? decoder.decode([Reading].self, from: Data(contentsOf: uploadedFile))) ?? []
  }

  private func persistQueue() {
    try? encoder.encode(queue).write(to: queueFile, options: .atomic)
  }

  /// Queues a batch for upload. The server deduplicates on
  /// (sensorSerial, lifeCount, kind), so retries are safe.
  func enqueue(_ readings: [Reading]) {
    loadIfNeeded()
    guard !readings.isEmpty else { return }
    // A batch may be on its way to the server while `flushing`.
    if !flushing, let last = queue.last, last.readings.count + readings.count <= batchSize,
      Set((last.readings + readings).map(\.sensorSerial)).count == 1
    {
      queue[queue.count - 1].readings += readings
    } else {
      queue.append(PendingBatch(readings: readings))
    }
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
    await flushQueue { readings in
      UploadReceipt(accepted: try await upload(readings), duplicates: 0)
    }.accepted
  }

  struct FlushReport {
    var accepted = 0
    var duplicates = 0
    var error: Error?
    /// Nothing was sent, because another flush is at it.
    var busy = false
    var closedSensors: Set<String> = []
  }

  /// Like `flush`, with the reason for what stayed. Readings stored while an
  /// upload runs stay queued, and a second flush at the same time does nothing.
  /// A sensor the server does not know is an error only for `reader`, the one
  /// being read; others are left alone until the app starts again.
  func flushQueue(
    reader: String? = nil, upload: ([Reading]) async throws -> UploadReceipt
  ) async -> FlushReport {
    loadIfNeeded()
    var report = FlushReport()
    guard !flushing else {
      report.busy = true
      return report
    }
    flushing = true
    defer { flushing = false }
    for batch in queue {
      let serials = Set(batch.readings.map(\.sensorSerial))
      let isReader = reader.map(serials.contains) ?? false
      guard closedSensors.isDisjoint(with: serials),
        isReader || unknownSensors.isDisjoint(with: serials)
      else { continue }
      do {
        let receipt = try await upload(batch.readings)
        report.accepted += receipt.accepted
        report.duplicates += receipt.duplicates
        queue.removeAll { $0.id == batch.id }
        persistQueue()
        unmerged += batch.readings
        if unmerged.count >= 60 {
          mergeUploaded()
        } else {
          try? encoder.encode(unmerged).write(to: uploadedFile, options: .atomic)
        }
      } catch let error as API.APIError where error.code == "ended" {
        closedSensors.formUnion(serials)
      } catch let error as API.APIError where error.code == "unknown_sensor" && !isReader {
        unknownSensors.formUnion(serials)
      } catch {
        report.error = error
        // Without a connection the other batches would only wait as well.
        if error is URLError { break }
      }
    }
    report.closedSensors = closedSensors
    return report
  }

  /// The history file is large; rewriting it for every reading would cost more
  /// than reading the sensor.
  private func mergeUploaded() {
    let readings = unmerged
    unmerged = []
    mergeReadings(readings)
    try? FileManager.default.removeItem(at: uploadedFile)
  }

  func pendingReadings() -> [Reading] {
    loadIfNeeded()
    return queue.flatMap(\.readings)
  }

  func pendingCount(serial: String) -> Int {
    pendingReadings().filter { $0.sensorSerial == serial }.count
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
    if kept != savedSecrets { savedSecrets = secrets.save(kept) ? kept : nil }
    // Losing the keys would cost the sensor, so they stay in the file until the
    // Keychain takes them; the next load tries again.
    try? encoder.encode(savedSecrets == nil ? sensors : stripped).write(to: sensorsFile, options: .atomic)
  }

  /// For signing out. Unsent readings stay, and the keys come back from the
  /// server with the next sign-in.
  func forgetKeys() {
    saveSensors(
      loadSensors().map { sensor in
        var copy = sensor
        copy.kAuth = nil
        copy.blePin = nil
        return copy
      })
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
    loadIfNeeded()
    if !unmerged.isEmpty { mergeUploaded() }
    return (try? decoder.decode([String: [Reading]].self, from: Data(contentsOf: readingsFile))) ?? [:]
  }

  func clear() {
    queue = []
    unmerged = []
    loaded = true
    savedSecrets = nil
    _ = secrets.save([:])
    try? FileManager.default.removeItem(at: queueFile)
    try? FileManager.default.removeItem(at: uploadedFile)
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
    readings: [Reading], window: Window, now: Int, warmup: Int, activation: Int
  ) -> Summary {
    let rows = Reading.unique(
      readings.filter { reading in
        (now - window.seconds...now).contains(reading.measuredAt)
          && reading.measuredAt >= activation + warmup * 60
          && reading.lifeCount >= warmup
          && reading.valueMgdl > 0
      })
    let values = rows.map(\.valueMgdl)
    return Summary(
      min: values.min(), max: values.max(),
      avg: rows.isEmpty ? nil : values.reduce(0, +) / Double(values.count),
      count: rows.count, readings: rows)
  }
}
