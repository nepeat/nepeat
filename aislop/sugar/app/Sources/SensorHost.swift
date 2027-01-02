import Foundation
import ProtocolKit
import SensorCore

#if canImport(UIKit)
  import UIKit
#endif

/// Bridges `SensorEngine` to the Sugar server API and the CoreBluetooth reader.
/// Credentials are read from the server's sensor record; the background reader
/// runs only the cached reconnect. NFC activation, takeover and the full
/// handshake run only from the Pair a sensor panel, and the app never extracts
/// credentials from another app.
final class LiveSensorHost: SensorEngineHost, @unchecked Sendable {
  let server: Server
  let api: API
  let log: ReaderLog
  let writeHealth: Bool
  let policy: CoexistencePolicy
  let pairing: any PairingStrategy
  private var reader: ReaderEngine?
  private var uploadSeen: [String: Set<String>] = [:]

  init(
    server: Server, policy: CoexistencePolicy, log: ReaderLog = ReaderLog(),
    pairing: any PairingStrategy = CachedReconnectStrategy()
  ) {
    self.server = server
    self.api = API(server: server)
    self.log = log
    self.writeHealth = false
    self.policy = policy
    self.pairing = pairing
  }

  func deviceID() -> String { DeviceIdentity.current }
  func deviceName() -> String { DeviceIdentity.name }

  func acquireLease(serial: String, deviceId: String, ttlSeconds: Int) async throws -> Lease {
    do {
      return try await api.lease(
        serial, deviceId: deviceId, deviceName: deviceName(), ttl: ttlSeconds)
    } catch let error as API.APIError {
      if error.code == "leased" {
        throw EngineError.leased(expiresAt: error.holder?.expiresAt ?? 0)
      }
      if error.code == "ended" { throw EngineError.ended }
      if error.code == "unauthorized" { throw EngineError.unauthorized }
      throw error
    }
  }

  func releaseLease(serial: String, deviceId: String) async throws {
    try await api.releaseLease(serial, deviceId: deviceId)
  }

  func reportEnded(serial: String) async {
    EndReportStore.add(serial)
    await EndReportStore.send(api)
  }

  func upload(serial: String, samples: [GlucoseSample]) async throws -> UploadReceipt {
    var batch: [Reading] = []
    var seen = uploadSeen[serial] ?? []
    for sample in samples {
      let kind = sample.origin.uploadKind
      let key = "\(sample.lifeCount):\(kind)"
      if seen.contains(key) { continue }
      seen.insert(key)
      batch.append(
        Reading(
          sensorSerial: serial, valueMgdl: Double(sample.valueMgDL),
          measuredAt: Int(sample.measuredAt.timeIntervalSince1970),
          kind: kind, lifeCount: sample.lifeCount))
    }
    guard !batch.isEmpty else { return UploadReceipt(accepted: 0, duplicates: samples.count) }
    do {
      let receipt = try await api.upload(batch)
      uploadSeen[serial] = seen
      await LocalStore.shared.mergeReadings(batch)
      return UploadReceipt(accepted: receipt.accepted, duplicates: receipt.duplicates)
    } catch let error as API.APIError {
      if error.code == "ended" { throw EngineError.ended }
      if error.code == "unauthorized" { throw EngineError.unauthorized }
      // Keep captured readings locally when the server can't be reached;
      // they upload on the next refresh once it is back.
      await LocalStore.shared.enqueue(batch)
      throw EngineError.uploadFailed(error.message ?? error.code)
    } catch {
      await LocalStore.shared.enqueue(batch)
      throw EngineError.uploadFailed(error.localizedDescription)
    }
  }

  private var sensorsCache: [String: Sensor] = [:]
  func remember(_ sensor: Sensor) { sensorsCache[sensor.serial] = sensor }

  func capture(
    sensor request: SensorCaptureRequest,
    onSnapshot: @escaping @Sendable (ReaderSnapshot) -> Void
  ) async throws -> SensorEngine.CaptureOutcome {
    try await capture(sensor: request, onSnapshot: onSnapshot, onSamples: { _, _ in })
  }

  func capture(
    sensor request: SensorCaptureRequest,
    onSnapshot: @escaping @Sendable (ReaderSnapshot) -> Void,
    onSamples: @escaping @Sendable ([GlucoseSample], BackfillAnchor) async -> Void
  ) async throws -> SensorEngine.CaptureOutcome {
    let record: Sensor
    if let cached = sensorsCache[request.serial] {
      record = cached
    } else {
      let list = try await api.sensors()
      guard let found = list.first(where: { $0.serial == request.serial }) else {
        throw EngineError.invalidConfiguration("Sensor \(request.serial) is not on the server.")
      }
      sensorsCache[request.serial] = found
      record = found
    }
    guard let accountID = record.accountID, let kAuth = record.kAuth, let blePin = record.blePin
    else {
      throw EngineError.invalidConfiguration("Sensor credentials are missing on the server record.")
    }
    let credentials = try ReaderCredentials(
      accountID: accountID, kAuthHex: kAuth, blePinHex: blePin)
    // Reconnect straight to the peripheral this iPhone already knows, and
    // only accept the sensor's own advertised name when a scan is needed.
    let link = SensorLinkStore.load(request.serial)
    let config = ReaderEngine.Configuration(
      policy: request.policy,
      warmupMinutes: request.warmupMinutes,
      wearDurationMinutes: request.wearDurationMinutes,
      peripheralUUID: link?.peripheralUUID,
      expectedName: link?.localName,
      anchor: request.anchor,
      writeHealth: writeHealth,
      maxCycles: 1,
      pairing: pairing)
    let engine = ReaderEngine(
      credentials: credentials,
      sessionID: "\(request.serial)-\(UUID().uuidString.lowercased())",
      activationEpoch: request.activationEpoch,
      configuration: config,
      log: log,
      onSnapshot: onSnapshot,
      sampleHandler: onSamples)
    reader = engine
    defer { reader = nil }
    let outcome = try await engine.captureOnce()
    return SensorEngine.CaptureOutcome(
      samples: outcome.samples, snapshot: outcome.snapshot, reason: outcome.reason,
      ended: outcome.snapshot.telemetry.ended, anchor: await engine.currentAnchor())
  }
}

enum DeviceIdentity {
  static var current: String {
    if let stored = UserDefaults.standard.string(forKey: "deviceId") { return stored }
    let id = "ios-\(UUID().uuidString.lowercased())"
    UserDefaults.standard.set(id, forKey: "deviceId")
    return id
  }
  static var name: String {
    #if canImport(UIKit)
      return UIDevice.current.name
    #else
      return "iPhone"
    #endif
  }
}
