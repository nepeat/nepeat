import SwiftUI

struct Sensors: View {
  @Bindable var model: Model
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
        }.padding()
      }.background(Color.ground).navigationTitle("Sensors").refreshable { await model.refresh() }
        .toolbar {
          Button { adding = true } label: { Label("Add sensor", systemImage: "plus") }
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
          "Activate a new sensor in its manufacturer’s app first. Registration only adds a server record; it doesn’t pair or take over a sensor."
        )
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
    }
  }
}

struct Settings: View {
  @Bindable var model: Model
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
          HealthRow(model: model)
          if !model.demo && !model.authorized {
            Button("Allow glucose writes") { Task { await model.authorize() } }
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
