import CryptoKit
import Foundation
import Observation
import ProtocolKit
import SensorCore
import os

/// Device-local reconnect hints for a sensor: the CoreBluetooth peripheral
/// identifier this iPhone assigned to it and its advertised local name. Kept
/// in UserDefaults only; never uploaded or logged.
struct SensorLink: Codable, Equatable {
  var peripheralUUID: UUID?
  var localName: String?
}

enum SensorLinkStore {
  static var defaults: UserDefaults = .standard
  private static func key(_ serial: String) -> String { "sensorLink.\(serial)" }

  static func load(_ serial: String) -> SensorLink? {
    guard let data = defaults.data(forKey: key(serial)) else { return nil }
    return try? JSONDecoder().decode(SensorLink.self, from: data)
  }

  static func save(_ link: SensorLink, serial: String) {
    guard let data = try? JSONEncoder().encode(link) else { return }
    defaults.set(data, forKey: key(serial))
  }

  /// Merges newly observed values into the stored link.
  static func remember(serial: String, peripheralUUID: UUID?, localName: String?) {
    var link = load(serial) ?? SensorLink()
    let before = link
    if let peripheralUUID { link.peripheralUUID = peripheralUUID }
    if let localName, !localName.isEmpty { link.localName = localName }
    if link != before { save(link, serial: serial) }
  }
}

/// Persists how far the sensor's history has been pulled, per sensor. The
/// position is what this device received without a gap, not the newest
/// reading the server happens to have, so an interrupted pull resumes where
/// it stopped. Removing the entry makes the next connection pull everything.
enum BackfillAnchorStore {
  static var defaults: UserDefaults = .standard
  private struct Stored: Codable {
    var historic: Int?
    var life: Int?
  }
  private static func key(_ serial: String) -> String { "backfillAnchor.\(serial)" }

  static func load(_ serial: String) -> BackfillAnchor? {
    guard let data = defaults.data(forKey: key(serial)),
      let stored = try? JSONDecoder().decode(Stored.self, from: data)
    else { return nil }
    return BackfillAnchor(lastHistoricLifeCount: stored.historic, lastLifeCount: stored.life)
  }

  static func save(_ anchor: BackfillAnchor, serial: String) {
    let stored = Stored(historic: anchor.lastHistoricLifeCount, life: anchor.lastLifeCount)
    guard let data = try? JSONEncoder().encode(stored) else { return }
    defaults.set(data, forKey: key(serial))
  }

  static func clear(_ serial: String) {
    defaults.removeObject(forKey: key(serial))
  }

  /// Anchor for a new engine. Without a stored position the history is
  /// pulled from the start; only the minute-data position is taken from the
  /// newest reading the server has.
  static func seed(stored: BackfillAnchor?, serverMaxLifeCount: Int?) -> BackfillAnchor {
    if let stored { return stored }
    return BackfillAnchor(lastHistoricLifeCount: nil, lastLifeCount: serverMaxLifeCount)
  }
}

/// Remembers per sensor that it refused the current key, across launches. Only
/// a digest is stored, so a new pairing is told apart from the refused one.
enum RejectedKeyStore {
  static var defaults: UserDefaults = .standard
  private static func key(_ serial: String) -> String { "rejectedKey.\(serial)" }

  static func digest(kAuth: String, blePin: String) -> String {
    SHA256.hash(data: Data("\(kAuth)|\(blePin)".lowercased().utf8))
      .map { String(format: "%02x", $0) }.joined()
  }

  static func contains(_ digest: String, serial: String) -> Bool {
    defaults.string(forKey: key(serial)) == digest
  }

  static func save(_ digest: String, serial: String) {
    defaults.set(digest, forKey: key(serial))
  }

  static func clear(_ serial: String) {
    defaults.removeObject(forKey: key(serial))
  }
}

/// Observable facade over `SensorEngine` for the UI. One runner drives the
/// selected sensor while BLE Reader is enabled in Settings.
@MainActor @Observable final class SensorRunner {
  var enabled = UserDefaults.standard.bool(forKey: "bleEnabled")
  var mode: CoexistenceMode = {
    let raw = UserDefaults.standard.string(forKey: "bleMode") ?? ""
    return CoexistenceMode(rawValue: raw) ?? .connectAndRelease
  }()
  {
    didSet {
      UserDefaults.standard.set(mode.rawValue, forKey: "bleMode")
      restart()
    }
  }
  var phase: EnginePhase = .idle
  /// When `phase` last changed, for countdowns in the status bar.
  var phaseSince = Date()
  var snapshot = ReaderSnapshot()
  var sync = SyncStats()
  var logEntries: [LogEntry] = []
  var lastError: String?
  /// True while a pairing owns the sensor link; the reader stays stopped.
  private(set) var pairingActive = false
  /// True from a full resync request until its backfill has been requested.
  private(set) var fullResyncPending = false

  /// One log for the app's lifetime, mirrored to the unified system log
  /// (subsystem `com.nepeat.sugar`, category `reader`) so a pairing or a
  /// failed cycle can still be read after the screen changed. Messages carry
  /// no keys, PINs or sensor identifiers.
  let log: ReaderLog = {
    let logger = Logger(subsystem: "com.nepeat.sugar", category: "reader")
    return ReaderLog(
      limit: 600,
      sink: { level, message in
        switch level {
        case .debug: logger.debug("\(message, privacy: .public)")
        case .info: logger.info("\(message, privacy: .public)")
        case .warning: logger.warning("\(message, privacy: .public)")
        case .error: logger.error("\(message, privacy: .public)")
        }
      })
  }()

  private var engine: SensorEngine?
  private var keyDigest = ""
  /// Builds the host that talks to the server and the sensor; tests swap in a
  /// scripted one.
  var makeHost: (Server, Sensor, CoexistencePolicy, ReaderLog) -> any SensorEngineHost = {
    server, sensor, policy, log in
    let live = LiveSensorHost(server: server, policy: policy, log: log)
    live.remember(sensor)
    return live
  }
  var reconnectBackoff: TimeInterval = 3
  var rejectedRetryInterval: TimeInterval = 300
  private var task: Task<Void, Never>?
  private var configKey = ""
  private var serial: String?
  /// Bumped on every reconfigure so late callbacks of a stopped engine cannot
  /// overwrite the state (or the stored history position) of its successor.
  private var generation = 0
  #if DEBUG
    private var launchResyncDone = false
  #endif

  func configure(server: Server?, sensor: Sensor?, demo: Bool, force: Bool = false) {
    guard enabled, !demo, !pairingActive, let server, let sensor, sensor.state == "active" else {
      if engine != nil || configKey != "" {
        task?.cancel()
        task = nil
        if let current = engine { Task { await current.stopAndWait() } }
        engine = nil
        configKey = ""
        generation += 1
        serial = nil
        setPhase(.idle)
        lastError = nil
      }
      return
    }
    // The credentials are part of the key: after a takeover the same sensor
    // has a new key and PIN, and a reader left on the old ones would be
    // dropped by the sensor on every handshake.
    let credentialMark = "\(sensor.kAuth ?? "")|\(sensor.blePin ?? "")".hashValue
    let key =
      "\(server.address)|\(sensor.serial)|\(sensor.activationTime)|\(mode.rawValue)|\(credentialMark)"
    if key == configKey, engine != nil, !force { return }
    configKey = key
    generation += 1
    let generation = generation
    task?.cancel()
    task = nil
    let previous = engine
    engine = nil
    serial = sensor.serial
    setPhase(.idle)
    snapshot = ReaderSnapshot()
    sync = SyncStats()
    lastError = nil
    guard let accountID = sensor.accountID, let kAuth = sensor.kAuth, let blePin = sensor.blePin
    else {
      lastError = "This server record is missing Bluetooth credentials."
      if let previous { Task { await previous.stopAndWait() } }
      return
    }
    guard (try? ReaderCredentials(accountID: accountID, kAuthHex: kAuth, blePinHex: blePin)) != nil
    else {
      lastError = "The stored sensor credentials are invalid."
      if let previous { Task { await previous.stopAndWait() } }
      return
    }
    let hold = mode == .hold
    var policy = CoexistencePolicy(
      mode: mode,
      captureWindow: hold ? 86400 * 14 : 90,
      cooldown: hold ? 3 : 180)
    // The sensor accepts connections in windows about a minute apart, so a
    // pending connect to the remembered peripheral needs more than one window.
    policy.connectTimeout = 75
    policy.scanWindow = 30
    policy.reconnectBackoff = reconnectBackoff
    let serial = sensor.serial
    keyDigest = RejectedKeyStore.digest(kAuth: kAuth, blePin: blePin)
    let alreadyRefused = RejectedKeyStore.contains(keyDigest, serial: serial)
    let engine = SensorEngine(
      configuration: SensorEngine.Configuration(
        serial: serial,
        activationEpoch: Int64(sensor.activationTime),
        warmupMinutes: sensor.warmupMinutes ?? 60,
        wearDurationMinutes: (sensor.wearDurationDays ?? 14) * 1440,
        policy: policy,
        ttlSeconds: hold ? 300 : 150,
        pollInterval: 30,
        refusedBefore: alreadyRefused,
        rejectedRetryInterval: rejectedRetryInterval),
      host: makeHost(server, sensor, policy, log),
      log: log,
      onState: { [weak self] phase, snapshot in
        Task { @MainActor in
          self?.apply(phase: phase, snapshot: snapshot, serial: serial, generation: generation)
        }
      },
      onSync: { [weak self] stats, anchor in
        Task { @MainActor in
          self?.apply(sync: stats, anchor: anchor, serial: serial, generation: generation)
        }
      })
    self.engine = engine
    Task {
      await previous?.stopAndWait()
      #if DEBUG
        // Test hook for development builds: launch with SUGAR_FULL_RESYNC set
        // to start with a full resync, as the Advanced button does.
        if !self.launchResyncDone, ProcessInfo.processInfo.environment["SUGAR_FULL_RESYNC"] != nil {
          self.launchResyncDone = true
          BackfillAnchorStore.clear(serial)
        }
      #endif
      let stored = BackfillAnchorStore.load(serial)
      let serverMax = stored == nil ? await self.serverMaxLifeCount(serial: serial, server: server) : nil
      let anchor = BackfillAnchorStore.seed(stored: stored, serverMaxLifeCount: serverMax)
      await self.log.append(
        .info,
        stored == nil
          ? "reader starting: no stored history position, pulling the sensor's full history"
          : "reader starting: history covered through lc \(anchor.lastHistoricLifeCount.map(String.init) ?? "-")"
      )
      await engine.setAnchor(anchor)
      await engine.start()
    }
    task = Task { [weak self] in
      while !Task.isCancelled {
        await self?.refreshLog()
        try? await Task.sleep(for: .seconds(2))
      }
    }
  }

  private func setPhase(_ next: EnginePhase) {
    if phase != next {
      phase = next
      phaseSince = Date()
    }
  }

  private func apply(
    phase: EnginePhase, snapshot: ReaderSnapshot, serial: String, generation: Int
  ) {
    guard generation == self.generation, engine != nil else { return }
    setPhase(phase)
    self.snapshot = snapshot
    if case .keyRejected = phase {
      RejectedKeyStore.save(keyDigest, serial: serial)
    } else if snapshot.progress.handshakeCompleted {
      RejectedKeyStore.clear(serial)
    }
    if snapshot.progress.backfillSent { fullResyncPending = false }
    SensorLinkStore.remember(
      serial: serial, peripheralUUID: snapshot.peripheralUUID,
      localName: snapshot.peripheralName)
    refreshLog()
  }

  private func apply(sync: SyncStats, anchor: BackfillAnchor, serial: String, generation: Int) {
    guard generation == self.generation, engine != nil else { return }
    self.sync = sync
    if anchor != BackfillAnchor() { BackfillAnchorStore.save(anchor, serial: serial) }
  }

  func stop() {
    Task { await engine?.stop() }
    task?.cancel()
    task = nil
  }

  func restart() {
    let server = savedServer
    let sensor = savedSensor
    configure(server: server, sensor: sensor, demo: savedDemo)
  }

  var savedServer: Server?
  var savedSensor: Sensor?
  var savedDemo = true
  func remember(server: Server?, sensor: Sensor?, demo: Bool) {
    savedServer = server
    savedSensor = sensor
    savedDemo = demo
  }

  /// Starts the reader again with the credentials it has.
  func reconnect() {
    configure(server: savedServer, sensor: savedSensor, demo: savedDemo, force: true)
  }

  func syncNow() {
    guard let engine else { return }
    Task { _ = await engine.runOnce() }
  }

  /// Forgets how far the sensor's history was pulled and reconnects, so the
  /// next connection requests every stored reading again. Nothing is deleted:
  /// the server and Apple Health deduplicate readings they already have.
  func fullResync() {
    guard let sensor = savedSensor else { return }
    BackfillAnchorStore.clear(sensor.serial)
    fullResyncPending = true
    Task { await log.append(.info, "full resync requested: history position reset") }
    configure(server: savedServer, sensor: sensor, demo: savedDemo, force: true)
  }

  /// Stops the reader and waits for it to let go of the sensor before a
  /// pairing starts: the sensor serves one link, and a reader reconnecting
  /// with the old key in the middle of the handshake makes it drop the link.
  func beginPairing() async {
    pairingActive = true
    task?.cancel()
    task = nil
    let current = engine
    engine = nil
    configKey = ""
    generation += 1
    setPhase(.idle)
    await current?.stopAndWait()
  }

  /// Ends a pairing. After a successful one the stored history position of
  /// that sensor is reset, so the reader's first connection is a full resync.
  func endPairing(paired sensor: Sensor?, link: SensorLink?) {
    pairingActive = false
    if let sensor {
      BackfillAnchorStore.clear(sensor.serial)
      if let link { SensorLinkStore.save(link, serial: sensor.serial) }
      fullResyncPending = true
      savedSensor = sensor
    }
    restart()
  }

  private func serverMaxLifeCount(serial: String, server: Server) async -> Int? {
    do {
      let latest = try await API(server: server).latest(serial)
      return latest?.lifeCount
    } catch {
      return nil
    }
  }

  private func refreshLog() {
    let log = self.log
    Task { [weak self] in
      let entries = await log.all()
      await MainActor.run { self?.logEntries = entries }
    }
  }

  #if targetEnvironment(simulator)
    /// Simulator-only fixture for screenshots of the status bar and the
    /// diagnostics panel. Placeholder values; no sensor or server involved.
    var previewing = false
    func loadPreview(_ name: String) {
      previewing = true
      var snap = ReaderSnapshot()
      var stats = SyncStats()
      snap.progress.handshakeCompleted = true
      snap.progress.patchStatusReceived = true
      snap.lastValueMgDL = 104
      snap.lastSampleAt = Date().addingTimeInterval(-20)
      snap.telemetry.patchState = 4
      snap.telemetry.patchStateDescription = "paired"
      snap.telemetry.remainingWearMinutes = 12 * 1440 + 300
      switch name {
      case "scanning":
        snap = ReaderSnapshot()
        snap.phase = .scanning
        snap.phaseDetail =
          "Scan 2 of 3, up to 30s. The sensor advertises in bursts about a minute apart."
        phase = .capturing
      case "retry":
        snap = ReaderSnapshot()
        phase = .retryBackoff(
          seconds: 12,
          reason:
            "The sensor was not found in 90 seconds of scanning. Keep the iPhone near the sensor; it will be tried again."
        )
      case "rejected":
        snap = ReaderSnapshot()
        phase = .keyRejected(retryIn: 300)
      case "streaming":
        snap.phase = .streaming(remaining: nil)
        snap.progress.backfillSent = true
        snap.progress.liveSampleCount = 14
        snap.progress.historicSampleCount = 402
        snap.progress.backfillFrom = 5
        snap.progress.backfillTarget = 2025
        snap.progress.historicCoveredThrough = 2025
        snap.progress.historicPageCount = 68
        stats.uploaded = 418
        stats.lastUploadAt = Date().addingTimeInterval(-4)
        phase = .capturing
      default:
        snap.phase = .streaming(remaining: nil)
        snap.progress.backfillSent = true
        snap.progress.backfillDraining = true
        snap.progress.liveSampleCount = 2
        snap.progress.historicSampleCount = 168
        snap.progress.backfillFrom = 5
        snap.progress.backfillTarget = 2025
        snap.progress.historicCoveredThrough = 905
        snap.progress.historicPageCount = 30
        stats.uploaded = 150
        stats.pending = 20
        stats.uploading = true
        stats.lastUploadAt = Date().addingTimeInterval(-5)
        phase = .capturing
      }
      snapshot = snap
      sync = stats
      logEntries = [
        LogEntry(level: .info, message: "connected to sensor; starting cached reconnect handshake"),
        LogEntry(level: .info, message: "Phase 6 OK; session keys fresh for this connection"),
        LogEntry(level: .info, message: "patchStatus state=4 lc 2044 error=0"),
        LogEntry(level: .info, message: "backfill request: historic >= 5"),
        LogEntry(level: .info, message: "historic backfill at lc 755 of 2025 (25 pages)"),
      ]
    }
  #endif
}
