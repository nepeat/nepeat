import Foundation

/// Sensor minutes (life counts) that arrived, as sorted ranges, so a whole
/// wear stays a handful of numbers.
public struct MinuteLedger: Codable, Equatable, Sendable {
  public private(set) var ranges: [ClosedRange<Int>] = []

  public init() {}

  public func contains(_ minute: Int) -> Bool {
    ranges.contains { $0.contains(minute) }
  }

  public mutating func insert(_ minute: Int) {
    guard !contains(minute) else { return }
    let index = ranges.firstIndex { $0.lowerBound > minute } ?? ranges.count
    ranges.insert(minute...minute, at: index)
    if index + 1 < ranges.count, ranges[index + 1].lowerBound == minute + 1 {
      ranges[index] = minute...ranges[index + 1].upperBound
      ranges.remove(at: index + 1)
    }
    if index > 0, ranges[index - 1].upperBound == minute - 1 {
      ranges[index - 1] = ranges[index - 1].lowerBound...ranges[index].upperBound
      ranges.remove(at: index)
    }
  }

  /// Minutes of `span` that never arrived.
  public func missing(in span: ClosedRange<Int>) -> Int {
    span.count
      - ranges.reduce(0) { total, range in
        let low = max(range.lowerBound, span.lowerBound)
        let high = min(range.upperBound, span.upperBound)
        return total + max(0, high - low + 1)
      }
  }
}

/// How well the link holds, for the diagnostics line. Survives relaunches.
public struct LinkDiagnostics: Codable, Equatable, Sendable {
  /// `nil` while there is no link.
  public var connectedSince: Date?
  public var lastReadingAt: Date?
  public private(set) var reconnects = 0
  /// Longest time today between a reading's arrival and its upload.
  public private(set) var slowestUpload: TimeInterval = 0
  public private(set) var minutes = MinuteLedger()
  private var day: Date?
  private var hadLink = false
  private var firstMinute: Int?
  private var lastMinute: Int?

  public init() {}

  public mutating func connected(at now: Date, resumed: Bool = false, calendar: Calendar = .current) {
    roll(to: now, calendar: calendar)
    if hadLink, !resumed { reconnects += 1 }
    hadLink = true
  }

  public mutating func received(minute: Int, at now: Date, live: Bool, calendar: Calendar = .current) {
    roll(to: now, calendar: calendar)
    minutes.insert(minute)
    guard live else { return }
    lastReadingAt = now
    if firstMinute == nil { firstMinute = minute }
    lastMinute = max(lastMinute ?? minute, minute)
  }

  public mutating func uploaded(after wait: TimeInterval, at now: Date, calendar: Calendar = .current) {
    roll(to: now, calendar: calendar)
    slowestUpload = max(slowestUpload, wait)
  }

  /// The person stopped the reader; the next link is a start, not a reconnect.
  public mutating func stopped() {
    connectedSince = nil
    hadLink = false
  }

  public func reconnectsToday(at now: Date, calendar: Calendar = .current) -> Int {
    isToday(now, calendar) ? reconnects : 0
  }

  /// Minutes without a reading between today's first and newest one.
  public func missedToday(at now: Date, calendar: Calendar = .current) -> Int {
    guard isToday(now, calendar), let firstMinute, let lastMinute, lastMinute >= firstMinute else {
      return 0
    }
    return minutes.missing(in: firstMinute...lastMinute)
  }

  private func isToday(_ now: Date, _ calendar: Calendar) -> Bool {
    day.map { calendar.isDate($0, inSameDayAs: now) } ?? false
  }

  private mutating func roll(to now: Date, calendar: Calendar) {
    guard !isToday(now, calendar) else { return }
    day = now
    reconnects = 0
    slowestUpload = 0
    // A gap across midnight belongs to the new day.
    firstMinute = lastMinute.map { $0 + 1 }
  }
}
