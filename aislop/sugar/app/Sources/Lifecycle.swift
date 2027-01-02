import Foundation
import HealthKit
import UserNotifications

enum WearPhase: Equatable {
  case pending
  case warming(Int)
  case active(Int)
  case expired, ended

  var title: String {
    switch self {
    case .pending: "Not started"
    case .warming(let minutes): "Warming up · \(minutes) min left"
    case .active(let minutes):
      minutes >= 1440
        ? "\(minutes / 1440)d \(minutes % 1440 / 60)h left"
        : "\(minutes / 60)h \(minutes % 60)m left"
    case .expired: "Estimated wear complete"
    case .ended: "Ended"
    }
  }
}

extension Sensor {
  var warmup: Int { (warmupMinutes ?? 0) > 0 ? min(warmupMinutes ?? 60, 1440) : 60 }
  var duration: Int {
    (wearDurationDays ?? 0) > 0 ? min(wearDurationDays ?? 14, 365) * 1440 : 20160
  }
  var endDate: Date { Date(timeIntervalSince1970: Double(activationTime) + Double(duration * 60)) }
  var reminderID: String { "wear.\(serial).\(activationTime)" }

  func phase(at now: Int) -> WearPhase {
    if state == "ended" { return .ended }
    guard now >= activationTime else { return .pending }
    guard Double(now) < endDate.timeIntervalSince1970 else { return .expired }
    let minutes = (now - activationTime) / 60
    if minutes < warmup { return .warming(warmup - minutes) }
    return .active(duration - minutes)
  }

  func accepts(_ reading: Reading, at now: Int) -> Bool {
    reading.sensorSerial == serial && reading.valueMgdl > 0 && reading.measuredAt <= now
      && (warmup..<max(warmup, duration)).contains(reading.lifeCount)
      && Double(reading.measuredAt) >= Double(activationTime) + Double(warmup * 60)
      && reading.date < endDate
  }

  func filtered(_ summary: Summary, at now: Int) -> Summary {
    let rows = Reading.unique(summary.readings.filter { accepts($0, at: now) })
    let values = rows.map { Double($0.valueMgdl) }
    return Summary(
      min: values.min(), max: values.max(),
      avg: rows.isEmpty ? nil : values.reduce(0, +) / Double(rows.count), count: rows.count,
      readings: rows)
  }

  func reminder(at now: Date) -> UNNotificationRequest? {
    let interval = endDate.timeIntervalSince(now)
    guard state == "active", interval >= 1 else { return nil }
    let content = UNMutableNotificationContent()
    content.title = "Estimated wear complete"
    content.body = "Check your sensor’s status in Sugar."
    return UNNotificationRequest(
      identifier: reminderID, content: content,
      trigger: UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false))
  }
}

struct PollSchedule {
  private(set) var delay = 30
  private var nextRetry = 3
  mutating func record(success: Bool) {
    delay = success ? 30 : nextRetry
    nextRetry = success ? 3 : min(60, nextRetry * 2)
  }
}

extension HKError.Code {
  static let errorNotDeterminedClearanceRequired = HKError.Code(rawValue: 6)!
}
