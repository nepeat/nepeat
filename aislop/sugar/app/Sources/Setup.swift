import ProtocolKit
import SensorCore
import SwiftUI

struct Sensors: View {
  @Bindable var model: Model
  var runner: SensorRunner
  @State private var adding = ProcessInfo.processInfo.environment["SUGAR_ADD"] != nil
  @State private var ending: Sensor?
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 14) {
          if model.demo {
            Text("Demo sensors • Sample data only").font(.subheadline).foregroundStyle(Color.quiet)
          }
          if let error = model.error { Text(error).panel() }
          ForEach(model.sensors) { sensor in
            Button {
              model.selected = sensor.id
              model.reset()
              model.tab = 0
            } label: {
              VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 12) {
                  Image(systemName: "sensor.fill").font(.title2)
                    .foregroundStyle(.black).frame(width: 44, height: 44)
                    .background(Color.gold, in: Circle())
                  VStack(alignment: .leading, spacing: 3) {
                    Text(sensor.title).font(.headline)
                    Text(sensor.serial).font(.subheadline.monospaced()).foregroundStyle(Color.quiet)
                  }
                  Spacer()
                  if model.selected == sensor.id {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.leaf)
                  }
                }
                Divider()
                HStack {
                  Text(sensor.phase(at: model.now).title).bold().foregroundStyle(
                    sensor.state == "active" ? Color.leaf : Color.quiet)
                  Spacer()
                  Text(
                    "Started \(Date(timeIntervalSince1970: Double(sensor.activationTime)).formatted(date: .abbreviated, time: .omitted))"
                  )
                }.font(.subheadline).foregroundStyle(Color.quiet)
                if sensor.state == "active" {
                  Text("Estimated end: \(sensor.endDate.formatted())").font(.footnote)
                    .foregroundStyle(Color.quiet)
                }
                if let last = sensor.lastReadingAt {
                  Text("Last reading: \(Date(timeIntervalSince1970: Double(last)).formatted())")
                    .font(.footnote)
                }
              }.panel()
            }
          }
          if let sensor = model.sensor, !model.demo, sensor.state == "active" {
            VStack(alignment: .leading, spacing: 14) {
              Text(sensor.title).font(.headline)
              if sensor.endDate > Date() {
                Button("Remind me at estimated end") {
                  Task { await model.scheduleReminder(for: sensor) }
                }
              }
              if let status = model.reminderStatus { Text(status).font(.footnote) }
              Button("Mark sensor ended", role: .destructive) { ending = sensor }.disabled(
                model.ending)
            }.panel()
          }
          if runner.enabled && !model.demo && model.sensor != nil {
            DiagnosticsPanel(runner: runner)
          }
          if !model.demo && model.server != nil {
            PairingPanel(model: model)
          }
        }.padding()
      }.background(Color.ground).navigationTitle("Sensors").refreshable { await model.refresh() }
        .toolbar {
          Button {
            adding = true
          } label: {
            Label("Add sensor", systemImage: "plus")
          }
        }
        .sheet(isPresented: $adding) { AddSensor(model: model) }
        .confirmationDialog(
          "Mark this sensor ended on the server?",
          isPresented: Binding(
            get: { ending != nil }, set: { if !$0 { ending = nil } }), presenting: ending
        ) { sensor in
          Button("End \(sensor.title)", role: .destructive) {
            Task { await model.markEnded(sensor) }
          }
        } message: { _ in
          Text("Existing readings are kept. This does not stop the physical sensor.")
        }
    }
  }
}

struct PairingPanel: View {
  let model: Model
  @State private var accountID = ""
  @State private var busy = false
  @State private var notice: String?
  @State private var confirmingTakeover = false
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Label("Pair a sensor", systemImage: "wave.3.right").font(.headline)
      Text(
        "Hold the top of the iPhone on the sensor. Fresh activation starts a new sensor; takeover rebinds an active one and rotates its Bluetooth PIN."
      ).font(.footnote).foregroundStyle(Color.quiet)
      TextField("Account ID", text: $accountID).autocorrectionDisabled()
        .textInputAutocapitalization(.never)
      Button {
        Task { await activate(fresh: true) }
      } label: {
        Label("Activate new sensor (NFC)", systemImage: "plus.circle").frame(
          maxWidth: .infinity)
      }.buttonStyle(.borderedProminent).tint(Color.leaf).disabled(busy || !validAccount)
      Button {
        confirmingTakeover = true
      } label: {
        Label("Take over active sensor (NFC)", systemImage: "arrow.triangle.2.circlepath")
          .frame(maxWidth: .infinity)
      }.buttonStyle(.bordered).disabled(busy || !validAccount)
      if busy { ProgressView().frame(maxWidth: .infinity) }
      if let notice { Text(notice).font(.footnote).foregroundStyle(Color.quiet) }
    }.panel()
      .onAppear { if accountID.isEmpty { accountID = model.sensor?.accountID ?? "" } }
      .confirmationDialog(
        "Take over this sensor?",
        isPresented: $confirmingTakeover, titleVisibility: .visible
      ) {
        Button("Take over sensor", role: .destructive) {
          Task { await activate(fresh: false) }
        }
      } message: {
        Text(
          "The sensor’s Bluetooth PIN is rotated and the manufacturer app is disconnected. The manufacturer app will need an NFC rescan to reconnect."
        )
      }
  }

  private var validAccount: Bool {
    (try? NFCPairingPlanner.receiverID(accountID: accountID)) != nil
  }

  @MainActor private func activate(fresh: Bool) async {
    guard let server = model.server else { return }
    busy = true
    notice = nil
    defer { busy = false }
    do {
      let paired = try await NFCPairingService().run(
        mode: fresh ? .freshActivation : .takeover, accountID: accountID)
      guard paired.hasActivationCredentials else {
        notice = "NFC read finished without an activation response."
        return
      }
      notice = "Pairing \(paired.serial)…"
      let key = try await BLEPairingRunner().authorize(paired: paired, accountID: accountID)
      let activation =
        paired.activationTime > 0 ? paired.activationTime : Int(Date().timeIntervalSince1970)
      var input = Enrollment()
      input.serial = paired.serial
      input.accountID = accountID
      input.kAuth = Hex.encode(key)
      input.blePin = paired.blePinHex
      input.activationTime = activation
      let saved = try await API(server: server).add(input)
      model.selected = saved.serial
      model.reset()
      notice = "Paired \(paired.serial). Cached reconnect is now the default."
    } catch {
      notice = error.localizedDescription
    }
  }
}

struct AddSensor: View {
  let model: Model
  @Environment(\.dismiss) var dismiss
  @State private var input = Enrollment()
  @State private var activation = Date()
  @State private var saving = false
  @State private var scanning = false
  @State private var error: String?
  @State private var nfcNotice: String?
  @State private var takeover: NFCActivationCommandCode?
  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(
            "Sugar pairs with the sensor over NFC. Fresh sensors are activated with your account ID; an already-active sensor is switched over to Sugar, which rotates its PIN and disconnects the app that was reading it."
          )
          Button(scanning ? "Scanning…" : "Scan sensor with NFC") { beginScan(nil) }.disabled(
            scanning || saving || model.demo || model.server == nil || !input.accountIDValid)
          if let nfcNotice { Text(nfcNotice).font(.footnote).foregroundStyle(Color.quiet) }
        } header: {
          Text("NFC pairing")
        } footer: {
          Text(
            "Hold the top of the iPhone against the sensor. Add your account ID below first."
          )
        }
        if model.demo || model.server == nil {
          Text("Preview only. Connect a server in Settings to register a sensor.")
        }
        Section("Sensor") {
          TextField("Label (optional)", text: $input.label)
          TextField("Serial number", text: $input.serial)
          TextField("Account ID", text: $input.accountID)
          DatePicker("Activated", selection: $activation, in: ...Date())
        }
        Section {
          SecureField("Authentication key", text: $input.kAuth)
          SecureField("Bluetooth PIN", text: $input.blePin)
        } header: {
          Text("Sensor credentials")
        } footer: {
          Text(
            "Enter 32 hexadecimal characters for the key and 8 for the PIN. These are sent to your configured server."
          )
        }
        if let error { Text(error).foregroundStyle(.red) }
        Button(saving ? "Saving…" : "Register sensor") {
          guard let server = model.server, !model.demo else { return }
          input.activationTime = Int(activation.timeIntervalSince1970)
          saving = true
          Task {
            defer { saving = false }
            do {
              let result = try await API(server: server).add(input)
              model.selected = result.serial
              model.reset()
              dismiss()
            } catch { self.error = error.localizedDescription }
          }
        }.disabled(saving || !input.valid || model.server == nil || model.demo)
      }.autocorrectionDisabled().textInputAutocapitalization(.never)
        .navigationTitle("Add sensor").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Cancel") { dismiss() }.disabled(saving) }.interactiveDismissDisabled(
          saving)
        .confirmationDialog(
          "Switch this sensor to Sugar?",
          isPresented: Binding(
            get: { takeover != nil }, set: { if !$0 { takeover = nil } })
        ) {
          Button("Switch receiver", role: .destructive) {
            let code = takeover
            takeover = nil
            beginScan(code)
          }
          Button("Cancel", role: .cancel) { takeover = nil }
        } message: {
          Text(
            "The sensor will stop working with the app that reads it now until that app scans it again. The sensor PIN is rotated."
          )
        }
    }
  }

  private func beginScan(_ force: NFCActivationCommandCode?) {
    let accountID = input.accountID.trimmingCharacters(in: .whitespacesAndNewlines)
    guard accountID.utf8.count >= 4 else {
      error = "Enter your account ID first so the sensor can be bound to it."
      return
    }
    if force == .switchReceiver {
      takeover = nil
      scanning = true
      error = nil
      nfcNotice = nil
      Task {
        defer { scanning = false }
        await runScan(accountID, force: force)
      }
      return
    }
    scanning = true
    error = nil
    nfcNotice = nil
    Task {
      defer { scanning = false }
      await runScan(accountID, force: force)
    }
  }

  private func runScan(_ accountID: String, force: NFCActivationCommandCode?) async {
    do {
      let outcome = try await NFCPairing.scan(accountID: accountID, force: force)
      input.serial = outcome.serial
      input.blePin = outcome.blePinHex
      activation = Date(timeIntervalSince1970: Double(outcome.activationTime))
      if outcome.isTakeover {
        nfcNotice =
          "Sensor switched to this account. Its PIN was rotated — the previous app can no longer read it until it scans the sensor again."
      } else {
        nfcNotice =
          "Fresh sensor activated. Enter its authentication key (32 hex) to finish registration."
      }
    } catch {
      self.error = error.localizedDescription
    }
  }
}

struct DiagnosticsPanel: View {
  let runner: SensorRunner
  @State private var expanded = false
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Label("Sensor diagnostics", systemImage: "waveform.path.ecg").font(.headline)
        Spacer()
        Button(expanded ? "Hide" : "Show") { expanded.toggle() }.font(.caption.bold())
      }
      if let t = runner.snapshot.telemetry.patchState {
        Text("Patch state \(t) (\(runner.snapshot.telemetry.patchStateDescription ?? "unknown"))")
          .font(.footnote.monospacedDigit())
      }
      if let remaining = runner.snapshot.telemetry.remainingWarmupMinutes, remaining > 0 {
        Text("Warmup: \(remaining) min remaining").font(.footnote).foregroundStyle(.orange)
      }
      if let remaining = runner.snapshot.telemetry.remainingWearMinutes {
        Text("Wear: \(remaining / 1440)d \(remaining % 1440 / 60)h remaining").font(.footnote)
      }
      if let attention = runner.snapshot.telemetry.sensorAttention, attention != "none" {
        Label("Sensor attention: \(attention)", systemImage: "exclamationmark.triangle")
          .font(.footnote.bold()).foregroundStyle(.orange)
      }
      if let error = runner.lastError {
        Text(error).font(.footnote).foregroundStyle(.red)
      }
      if expanded {
        if let temp = runner.snapshot.telemetry.temperatureCelsius {
          Text("Temperature: \(temp.formatted(.number.precision(.fractionLength(2)))) °C").font(
            .footnote.monospacedDigit())
        }
        if let rate = runner.snapshot.telemetry.rateMgdlPerMinute {
          Text("Rate: \(rate.formatted(.number.precision(.fractionLength(2)))) mg/dL/min").font(
            .footnote.monospacedDigit())
        }
        if let trend = runner.snapshot.telemetry.trend {
          Text("Trend code: \(trend)").font(.footnote.monospacedDigit())
        }
        if let error = runner.snapshot.telemetry.errorData {
          Text("Error code: \(error) (\(runner.snapshot.telemetry.sensorError ?? "unknown"))")
            .font(.footnote.monospacedDigit())
        }
        if let hex = runner.snapshot.telemetry.analyteBytesHex {
          Text("Analyte bytes: \(hex)").font(.footnote.monospacedDigit())
        }
        if let status = runner.snapshot.lastPatchStatus {
          Text("Patch status: \(status)").font(.footnote.monospacedDigit())
        }
        ForEach(runner.logEntries.suffix(30)) { entry in
          Text(
            "\(entry.date.formatted(date: .omitted, time: .standard)) \(entry.level.rawValue): \(entry.message)"
          )
          .font(.caption2.monospaced()).foregroundStyle(Color.quiet)
        }
      }
    }.panel()
  }
}

struct Settings: View {
  @Bindable var model: Model
  @Bindable var runner: SensorRunner
  @State private var address = ""
  @State private var token = ""
  @State private var notice: String?
  var body: some View {
    NavigationStack {
      Form {
        #if targetEnvironment(simulator)
          Section {
            Toggle("Demo mode", isOn: $model.demo).tint(Color.leaf).onChange(of: model.demo) {
              UserDefaults.standard.set(model.demo, forKey: "demo")
              model.reset(clearSensors: true)
            }
          } footer: {
            Text(
              "Sample readings update every 10 seconds. Demo mode never contacts your server or writes to Health."
            )
          }
        #endif
        Section {
          TextField("https://your-server", text: $address).keyboardType(.URL)
            .onChange(of: address) { if address != model.server?.address { token = "" } }
          SecureField("Bearer token", text: $token)
          Button("Save connection") {
            let server = Server(address: address, token: token)
            guard server.base != nil else {
              notice = "Use HTTPS and enter a token."
              return
            }
            do {
              try server.save()
              model.server = server
              model.reset(clearSensors: true)
              notice = model.demo ? "Saved. Turn off demo mode to connect." : "Saved to Keychain."
            } catch { notice = error.localizedDescription }
          }
          if let notice { Text(notice).font(.footnote) }
        } header: {
          Text("Server")
        } footer: {
          Text("The URL and token stay in this device’s Keychain.")
        }
        Section {
          Toggle("BLE reader", isOn: $runner.enabled).tint(Color.leaf).onChange(of: runner.enabled)
          {
            UserDefaults.standard.set(runner.enabled, forKey: "bleEnabled")
            runner.restart()
          }
          Picker("Coexistence", selection: $runner.mode) {
            ForEach(CoexistenceMode.allCases, id: \.self) { mode in
              Text(mode.title).tag(mode)
            }
          }
        } header: {
          Text("Sensor link")
        } footer: {
          Text(
            "Connect and release takes the lease, pulls cached-reconnect readings for up to 90 seconds, uploads, then waits 180 seconds. Hold keeps the link. The reader never runs full pairing, NFC, or credential extraction. Background BLE is limited by iOS; force-quit stops it."
          )
        }
        Section {
          HealthRow(model: model)
          if !model.demo {
            Button(model.healthState == .needsRequest ? "Allow glucose writes" : "Update Health access") {
              Task { await model.authorize() }
            }
          }
        } footer: {
          Text(
            "Writes up to 14 days of readings for the selected sensor. Sugar does not read Apple Health data."
          )
        }
        Text("Not a medical device. Do not use readings for treatment decisions.").font(.footnote)
          .foregroundStyle(Color.quiet)
      }.navigationTitle("Settings").autocorrectionDisabled().textInputAutocapitalization(.never)
        .onAppear {
          address = model.server?.address ?? ""
          token = model.server?.token ?? ""
        }
    }
  }
}
