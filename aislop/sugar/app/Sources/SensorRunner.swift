import Foundation
import Observation
import ProtocolKit
import SensorCore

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
  var snapshot = ReaderSnapshot()
  var logEntries: [LogEntry] = []
  var lastError: String?
  private var engine: SensorEngine?
  private var log: ReaderLog?
  private var host: LiveSensorHost?
  private var task: Task<Void, Never>?
  private var configKey = ""

  func configure(server: Server?, sensor: Sensor?, demo: Bool) {
    guard enabled, !demo, let server, let sensor, sensor.state == "active" else {
      if engine != nil || configKey != "" {
        task?.cancel()
        task = nil
        if let current = engine { Task { await current.stop() } }
        engine = nil
        host = nil
        configKey = ""
        phase = .idle
        lastError = nil
        logEntries = []
      }
      return
    }
    let key = "\(server.address)|\(sensor.serial)|\(sensor.activationTime)|\(mode.rawValue)"
    if key == configKey, engine != nil { return }
    configKey = key
    task?.cancel()
    task = nil
    if let current = engine { Task { await current.stop() } }
    engine = nil
    host = nil
    phase = .idle
    lastError = nil
    logEntries = []
    guard let accountID = sensor.accountID, let kAuth = sensor.kAuth, let blePin = sensor.blePin
    else {
      lastError = "This server record is missing Bluetooth credentials."
      return
    }
    guard (try? ReaderCredentials(accountID: accountID, kAuthHex: kAuth, blePinHex: blePin)) != nil
    else {
      lastError = "The stored sensor credentials are invalid."
      return
    }
    let policy = CoexistencePolicy(
      mode: mode,
      captureWindow: mode == .connectAndRelease ? 90 : 86400 * 14,
      cooldown: mode == .connectAndRelease ? 180 : 3)
    let live = LiveSensorHost(server: server, policy: policy)
    live.remember(sensor)
    let readerLog = live.log
    let engine = SensorEngine(
      configuration: SensorEngine.Configuration(
        serial: sensor.serial,
        activationEpoch: Int64(sensor.activationTime),
        warmupMinutes: sensor.warmupMinutes ?? 60,
        wearDurationMinutes: (sensor.wearDurationDays ?? 14) * 1440,
        policy: policy,
        ttlSeconds: mode == .connectAndRelease ? 150 : 300,
        pollInterval: 30),
      host: live,
      log: readerLog,
      onState: { [weak self] phase, snapshot in
        Task { @MainActor in
          self?.phase = phase
          self?.snapshot = snapshot
          self?.refreshLog()
        }
      })
    self.engine = engine
    self.host = live
    self.log = readerLog
    Task {
      if let anchor = await self.seedAnchor(serial: sensor.serial, server: server) {
        await engine.setAnchor(anchor)
      }
      await engine.start()
    }
    task = Task { [weak self] in
      while !Task.isCancelled {
        await self?.refreshLog()
        try? await Task.sleep(for: .seconds(2))
      }
    }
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

  func syncNow() {
    guard let engine else { return }
    Task { _ = await engine.runOnce() }
  }

  /// Seed the sensor's history from the server so the first BLE pull only asks
  /// for readings newer than what the backend already has. Returns the anchor.
  func seedAnchor(serial: String, server: Server) async -> BackfillAnchor? {
    do {
      let api = API(server: server)
      let latest = try await api.readings(
        serial, from: 0, to: Int(Date().timeIntervalSince1970) + 86_400, limit: 10_000)
      var anchor = BackfillAnchor()
      var historicMax: Int?
      var liveMax: Int?
      for reading in latest {
        liveMax = max(liveMax ?? 0, reading.lifeCount)
        if reading.kind != "realtime" { historicMax = max(historicMax ?? 0, reading.lifeCount) }
      }
      anchor.lastLifeCount = liveMax
      anchor.lastHistoricLifeCount = historicMax
      return anchor
    } catch {
      lastError = "Could not seed history: \(error.localizedDescription)"
      return nil
    }
  }

  private func refreshLog() {
    guard let log else { return }
    Task { [weak self] in
      let entries = await log.all()
      await MainActor.run { self?.logEntries = entries }
    }
  }
}
