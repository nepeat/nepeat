import CryptoKit
import Foundation
import Observation
import ProtocolKit
import SensorCore
import UIKit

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
  static let shared = SensorRunner()
  var enabled = UserDefaults.standard.bool(forKey: "bleEnabled")
  var mode: CoexistenceMode = {
    let raw = UserDefaults.standard.string(forKey: "bleMode") ?? ""
    return CoexistenceMode(rawValue: raw) ?? .hold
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
  /// Set while the link is held.
  private(set) var diagnostics: LinkDiagnostics?
  var logEntries: [LogEntry] = []
  var lastError: String?
  /// True while a pairing owns the sensor link; the reader stays stopped.
  private(set) var pairingActive = false
  /// True from a full resync request until its backfill has been requested.
  private(set) var fullResyncPending = false

  let log = AppLog.shared

  private var engine: SensorEngine?
  private var held: HeldLink?
  private var foreground = false
  /// True until the app has shown which sensor is selected; the reader then
  /// runs on what the last launch stored.
  private var resumed = false
  /// The reader that is letting go of the sensor; its successor waits for it.
  private var retiring: Task<Void, Never>?
  /// One for the life of the app; tests swap in a scripted one.
  @ObservationIgnored lazy var central: any LinkCentral = CoreBluetoothCentral(
    restorationIdentifier: "com.nepeat.sugar.sensor-link")
  private static let serialKey = "bleSerial"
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
  private var powerNotedAt: Date?
  #if DEBUG
    private var launchResyncDone = false
  #endif

  /// Takes up the held link at launch, before anything is on screen. The
  /// Bluetooth central is created at once: iOS hands back the link only to an
  /// app that asks for it while launching.
  func resume() {
    foreground = UIApplication.shared.applicationState != .background
    // Whether a person or iOS started it shows in the next line: only a person
    // brings it to the front.
    note("started, phone \(UIApplication.shared.isProtectedDataAvailable ? "unlocked" : "locked")")
    guard enabled, mode == .hold, let serial = UserDefaults.standard.string(forKey: Self.serialKey)
    else { return }
    _ = central
    resumed = true
    Task {
      guard let server = Model.credentials.load(),
        let sensor = await LocalStore.shared.loadSensors().first(where: { $0.serial == serial }),
        resumed, held == nil
      else {
        resumed = false
        return
      }
      configure(server: server, sensor: sensor, demo: false)
      resumed = true
    }
  }

  /// For the log: what iOS does with the app explains most gaps.
  func note(_ event: String) {
    Task { await log.append(.notice, "app: \(event)", category: .app) }
  }

  /// The battery level every half hour while messages arrive, so the log shows
  /// what a night costs. iOS reports it in steps, so compare hours, not minutes.
  private func notePower() {
    guard powerNotedAt.map({ Date().timeIntervalSince($0) >= 1800 }) ?? true else { return }
    let device = UIDevice.current
    device.isBatteryMonitoringEnabled = true
    guard device.batteryLevel >= 0 else { return }
    powerNotedAt = Date()
    let charging = device.batteryState == .charging || device.batteryState == .full
    note(
      "battery \(Int((device.batteryLevel * 100).rounded()))%, \(charging ? "on power" : "not charging")\(ProcessInfo.processInfo.isLowPowerModeEnabled ? ", low power mode" : "")"
    )
  }

  func setForeground(_ value: Bool) {
    foreground = value
    note(value ? "open" : "in the background; iOS suspends it until the sensor or the person calls")
    if value { refreshLog() }
    guard let held else { return }
    Task { await held.setForeground(value) }
  }

  private func retire() {
    guard engine != nil || held != nil else { return }
    let before = retiring
    let (engine, held) = (engine, held)
    self.engine = nil
    self.held = nil
    diagnostics = nil
    retiring = Task {
      await before?.value
      await engine?.stopAndWait()
      await held?.stop()
    }
  }

  func configure(server: Server?, sensor: Sensor?, demo: Bool, force: Bool = false) {
    if resumed, sensor == nil, server != nil, enabled, !demo, !pairingActive { return }
    guard enabled, !demo, !pairingActive, let server, let sensor, sensor.state == "active" else {
      resumed = false
      if engine != nil || held != nil || configKey != "" {
        task?.cancel()
        task = nil
        retire()
        configKey = ""
        generation += 1
        serial = nil
        setPhase(.idle)
        lastError = nil
      }
      return
    }
    resumed = false
    // The credentials are part of the key: after a takeover the same sensor
    // has a new key and PIN, and a reader left on the old ones would be
    // dropped by the sensor on every handshake.
    let credentialMark = "\(sensor.kAuth ?? "")|\(sensor.blePin ?? "")".hashValue
    let key =
      "\(server.address)|\(sensor.serial)|\(sensor.activationTime)|\(mode.rawValue)|\(credentialMark)"
    if key == configKey, engine != nil || held != nil, !force { return }
    configKey = key
    generation += 1
    let generation = generation
    task?.cancel()
    task = nil
    retire()
    serial = sensor.serial
    setPhase(.idle)
    snapshot = ReaderSnapshot()
    sync = SyncStats()
    lastError = nil
    guard let accountID = sensor.accountID, let kAuth = sensor.kAuth, let blePin = sensor.blePin
    else {
      lastError = "This server record is missing Bluetooth credentials."
      return
    }
    guard
      let credentials = try? ReaderCredentials(
        accountID: accountID, kAuthHex: kAuth, blePinHex: blePin)
    else {
      lastError = "The stored sensor credentials are invalid."
      return
    }
    keyDigest = RejectedKeyStore.digest(kAuth: kAuth, blePin: blePin)
    // A key that was refused before this launch gets one more try.
    let refusedBefore = RejectedKeyStore.contains(keyDigest, serial: sensor.serial)
    if mode == .hold {
      hold(
        server: server, sensor: sensor, credentials: credentials, refusedBefore: refusedBefore,
        generation: generation)
      return
    }
    var policy = CoexistencePolicy(mode: mode, captureWindow: 90, cooldown: 180)
    // The sensor accepts connections in windows about a minute apart, so a
    // pending connect to the remembered peripheral needs more than one window.
    policy.connectTimeout = 75
    policy.scanWindow = 30
    policy.reconnectBackoff = reconnectBackoff
    let serial = sensor.serial
    let engine = SensorEngine(
      configuration: SensorEngine.Configuration(
        serial: serial,
        activationEpoch: Int64(sensor.activationTime),
        warmupMinutes: sensor.warmupMinutes ?? 60,
        wearDurationMinutes: (sensor.wearDurationDays ?? 14) * 1440,
        policy: policy,
        ttlSeconds: 150,
        pollInterval: 30,
        refusedBefore: refusedBefore,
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
      await retiring?.value
      await log.protect([serial, accountID, kAuth, blePin, server.token])
      await engine.setAnchor(startAnchor(serial: serial, server: server))
      await engine.start()
    }
    followLog()
  }

  private func hold(
    server: Server, sensor: Sensor, credentials: ReaderCredentials, refusedBefore: Bool,
    generation: Int
  ) {
    let serial = sensor.serial
    UserDefaults.standard.set(serial, forKey: Self.serialKey)
    let central = central
    Task {
      await retiring?.value
      await log.protect([serial, sensor.accountID, sensor.kAuth, sensor.blePin, server.token])
      let anchor = await startAnchor(serial: serial, server: server)
      guard generation == self.generation else { return }
      let link = SensorLinkStore.load(serial)
      var configuration = HeldLink.Configuration(
        serial: serial, activationEpoch: Int64(sensor.activationTime),
        warmupMinutes: sensor.warmupMinutes ?? 60,
        wearDurationMinutes: (sensor.wearDurationDays ?? 14) * 1440, credentials: credentials,
        peripheralID: link?.peripheralUUID, expectedName: link?.localName, anchor: anchor,
        diagnostics: LinkDiagnosticsStore.load(serial))
      configuration.refusedBefore = refusedBefore
      configuration.rejectedRetryInterval = rejectedRetryInterval
      #if DEBUG
        // Test hook for development builds: a relaunch then always runs the
        // handshake.
        configuration.dropsRestoredLink =
          ProcessInfo.processInfo.environment["SUGAR_NEW_LINK"] != nil
      #endif
      // In order, and only the newest when the main actor is behind.
      let (statuses, updates) = AsyncStream.makeStream(
        of: HeldLink.Status.self, bufferingPolicy: .bufferingNewest(1))
      let held = HeldLink(
        configuration: configuration, central: central,
        host: LiveHeldLinkHost(server: server, serial: serial, log: log), log: log,
        foreground: foreground,
        onStatus: { updates.yield($0) })
      self.held = held
      await held.start()
      for await status in statuses {
        guard generation == self.generation else { return }
        apply(status, serial: serial, generation: generation)
      }
    }
    followLog()
  }

  private func startAnchor(serial: String, server: Server) async -> BackfillAnchor {
    #if DEBUG
      // Test hook for development builds: launch with SUGAR_FULL_RESYNC set
      // to start with a full resync, as the Advanced button does.
      if !launchResyncDone, ProcessInfo.processInfo.environment["SUGAR_FULL_RESYNC"] != nil {
        launchResyncDone = true
        BackfillAnchorStore.clear(serial)
      }
    #endif
    let stored = BackfillAnchorStore.load(serial)
    let serverMax = stored == nil ? await serverMaxLifeCount(serial: serial, server: server) : nil
    let anchor = BackfillAnchorStore.seed(stored: stored, serverMaxLifeCount: serverMax)
    await log.append(
      .notice,
      stored == nil
        ? "reader starting: no stored history position, pulling the sensor's full history"
        : "reader starting: history covered through lc \(anchor.lastHistoricLifeCount.map(String.init) ?? "-")",
      category: .sync
    )
    return anchor
  }

  private func followLog() {
    task = Task { [weak self] in
      while !Task.isCancelled {
        if self?.foreground == true { self?.refreshLog() }
        try? await Task.sleep(for: .seconds(2))
      }
    }
  }

  private func apply(_ status: HeldLink.Status, serial: String, generation: Int) {
    guard generation == self.generation, held != nil else { return }
    notePower()
    setPhase(status.phase)
    snapshot = status.snapshot
    sync = status.sync
    if status.diagnostics != diagnostics {
      diagnostics = status.diagnostics
      LinkDiagnosticsStore.save(status.diagnostics, serial: serial)
    }
    noteKey(phase: status.phase, snapshot: status.snapshot, serial: serial)
    if snapshot.progress.backfillSent { fullResyncPending = false }
  }

  private func noteKey(phase: EnginePhase, snapshot: ReaderSnapshot, serial: String) {
    if case .keyRejected = phase {
      RejectedKeyStore.save(keyDigest, serial: serial)
    } else if snapshot.progress.handshakeCompleted {
      RejectedKeyStore.clear(serial)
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
    noteKey(phase: phase, snapshot: snapshot, serial: serial)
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
    retire()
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
    if let held { Task { await held.checkNow() } }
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
    Task {
      await log.append(.notice, "full resync requested: history position reset", category: .sync)
    }
    configure(server: savedServer, sensor: sensor, demo: savedDemo, force: true)
  }

  /// Stops the reader and waits for it to let go of the sensor before a
  /// pairing starts: the sensor serves one link, and a reader reconnecting
  /// with the old key in the middle of the handshake makes it drop the link.
  func beginPairing() async {
    pairingActive = true
    task?.cancel()
    task = nil
    resumed = false
    retire()
    configKey = ""
    generation += 1
    setPhase(.idle)
    await retiring?.value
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
      case "held":
        snap.phase = .streaming(remaining: nil)
        var held = LinkDiagnostics()
        let now = Date()
        held.connected(at: now)
        held.connected(at: now)
        for minute in 1000...1190 where !(1040...1043).contains(minute) {
          held.received(minute: minute, at: now, live: true)
        }
        held.connectedSince = now.addingTimeInterval(-9000)
        diagnostics = held
        phase = .capturing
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
