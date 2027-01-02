import Foundation

/// How the reader shares the sensor's single BLE link with the Protocol app.
public enum CoexistenceMode: String, Codable, Sendable, CaseIterable {
  /// Connect with cached kAuth, capture for a bounded window, write Health,
  /// disconnect, then stay away for `cooldown` so the Protocol app can own the link.
  case connectAndRelease
  /// Keep the link. The Protocol app shows "reconnecting" until the reader stops.
  case hold

  public var title: String {
    switch self {
    case .connectAndRelease: return "Connect and release"
    case .hold: return "Hold the link"
    }
  }
}

public enum ReleaseReason: String, Equatable, Sendable {
  case captureWindowElapsed
  case captureComplete
  case stoppedByUser
  case linkLost
}

public struct CaptureProgress: Equatable, Sendable {
  public var liveSampleCount: Int
  public var historicSampleCount: Int
  public var fastSampleCount: Int
  public var patchStatusReceived: Bool
  public var backfillSent: Bool
  public var handshakeCompleted: Bool
  /// True while a historic backfill is being drained from the sensor. The
  /// link is not released for "capture complete" or the capture window while
  /// this is set (bounded by `CoexistencePolicy.maxBackfillHold`).
  public var backfillDraining: Bool = false
  /// First life count requested by the current historic backfill.
  public var backfillFrom: Int?
  /// Life count the current historic backfill is expected to reach.
  public var backfillTarget: Int?
  /// Highest life count received without a gap since `backfillFrom`.
  public var historicCoveredThrough: Int?
  public var historicPageCount: Int = 0
  /// Historic backfill requests written on this connection (first + resumes).
  public var backfillRequestCount: Int = 0
  /// The backfill conditions were evaluated on this connection (whether or
  /// not a request was needed).
  public var backfillChecked: Bool = false
  /// Set when the drain gave up after repeated silent resume requests.
  public var backfillStalled: Bool = false

  /// 0...1 while a backfill range is known, `nil` otherwise.
  public var backfillFraction: Double? {
    guard let from = backfillFrom, let target = backfillTarget, target > from else { return nil }
    let covered = max(from, min(historicCoveredThrough ?? from, target))
    return Double(covered - from) / Double(target - from)
  }

  public init(
    liveSampleCount: Int = 0,
    historicSampleCount: Int = 0,
    fastSampleCount: Int = 0,
    patchStatusReceived: Bool = false,
    backfillSent: Bool = false,
    handshakeCompleted: Bool = false
  ) {
    self.liveSampleCount = liveSampleCount
    self.historicSampleCount = historicSampleCount
    self.fastSampleCount = fastSampleCount
    self.patchStatusReceived = patchStatusReceived
    self.backfillSent = backfillSent
    self.handshakeCompleted = handshakeCompleted
  }

  public var totalSampleCount: Int { liveSampleCount + historicSampleCount + fastSampleCount }
}

public enum CaptureDecision: Equatable, Sendable {
  case keepHolding
  case release(ReleaseReason)
}

/// Timings for both coexistence modes. The sensor serves one BLE link at a
/// time; the Protocol app retries its own reconnect on a short timer (native
/// `reconnectRetryDelay` is 0.5 s in BSMCoreKit), so a released link is picked
/// up by the app within seconds.
public struct CoexistencePolicy: Equatable, Sendable {
  public var mode: CoexistenceMode
  /// Maximum time the reader holds the link in connect-and-release mode.
  public var captureWindow: TimeInterval
  /// Minimum hold before an early release is allowed, so a patchStatus and
  /// the first backfill page have a chance to arrive.
  public var minimumHold: TimeInterval
  /// Time the reader stays away after a connect-and-release cycle.
  public var cooldown: TimeInterval
  /// Wait after a failed attempt (doubles up to `maxReconnectBackoff`).
  public var reconnectBackoff: TimeInterval
  public var maxReconnectBackoff: TimeInterval
  /// Bounded BLE connect deadline; keep it short so a capture cycle cannot
  /// sit in a pending connect while the Protocol app is trying to reconnect.
  public var connectTimeout: TimeInterval
  /// Scan window when no peripheral identifier is known yet.
  public var scanWindow: TimeInterval
  /// Upper bound on holding the link past the capture window while a historic
  /// backfill is still draining (connect-and-release only).
  public var maxBackfillHold: TimeInterval = 900

  public init(
    mode: CoexistenceMode = .connectAndRelease,
    captureWindow: TimeInterval = 90,
    minimumHold: TimeInterval = 20,
    cooldown: TimeInterval = 180,
    reconnectBackoff: TimeInterval = 3,
    maxReconnectBackoff: TimeInterval = 60,
    connectTimeout: TimeInterval = 30,
    scanWindow: TimeInterval = 20
  ) {
    self.mode = mode
    self.captureWindow = captureWindow
    self.minimumHold = minimumHold
    self.cooldown = cooldown
    self.reconnectBackoff = reconnectBackoff
    self.maxReconnectBackoff = maxReconnectBackoff
    self.connectTimeout = connectTimeout
    self.scanWindow = scanWindow
  }

  public static let `default` = CoexistencePolicy()

  /// Hold mode never auto-releases; the caller stops it or the link drops.
  public func decide(progress: CaptureProgress, elapsed: TimeInterval) -> CaptureDecision {
    switch mode {
    case .hold:
      return .keepHolding
    case .connectAndRelease:
      if progress.backfillDraining, elapsed < max(captureWindow, maxBackfillHold) {
        return .keepHolding
      }
      if elapsed >= captureWindow {
        return .release(.captureWindowElapsed)
      }
      if elapsed >= minimumHold,
        progress.liveSampleCount >= 1,
        progress.historicSampleCount >= 1
      {
        return .release(.captureComplete)
      }
      return .keepHolding
    }
  }

  /// Delay after a failed attempt, before the next connect.
  public func failureBackoff(attempt: Int) -> TimeInterval {
    let exponent = max(0, min(attempt - 1, 10))
    return min(reconnectBackoff * pow(2, Double(exponent)), maxReconnectBackoff)
  }

  /// Delay after a successful capture, before the next connect.
  public func delayAfterRelease(reason: ReleaseReason) -> TimeInterval {
    switch mode {
    case .hold:
      return reconnectBackoff
    case .connectAndRelease:
      switch reason {
      case .captureWindowElapsed, .captureComplete: return cooldown
      case .linkLost: return reconnectBackoff
      case .stoppedByUser: return 0
      }
    }
  }
}
