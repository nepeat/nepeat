import Foundation
import Observation
import ProtocolKit
import SensorCore
import SwiftUI

/// Drives one NFC pairing (fresh activation or takeover) step by step and
/// keeps what each step produced, so a failed later step is retried without
/// repeating the earlier ones. That matters most for a takeover: the NFC scan
/// has already rotated the sensor's PIN, and another scan would rotate it
/// again. The session outlives the sheet, so closing it does not lose a PIN
/// that has not been used yet.
@MainActor @Observable final class PairingSession {
  enum Step: Int, CaseIterable, Identifiable {
    case nfc, bluetooth, save, resync
    var id: Int { rawValue }
    var title: String {
      switch self {
      case .nfc: "NFC scan"
      case .bluetooth: "Bluetooth handshake"
      case .save: "Save to server"
      case .resync: "Full history resync"
      }
    }
  }

  enum StepState: Equatable {
    case pending
    case active(String)
    case done(String)
    case failed(String)
  }

  struct Dependencies {
    var nfc: (NFCActivationMode, String) async throws -> PairedSensor
    var bluetooth:
      (PairedSensor, String, @escaping @Sendable (BLEPairingProgress) -> Void) async throws
        -> BLEPairingResult
    var enroll: (Enrollment) async throws -> Sensor
    /// Stops the background reader so it does not compete for the link.
    var pauseReader: () async -> Void
    /// Restarts the reader; with a sensor, as a full resync of that sensor.
    var resumeReader: (Sensor?, SensorLink?) -> Void
  }

  private(set) var states: [Step: StepState] = [:]
  private(set) var running = false
  private(set) var succeeded = false
  private(set) var failure: String?
  private(set) var mode: NFCActivationMode?
  private var accountID = ""
  private var paired: PairedSensor?
  private var bluetooth: BLEPairingResult?
  private var saved: Sensor?
  var dependencies: Dependencies

  init(dependencies: Dependencies) {
    self.dependencies = dependencies
  }

  func state(_ step: Step) -> StepState { states[step] ?? .pending }
  var started: Bool { mode != nil }
  /// The NFC result is in hand: the remaining steps need no new scan.
  var canResumeWithoutNFC: Bool { paired != nil && !running && !succeeded }

  func start(mode: NFCActivationMode, accountID: String) async {
    guard !running else { return }
    reset()
    self.mode = mode
    self.accountID = accountID
    await resume()
  }

  func reset() {
    guard !running else { return }
    states = [:]
    succeeded = false
    failure = nil
    mode = nil
    paired = nil
    bluetooth = nil
    saved = nil
  }

  /// Runs every step that has not completed yet.
  func resume() async {
    guard !running, let mode else { return }
    running = true
    failure = nil
    var current = Step.nfc
    await dependencies.pauseReader()
    do {
      let sensor: PairedSensor
      if let paired {
        sensor = paired
      } else {
        states[.nfc] = .active("Hold the top of the iPhone on the sensor.")
        let result = try await dependencies.nfc(mode, accountID)
        guard result.hasActivationCredentials else {
          throw Problem("The NFC read finished without an activation response.")
        }
        paired = result
        sensor = result
        states[.nfc] = .done(
          mode == .takeover ? "Sensor switched to this app, new PIN received." : "Sensor activated.")
      }

      current = .bluetooth
      let link: BLEPairingResult
      if let bluetooth {
        link = bluetooth
      } else {
        states[.bluetooth] = .active("Searching for the sensor…")
        link = try await dependencies.bluetooth(sensor, accountID) { [weak self] progress in
          Task { @MainActor in self?.apply(progress) }
        }
        bluetooth = link
        states[.bluetooth] = .done("Secure handshake complete.")
      }

      current = .save
      let record: Sensor
      if let saved {
        record = saved
      } else {
        states[.save] = .active("Saving the new credentials…")
        var input = Enrollment()
        input.serial = sensor.serial
        input.accountID = accountID
        input.kAuth = Hex.encode(link.kAuth)
        input.blePin = sensor.blePinHex
        input.activationTime =
          sensor.activationTime > 0 ? sensor.activationTime : Int(Date().timeIntervalSince1970)
        record = try await dependencies.enroll(input)
        saved = record
        states[.save] = .done("Credentials saved.")
      }

      current = .resync
      dependencies.resumeReader(
        record, SensorLink(peripheralUUID: link.peripheralID, localName: link.localName))
      states[.resync] = .done("Started. Progress is on the Glucose tab.")
      succeeded = true
    } catch {
      let message = ReaderErrorText.message(error)
      states[current] = .failed(message)
      failure = message
      dependencies.resumeReader(nil, nil)
    }
    running = false
  }

  private func apply(_ progress: BLEPairingProgress) {
    guard case .active = state(.bluetooth) else { return }
    states[.bluetooth] = .active(Self.text(progress))
  }

  static func text(_ progress: BLEPairingProgress) -> String {
    switch progress {
    case .scanning(let attempt, let total):
      return
        "Attempt \(attempt) of \(total): searching. The sensor advertises about once a minute; keep the iPhone close."
    case .connecting(let attempt, let total):
      return "Attempt \(attempt) of \(total): sensor found, connecting…"
    case .handshaking(let attempt, let total):
      return "Attempt \(attempt) of \(total): connected, exchanging keys…"
    case .retrying(let failed, let total, let reason, let seconds):
      return
        "Attempt \(failed) of \(total) failed: \(reason) Trying again in \(Int(seconds.rounded()))s with the same PIN; no new NFC scan is needed."
    }
  }

  #if targetEnvironment(simulator)
    /// Simulator-only fixture for screenshots. Placeholder text only.
    func loadPreview(_ name: String) {
      mode = .takeover
      states[.nfc] = .done("Sensor switched to this app, new PIN received.")
      switch name {
      case "failed":
        let message =
          "The sensor dropped the Bluetooth link in the middle of the handshake."
        states[.bluetooth] = .failed(message)
        failure = message
        paired = PairedSensor(
          kind: .takeover, serial: "PREVIEW0001", bleAddress: "00:00:00:00:00:00",
          blePinHex: "00000000", activationTime: 0, productType: 0, securityVersion: 0,
          warmupMinutes: 60, wearDurationMinutes: 20160, receiverIDHex: "00000000")
      case "done":
        states[.bluetooth] = .done("Secure handshake complete.")
        states[.save] = .done("Credentials saved.")
        states[.resync] = .done("Started. Progress is on the Glucose tab.")
        succeeded = true
      default:
        states[.bluetooth] = .active(
          Self.text(
            .retrying(
              failedAttempt: 1, of: 5, reason: "The sensor dropped the Bluetooth link.",
              seconds: 5)))
        running = true
      }
    }
  #endif
}

extension PairingSession.Dependencies {
  /// Production wiring: CoreNFC scan, BLE full handshake, server enrollment.
  @MainActor static func live(model: Model, runner: SensorRunner) -> Self {
    Self(
      nfc: { mode, accountID in
        try await NFCPairingService().run(mode: mode, accountID: accountID)
      },
      bluetooth: { paired, accountID, onProgress in
        try await BLEPairingRunner(log: runner.log).pair(
          paired: paired, accountID: accountID, onProgress: onProgress)
      },
      enroll: { input in
        guard let server = model.server else {
          throw Problem("Sign in to your server in Settings to save the pairing.")
        }
        return try await Model.api(server).enroll(input)
      },
      pauseReader: { await runner.beginPairing() },
      resumeReader: { sensor, link in
        if let sensor {
          model.selected = sensor.serial
          model.reset()
        }
        runner.endPairing(paired: sensor, link: link)
      })
  }
}
