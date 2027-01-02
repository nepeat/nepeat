import Foundation
import Security
import SensorCore
import UIKit

/// Storage, server and background time for `HeldLink`.
final class LiveHeldLinkHost: HeldLinkHost, @unchecked Sendable {
  private let serial: String
  private let api: API
  private let store: LocalStore
  private let application: UIApplication

  private let log: ReaderLog

  @MainActor init(server: Server, serial: String, log: ReaderLog, store: LocalStore = .shared) {
    self.log = log
    self.serial = serial
    self.api = Model.api(server)
    self.store = store
    self.application = .shared
  }

  func lease(ttlSeconds: Int) async -> LeaseResult {
    do {
      let lease = try await api.lease(
        serial, deviceId: DeviceIdentity.current, deviceName: DeviceIdentity.name, ttl: ttlSeconds)
      return .granted(until: Date(timeIntervalSince1970: Double(lease.expiresAt)))
    } catch let error as API.APIError where error.code == "leased" {
      return .denied(until: Date(timeIntervalSince1970: Double(error.holder?.expiresAt ?? 0)))
    } catch let error as API.APIError where error.code == "ended" {
      return .ended
    } catch {
      return .unreachable
    }
  }

  func releaseLease() async {
    try? await api.releaseLease(serial, deviceId: DeviceIdentity.current)
  }

  /// Readings first: if the app ends in between, the sensor is asked for them
  /// again and the server drops the repeats.
  func store(_ samples: [GlucoseSample], anchor: BackfillAnchor) async {
    await store.enqueue(samples.map { Reading($0, serial: serial) })
    BackfillAnchorStore.save(anchor, serial: serial)
  }

  func pendingCount() async -> Int { await store.pendingCount(serial: serial) }

  func upload() async -> UploadResult {
    let api = api
    let report = await store.flushQueue(reader: serial) { readings in
      let receipt = try await api.upload(readings)
      return UploadReceipt(accepted: receipt.accepted, duplicates: receipt.duplicates)
    }
    if report.busy { return .busy }
    if report.closedSensors.contains(serial) { return .ended }
    let pending = await store.pendingCount(serial: serial)
    guard let error = report.error else {
      return .sent(accepted: report.accepted, duplicates: report.duplicates, pending: pending)
    }
    return .failed(reason: ReaderErrorText.message(error), pending: pending)
  }

  func loadSession() async -> SavedLinkSession? { LinkSessionStore.load(serial) }

  func saveSession(_ session: SavedLinkSession?) async {
    LinkSessionStore.save(session, serial: serial)
  }

  func remember(peripheralID: UUID, name: String?) async {
    SensorLinkStore.remember(serial: serial, peripheralUUID: peripheralID, localName: name)
  }

  func reportEnded() async {
    EndReportStore.add(serial)
    await EndReportStore.send(api)
  }

  func beginBackgroundWork(_ name: String) -> @Sendable () -> Void {
    let work = BackgroundWork(application)
    let log = log
    work.begin(name) {
      Task {
        await log.append(.warning, "app: iOS ended the background time for \(name)", category: .app)
      }
    }
    return { work.end() }
  }
}

/// One background task, ended once, by us or when iOS runs out of patience.
private final class BackgroundWork: @unchecked Sendable {
  private let application: UIApplication
  private let lock = NSLock()
  private var id = UIBackgroundTaskIdentifier.invalid
  private var ended = false

  init(_ application: UIApplication) { self.application = application }

  func begin(_ name: String, expired: @escaping @Sendable () -> Void) {
    let id = application.beginBackgroundTask(withName: name) {
      expired()
      self.end()
    }
    lock.withLock {
      if !ended { self.id = id }
    }
    if lock.withLock({ ended }) { application.endBackgroundTask(id) }
  }

  func end() {
    let id = lock.withLock {
      ended = true
      defer { self.id = .invalid }
      return self.id
    }
    if id != .invalid { application.endBackgroundTask(id) }
  }
}

/// Keys of the current link, so that a relaunched app can go on reading it.
/// They open nothing once the link is down and never leave this device.
enum LinkSessionStore {
  private static func query(_ serial: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.nepeat.sugar.link",
      kSecAttrAccount as String: serial,
    ]
  }

  static func load(_ serial: String) -> SavedLinkSession? {
    var query = query(serial)
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data
    else { return nil }
    return try? JSONDecoder().decode(SavedLinkSession.self, from: data)
  }

  static func save(_ session: SavedLinkSession?, serial: String) {
    guard let session, let data = try? JSONEncoder().encode(session) else {
      SecItemDelete(query(serial) as CFDictionary)
      return
    }
    let attributes: [String: Any] = [
      kSecValueData as String: data, kSecAttrAccessible as String: Server.accessibility,
    ]
    if SecItemUpdate(query(serial) as CFDictionary, attributes as CFDictionary)
      == errSecItemNotFound
    {
      SecItemAdd(query(serial).merging(attributes) { _, new in new } as CFDictionary, nil)
    }
  }
}

enum LinkDiagnosticsStore {
  static var defaults: UserDefaults = .standard
  private static func key(_ serial: String) -> String { "linkDiagnostics.\(serial)" }

  static func load(_ serial: String) -> LinkDiagnostics {
    defaults.data(forKey: key(serial)).flatMap {
      try? JSONDecoder().decode(LinkDiagnostics.self, from: $0)
    } ?? LinkDiagnostics()
  }

  static func save(_ diagnostics: LinkDiagnostics, serial: String) {
    defaults.set(try? JSONEncoder().encode(diagnostics), forKey: key(serial))
  }
}

/// Sensors whose end the server has not confirmed. Readings go first, because
/// the server takes none for an ended sensor.
enum EndReportStore {
  static var defaults: UserDefaults = .standard
  private static let key = "endReports"

  static var serials: [String] { defaults.stringArray(forKey: key) ?? [] }

  static func add(_ serial: String) {
    if !serials.contains(serial) { defaults.set(serials + [serial], forKey: key) }
  }

  static func send(_ api: API, store: LocalStore = .shared) async {
    for serial in serials {
      guard await !store.pendingReadings().contains(where: { $0.sensorSerial == serial }) else {
        continue
      }
      do {
        _ = try await api.end(serial)
      } catch let error as API.APIError where ["ended", "not_found"].contains(error.code) {
      } catch {
        continue
      }
      defaults.set(serials.filter { $0 != serial }, forKey: key)
    }
  }
}

extension Reading {
  init(_ sample: GlucoseSample, serial: String) {
    self.init(
      sensorSerial: serial, valueMgdl: Double(sample.valueMgDL),
      measuredAt: Int(sample.measuredAt.timeIntervalSince1970), kind: sample.origin.uploadKind,
      lifeCount: sample.lifeCount)
  }
}

/// Starts the reader at every launch. When iOS relaunches the app for the
/// sensor there is no window, so nothing in SwiftUI would.
final class SugarDelegate: NSObject, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let runner = SensorRunner.shared
    runner.resume()
    let center = NotificationCenter.default
    center.addObserver(
      forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
    ) { _ in
      MainActor.assumeIsolated {
        Server.updateAccessibility()
        runner.setForeground(true)
      }
    }
    center.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { _ in
      MainActor.assumeIsolated { runner.setForeground(false) }
    }
    center.addObserver(
      forName: UIApplication.willTerminateNotification, object: nil, queue: .main
    ) { _ in
      MainActor.assumeIsolated { runner.note("closing") }
    }
    return true
  }
}
