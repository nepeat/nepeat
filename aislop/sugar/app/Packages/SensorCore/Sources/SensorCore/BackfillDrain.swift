import Foundation
import ProtocolKit

/// Tracks one historic backfill on one connection. CoreBluetooth-free.
///
/// The sensor answers a `historic >= from` request with 14-byte pages (up to
/// six 5-minute values each) in ascending order, and it also pushes the newest
/// page on its own while connected. A plain "highest life count seen" anchor
/// therefore jumps past everything that has not arrived yet as soon as one
/// recent page lands. This type advances coverage only across pages that
/// continue the requested range, asks again from the last covered life count
/// when the stream goes quiet before the target, and gives up (keeping the
/// covered position for the next connection) after repeated silent requests.
public struct BackfillDrain: Equatable, Sendable {
  public enum State: Equatable, Sendable {
    case draining
    case complete
    case stalled
  }

  public enum Action: Equatable, Sendable {
    case none
    /// Write `historic >= from` again to resume the stream.
    case request(from: Int)
    case finished(State)
  }

  public static let sampleSpacing = 5

  public let from: Int
  public let target: Int
  public private(set) var coveredThrough: Int
  public private(set) var pageCount = 0
  public private(set) var requestCount = 1
  public private(set) var state: State = .draining
  public var stallInterval: TimeInterval
  public var maxSilentRequests: Int

  private var lastActivityAt: Date
  private var silentRequests = 0
  private var awaitingFirstPage = true
  private var jumpCandidate: Int?

  /// Plans the historic backfill for a connection, or `nil` when the anchor
  /// already covers what the sensor has committed. Mirrors the conditions of
  /// `PatchControlCommand.sensorBackfillCommands`.
  public static func plan(
    currentLifeCount: Int, anchor: BackfillAnchor, now: Date = Date(),
    stallInterval: TimeInterval = 6, maxSilentRequests: Int = 3
  ) -> BackfillDrain? {
    guard currentLifeCount >= 0 else { return nil }
    let lastHistoric = max(0, anchor.lastHistoricLifeCount ?? 0)
    let target = PatchControlCommand.newestHistoricLifeCount(at: currentLifeCount)
    guard target > lastHistoric else { return nil }
    return BackfillDrain(
      from: max(lastHistoric, sampleSpacing), target: target, coveredThrough: lastHistoric,
      now: now, stallInterval: stallInterval, maxSilentRequests: maxSilentRequests)
  }

  init(
    from: Int, target: Int, coveredThrough: Int, now: Date, stallInterval: TimeInterval,
    maxSilentRequests: Int
  ) {
    self.from = from
    self.target = target
    self.coveredThrough = coveredThrough
    self.lastActivityAt = now
    self.stallInterval = stallInterval
    self.maxSilentRequests = maxSilentRequests
  }

  /// Records a historic page spanning `start...end` (life counts of its first
  /// and last value word, valid or not). Returns true when coverage advanced.
  @discardableResult
  public mutating func ingest(pageStart start: Int, pageEnd end: Int, at now: Date = Date())
    -> Bool
  {
    pageCount += 1
    lastActivityAt = now
    let first = awaitingFirstPage
    awaitingFirstPage = false
    var advanced = false
    if start <= coveredThrough + Self.sampleSpacing {
      jumpCandidate = nil
      if end > coveredThrough {
        coveredThrough = end
        advanced = true
      }
    } else if first {
      // The first page answering a request starts past the covered position.
      // Seen twice in a row for the same start, the sensor has nothing in
      // between, so the hole is accepted instead of being requested forever.
      if jumpCandidate == start {
        jumpCandidate = nil
        coveredThrough = max(coveredThrough, end)
        advanced = true
      } else {
        jumpCandidate = start
      }
    }
    if advanced { silentRequests = 0 }
    if coveredThrough >= target { state = .complete }
    return advanced
  }

  /// Records coverage that arrived outside a page, with a realtime reading, so
  /// a stalled backfill ends when its missing point comes in late.
  public mutating func cover(through lifeCount: Int) {
    coveredThrough = max(coveredThrough, lifeCount)
    if coveredThrough >= target { state = .complete }
  }

  /// Call about once a second while connected.
  public mutating func tick(at now: Date = Date()) -> Action {
    guard state == .draining else { return .none }
    guard now.timeIntervalSince(lastActivityAt) >= stallInterval else { return .none }
    if silentRequests >= maxSilentRequests {
      state = .stalled
      return .finished(.stalled)
    }
    silentRequests += 1
    requestCount += 1
    awaitingFirstPage = true
    lastActivityAt = now
    return .request(from: max(coveredThrough, Self.sampleSpacing))
  }
}
