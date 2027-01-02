import Foundation

/// Target glucose range, in mg/dL, chosen in Settings.
struct TargetRange: Equatable {
  var low: Double = 70
  var high: Double = 180

  static let lowKey = "targetLow"
  static let highKey = "targetHigh"
  static let bounds: ClosedRange<Double> = 40...400
  static let minimumGap: Double = 20

  static func load(from defaults: UserDefaults) -> TargetRange {
    var range = TargetRange()
    if let low = defaults.object(forKey: lowKey) as? Double { range.low = low }
    if let high = defaults.object(forKey: highKey) as? Double { range.high = high }
    return range.valid ? range : TargetRange()
  }

  func save(to defaults: UserDefaults) {
    defaults.set(low, forKey: Self.lowKey)
    defaults.set(high, forKey: Self.highKey)
  }

  var valid: Bool {
    Self.bounds.contains(low) && Self.bounds.contains(high) && high - low >= Self.minimumGap
  }

  func settingLow(_ value: Double) -> TargetRange {
    let clamped = min(max(value, Self.bounds.lowerBound), high - Self.minimumGap)
    return TargetRange(low: clamped, high: high)
  }

  func settingHigh(_ value: Double) -> TargetRange {
    let clamped = max(min(value, Self.bounds.upperBound), low + Self.minimumGap)
    return TargetRange(low: low, high: clamped)
  }
}

enum GlucoseLevel: Equatable {
  case normal, low, high

  var word: String? {
    switch self {
    case .normal: nil
    case .low: "Low"
    case .high: "High"
    }
  }
}

/// Glucose trend from the change between the latest reading and the one
/// four to ten minutes before it, in mg/dL per minute.
struct Trend: Equatable {
  let symbol: String
  let word: String

  static let fastRate = 2.0
  static let movingRate = 1.0

  static func between(latest: Reading, previous: Reading) -> Trend? {
    let minutes = Double(latest.measuredAt - previous.measuredAt) / 60
    guard minutes > 0 else { return nil }
    let rate = (latest.valueMgdl - previous.valueMgdl) / minutes
    switch rate {
    case fastRate...: return Trend(symbol: "chevron.up.2", word: "Rising fast")
    case movingRate..<fastRate: return Trend(symbol: "arrow.up.right", word: "Rising")
    case ...(-fastRate): return Trend(symbol: "chevron.down.2", word: "Falling fast")
    case ...(-movingRate): return Trend(symbol: "arrow.down.right", word: "Falling")
    default: return Trend(symbol: "arrow.right", word: "Steady")
    }
  }
}

/// What the dashboard headline shows. An old reading must not look like a
/// healthy current number: it greys out from 6 minutes, drops the trend after
/// 10 minutes, and becomes an em dash with the last value from 15 minutes.
/// Warmup, ended and expired sensors show their state where the number is.
struct ReadingDisplay: Equatable {
  enum Kind: Equatable { case current, aging, old, status }

  let kind: Kind
  let headline: String
  let level: GlucoseLevel
  let trend: Trend?
  /// Beside the number: the unit, or the age once the reading is ageing.
  let slot: String?
  /// Under a status headline: the remaining time.
  let detail: String?
  /// Top-right age label while the reading is current.
  let age: String?
  /// Under the em dash for an old reading.
  let caption: String?
  let accessibility: String

  static let agingMinutes = 6
  static let oldMinutes = 15
  static let trendCutoffMinutes = 10

  static func ageText(minutes: Int) -> String {
    if minutes < 1 { return "Just now" }
    if minutes < 60 { return "\(minutes) min ago" }
    if minutes < 1440 {
      let hours = minutes / 60
      return "\(hours) hr ago"
    }
    let days = minutes / 1440
    return days == 1 ? "1 day ago" : "\(days) days ago"
  }

  static func make(
    sensor: Sensor?, latest: Reading?, now: Int, range: TargetRange, trend: Trend?
  ) -> ReadingDisplay? {
    guard let sensor else { return nil }
    let phase = sensor.phase(at: now)
    guard case .active = phase else {
      return status(phase)
    }
    guard let latest else {
      return ReadingDisplay(
        kind: .status, headline: "No reading yet", level: .normal, trend: nil, slot: nil,
        detail: nil, age: nil, caption: nil, accessibility: "No reading yet")
    }
    return reading(latest, now: now, range: range, trend: trend)
  }

  static func status(_ phase: WearPhase) -> ReadingDisplay {
    switch phase {
    case .pending:
      return ReadingDisplay(
        kind: .status, headline: "Not started", level: .normal, trend: nil, slot: nil,
        detail: nil, age: nil, caption: nil, accessibility: "Not started")
    case .warming(let minutes):
      let detail = "\(minutes) min left"
      return ReadingDisplay(
        kind: .status, headline: "Warming up", level: .normal, trend: nil, slot: nil,
        detail: detail, age: nil, caption: nil, accessibility: "Warming up, \(detail)")
    case .expired:
      return ReadingDisplay(
        kind: .status, headline: "Wear complete", level: .normal, trend: nil, slot: nil,
        detail: nil, age: nil, caption: nil, accessibility: "Wear complete")
    case .ended:
      return ReadingDisplay(
        kind: .status, headline: "Sensor ended", level: .normal, trend: nil, slot: nil,
        detail: nil, age: nil, caption: nil, accessibility: "Sensor ended")
    case .active:
      return ReadingDisplay(
        kind: .status, headline: "No reading yet", level: .normal, trend: nil, slot: nil,
        detail: nil, age: nil, caption: nil, accessibility: "No reading yet")
    }
  }

  static func reading(
    _ latest: Reading, now: Int, range: TargetRange, trend: Trend?
  ) -> ReadingDisplay {
    let minutes = max(0, (now - latest.measuredAt) / 60)
    let level: GlucoseLevel =
      latest.valueMgdl < range.low ? .low : latest.valueMgdl > range.high ? .high : .normal
    let age = ageText(minutes: minutes)
    var spoken = ["\(latest.displayValue) milligrams per decilitre"]
    if let word = level.word { spoken.append(word.lowercased()) }
    if minutes >= oldMinutes {
      return ReadingDisplay(
        kind: .old, headline: "—", level: .normal, trend: nil, slot: nil, detail: nil, age: nil,
        caption: "Last \(latest.displayValue) · \(age)",
        accessibility:
          "No current reading. Last \(latest.displayValue) milligrams per decilitre, \(age)")
    }
    if minutes >= agingMinutes {
      let shown = minutes < trendCutoffMinutes ? trend : nil
      if let shown { spoken.append(shown.word.lowercased()) }
      spoken.append(age.lowercased())
      return ReadingDisplay(
        kind: .aging, headline: latest.displayValue, level: level, trend: shown, slot: age,
        detail: nil, age: nil, caption: nil, accessibility: spoken.joined(separator: ", "))
    }
    if let trend { spoken.append(trend.word.lowercased()) }
    spoken.append(age.lowercased())
    return ReadingDisplay(
      kind: .current, headline: latest.displayValue, level: level, trend: trend, slot: "mg/dL",
      detail: nil, age: age, caption: nil, accessibility: spoken.joined(separator: ", "))
  }
}

/// Clears a sensor's pending reminder once, when the sensor turns ended,
/// instead of on every refresh.
struct ReminderCleanup {
  private(set) var cleared: Set<String> = []

  mutating func newlyEnded(_ sensors: [Sensor]) -> [String] {
    let fresh = sensors.filter { $0.state == "ended" }.map(\.reminderID).filter {
      !cleared.contains($0)
    }
    cleared.formUnion(fresh)
    return fresh
  }

  mutating func markCleared(_ id: String) {
    cleared.insert(id)
  }

  mutating func forgetAll() {
    cleared = []
  }
}

/// Plain words for anything that can go wrong in front of the person.
enum PlainError {
  static func message(for error: Error) -> String {
    if let failure = error as? API.APIError {
      if failure.isUnauthorized { return "Signed out" }
      if failure.code == "not_found" || failure.code == "http_404" { return "Not found" }
      if failure.code == "http_429" || failure.code == "rate_limited" {
        return "Too many requests. Try again soon."
      }
      if failure.code == "exists" { return "This sensor is already added." }
      if failure.code == "invalid_request" { return "Check the sensor details." }
      return "Server error"
    }
    if error is URLError { return "Can't reach the server" }
    if let problem = error as? Problem {
      return problem.errorDescription ?? "Something went wrong"
    }
    return "Something went wrong"
  }

  /// The one line above saved readings when a refresh failed.
  static func savedDataMessage(for error: Error) -> String {
    error is URLError ? "Offline · saved data" : message(for: error)
  }

  static func reminderMessage(for error: Error) -> String {
    if let problem = error as? Problem { return problem.errorDescription ?? "Reminder not set" }
    return "Allow notifications in Settings to set a reminder."
  }
}

/// Short date labels for sensor cards: "Dec 27", "Jan 10", "2 min ago".
enum FriendlyDate {
  static func day(_ timestamp: Int) -> String {
    Date(timeIntervalSince1970: Double(timestamp)).formatted(.dateTime.month(.abbreviated).day())
  }

  static func day(_ date: Date) -> String {
    date.formatted(.dateTime.month(.abbreviated).day())
  }

  static func ago(_ timestamp: Int, now: Int) -> String {
    ReadingDisplay.ageText(minutes: max(0, (now - timestamp) / 60))
  }
}
