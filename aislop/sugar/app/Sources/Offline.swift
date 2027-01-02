import Foundation

/// Local cache and upload queue so the app keeps working when the server is
/// unreachable. The server stays the source of truth when online; this only
/// mirrors what was last seen and holds readings captured offline until they
/// upload. Credentials never live here — they come from the server record and
/// the Keychain token.
actor LocalStore {
  struct PendingBatch: Codable, Identifiable {
    var id = UUID()
    var readings: [Reading]
  }

  static let shared = LocalStore()

  private let queueFile: URL
  private let sensorsFile: URL
  private let readingsFile: URL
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

  init(directory: URL? = nil) {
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
    try? encoder.encode(sensors).write(to: sensorsFile, options: .atomic)
  }

  func loadSensors() -> [Sensor] {
    (try? decoder.decode([Sensor].self, from: Data(contentsOf: sensorsFile))) ?? []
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
