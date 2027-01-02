import HealthKit
import SwiftUI
import UserNotifications

@MainActor @Observable final class Model {
  var server = Server.load()
  #if targetEnvironment(simulator)
    var demo = UserDefaults.standard.object(forKey: "demo") as? Bool ?? true
  #else
    let demo = false
  #endif
  var tab = Int(ProcessInfo.processInfo.environment["SUGAR_TAB"] ?? "") ?? 0
  var sensors: [Sensor] = []
  var selected = ""
  var sensor: Sensor? { sensors.first { $0.id == selected } }
  var window = Window.six
  var summary: Summary?
  var latest: Reading?
  var points: [Reading] = []
  var now = Int(Date().timeIntervalSince1970)
  var error: String?
  var loading = false
  var revision = UUID()
  private var request = UUID()
  private let health = HKHealthStore()
  private let type = HKQuantityType(.bloodGlucose)
  private var saved: Set<String> = []
  var healthStatus = "Not connected"
  var authorized = false
  var polling = PollSchedule()
  var reminderStatus: String?
  var ending = false

  func scheduleReminder(for sensor: Sensor) async {
    guard !demo else { return }
    let center = UNUserNotificationCenter.current()
    do {
      guard try await center.requestAuthorization(options: [.alert]),
        let reminder = sensor.reminder(at: .now)
      else {
        throw Problem("Check notification permission and the estimated end date.")
      }
      try await center.add(reminder)
      reminderStatus = "Reminder set for \(sensor.endDate.formatted())."
    } catch { reminderStatus = error.localizedDescription }
  }

  func markEnded(_ sensor: Sensor) async {
    guard !demo, let server, !ending else { return }
    ending = true
    defer { ending = false }
    do {
      let updated = try await API(server: server).end(sensor.serial)
      guard updated.state == "ended" else { throw Problem("The server did not end this sensor.") }
      UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [
        sensor.reminderID
      ])
      reset()
    } catch { self.error = error.localizedDescription }
  }

  var trend: (String, String)? {
    guard let latest,
      let previous = summary?.readings.last(where: {
        (240...600).contains(latest.measuredAt - $0.measuredAt)
      })
    else { return nil }
    switch latest.valueMgdl - previous.valueMgdl {
    case 5...: return ("arrow.up.right", "Rising")
    case ...(-5): return ("arrow.down.right", "Falling")
    default: return ("arrow.right", "Steady")
    }
  }

  func reset(clearSensors: Bool = false) {
    request = UUID()
    revision = UUID()
    summary = nil
    points = []
    latest = nil
    error = nil
    reminderStatus = nil
    polling = PollSchedule()
    if clearSensors {
      sensors = []
      selected = ""
      saved = []
      healthStatus = "Not connected"
    }
  }

  func refresh() async {
    let id = UUID()
    request = id
    loading = true
    defer { if id == request { loading = false } }
    let timestamp = Int(Date().timeIntervalSince1970)
    do {
      let result: Summary
      let current: Reading?
      if demo {
        sensors = [
          Sensor(
            serial: "SG-2048", label: "Daily sensor", activationTime: timestamp - 604_800,
            state: "active", lastReadingAt: timestamp),
          Sensor(
            serial: "SG-1024", label: "Previous sensor", activationTime: timestamp - 2_419_200,
            state: "ended", lastReadingAt: timestamp - 1_209_600),
          Sensor(
            serial: "SG-4096", label: "New sensor", activationTime: timestamp - 900,
            state: "active", lastReadingAt: nil),
        ]
        if selected.isEmpty { selected = sensors[0].id }
        healthStatus = "Demo • No writes"
        authorized = false
        result =
          selected == sensors[0].id
          ? .demo(window: window, now: timestamp)
          : Summary(min: nil, max: nil, avg: nil, count: 0, readings: [])
        current = result.readings.last
      } else {
        authorized =
          HKHealthStore.isHealthDataAvailable()
          && health.authorizationStatus(for: type) == .sharingAuthorized
        if !authorized { healthStatus = "Not connected" }
        guard let server else { throw Problem("Add your server in Settings to see readings.") }
        let api = API(server: server)
        let list = try await api.sensors()
        guard id == request else { return }
        sensors = list
        let ended = list.filter { $0.state == "ended" }.map(\.reminderID)
        if !ended.isEmpty {
          UNUserNotificationCenter.current().removePendingNotificationRequests(
            withIdentifiers: ended)
        }
        if sensor == nil {
          selected = list.first(where: { $0.state == "active" })?.id ?? list.first?.id ?? ""
          latest = nil
          summary = nil
          points = []
        }
        guard !selected.isEmpty else {
          polling.record(success: true)
          error = nil
          return
        }
        let serial = selected
        let period = window
        async let graph = api.summary(serial, period)
        async let live = api.latest(serial)
        (result, current) = try await (graph, live)
      }
      guard request == id, let sensor else { return }
      polling.record(success: true)
      now = timestamp
      let display = demo ? result : sensor.filtered(result, at: timestamp)
      summary = display
      if case .active = sensor.phase(at: timestamp) {
        latest = current.flatMap { demo || sensor.accepts($0, at: timestamp) ? $0 : nil }
      } else {
        latest = nil
      }
      points = display.points(window: window, now: timestamp)
      error = nil
      if !demo, authorized, let server {
        do {
          let all =
            window == .fortnight
            ? result : try await API(server: server).summary(selected, .fortnight)
          guard request == id else { return }
          let fresh = Reading.unique(
            (all.readings + [current].compactMap { $0 }).filter {
              sensor.accepts($0, at: timestamp) && !saved.contains($0.id)
            })
          for start in stride(from: 0, to: fresh.count, by: 500) {
            let batch = fresh[start..<min(start + 500, fresh.count)]
            try await health.save(batch.map(\.sample))
            guard request == id else { return }
            saved.formUnion(batch.map(\.id))
          }
          healthStatus = "Synced at " + Date().formatted(date: .omitted, time: .shortened)
        } catch {
          if request == id { healthStatus = "Sync failed: " + error.localizedDescription }
        }
      }
    } catch {
      if request == id && !Task.isCancelled {
        polling.record(success: false)
        self.error = error.localizedDescription
      }
    }
  }

  func authorize() async {
    guard !demo, HKHealthStore.isHealthDataAvailable() else {
      healthStatus = "Health unavailable"
      return
    }
    do {
      try await health.requestAuthorization(toShare: [type], read: [])
      await refresh()
      if !authorized { healthStatus = "Allow writes in Health settings." }
    } catch { healthStatus = error.localizedDescription }
  }
}
