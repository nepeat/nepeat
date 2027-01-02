import Foundation
import ProtocolKit

public struct Lease: Codable, Equatable, Sendable {
  public let sensorSerial: String
  public let deviceId: String
  public let deviceName: String?
  public let grantedAt: Int
  public let expiresAt: Int

  public init(
    sensorSerial: String, deviceId: String, deviceName: String?, grantedAt: Int, expiresAt: Int
  ) {
    self.sensorSerial = sensorSerial
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.grantedAt = grantedAt
    self.expiresAt = expiresAt
  }
}

public enum EngineError: Error, Equatable, LocalizedError {
  case leased(expiresAt: Int)
  case ended
  case unauthorized
  case invalidConfiguration(String)
  case uploadFailed(String)

  public var errorDescription: String? {
    switch self {
    case .leased(let expiresAt):
      return
        "Sensor is leased by another device until \(Date(timeIntervalSince1970: Double(expiresAt)).formatted(date: .omitted, time: .shortened))."
    case .ended: return "Sensor has ended on the server."
    case .unauthorized: return "The server rejected the device credential."
    case .invalidConfiguration(let detail): return detail
    case .uploadFailed(let detail): return "Upload failed: \(detail)"
    }
  }
}

public enum EnginePhase: Equatable, Sendable {
  case idle
  case leasing
  case waitingForLease(expiresAt: Int)
  case capturing
  case uploading
  case releasingLease
  case cooldown(seconds: TimeInterval)
  case retryBackoff(seconds: TimeInterval, reason: String)
  /// The sensor refused the stored key `rejectionLimit` times in a row. The
  /// next attempt follows after the wait; a new pairing may be needed.
  case keyRejected(retryIn: TimeInterval)
  case stopped
  case ended
}

/// Upload bookkeeping for the sync status bar. Counts are since the engine
/// was created.
public struct SyncStats: Equatable, Sendable {
  public var uploaded = 0
  public var duplicates = 0
  /// Decoded readings waiting for an upload (or a retry of a failed one).
  public var pending = 0
  public var lastUploadAt: Date?
  public var lastUploadError: String?
  public var uploading = false

  public init() {}
}

/// Runs the server-backed BLE loop:
/// lease -> cached reconnect capture -> decode -> upload -> release lease.
/// All side effects are injected through `SensorEngineHost`, so the state
/// machine is testable without CoreBluetooth or a network.
public actor SensorEngine {
  public struct Configuration: Sendable {
    public var serial: String
    public var activationEpoch: Int64
    public var warmupMinutes: Int
    public var wearDurationMinutes: Int?
    public var policy: CoexistencePolicy
    public var ttlSeconds: Int
    public var maxCycles: Int?
    public var pollInterval: TimeInterval
    /// Refused handshakes in a row before the loop reports `keyRejected` and
    /// slows down to one attempt per `rejectedRetryInterval`. It never stops
    /// for good: a dropped link does not prove that the key is wrong.
    public var rejectionLimit: Int
    /// The same key was refused before this engine started: the first refusal
    /// counts as the last one, until a cycle ends any other way.
    public var refusedBefore: Bool
    public var rejectedRetryInterval: TimeInterval

    public init(
      serial: String,
      activationEpoch: Int64,
      warmupMinutes: Int = 60,
      wearDurationMinutes: Int? = nil,
      policy: CoexistencePolicy = .default,
      ttlSeconds: Int = 150,
      maxCycles: Int? = nil,
      pollInterval: TimeInterval = 30,
      rejectionLimit: Int = 3,
      refusedBefore: Bool = false,
      rejectedRetryInterval: TimeInterval = 300
    ) {
      self.serial = serial
      self.activationEpoch = activationEpoch
      self.warmupMinutes = warmupMinutes
      self.wearDurationMinutes = wearDurationMinutes
      self.policy = policy
      self.ttlSeconds = ttlSeconds
      self.maxCycles = maxCycles
      self.pollInterval = pollInterval
      self.rejectionLimit = rejectionLimit
      self.refusedBefore = refusedBefore
      self.rejectedRetryInterval = rejectedRetryInterval
    }
  }

  public struct CaptureOutcome: Equatable, Sendable {
    public var samples: [GlucoseSample]
    public var snapshot: ReaderSnapshot
    public var reason: ReleaseReason
    public var ended: Bool
    /// Backfill position reported by the reader. When `nil` the engine
    /// derives it from the uploaded samples.
    public var anchor: BackfillAnchor?

    public init(
      samples: [GlucoseSample], snapshot: ReaderSnapshot, reason: ReleaseReason,
      ended: Bool = false,
      anchor: BackfillAnchor? = nil
    ) {
      self.samples = samples
      self.snapshot = snapshot
      self.reason = reason
      self.ended = ended
      self.anchor = anchor
    }
  }

  public struct CycleReport: Equatable, Sendable {
    public var captured: Int
    public var uploaded: Int
    public var duplicates: Int
    public var releaseReason: ReleaseReason?
    public var error: String?
    public var ended: Bool
    public var keyRejected: Bool

    public init(
      captured: Int = 0, uploaded: Int = 0, duplicates: Int = 0,
      releaseReason: ReleaseReason? = nil, error: String? = nil, ended: Bool = false,
      keyRejected: Bool = false
    ) {
      self.captured = captured
      self.uploaded = uploaded
      self.duplicates = duplicates
      self.releaseReason = releaseReason
      self.error = error
      self.ended = ended
      self.keyRejected = keyRejected
    }
  }

  private let configuration: Configuration
  private let host: any SensorEngineHost
  private let log: ReaderLog
  private let onState: @Sendable (EnginePhase, ReaderSnapshot) -> Void
  private var task: Task<Void, Never>?
  private var _phase: EnginePhase = .idle
  private var _snapshot = ReaderSnapshot()
  private var _anchor = BackfillAnchor()
  private var _cycleCount = 0
  private var _ended = false
  private var _uploaded = 0
  private var _pendingUpload: [GlucoseSample] = []
  private var _sent: Set<String> = []
  private var _sync = SyncStats()
  private var _cycleRunning = false
  private let onSync: @Sendable (SyncStats, BackfillAnchor) -> Void

  public init(
    configuration: Configuration,
    host: any SensorEngineHost,
    log: ReaderLog = ReaderLog(),
    onState: @escaping @Sendable (EnginePhase, ReaderSnapshot) -> Void = { _, _ in },
    onSync: @escaping @Sendable (SyncStats, BackfillAnchor) -> Void = { _, _ in }
  ) {
    self.configuration = configuration
    self.host = host
    self.log = log
    self.onState = onState
    self.onSync = onSync
  }

  public func syncStats() -> SyncStats { _sync }

  public func phase() -> EnginePhase { _phase }
  public func snapshot() -> ReaderSnapshot { _snapshot }
  public func anchor() -> BackfillAnchor { _anchor }

  public func setAnchor(_ anchor: BackfillAnchor) {
    _anchor = anchor
  }
  public func cycleCount() -> Int { _cycleCount }
  public func ended() -> Bool { _ended }
  public func uploadedCount() -> Int { _uploaded }

  public func start() {
    guard task == nil, !_ended else { return }
    task = Task { [weak self] in await self?.run() }
  }

  public func stop() {
    task?.cancel()
    task = nil
    _phase = .stopped
    onState(_phase, _snapshot)
  }

  /// Stops the loop and waits until the running cycle has released the link
  /// and the lease, so a pairing or a restarted reader does not compete for
  /// the sensor's single connection.
  public func stopAndWait() async {
    let running = task
    stop()
    await running?.value
  }

  /// Runs one lease/capture/upload cycle. A call made while a cycle is
  /// already running (for example "Sync now" during a hold) returns at once.
  public func runOnce() async -> CycleReport {
    if _ended {
      return CycleReport(error: "Sensor has ended.", ended: true)
    }
    guard !_cycleRunning else {
      return CycleReport(releaseReason: .stoppedByUser, error: "A sync is already running.")
    }
    _cycleRunning = true
    defer { _cycleRunning = false }
    return await runCycle()
  }

  private func runCycle() async -> CycleReport {
    let serial = configuration.serial
    let deviceId = host.deviceID()
    await setPhase(.leasing)
    let lease: Lease
    do {
      lease = try await host.acquireLease(
        serial: serial, deviceId: deviceId, ttlSeconds: configuration.ttlSeconds)
    } catch let error as EngineError {
      switch error {
      case .leased(let expiresAt):
        _phase = .waitingForLease(expiresAt: expiresAt)
        onState(_phase, _snapshot)
        return CycleReport(error: error.localizedDescription)
      case .ended:
        _ended = true
        await setPhase(.ended)
        return CycleReport(error: error.localizedDescription, ended: true)
      default:
        return CycleReport(error: error.localizedDescription)
      }
    } catch {
      await log.append(.warning, "lease failed: \(ReaderErrorText.detail(error))", category: .sync)
      return CycleReport(error: "Lease request failed: \(ReaderErrorText.message(error))")
    }
    var leaseReleased = false
    let renewal = Task { [weak self] in
      await self?.renewLease(serial: serial, deviceId: deviceId)
    }
    defer { renewal.cancel() }
    do {
      guard lease.sensorSerial == serial else {
        throw EngineError.invalidConfiguration("lease returned for a different sensor")
      }
      await setPhase(.capturing)
      let outcome = try await host.capture(
        sensor: SensorCaptureRequest(
          serial: serial,
          activationEpoch: configuration.activationEpoch,
          warmupMinutes: configuration.warmupMinutes,
          wearDurationMinutes: configuration.wearDurationMinutes,
          policy: configuration.policy,
          anchor: _anchor
        ),
        onSnapshot: { [weak self] snap in
          Task { await self?.ingestSnapshot(snap) }
        },
        onSamples: { [weak self] samples, anchor in
          await self?.uploadWhileCapturing(samples, anchor: anchor)
        }
      )
      renewal.cancel()
      _snapshot = outcome.snapshot
      await setPhase(.releasingLease)
      try? await host.releaseLease(serial: serial, deviceId: deviceId)
      leaseReleased = true
      var report = CycleReport(releaseReason: outcome.reason)
      if outcome.ended {
        _ended = true
        // An ended sensor takes no more readings on the server, so the last
        // ones go first.
        let last = Self.dedupeForUpload(
          _pendingUpload
            + outcome.samples.filter {
              Self.isUploadable($0, configuration: configuration) && !_sent.contains(Self.key($0))
            })
        report.captured = last.count
        if !last.isEmpty, let receipt = try? await host.upload(serial: serial, samples: last) {
          report.uploaded = receipt.accepted
          report.duplicates = receipt.duplicates
          _uploaded += receipt.accepted
          _pendingUpload = []
        }
        await host.reportEnded(serial: serial)
        await setPhase(.ended)
        report.error = "The sensor reported that it has ended."
        report.ended = true
        return report
      }
      _pendingUpload.append(
        contentsOf: outcome.samples.filter {
          Self.isUploadable($0, configuration: configuration) && !_sent.contains(Self.key($0))
        })
      let fresh = Self.dedupeForUpload(_pendingUpload)
      report.captured = fresh.count
      if fresh.isEmpty, let anchor = outcome.anchor {
        _anchor = anchor
        publishSync()
      }
      if !fresh.isEmpty {
        await setPhase(.uploading)
        _sync.uploading = true
        _sync.pending = fresh.count
        publishSync()
        defer {
          _sync.uploading = false
          _sync.pending = _pendingUpload.count
          publishSync()
        }
        do {
          let receipt = try await host.upload(serial: serial, samples: fresh)
          report.uploaded = receipt.accepted
          report.duplicates = receipt.duplicates
          _uploaded += receipt.accepted
          if let anchor = outcome.anchor { _anchor = anchor } else { _anchor.observe(fresh) }
          let sent = Set(fresh.map(Self.key))
          _sent.formUnion(sent)
          _pendingUpload.removeAll { sent.contains(Self.key($0)) }
          _sync.uploaded += receipt.accepted
          _sync.duplicates += receipt.duplicates
          _sync.lastUploadAt = Date()
          _sync.lastUploadError = nil
        } catch let error as EngineError {
          _sync.lastUploadError = error.localizedDescription
          if case .ended = error {
            _ended = true
            await setPhase(.ended)
            report.error = error.localizedDescription
            report.ended = true
            return report
          }
          if case .unauthorized = error {
            report.error = error.localizedDescription
            _pendingUpload = Array(fresh.prefix(5000))
            return report
          }
          report.error = error.localizedDescription
          _pendingUpload = Array(fresh.prefix(5000))
        } catch {
          report.error = ReaderErrorText.message(error)
          _sync.lastUploadError = report.error
          _pendingUpload = Array(fresh.prefix(5000))
        }
      }
      _cycleCount += 1
      if report.releaseReason == nil { report.releaseReason = .linkLost }
      return report
    } catch {
      if !leaseReleased {
        await setPhase(.releasingLease)
        try? await host.releaseLease(serial: serial, deviceId: deviceId)
      }
      await log.append(.warning, "cycle failed: \(ReaderErrorText.detail(error))")
      return CycleReport(
        error: ReaderErrorText.message(error), keyRejected: KeyRejection.matches(error))
    }
  }

  /// Keeps the server lease alive while a capture outlasts its TTL (a hold,
  /// or a long history drain).
  private func renewLease(serial: String, deviceId: String) async {
    let interval = max(10, Double(configuration.ttlSeconds) / 2)
    while !Task.isCancelled {
      do {
        try await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000))
      } catch {
        return
      }
      do {
        _ = try await host.acquireLease(
          serial: serial, deviceId: deviceId, ttlSeconds: configuration.ttlSeconds)
      } catch {
        await log.append(
          .warning, "lease renewal failed: \(ReaderErrorText.detail(error))", category: .sync)
      }
    }
  }

  /// Uploads readings as they arrive instead of waiting for the link to be
  /// released, so a hold and a long backfill show up on the server right away.
  /// A failed upload keeps the batch pending for the end of the cycle.
  private func uploadWhileCapturing(_ samples: [GlucoseSample], anchor: BackfillAnchor) async {
    let incoming = samples.filter {
      Self.isUploadable($0, configuration: configuration) && !_sent.contains(Self.key($0))
    }
    _pendingUpload.append(contentsOf: incoming)
    let fresh = Array(Self.dedupeForUpload(_pendingUpload).prefix(2000))
    guard !fresh.isEmpty else {
      _anchor = anchor
      publishSync()
      return
    }
    guard !_sync.uploading else {
      _sync.pending = _pendingUpload.count
      publishSync()
      return
    }
    _sync.uploading = true
    _sync.pending = fresh.count
    publishSync()
    do {
      let receipt = try await host.upload(serial: configuration.serial, samples: fresh)
      let sent = Set(fresh.map(Self.key))
      _sent.formUnion(sent)
      _pendingUpload.removeAll { sent.contains(Self.key($0)) }
      _uploaded += receipt.accepted
      _sync.uploaded += receipt.accepted
      _sync.duplicates += receipt.duplicates
      _sync.lastUploadAt = Date()
      _sync.lastUploadError = nil
      if _pendingUpload.isEmpty { _anchor = anchor }
    } catch {
      _sync.lastUploadError = ReaderErrorText.message(error)
      _pendingUpload = Array(Self.dedupeForUpload(_pendingUpload).prefix(5000))
      await log.append(
        .warning, "upload failed, will retry: \(ReaderErrorText.detail(error))", category: .upload)
    }
    _sync.uploading = false
    _sync.pending = _pendingUpload.count
    publishSync()
  }

  private func publishSync() {
    onSync(_sync, _anchor)
  }

  private static func key(_ sample: GlucoseSample) -> String {
    "\(sample.lifeCount):\(sample.origin.uploadKind)"
  }

  private static func isUploadable(_ sample: GlucoseSample, configuration: Configuration) -> Bool {
    guard sample.lifeCount >= configuration.warmupMinutes else { return false }
    if let wear = configuration.wearDurationMinutes, sample.lifeCount >= wear { return false }
    return true
  }

  private static func dedupeForUpload(_ samples: [GlucoseSample]) -> [GlucoseSample] {
    var seen: Set<String> = []
    var out: [GlucoseSample] = []
    for sample in samples {
      let key = "\(sample.lifeCount):\(sample.origin.uploadKind)"
      if seen.insert(key).inserted { out.append(sample) }
    }
    return out
  }

  private func ingestSnapshot(_ snapshot: ReaderSnapshot) {
    _snapshot = snapshot
    onState(_phase, snapshot)
  }

  private func setPhase(_ phase: EnginePhase) async {
    _phase = phase
    onState(phase, _snapshot)
  }

  private func run() async {
    let policy = configuration.policy
    var attempt = 0
    var rejections = configuration.refusedBefore ? configuration.rejectionLimit - 1 : 0
    var cycles = 0
    while !Task.isCancelled, !_ended {
      if let max = configuration.maxCycles, cycles >= max {
        await setPhase(.idle)
        return
      }
      let report = await runOnce()
      cycles += 1
      if _ended { return }
      if let error = report.error, report.releaseReason == nil {
        if case .waitingForLease(let expiresAt) = _phase {
          let remaining = max(1, TimeInterval(expiresAt) - Date().timeIntervalSince1970)
          let wait = min(policy.maxReconnectBackoff, max(policy.reconnectBackoff, remaining))
          if await sleep(wait) {
            await setPhase(.stopped)
            return
          }
          continue
        }
        if report.keyRejected, !Task.isCancelled {
          rejections += 1
          if rejections >= configuration.rejectionLimit {
            await log.append(
              .error,
              "the sensor refuses the stored key; next attempt in \(Int(configuration.rejectedRetryInterval))s"
            )
            await setPhase(.keyRejected(retryIn: configuration.rejectedRetryInterval))
            if await sleep(configuration.rejectedRetryInterval) {
              await setPhase(.stopped)
              return
            }
            continue
          }
        } else {
          rejections = 0
        }
        attempt += 1
        let delay = policy.failureBackoff(attempt: attempt)
        await setPhase(.retryBackoff(seconds: delay, reason: error))
        if await sleep(delay) {
          await setPhase(.stopped)
          return
        }
        continue
      }
      attempt = 0
      rejections = 0
      let reason = report.releaseReason ?? .linkLost
      let delay = policy.delayAfterRelease(reason: reason)
      if delay > 0 {
        await setPhase(.cooldown(seconds: delay))
        if await sleep(delay) {
          await setPhase(.stopped)
          return
        }
      } else {
        let poll = min(max(configuration.pollInterval, 1), policy.reconnectBackoff)
        await setPhase(.cooldown(seconds: poll))
        if await sleep(poll) {
          await setPhase(.stopped)
          return
        }
      }
    }
    if !_ended { await setPhase(.idle) }
  }

  private func sleep(_ seconds: TimeInterval) async -> Bool {
    guard seconds > 0 else { return Task.isCancelled }
    do {
      try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
      return Task.isCancelled
    } catch {
      return true
    }
  }
}

public struct SensorCaptureRequest: Sendable {
  public let serial: String
  public let activationEpoch: Int64
  public let warmupMinutes: Int
  public let wearDurationMinutes: Int?
  public let policy: CoexistencePolicy
  public let anchor: BackfillAnchor

  public init(
    serial: String, activationEpoch: Int64, warmupMinutes: Int,
    wearDurationMinutes: Int?, policy: CoexistencePolicy, anchor: BackfillAnchor
  ) {
    self.serial = serial
    self.activationEpoch = activationEpoch
    self.warmupMinutes = warmupMinutes
    self.wearDurationMinutes = wearDurationMinutes
    self.policy = policy
    self.anchor = anchor
  }
}

public struct UploadReceipt: Equatable, Sendable {
  public let accepted: Int
  public let duplicates: Int
  public init(accepted: Int, duplicates: Int) {
    self.accepted = accepted
    self.duplicates = duplicates
  }
}

public protocol SensorEngineHost: Sendable {
  func deviceID() -> String
  func acquireLease(serial: String, deviceId: String, ttlSeconds: Int) async throws -> Lease
  func releaseLease(serial: String, deviceId: String) async throws
  func capture(
    sensor: SensorCaptureRequest,
    onSnapshot: @escaping @Sendable (ReaderSnapshot) -> Void
  ) async throws -> SensorEngine.CaptureOutcome
  /// Capture that also hands over decoded samples while the link is up. The
  /// default forwards to the plain capture and reports samples only at the end.
  func capture(
    sensor: SensorCaptureRequest,
    onSnapshot: @escaping @Sendable (ReaderSnapshot) -> Void,
    onSamples: @escaping @Sendable ([GlucoseSample], BackfillAnchor) async -> Void
  ) async throws -> SensorEngine.CaptureOutcome
  func upload(serial: String, samples: [GlucoseSample]) async throws -> UploadReceipt
  func reportEnded(serial: String) async
}

extension SensorEngineHost {
  public func capture(
    sensor: SensorCaptureRequest,
    onSnapshot: @escaping @Sendable (ReaderSnapshot) -> Void,
    onSamples: @escaping @Sendable ([GlucoseSample], BackfillAnchor) async -> Void
  ) async throws -> SensorEngine.CaptureOutcome {
    try await capture(sensor: sensor, onSnapshot: onSnapshot)
  }
}
