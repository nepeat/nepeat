import SensorCore
import SwiftUI

struct Sensors: View {
  @Bindable var model: Model
  var runner: SensorRunner
  @State private var adding = ProcessInfo.processInfo.environment["SUGAR_ADD"] != nil
  @State private var pairing: PairingAttempt?
  @State private var pending: [PairingAttempt] = []
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    GeometryReader { geometry in
      let wide = geometry.size.width >= Layout.wideThreshold && !size.isAccessibilitySize
      ScrollView {
        VStack(spacing: 14) {
          header
          if model.demo {
            Text("Demo sensors • Sample data only").font(.subheadline).foregroundStyle(
              Color.quiet)
          }
          if let error = model.error {
            HStack(spacing: 16) {
              Text(error)
              Spacer(minLength: 0)
              Button {
                Task { await model.refresh() }
              } label: {
                Text("Try again").bold().frame(minHeight: 44)
              }
            }.panel()
          }
          if model.sensors.isEmpty {
            emptyList
          } else if wide {
            HStack(alignment: .top, spacing: 16) {
              cards(showsFacts: false).frame(width: Layout.sensorWidth)
              VStack(spacing: 14) {
                if let sensor = model.sensor {
                  VStack(alignment: .leading, spacing: 16) {
                    Text(sensor.title).font(.title2.bold())
                    SensorFacts(sensor: sensor, now: model.now)
                  }.panel()
                }
                diagnostics
              }.frame(maxWidth: .infinity, alignment: .top)
            }
          } else {
            cards(showsFacts: true)
            diagnostics
          }
        }.padding()
      }.background(Color.ground).refreshable { await model.refresh() }
        .sheet(isPresented: $adding) { AddSensor(model: model) }
        .sheet(item: $pairing) { flow in
          PairSheet(model: model, intent: flow.intent, session: flow.session)
            .onDisappear {
              guard let serial = flow.session.scannedSerial else { return }
              pending.removeAll { $0.session.scannedSerial == serial }
              if flow.session.canResumeWithoutNFC { pending.append(flow) }
            }
        }
        .onChange(of: model.pairingRequested, initial: true) {
          guard model.pairingRequested else { return }
          model.pairingRequested = false
          guard let sensor = model.sensor, sensor.state == "active" else { return }
          open(PairingIntent(action: .repair, serial: sensor.serial, target: sensor.title))
        }
        #if targetEnvironment(simulator)
          .task {
            if let preview = ProcessInfo.processInfo.environment["SUGAR_PAIR_PREVIEW"] {
              open(.takeover)
              pairing?.session.loadPreview(preview)
            }
          }
        #endif
    }
  }

  private var header: some View {
    HStack(spacing: 12) {
      Text("Sensors").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
      Menu {
        Button {
          open(.start)
        } label: {
          Label("Start new sensor", systemImage: "wave.3.right")
        }
        Button(role: .destructive) {
          open(.takeover)
        } label: {
          Label("Take over running sensor", systemImage: "arrow.triangle.2.circlepath")
        }
        Divider()
        Button {
          adding = true
        } label: {
          Label("Enter details by hand", systemImage: "keyboard")
        }
      } label: {
        Image(systemName: "plus").font(.title3.weight(.medium))
          .frame(width: 44, height: 44).background(Color.surface, in: Circle())
          .contentShape(Rectangle())
      }.accessibilityLabel("Add sensor")
    }
  }

  private func open(_ intent: PairingIntent) {
    let address = model.server?.address ?? model.serverAddress
    let user = model.user?.id
    let session: PairingSession
    if let index = pending.lastIndex(where: { $0.matches(intent, address: address, user: user) }) {
      session = pending.remove(at: index).session
    } else {
      session = PairingSession(dependencies: .live(model: model, runner: runner))
    }
    pairing = PairingAttempt(intent: intent, session: session, address: address, user: user)
  }

  @ViewBuilder private var diagnostics: some View {
    if runner.showsReader(model: model) {
      DiagnosticsPanel(runner: runner)
    }
  }

  private func cards(showsFacts: Bool) -> some View {
    VStack(spacing: 14) {
      ForEach(model.sensors) { sensor in
        SensorCard(model: model, sensor: sensor, showsFacts: showsFacts, pair: open)
      }
    }
  }

  private var emptyList: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(model.signedOut ? "Signed out" : "No sensors").font(.headline)
      if model.signedOut {
        Button {
          model.tab = 2
        } label: {
          Text("Sign in").bold().frame(minHeight: 44)
        }
      } else {
        Text("Tap + to add one.").font(.subheadline).foregroundStyle(Color.quiet)
          .accessibilityLabel("Use Add sensor to add one.")
      }
    }.panel()
  }
}

private struct SensorCard: View {
  let model: Model
  let sensor: Sensor
  let showsFacts: Bool
  let pair: (PairingIntent) -> Void
  @Environment(\.dynamicTypeSize) private var size
  @State private var ending = false
  @State private var reminder: String?
  private var selected: Bool { model.selected == sensor.id }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack(spacing: 8) {
        Button {
          guard !selected else { return }
          model.selected = sensor.id
          model.reset()
        } label: {
          HStack(spacing: 12) {
            if !size.isAccessibilitySize {
              Image(systemName: "sensor.fill").font(.title2)
                .foregroundStyle(.black).frame(width: 44, height: 44)
                .background(Color.gold, in: Circle()).dynamicTypeSize(.large)
                .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 3) {
              Text(sensor.title).font(.headline)
              if sensor.title != sensor.serial {
                Text(sensor.serial).font(.subheadline.monospaced()).foregroundStyle(Color.quiet)
              }
            }
            Spacer(minLength: 0)
            if selected {
              Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.leaf)
                .accessibilityHidden(true)
            }
          }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
        if !model.demo, sensor.state == "active" {
          menu
        }
      }
      if showsFacts {
        Divider()
        SensorFacts(sensor: sensor, now: model.now)
      }
      if let reminder {
        Text(reminder).font(.footnote).foregroundStyle(Color.quiet)
          .task(id: reminder) {
            AccessibilityNotification.Announcement(reminder).post()
            try? await Task.sleep(for: .seconds(3.5))
            if !Task.isCancelled { self.reminder = nil }
          }
      }
    }.panel()
  }

  private var menu: some View {
    Menu {
      if sensor.endDate > Date() {
        let intent = PairingIntent.forCard(sensor, link: SensorLinkStore.load(sensor.serial))
        Button(role: intent.confirmsTakeover ? .destructive : nil) {
          pair(intent)
        } label: {
          Label(intent.title, systemImage: "arrow.triangle.2.circlepath")
        }
        Button {
          Task { reminder = await model.scheduleReminder(for: sensor) }
        } label: {
          Label("Remind me at end", systemImage: "bell")
        }
        Divider()
      }
      Button(role: .destructive) {
        ending = true
      } label: {
        Label("End sensor", systemImage: "stop.circle")
      }.disabled(model.ending)
    } label: {
      Image(systemName: "ellipsis").font(.headline)
        .frame(width: 44, height: 44).contentShape(Rectangle())
    }
    .accessibilityLabel("Actions for \(sensor.title)")
    .confirmationDialog(
      "End \(sensor.title)?", isPresented: $ending, titleVisibility: .visible
    ) {
      Button("End sensor", role: .destructive) { Task { await model.markEnded(sensor) } }
    } message: {
      Text("Readings are kept. The sensor itself keeps running.")
    }
  }
}

private struct SensorFacts: View {
  let sensor: Sensor
  let now: Int
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      let layout =
        size.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10)) : AnyLayout(HStackLayout())
      layout {
        Text(sensor.phase(at: now).title).bold().foregroundStyle(
          sensor.state == "active" ? Color.leaf : Color.quiet)
        if !size.isAccessibilitySize { Spacer() }
        Text("Started \(FriendlyDate.day(sensor.activationTime))")
      }.font(.subheadline)
      if sensor.state == "active", sensor.endDate > Date() {
        Text("Ends \(FriendlyDate.day(sensor.endDate))").font(.footnote)
      }
      if let last = sensor.lastReadingAt {
        Text("Last reading \(FriendlyDate.ago(last, now: now).lowercased())").font(.footnote)
      }
    }.foregroundStyle(Color.quiet)
  }
}

/// Plain labels for the coexistence picker.
enum SetupLabels {
  static func coexistence(_ mode: CoexistenceMode) -> String {
    switch mode {
    case .connectAndRelease: "Take turns"
    case .hold: "Keep connected"
    }
  }
}

extension SensorRunner {
  /// Whether the reader panels (status bar, diagnostics) are shown.
  func showsReader(model: Model) -> Bool {
    #if targetEnvironment(simulator)
      if previewing { return true }
    #endif
    return enabled && !model.demo && model.sensor != nil
  }
}

struct PairSheet: View {
  let model: Model
  let intent: PairingIntent
  let session: PairingSession
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var size
  @State private var confirmingTakeover = false
  @State private var startingOver = false

  var body: some View {
    VStack(spacing: 0) {
      if !session.running {
        HStack(spacing: 12) {
          Button {
            dismiss()
          } label: {
            Text(session.succeeded ? "Done" : "Cancel")
              .padding(.horizontal, 16).frame(minHeight: 44).background(
                Color.surface, in: Capsule())
          }
          Spacer(minLength: 0)
          if session.canResumeWithoutNFC {
            Button {
              startingOver = true
            } label: {
              Text("Start over")
                .padding(.horizontal, 16).frame(minHeight: 44).background(
                  Color.surface, in: Capsule())
            }
            .confirmationDialog(
              "Start over?", isPresented: $startingOver, titleVisibility: .visible
            ) {
              Button("Start over", role: .destructive) { session.reset() }
            } message: {
              Text("You’ll need to scan the sensor again.")
            }
          }
        }.font(.body.weight(.medium)).padding([.horizontal, .top], 20)
      }
      ScrollView {
        VStack(spacing: 20) {
          Text(intent.heading).font(.title2.bold()).accessibilityAddTraits(.isHeader)
          if session.succeeded {
            Label("Paired", systemImage: "checkmark.circle.fill")
              .font(.headline).foregroundStyle(Color.leaf)
              .task {
                AccessibilityNotification.Announcement("Paired").post()
                try? await Task.sleep(for: .seconds(3.5))
                if !Task.isCancelled { dismiss() }
              }
          } else if session.running {
            ProgressView().accessibilityHidden(true)
            Text(session.currentProgress)
          } else if !session.canResumeWithoutNFC,
            let gate = AccountIDRule.pairingGate(model.accountID)
          {
            Text(gate).foregroundStyle(Color.quiet)
            action("Open Settings") {
              dismiss()
              model.tab = 2
            }
          } else {
            if let failure = session.failure {
              Text(failure).foregroundStyle(Color.high)
                .onAppear { AccessibilityNotification.Announcement(failure).post() }
            } else if intent.action == .repair {
              Text("Scan your sensor. If another app is reading it, that app will lose access.")
                .foregroundStyle(Color.quiet)
            } else {
              Text("Hold the top of your iPhone near the sensor.").foregroundStyle(Color.quiet)
            }
            if session.canResumeWithoutNFC {
              action("Try again") { Task { await session.resume() } }
                .accessibilityHint("Continues without a new scan.")
            } else {
              action("Scan") {
                if intent.confirmsTakeover { confirmingTakeover = true } else { scan() }
              }
              .confirmationDialog(
                "Take over \(intent.target ?? "this sensor")?",
                isPresented: $confirmingTakeover, titleVisibility: .visible
              ) {
                Button("Take over", role: .destructive) { scan() }
              } message: {
                Text(
                  "The manufacturer's app stops getting readings. Rescanning there may not bring it back."
                )
              }
            }
          }
        }
        .frame(maxWidth: Layout.settingsWidth)
        .padding(24).frame(maxWidth: .infinity)
      }
      .scrollBounceBehavior(.basedOnSize)
      .multilineTextAlignment(.center)
    }
    .background(Color.ground)
    .interactiveDismissDisabled(session.running)
    .presentationDetents(size.isAccessibilitySize ? [.large] : [.height(300), .large])
    .presentationBackground(Color.ground)
  }

  private func action(_ title: String, perform: @escaping () -> Void) -> some View {
    Button(action: perform) {
      Text(title).font(.headline).foregroundStyle(Color.inkOnGold)
        .padding(.horizontal).frame(maxWidth: .infinity, minHeight: 52)
        .background(Color.gold, in: Capsule())
    }.buttonStyle(.plain)
  }

  private func scan() {
    guard case .success(let accountID) = model.pairingAccountID else { return }
    Task {
      await session.start(mode: intent.mode, accountID: accountID, expectedSerial: intent.serial)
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
              self.error = PlainError.message(for: error)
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
  @State private var expanded = ProcessInfo.processInfo.environment["SUGAR_DIAG_EXPANDED"] != nil
  @State private var confirmingResync =
    ProcessInfo.processInfo.environment["SUGAR_RESYNC_CONFIRM"] != nil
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
        Text(
          remaining > 0
            ? "Wear: \(remaining / 1440)d \(remaining % 1440 / 60)h remaining" : "Past wear time"
        ).font(.footnote)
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
        ForEach(runner.logEntries.suffix(40)) { entry in
          Text(
            "\(entry.date.formatted(date: .omitted, time: .standard)) \(entry.level.rawValue): \(entry.message)"
          )
          .font(.caption2.monospaced()).foregroundStyle(
            entry.level == .warning || entry.level == .error ? Color.orange : Color.quiet)
        }
        Divider()
        VStack(alignment: .leading, spacing: 8) {
          Text("ADVANCED").font(.caption2.bold()).tracking(1.2).foregroundStyle(Color.quiet)
          Button(role: .destructive) {
            confirmingResync = true
          } label: {
            Label("Full resync…", systemImage: "arrow.triangle.2.circlepath")
          }.disabled(runner.fullResyncPending || runner.pairingActive)
          Text(
            runner.fullResyncPending
              ? "Full resync queued. The history is requested as soon as the sensor connects."
              : "Pulls the sensor's whole stored history again. Use it when older readings are missing."
          ).font(.caption).foregroundStyle(Color.quiet)
        }
      }
    }.panel()
      .confirmationDialog(
        "Pull the sensor's full history again?", isPresented: $confirmingResync,
        titleVisibility: .visible
      ) {
        Button("Start full resync") { runner.fullResync() }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(
          "The reader reconnects to the sensor and requests every stored reading from the start of the sensor's life. Nothing is deleted: readings the server and Apple Health already have are skipped. The sensor link drops for a moment and the pull can take several minutes."
        )
      }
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
      GeometryReader { geometry in
        Form {
          formSections
        }
        .frame(width: min(geometry.size.width, Layout.settingsWidth + 40))
        .frame(maxWidth: .infinity)
      }
      .background(Color.ground)
      .navigationTitle("Settings").autocorrectionDisabled().textInputAutocapitalization(.never)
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

  @ViewBuilder private var formSections: some View {
    Group {
        #if targetEnvironment(simulator)
          Section {
            Toggle("Demo mode", isOn: $model.demo).tint(Color.leaf).onChange(of: model.demo) {
              UserDefaults.standard.set(model.demo, forKey: "demo")
              model.reset(clearSensors: true)
            }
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
              flash("Signed out.")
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
          Toggle("Read sensor over Bluetooth", isOn: $runner.enabled).tint(Color.leaf).onChange(of: runner.enabled)
          {
            UserDefaults.standard.set(runner.enabled, forKey: "bleEnabled")
            runner.restart()
          }
          Picker("Share with other app", selection: $runner.mode) {
            ForEach(CoexistenceMode.allCases, id: \.self) { mode in
              Text(SetupLabels.coexistence(mode)).tag(mode)
            }
          }
        } header: {
          Text("Sensor link")
        } footer: {
          Text(
            runner.mode == .hold
              ? "The manufacturer's app gets no readings meanwhile. Swiping Sugar away stops them here too, until you open it."
              : "Reads only while Sugar is open.")
        }
        Section {
          Stepper(value: lowBinding, in: 40...(model.range.high - TargetRange.minimumGap), step: 5) {
            LabeledContent("Low", value: "\(Int(model.range.low)) mg/dL")
          }
          Stepper(value: highBinding, in: (model.range.low + TargetRange.minimumGap)...400, step: 5) {
            LabeledContent("High", value: "\(Int(model.range.high)) mg/dL")
          }
        } header: {
          Text("Target range")
        }
        Section {
          HealthRow(model: model)
          if !model.demo {
            Button(model.healthState == .needsRequest ? "Allow glucose writes" : "Update Health access") {
              Task { await model.authorize() }
            }
          }
        } footer: {
          Text("Writes glucose only")
        }
        Text("Not a medical device. Do not use readings for treatment decisions.").font(.footnote)
          .foregroundStyle(Color.quiet)
    }
  }

  /// Shows a confirmation that clears itself; failures stay on screen.
  private func flash(_ text: String) {
    notice = text
    Task {
      try? await Task.sleep(for: .seconds(3.5))
      if notice == text { notice = nil }
    }
  }

  private var lowBinding: Binding<Double> {
    Binding(
      get: { model.range.low },
      set: { model.setRange(model.range.settingLow($0)) })
  }

  private var highBinding: Binding<Double> {
    Binding(
      get: { model.range.high },
      set: { model.setRange(model.range.settingHigh($0)) })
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
      // Keep the code on screen briefly before handing off to the browser.
      try? await Task.sleep(for: .seconds(2))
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
            flash("Signed in as \(user.name ?? user.email ?? user.id).")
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
          AppLog.note(.signIn, "sign-in not completed: \(action)", level: .warning)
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
