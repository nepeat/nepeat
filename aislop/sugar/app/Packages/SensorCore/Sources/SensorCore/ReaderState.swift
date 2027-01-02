import Foundation
import ProtocolKit

public enum ReaderPhase: Equatable, Sendable {
  case idle
  case waiting(reason: String, seconds: TimeInterval)
  case scanning
  case connecting
  case handshaking
  case streaming(remaining: TimeInterval?)
  case releasing(ReleaseReason)
  case failed(String)

  public var label: String {
    switch self {
    case .idle: return "Idle"
    case .waiting(let reason, let seconds): return "Waiting \(Int(seconds.rounded()))s (\(reason))"
    case .scanning: return "Scanning for sensor"
    case .connecting: return "Connecting to sensor"
    case .handshaking: return "Pairing handshake"
    case .streaming(let remaining):
      if let remaining { return "Streaming, releasing in \(Int(remaining.rounded()))s" }
      return "Streaming (hold)"
    case .releasing(let reason): return "Releasing link (\(reason.rawValue))"
    case .failed(let message): return "Failed: \(message)"
    }
  }
}

extension PatchStatus {
  /// The sensor will not deliver readings any more: shut down (by its error
  /// code or by patch state 6), failed at insertion, or past its wear time.
  func hasEnded(wearDurationMinutes: Int?) -> Bool {
    isShutdownTerminated || isPatchStateTerminated || isInsertionFailure
      || (wearDurationMinutes.map { Int(currentLifeCount) >= $0 } ?? false)
  }
}

/// Diagnostics decoded from the sensor's patch status and telemetry frames.
/// Contains no credentials. Raw fields remain authoritative; remaining times
/// are estimates from the sensor's reported life count.
public struct SensorTelemetry: Equatable, Sendable {
  public var patchState: Int8?
  public var patchStateDescription: String?
  public var errorData: Int16?
  public var sensorError: String?
  public var sensorAttention: String?
  public var shouldNotifyUser: Bool = false
  public var isShutdownTerminated: Bool = false
  public var isInsertionFailure: Bool = false
  public var patchLifeCount: Int?
  public var currentLifeCountMinutes: Int?
  public var eventData: Int?
  public var analyteBytesHex: String?
  public var stackDisconnectReason: Int8?
  public var appDisconnectReason: Int8?
  public var remainingWarmupMinutes: Int?
  public var remainingWearMinutes: Int?
  public var temperatureCelsius: Double?
  public var rateMgdlPerMinute: Double?
  public var trend: UInt8?
  public var qualityFlag: Bool?
  public var observedAt: Date?
  public var lastStatusText: String?
  public var ended: Bool = false

  public init() {}

  public init(status: PatchStatus, warmupMinutes: Int, wearDurationMinutes: Int?) {
    let lifecycle = status.lifecycle(
      warmupDurationMinutes: warmupMinutes, wearDurationMinutes: wearDurationMinutes)
    patchState = status.patchState
    patchStateDescription = String(describing: status.patchStateKind)
    errorData = status.errorData
    sensorError = String(describing: status.sensorError)
    sensorAttention = String(describing: status.sensorAttention)
    shouldNotifyUser = status.shouldNotifyUser
    isShutdownTerminated = status.isShutdownTerminated
    isInsertionFailure = status.isInsertionFailure
    patchLifeCount = Int(status.lifeCount)
    currentLifeCountMinutes = Int(status.currentLifeCount)
    eventData = status.eventData
    analyteBytesHex = status.analyteBytes?.map { String(format: "%02x", $0) }.joined()
    stackDisconnectReason = status.stackDisconnectReason
    appDisconnectReason = status.appDisconnectReason
    remainingWarmupMinutes = lifecycle.remainingWarmupMinutes
    remainingWearMinutes = lifecycle.remainingWearMinutes
    observedAt = Date()
    lastStatusText =
      "state \(status.patchState) lc \(status.currentLifeCount) error \(status.errorData)"
  }

  public mutating func update(reading: ProtocolRealtimeReading) {
    if let temperature = reading.temperatureCentiCelsius {
      temperatureCelsius = Double(temperature) / 100.0
    }
    if let rate = reading.rateCenti {
      rateMgdlPerMinute = Double(rate) / 100.0
    }
    trend = reading.trend
    qualityFlag = reading.qualityFlag
    observedAt = Date()
  }
}

public struct ReaderSnapshot: Equatable, Sendable {
  public var phase: ReaderPhase = .idle
  public var progress = CaptureProgress()
  public var lastValueMgDL: Int?
  public var lastLifeCount: Int?
  public var lastSampleAt: Date?
  public var lastHealthOutcome: HealthWriteOutcome?
  public var lastPatchStatus: String?
  public var telemetry = SensorTelemetry()
  public var lastStatus: PatchStatus?
  public var lastRealtime: ProtocolRealtimeReading?
  public var lastFastData: ProtocolFastData?
  public var lastClinicalRecord: ClinicalReadingRecord?
  public var cycleCount: Int = 0
  public var peripheralUUID: UUID?
  /// Advertised local name of the connected sensor, when it was found by a
  /// scan. Kept device-local so the next connect can match it; never logged.
  public var peripheralName: String?
  /// What the reader is doing inside the current phase, for the status bar
  /// (for example which scan attempt is running and why).
  public var phaseDetail: String?
  /// Backfill position after everything received so far on this connection.
  public var anchor: BackfillAnchor?

  public init() {}
}
