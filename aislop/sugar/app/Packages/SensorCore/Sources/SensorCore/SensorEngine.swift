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
  case stopped
  case ended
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

    public init(
      serial: String,
      activationEpoch: Int64,
      warmupMinutes: Int = 60,
      wearDurationMinutes: Int? = nil,
      policy: CoexistencePolicy = .default,
      ttlSeconds: Int = 150,
      maxCycles: Int? = nil,
      pollInterval: TimeInterval = 30
    ) {
      self.serial = serial
      self.activationEpoch = activationEpoch
      self.warmupMinutes = warmupMinutes
      self.wearDurationMinutes = wearDurationMinutes
      self.policy = policy
      self.ttlSeconds = ttlSeconds
      self.maxCycles = maxCycles
      self.pollInterval = pollInterval
    }
  }

  public struct CaptureOutcome: Equatable, Sendable {
    public var samples: [GlucoseSample]
    public var snapshot: ReaderSnapshot
    public var reason: ReleaseReason
    public var ended: Bool

    public init(
      samples: [GlucoseSample], snapshot: ReaderSnapshot, reason: ReleaseReason, ended: Bool = false
    ) {
      self.samples = samples
      self.snapshot = snapshot
      self.reason = reason
      self.ended = ended
    }
  }

  public struct CycleReport: Equatable, Sendable {
    public var captured: Int
    public var uploaded: Int
    public var duplicates: Int
    public var releaseReason: ReleaseReason?
    public var error: String?
    public var ended: Bool

    public init(
      captured: Int = 0, uploaded: Int = 0, duplicates: Int = 0,
      releaseReason: ReleaseReason? = nil, error: String? = nil, ended: Bool = false
    ) {
      self.captured = captured
      self.uploaded = uploaded
      self.duplicates = duplicates
      self.releaseReason = releaseReason
      self.error = error
      self.ended = ended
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

  public init(
    configuration: Configuration,
    host: any SensorEngineHost,
    log: ReaderLog = ReaderLog(),
    onState: @escaping @Sendable (EnginePhase, ReaderSnapshot) -> Void = { _, _ in }
  ) {
    self.configuration = configuration
    self.host = host
    self.log = log
    self.onState = onState
  }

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

  public func runOnce() async -> CycleReport {
    if _ended {
      return CycleReport(error: "Sensor has ended.", ended: true)
    }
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
      await log.append(.warning, "lease failed: \(error.localizedDescription)")
      return CycleReport(error: error.localizedDescription)
    }
    var leaseReleased = false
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
        }
      )
      _snapshot = outcome.snapshot
      await setPhase(.releasingLease)
      try? await host.releaseLease(serial: serial, deviceId: deviceId)
      leaseReleased = true
      var report = CycleReport(releaseReason: outcome.reason)
      if outcome.ended {
        _ended = true
        await host.reportEnded(serial: serial)
        await setPhase(.ended)
        report.error = "The sensor reported that it has ended."
        report.ended = true
        return report
      }
      _pendingUpload.append(
        contentsOf: outcome.samples.filter { Self.isUploadable($0, configuration: configuration) })
      let fresh = Self.dedupeForUpload(_pendingUpload)
      report.captured = fresh.count
      if !fresh.isEmpty {
        await setPhase(.uploading)
        do {
          let receipt = try await host.upload(serial: serial, samples: fresh)
          report.uploaded = receipt.accepted
          report.duplicates = receipt.duplicates
          _uploaded += receipt.accepted
          _anchor.observe(fresh)
          let sent = Set(fresh.map { "\($0.lifeCount):\($0.origin.uploadKind)" })
          _pendingUpload.removeAll { sent.contains("\($0.lifeCount):\($0.origin.uploadKind)") }
        } catch let error as EngineError {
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
          report.error = error.localizedDescription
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
      await log.append(.warning, "cycle failed: \(error.localizedDescription)")
      return CycleReport(error: error.localizedDescription)
    }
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
  func upload(serial: String, samples: [GlucoseSample]) async throws -> UploadReceipt
  func reportEnded(serial: String) async
}
