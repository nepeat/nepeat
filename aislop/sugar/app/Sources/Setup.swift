import SensorCore
import SwiftUI

struct Sensors: View {
  @Bindable var model: Model
  var runner: SensorRunner
  @State private var adding = ProcessInfo.processInfo.environment["SUGAR_ADD"] != nil
  @State private var pairing = false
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
        }.padding()
      }.background(Color.ground).navigationTitle("Sensors").refreshable { await model.refresh() }
        .toolbar {
          Menu {
            Button {
              adding = true
            } label: {
              Label("Add sensor (manual)", systemImage: "square.and.pencil")
            }
            Button {
              pairing = true
            } label: {
              Label("Pair a sensor (NFC)", systemImage: "wave.3.right")
            }
          } label: {
            Label("Add sensor", systemImage: "plus")
          }
        }
        .sheet(isPresented: $adding) { AddSensor(model: model) }
        .sheet(isPresented: $pairing) { PairSheet(model: model) }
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

struct PairSheet: View {
  let model: Model
  @Environment(\.dismiss) var dismiss
  @State private var busy = false
  @State private var notice: String?
  @State private var confirmingTakeover = false
  @State private var pairing = PairingChoice.none

  enum PairingChoice: Equatable {
    case none, fresh, takeover
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(
            "Hold the top of the iPhone on the sensor. Fresh activation starts a new sensor; takeover rebinds an active one and rotates its Bluetooth PIN."
          ).font(.footnote).foregroundStyle(Color.quiet)
          if let gate = AccountIDRule.pairingGate(model.accountID) {
            VStack(alignment: .leading, spacing: 10) {
              Label(gate, systemImage: "exclamationmark.triangle").font(.subheadline)
              Button("Open Settings") {
                dismiss()
                model.tab = 2
              }.bold()
            }
          }
          Button {
            pairing = .fresh
          } label: {
            Label("Activate new sensor (NFC)", systemImage: "plus.circle")
          }.disabled(busy || !validAccount)
          Button(role: .destructive) {
            confirmingTakeover = true
          } label: {
            Label("Take over active sensor (NFC)", systemImage: "arrow.triangle.2.circlepath")
          }.disabled(busy || !validAccount)
          if busy { ProgressView("Pairing…").frame(maxWidth: .infinity) }
          if let notice { Text(notice).font(.footnote).foregroundStyle(Color.quiet) }
        } header: {
          Text("Pair a sensor")
        } footer: {
          Text(
            "Pairing uses the account ID from Settings. Fresh activation starts a sensor that has never been used. Takeover rotates the sensor PIN and disconnects the app that reads it now."
          )
        }
      }
      .navigationTitle("Pair a sensor").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        Button("Cancel") { dismiss() }.disabled(busy)
      }
      .confirmationDialog(
        "Take over this sensor?",
        isPresented: $confirmingTakeover, titleVisibility: .visible
      ) {
        Button("Take over sensor", role: .destructive) {
          pairing = .takeover
        }
      } message: {
        Text(
          "The sensor’s Bluetooth PIN is rotated and the manufacturer app is disconnected. The manufacturer app will need an NFC rescan to reconnect."
        )
      }
      .onChange(of: pairing) {
        guard pairing != .none else { return }
        let fresh = pairing == .fresh
        pairing = .none
        Task {
          await activate(fresh: fresh)
          dismiss()
        }
      }
    }
  }

  private var validAccount: Bool {
    AccountIDRule.pairingGate(model.accountID) == nil
  }

  @MainActor private func activate(fresh: Bool) async {
    guard let server = model.server else { return }
    guard case .success(let accountID) = model.pairingAccountID else {
      notice = AccountIDRule.pairingGate(model.accountID)
      return
    }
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
      notice = "Pairing…"
      let key = try await BLEPairingRunner().authorize(paired: paired, accountID: accountID)
      let activation =
        paired.activationTime > 0 ? paired.activationTime : Int(Date().timeIntervalSince1970)
      var input = Enrollment()
      input.serial = paired.serial
      input.accountID = accountID
      input.kAuth = Hex.encode(key)
      input.blePin = paired.blePinHex
      input.activationTime = activation
      let saved = try await Model.api(server).enroll(input)
      model.selected = saved.serial
      model.reset()
      notice = "Paired. Cached reconnect is now the default."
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
  @State private var error: String?
  var body: some View {
    NavigationStack {
      Form {
        Text(
          "Pair a new or active sensor over NFC from the + menu, or register an existing pairing here by entering its details. Registration only adds a server record."
        )
        if model.demo || model.server == nil {
          Text("Preview only. Connect a server in Settings to register a sensor.")
        }
        Section("Sensor") {
          TextField("Label (optional)", text: $input.label)
          TextField("Serial number", text: $input.serial)
          if let gate = AccountIDRule.pairingGate(model.accountID) {
            VStack(alignment: .leading, spacing: 10) {
              Label(gate, systemImage: "exclamationmark.triangle").font(.subheadline)
              Button("Open Settings") {
                dismiss()
                model.tab = 2
              }.bold()
            }
          } else {
            LabeledContent("Account ID", value: AccountIDRule.normalize(model.accountID))
              .font(.subheadline.monospaced())
          }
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
              let result = try await Model.api(server).add(input)
              model.selected = result.serial
              model.reset()
              dismiss()
            } catch {
              if model.handleUnauthorized(error) { dismiss(); return }
              self.error = error.localizedDescription
            }
          }
        }.disabled(saving || !input.valid || model.server == nil || model.demo)
      }.autocorrectionDisabled().textInputAutocapitalization(.never)
        .navigationTitle("Add sensor").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Cancel") { dismiss() }.disabled(saving) }.interactiveDismissDisabled(
          saving)
        .onAppear { input.accountID = AccountIDRule.normalize(model.accountID) }
        .onChange(of: model.accountID) { input.accountID = AccountIDRule.normalize(model.accountID) }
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
  @State private var notice: String?
  @State private var signingIn = false
  @State private var signInCode: String?
  @State private var signInURL: URL?
  @State private var confirmURL: URL?
  @State private var confirmDeviceName: String?
  @State private var accountIDField = ""
  @FocusState private var accountIDFocused: Bool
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
          if let prompt = model.signInPrompt {
            Label(prompt, systemImage: "exclamationmark.circle").font(.footnote)
          }
          if model.server == nil {
            Button(signingIn ? "Waiting for approval…" : "Sign in") {
              Task { await signIn() }
            }.disabled(signingIn || Server.base(address) == nil)
            if signingIn, let code = signInCode {
              VStack(alignment: .leading, spacing: 4) {
                Text("Enter this code in the browser:").font(.footnote).foregroundStyle(Color.quiet)
                Text(code).font(.title3.bold().monospaced())
                if let url = signInURL {
                  Button("Open sign-in page") {
                    #if canImport(UIKit)
                      Task { await UIApplication.shared.open(url) }
                    #endif
                  }
                }
                if let url = confirmURL {
                  Text(
                    url == confirmURL
                      ? "Confirm this sign-in for \(confirmDeviceName ?? "this device") in the browser to finish."
                      : ""
                  ).font(.footnote).foregroundStyle(Color.quiet)
                  Button("Open confirmation page") {
                    #if canImport(UIKit)
                      Task { await UIApplication.shared.open(url) }
                    #endif
                  }
                }
              }
            }
          } else {
            if let user = model.user {
              LabeledContent("Signed in", value: user.name ?? user.email ?? user.id)
            }
            if let expiresAt = model.server?.expiresAt {
              LabeledContent(
                "Token expires",
                value: Date(timeIntervalSince1970: Double(expiresAt)).formatted(
                  date: .abbreviated, time: .omitted))
            }
            Button("Sign out", role: .destructive) {
              model.signOut()
              notice = "Signed out."
            }.disabled(signingIn)
          }
          if let notice { Text(notice).font(.footnote) }
        } header: {
          Text("Server")
        } footer: {
          Text("Sign in with your browser. The device credential stays in this device’s Keychain.")
        }
        Section {
          TextField("Account ID", text: $accountIDField)
            .focused($accountIDFocused)
            .onSubmit { Task { await model.saveAccountID(accountIDField) } }
            .onChange(of: accountIDField) { _, value in
              if value != model.accountID { model.queueAccountIDSave(value) }
            }
          accountIDStatus
        } header: {
          Text("Sensor account")
        } footer: {
          Text(
            "Your Lingo account ID from the manufacturer app. Pairing and takeover derive the receiver ID from it, so it must be set before you pair a sensor. It is saved to your server account and synced with the web account page."
          )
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
            "Connect and release takes the lease, pulls cached-reconnect readings for up to 90 seconds, uploads, then waits 180 seconds. Hold keeps the link. The background reader runs only the cached reconnect; NFC activation and takeover run only when you start them from the + menu. Background BLE is limited by iOS; force-quit stops it."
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
          address = model.server?.address ?? model.serverAddress
          accountIDField = model.accountID
          Task { await model.syncAccountID() }
        }
        .onChange(of: model.accountID) { _, value in
          if value != accountIDField { accountIDField = value }
        }
    }
  }

  @ViewBuilder private var accountIDStatus: some View {
    switch model.accountIDSave {
    case .saving: Text("Saving…").font(.footnote).foregroundStyle(Color.quiet)
    case .saved: Text("Saved").font(.footnote).foregroundStyle(Color.leaf)
    case .pending:
      Text("Saved on this device. Will sync when the server is reachable.").font(.footnote)
        .foregroundStyle(Color.quiet)
    case .failed(let message):
      VStack(alignment: .leading, spacing: 6) {
        Text("Not saved: \(message)").font(.footnote).foregroundStyle(.red)
        Button("Try again") { Task { await model.saveAccountID(accountIDField) } }.font(.footnote)
      }
    case .idle:
      if !accountIDField.isEmpty, !AccountIDRule.isValid(accountIDField) {
        Text("Use 4–\(AccountIDRule.maxLength) ASCII characters.").font(.footnote).foregroundStyle(.red)
      } else if let gate = AccountIDRule.pairingGate(model.accountID) {
        Text(gate).font(.footnote).foregroundStyle(.orange)
      }
    }
  }

  @MainActor private func signIn() async {
    guard let base = Server.base(address) else {
      notice = "Enter the HTTPS server URL first."
      return
    }
    signingIn = true
    signInCode = nil
    signInURL = nil
    confirmURL = nil
    confirmDeviceName = nil
    notice = nil
    defer { signingIn = false }
    do {
      let transport = DeviceSignIn.HTTPTransport()
      let start = try await transport.start(
        base: base, deviceName: DeviceIdentity.name, client: DeviceSignIn.client)
      signInCode = start.userCode
      signInURL = URL(string: start.verificationUriComplete ?? start.verificationUri)
      #if canImport(UIKit)
        if let url = signInURL { await UIApplication.shared.open(url) }
      #endif
      let deadline = Date().addingTimeInterval(Double(start.expiresIn))
      var interval = max(1, start.interval)
      var openedConfirmation = false
      while Date() < deadline {
        try? await Task.sleep(for: .seconds(interval))
        let poll: DeviceSignIn.Poll
        do {
          poll = try await transport.poll(base: base, deviceCode: start.deviceCode, deviceName: DeviceIdentity.name)
        } catch DeviceSignIn.Failure.unavailable {
          poll = .providerUnavailable
        } catch {
          poll = .pending
        }
        let (next, action) = DeviceSignIn.nextStep(after: poll, interval: interval)
        interval = next
        switch action {
        case .finish:
          if case .ok(let minted, _, let expiresAt, let user) = poll {
            let server = Server(address: address, token: minted, expiresAt: expiresAt)
            try model.signedIn(server: server, user: user)
            await model.syncAccountID()
            accountIDField = model.accountID
            notice = "Signed in as \(user.name ?? user.email ?? user.id)."
            signInCode = nil
            confirmURL = nil
            return
          }
        case .awaitConfirmation:
          if case .pendingConfirmation(let url, let name, _, _) = poll, !openedConfirmation {
            openedConfirmation = true
            confirmURL = url
            confirmDeviceName = name ?? DeviceIdentity.name
            notice =
              "Confirm this sign-in for \(confirmDeviceName!) in the browser to finish."
            #if canImport(UIKit)
              await UIApplication.shared.open(url)
            #endif
          }
          continue
        case .waitAndPoll:
          continue
        case .restart, .showDenied, .showRateLimited, .showUnavailable:
          notice =
            action == .showDenied
            ? "This account is not on the allowlist."
            : action == .showRateLimited
            ? "Too many sign-in attempts right now. Try again later."
            : action == .showUnavailable
            ? "Sign-in is unavailable on this server. Try again later."
            : "The sign-in code expired. Start again."
          signInCode = nil
          confirmURL = nil
          return
        }
      }
      notice = "Sign-in expired. Start again."
      signInCode = nil
      confirmURL = nil
    } catch {
      notice = error.localizedDescription
      signInCode = nil
      confirmURL = nil
    }
  }
}
