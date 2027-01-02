import HealthKit
import SensorCore
import SwiftUI
import UserNotifications

/// HealthKit does not report write-only permission through
/// `authorizationStatus(for:)`, so the visible state is derived from
/// whether the permission request was presented plus the outcome of the
/// last save attempt. A successful save is the only proof of write access.
enum HealthAccess {
  enum State: Equatable {
    case needsRequest, allowed, writing, denied, unavailable
  }

  static func state(available: Bool, asked: Bool, saveSucceeded: Bool, saveDenied: Bool) -> State {
    guard available else { return .unavailable }
    if saveSucceeded { return .writing }
    if saveDenied { return .denied }
    return asked ? .allowed : .needsRequest
  }

  static func title(_ state: State) -> String {
    switch state {
    case .needsRequest: "Not connected"
    case .allowed: "On"
    case .writing: "Synced"
    case .denied: "Off"
    case .unavailable: "Health unavailable"
    }
  }

  /// The row's second line: "Synced 2:51 AM" once a write has succeeded,
  /// otherwise the plain state.
  static func status(_ state: State, syncedAt: Date?) -> String {
    if state == .writing, let syncedAt {
      return "Synced " + syncedAt.formatted(date: .omitted, time: .shortened)
    }
    return title(state)
  }

  /// The Apple Health card sits on the dashboard only when writes are
  /// denied; every other state lives in Settings.
  static func showsOnDashboard(_ state: State) -> Bool {
    state == .denied
  }
}

@MainActor @Observable final class Model {
  /// API factory; tests swap in a mock-transport session.
  nonisolated(unsafe) static var api: (Server) -> API = { API(server: $0) }
  /// Device credential storage; tests swap in an in-memory store.
  nonisolated(unsafe) static var credentials: ServerCredentialStore = KeychainServerCredentials()
  var server = Model.credentials.load()
  #if targetEnvironment(simulator)
    var demo = Model.defaults.object(forKey: "demo") as? Bool ?? true
  #else
    let demo = false
  #endif
  var tab = Int(ProcessInfo.processInfo.environment["SUGAR_TAB"] ?? "") ?? 0
  /// Set to open the pairing sheet of the Sensors tab from another tab.
  var pairingRequested = false
  var sensors: [Sensor] = []
  var selected = "" {
    didSet {
      guard !demo, oldValue != selected, !selected.isEmpty else { return }
      Model.defaults.set(selected, forKey: Model.selectedKey)
    }
  }
  var sensor: Sensor? { sensors.first { $0.id == selected } }
  static let selectedKey = "sugarSelected"
  var range = TargetRange.load(from: Model.defaults)
  private var reminders = ReminderCleanup()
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
  private var savedHealth = false
  private var healthDenied = false
  private var healthAsked: Bool {
    get { UserDefaults.standard.bool(forKey: "healthAsked") }
    set { UserDefaults.standard.set(newValue, forKey: "healthAsked") }
  }
  var healthStatus = "Not connected"
  var healthState = HealthAccess.State.needsRequest
  private var healthSyncedAt: Date?
  var offline = false
  init() {
    accountID = Model.defaults.string(forKey: Model.accountIDKey) ?? ""
    if let data = Model.defaults.data(forKey: "sugarUser") {
      user = try? JSONDecoder().decode(DeviceSignIn.User.self, from: data)
      if let remote = user?.accountId, !remote.isEmpty { accountID = remote }
    }
  }
  var user: DeviceSignIn.User? {
    didSet {
      guard oldValue != user else { return }
      if let encoded = try? JSONEncoder().encode(user) {
        Model.defaults.set(encoded, forKey: "sugarUser")
      } else {
        Model.defaults.removeObject(forKey: "sugarUser")
      }
      if let accountId = user?.accountId, accountId != accountID {
        accountID = accountId
      }
    }
  }

  /// The user's Lingo account ID as last synced with the server, cached in
  /// UserDefaults so Settings, pairing, and manual registration keep working
  /// offline. The server value wins on every successful `GET /me`.
  var accountID: String {
    didSet {
      guard oldValue != accountID else { return }
      Model.defaults.set(accountID, forKey: Model.accountIDKey)
      accountIDRevision = UUID()
    }
  }
  var accountIDSave = AccountIDSaveState.idle
  private(set) var accountIDRevision = UUID()
  private var accountIDTask: Task<Void, Never>?
  private var accountIDGeneration = 0
  /// The account ID last confirmed by the server; `accountIDHasSynced`
  /// separates "server has none" from "never synced".
  private var accountIDSynced: String?
  private var accountIDHasSynced = false
  static let accountIDKey = "sugarAccountID"

  /// The account ID to pair with, or the reason pairing is blocked.
  var pairingAccountID: Result<String, Problem> {
    let text = AccountIDRule.normalize(accountID)
    if let message = AccountIDRule.pairingGate(text) {
      return .failure(Problem(message))
    }
    return .success(text)
  }

  /// Loads `GET /me` and adopts the server's account ID (the web account page
  /// writes the same field). Offline, the cached value stays in place.
  func syncAccountID() async {
    guard !demo, let server else { return }
    // A local edit made offline is pushed instead of being overwritten.
    if case .pending = accountIDSave {
      await saveAccountID(accountID)
      return
    }
    let fetched: DeviceSignIn.User
    do {
      fetched = try await Model.api(server).me()
    } catch {
      if handleUnauthorized(error) { return }
      return
    }
    guard self.server != nil else { return }
    // The server wins over the local cache, except while a local edit is
    // still being saved.
    if case .saving = accountIDSave {
      if let current = user, current.accountId == fetched.accountId, current != fetched {
        user = fetched
      }
      return
    }
    if user != fetched { user = fetched }
    accountIDSynced = fetched.accountId
    accountIDHasSynced = true
    let remote = fetched.accountId ?? ""
    if remote != accountID {
      accountID = remote
    } else if case .failed = accountIDSave {
      accountIDSave = .idle
    }
  }

  /// Saves a locally edited account ID with `PATCH /me { accountId }`.
  func saveAccountID(_ raw: String) async {
    let value = AccountIDRule.normalize(raw)
    guard AccountIDRule.isValid(value) else {
      accountIDSave = .failed("Use 4–\(AccountIDRule.maxLength) ASCII characters, or leave it empty.")
      return
    }
    if value != accountID { accountID = value }
    accountIDTask?.cancel()
    guard !demo, let server else {
      accountIDSave = .pending
      return
    }
    // The server already has this value (for example the debounce just saved
    // it and the user pressed return); nothing to send.
    if accountIDHasSynced, accountIDSynced == AccountIDRule.wire(value) {
      accountIDSave = .saved
      return
    }
    accountIDGeneration += 1
    let generation = accountIDGeneration
    accountIDSave = .saving
    do {
      let updated = try await Model.api(server).setAccountID(AccountIDRule.wire(value))
      guard generation == accountIDGeneration, self.server != nil else { return }
      if let current = user, current != updated { user = updated }
      accountIDSynced = updated.accountId
      accountIDHasSynced = true
      if let remote = updated.accountId, remote != accountID { accountID = remote }
      accountIDSave = .saved
    } catch {
      guard generation == accountIDGeneration else { return }
      if handleUnauthorized(error) { return }
      accountIDSave = .failed(error.localizedDescription)
    }
  }

  /// Debounced save for the Settings field.
  func queueAccountIDSave(_ raw: String) {
    accountIDTask?.cancel()
    let value = AccountIDRule.normalize(raw)
    guard value != accountID else { return }
    guard AccountIDRule.isValid(value) else {
      accountIDSave = .failed("Use 4–\(AccountIDRule.maxLength) ASCII characters, or leave it empty.")
      return
    }
    accountIDGeneration += 1
    accountIDSave = .saving
    accountIDTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(600))
      guard !Task.isCancelled else { return }
      await self?.saveAccountID(value)
    }
  }

  /// Set when the device credential is missing, expired or rejected; the UI
  /// prompts for device sign-in and Settings keeps the server address.
  var signInPrompt: String?
  var serverAddress: String {
    get { Model.defaults.string(forKey: "sugarServerAddress") ?? "" }
    set { Model.defaults.set(newValue, forKey: "sugarServerAddress") }
  }
  /// Where the signed-in user and server address are cached; tests swap in a
  /// scratch suite.
  nonisolated(unsafe) static var defaults: UserDefaults = .standard
  var polling = PollSchedule()
  var reminderStatus: String?
  var ending = false

  /// Stores the device credential minted by device sign-in and switches the
  /// app to the signed-in server.
  func signedIn(server: Server, user: DeviceSignIn.User) throws {
    Task { await AppLog.shared.protect([server.token]) }
    AppLog.note(.signIn, "signed in")
    try Model.credentials.save(server)
    serverAddress = server.address
    self.server = server
    self.user = user
    signInPrompt = nil
    reset(clearSensors: true)
  }

  /// Clears the device credential on explicit sign-out.
  func signOut() {
    AppLog.note(.signIn, "signed out")
    if let address = server?.address, !address.isEmpty { serverAddress = address }
    Model.credentials.clear()
    server = nil
    user = nil
    signInPrompt = nil
    reset(clearSensors: true)
  }

  /// Clears the device credential and asks for device sign-in again.
  func requireSignIn(
    prompt: String = "Sign in to your server in Settings to see readings."
  ) {
    if let address = server?.address, !address.isEmpty { serverAddress = address }
    Model.credentials.clear()
    server = nil
    user = nil
    signInPrompt = prompt
    reset(clearSensors: true)
  }

  /// Handles a rejected credential on any API call. Returns true when the
  /// error was a 401 and the credential has been cleared. The prompt stays
  /// neutral: a 401 also covers a credential revoked on the server.
  @discardableResult func handleUnauthorized(_ error: Error) -> Bool {
    guard let failure = error as? API.APIError, failure.isUnauthorized else { return false }
    AppLog.note(.signIn, "the server refused the sign-in", level: .error)
    requireSignIn()
    return true
  }

  /// Clears the credential when its recorded expiry has passed.
  @discardableResult func expireCredentialIfNeeded(at timestamp: Int) -> Bool {
    guard let expiresAt = server?.expiresAt, expiresAt <= timestamp else { return false }
    AppLog.note(.signIn, "the sign-in expired", level: .error)
    requireSignIn(prompt: "Your sign-in expired. Sign in again in Settings.")
    return true
  }

  /// True when the app cannot call the server because there is no credential;
  /// the dashboard shows one sign-in panel instead of an error panel.
  var signedOut: Bool { !demo && server == nil }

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
      reminderStatus = "Reminder set for \(sensor.endDate.formatted(date: .abbreviated, time: .omitted))."
    } catch { reminderStatus = PlainError.reminderMessage(for: error) }
  }

  func markEnded(_ sensor: Sensor) async {
    guard !demo, let server, !ending else { return }
    ending = true
    defer { ending = false }
    do {
      let updated = try await Model.api(server).end(sensor.serial)
      guard updated.state == "ended" else { throw Problem("The server did not end this sensor.") }
      reminders.markCleared(sensor.reminderID)
      Model.clearPendingReminders([sensor.reminderID])
      reset()
    } catch {
      if handleUnauthorized(error) { return }
      self.error = PlainError.message(for: error)
    }
  }

  /// Removes pending reminder requests away from the main actor.
  nonisolated static func clearPendingReminders(_ identifiers: [String]) {
    Task.detached(priority: .utility) {
      UNUserNotificationCenter.current().removePendingNotificationRequests(
        withIdentifiers: identifiers)
    }
  }

  var trend: Trend? {
    guard let latest,
      let previous = summary?.readings.last(where: {
        (240...600).contains(latest.measuredAt - $0.measuredAt)
      })
    else { return nil }
    return Trend.between(latest: latest, previous: previous)
  }

  func setRange(_ new: TargetRange) {
    guard new.valid, new != range else { return }
    range = new
    new.save(to: Model.defaults)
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
      savedHealth = false
      healthDenied = false
      healthStatus = "Not connected"
      healthSyncedAt = nil
      offline = false
      reminders.forgetAll()
    }
  }

  func refresh() async {
    let id = UUID()
    request = id
    loading = true
    defer { if id == request { loading = false } }
    let timestamp = Int(Date().timeIntervalSince1970)
    if expireCredentialIfNeeded(at: timestamp) { return }
    do {
      let result: Summary
      let current: Reading?
      if demo {
        sensors = Self.demoSensors(now: timestamp)
        if !sensors.contains(where: { $0.id == selected }) {
          selected = sensors[0].id
        }
        healthStatus = "Demo • No writes"
        healthState = .unavailable
        guard let sensor else { return }
        let demo = Self.demoSummary(for: sensor, at: timestamp, window: window)
        let display = sensor.filtered(demo, at: timestamp)
        now = timestamp
        summary = display
        if case .active = sensor.phase(at: timestamp) {
          latest = display.readings.last
        } else {
          latest = nil
        }
        points = display.points(window: window, now: timestamp)
        error = nil
        offline = false
        return
      } else {
        healthState = HealthAccess.state(
          available: HKHealthStore.isHealthDataAvailable(),
          asked: healthAsked, saveSucceeded: savedHealth, saveDenied: healthDenied)
        healthStatus = HealthAccess.status(healthState, syncedAt: healthSyncedAt)
        guard let server else {
          error = nil
          return
        }
        // Pull the account ID edited on the web account page and push any
        // local edit queued while offline.
        await syncAccountID()
        guard self.server != nil else { return }
        let api = Model.api(server)
        let list: [Sensor]
        do {
          list = try await api.sensors()
          offline = false
        } catch {
          if id != request || Task.isCancelled { return }
          if handleUnauthorized(error) { return }
          // Offline: serve the local mirror and keep the queued uploads.
          let cached = await LocalStore.shared.loadSensors()
          guard id == request else { return }
          guard !cached.isEmpty else { throw error }
          adoptSensors(cached, at: timestamp)
          await serveOffline(window: window, at: timestamp)
          guard id == request else { return }
          self.error = PlainError.savedDataMessage(for: error)
          polling.record(success: false)
          return
        }
        await LocalStore.shared.saveSensors(list)
        guard id == request else { return }
        adoptSensors(list, at: timestamp)
        guard !selected.isEmpty else {
          await flushQueue(api: api)
          polling.record(success: true)
          error = nil
          return
        }
        let serial = selected
        let period = window
        offline = false
        let graphResult: Summary
        let liveReading: Reading?
        do {
          async let graph = api.summary(serial, period)
          async let live = api.latest(serial)
          (graphResult, liveReading) = try await (graph, live)
        } catch {
          if id != request || Task.isCancelled { return }
          if handleUnauthorized(error) { return }
          await serveOffline(window: window, at: timestamp)
          guard id == request else { return }
          self.error = PlainError.savedDataMessage(for: error)
          polling.record(success: false)
          return
        }
        result = graphResult
        current = liveReading
        await LocalStore.shared.mergeReadings(graphResult.readings + [liveReading].compactMap { $0 })
        await flushQueue(api: api)
        guard id == request, let sensor else { return }
        polling.record(success: true)
        // The reply can hold a reading newer than the start of this refresh.
        let timestamp = Int(Date().timeIntervalSince1970)
        now = timestamp
        let display = sensor.filtered(result, at: timestamp)
        summary = display
        if case .active = sensor.phase(at: timestamp) {
          latest =
            current.flatMap { sensor.accepts($0, at: timestamp) ? $0 : nil }
            ?? display.readings.last
        } else {
          latest = nil
        }
        points = display.points(window: window, now: timestamp)
        error = nil
        if healthState != .denied, healthState != .unavailable {
          do {
            let all =
              window == .fortnight
              ? result : try await api.summary(selected, .fortnight)
            guard request == id else { return }
            let fresh = Reading.unique(
              (all.readings + [current].compactMap { $0 }).filter {
                sensor.accepts($0, at: timestamp) && !saved.contains($0.id)
              })
            if !fresh.isEmpty {
              for start in stride(from: 0, to: fresh.count, by: 500) {
                let batch = fresh[start..<min(start + 500, fresh.count)]
                try await health.save(batch.map(\.sample))
                AppLog.note(.health, "saved \(batch.count) reading(s) to Apple Health", level: .info)
                guard request == id else { return }
                saved.formUnion(batch.map(\.id))
              }
              savedHealth = true
              healthDenied = false
            }
            healthState = HealthAccess.state(
              available: true, asked: healthAsked, saveSucceeded: savedHealth,
              saveDenied: healthDenied)
            healthSyncedAt = savedHealth ? Date() : nil
            healthStatus = HealthAccess.status(healthState, syncedAt: healthSyncedAt)
          } catch {
            if request == id {
              if handleUnauthorized(error) { return }
              markDenied(error)
              AppLog.note(
                .health, "saving to Apple Health failed: \(ReaderErrorText.detail(error))", level: .error)
              healthState = HealthAccess.state(
                available: true, asked: healthAsked, saveSucceeded: false,
                saveDenied: healthDenied)
              healthStatus = HealthAccess.status(healthState, syncedAt: healthSyncedAt)
            }
          }
        }
      }
    } catch {
      if request == id && !Task.isCancelled {
        if handleUnauthorized(error) { return }
        polling.record(success: false)
        self.error = PlainError.message(for: error)
      }
    }
  }

  /// Installs the sensor list and restores the selected sensor (the last
  /// selection when it still exists, otherwise the active one). Reminder
  /// cleanup runs once per sensor turning ended, away from the main actor.
  private func adoptSensors(_ list: [Sensor], at timestamp: Int) {
    sensors = list
    let ended = reminders.newlyEnded(list)
    if !ended.isEmpty { Model.clearPendingReminders(ended) }
    if sensor == nil {
      let remembered = Model.defaults.string(forKey: Model.selectedKey) ?? ""
      if list.contains(where: { $0.id == remembered }) {
        selected = remembered
      } else {
        selected = list.first(where: { $0.state == "active" })?.id ?? list.first?.id ?? ""
      }
      latest = nil
      summary = nil
      points = []
    }
    now = timestamp
  }

  /// Demo sensors cover every dashboard state: fresh, warmup, stale, low,
  /// high and ended. Serials and readings are invented.
  nonisolated static func demoSensors(now: Int) -> [Sensor] {
    [
      Sensor(
        serial: "SG-2048", label: "Daily sensor", activationTime: now - 604_800,
        state: "active", lastReadingAt: now),
      Sensor(
        serial: "SG-4096", label: "New sensor", activationTime: now - 20 * 60,
        state: "active", lastReadingAt: nil),
      Sensor(
        serial: "SG-3072", label: "Old reading", activationTime: now - 5 * 86400,
        state: "active", lastReadingAt: now - 47 * 60),
      Sensor(
        serial: "SG-3073", label: "Low reading", activationTime: now - 3 * 86400,
        state: "active", lastReadingAt: now),
      Sensor(
        serial: "SG-3074", label: "High reading", activationTime: now - 3 * 86400,
        state: "active", lastReadingAt: now),
      Sensor(
        serial: "SG-1024", label: "Previous sensor", activationTime: now - 2_419_200,
        state: "ended", lastReadingAt: now - 1_209_600),
    ]
  }

  nonisolated static func demoPattern(for serial: String) -> DemoPattern {
    switch serial {
    case "SG-3072": .stale
    case "SG-3073": .low
    case "SG-3074": .high
    case "SG-4096", "SG-1024": .none
    default: .normal
    }
  }

  nonisolated static func demoSummary(for sensor: Sensor, at now: Int, window: Window) -> Summary {
    let pattern = demoPattern(for: sensor.serial)
    let end = pattern == .stale ? now - 47 * 60 : now
    return Summary.makeDemo(
      pattern: pattern, window: window, end: end, now: now,
      activation: sensor.activationTime, serial: sensor.serial)
  }

  func authorize() async {
    guard !demo, HKHealthStore.isHealthDataAvailable() else {
      healthStatus = "Health unavailable"
      return
    }
    do {
      try await health.requestAuthorization(toShare: [type], read: [])
      healthAsked = true
      healthDenied = false
      await refresh()
    } catch {
      healthStatus = "Could not connect"
    }
  }

  private func markDenied(_ error: Error) {
    let ns = error as NSError
    if ns.domain == HKError.errorDomain,
      ns.code == HKError.errorAuthorizationDenied.rawValue
    {
      healthDenied = true
    }
  }

  /// Uploads anything queued while offline and mirrors pending-upload
  /// metadata to the server's `queue` namespace (contract v2 /me/data).
  private func flushQueue(api: API) async {
    _ = await LocalStore.shared.flushAndSync(
      upload: { readings in try await api.upload(readings).accepted },
      put: { namespace, key, value in
        guard let json = try? JSONSerialization.data(withJSONObject: value) else { return }
        _ = try? await api.putData(namespace: namespace, key: key, json: json)
      })
    await EndReportStore.send(api)
  }

  /// Renders the graph from the local mirror (cached readings plus queued
  /// offline captures) while the server is unreachable.
  private func serveOffline(window: Window, at timestamp: Int) async {
    let id = request
    offline = true
    now = timestamp
    guard let sensor else { return }
    let cached = await LocalStore.shared.loadReadings()[sensor.serial] ?? []
    let queued = await LocalStore.shared.pendingReadings().filter { $0.sensorSerial == sensor.serial }
    guard id == request else { return }
    let all = Reading.unique(cached + queued)
    let display = OfflineSummary.make(
      readings: all, window: window, now: timestamp,
      warmup: sensor.warmup, duration: sensor.duration, activation: sensor.activationTime)
    summary = display
    if case .active = sensor.phase(at: timestamp) {
      latest = display.readings.last
    } else {
      latest = nil
    }
    points = display.points(window: window, now: timestamp)
  }
}
