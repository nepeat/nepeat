import Charts
import SensorCore
import SwiftUI

extension Color {
  static func pair(_ light: Int, _ dark: Int) -> Color {
    Color(
      uiColor: UIColor { traits in
        let rgb = traits.userInterfaceStyle == .dark ? dark : light
        return UIColor(
          red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
          blue: CGFloat(rgb & 255) / 255, alpha: 1)
      })
  }
  static let ground = pair(0xe9ecec, 0x000000)
  static let surface = pair(0xffffff, 0x1b2123)
  static let ink = pair(0x14181a, 0xedf1f1)
  static let quiet = pair(0x536064, 0xa0adb0)
  static let gold = pair(0xffd21f, 0xffd21f)
  static let leaf = pair(0x107153, 0x7fd4a8)
}

extension View {
  func panel() -> some View {
    padding(18).frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.surface, in: RoundedRectangle(cornerRadius: 22))
  }
}

@main struct Sugar: App {
  @State private var model = Model()
  @State private var runner = SensorRunner()
  @Environment(\.scenePhase) var phase
  var body: some Scene {
    WindowGroup {
      @Bindable var model = model
      TabView(selection: $model.tab) {
        Dashboard(model: model, runner: runner).tabItem {
          Label("Glucose", systemImage: "chart.xyaxis.line")
        }.tag(
          0)
        Sensors(model: model, runner: runner).tabItem {
          Label("Sensor", systemImage: "sensor.fill")
        }.tag(1)
        Settings(model: model, runner: runner).tabItem {
          Label("Settings", systemImage: "gearshape")
        }.tag(2)
      }
      .tint(Color.ink)
      .preferredColorScheme(.dark)
      .task(id: "identity") {
        // Fail soft: without the bundled identity only cached reconnect works.
        _ = AppIdentityBootstrap.installFromBundle()
      }
      .task(id: "\(model.revision)-\(phase)") {
        while phase == .active && !Task.isCancelled {
          await model.refresh()
          runner.remember(server: model.server, sensor: model.sensor, demo: model.demo)
          try? await Task.sleep(for: .seconds(model.demo ? 10 : model.polling.delay))
        }
      }
      .task(
        id:
          "\(runner.enabled)-\(runner.mode.rawValue)-\(model.selected)-\(model.demo)-\(model.server?.address ?? "")"
      ) {
        runner.remember(server: model.server, sensor: model.sensor, demo: model.demo)
        runner.configure(server: model.server, sensor: model.sensor, demo: model.demo)
      }
    }
  }
}

struct Dashboard: View {
  @Bindable var model: Model
  var runner: SensorRunner
  var body: some View {
    ScrollView {
      VStack(spacing: 16) {
        HStack {
          Image(systemName: "waveform.path.ecg").font(.title3.bold()).foregroundStyle(.black)
            .frame(width: 36, height: 36).background(
              Color.gold, in: RoundedRectangle(cornerRadius: 11))
          Text("Sugar").font(.title.bold()).tracking(-1)
          Spacer()
          Button {
            model.tab = 1
          } label: {
            HStack(spacing: 6) {
              if model.demo { Image(systemName: "play.circle.fill") }
              Text(model.demo ? "Demo" : model.sensor?.title ?? "Sensors").lineLimit(1)
              Image(systemName: "chevron.down").font(.caption2.bold())
            }.font(.subheadline.weight(.medium)).padding(.horizontal, 13).padding(.vertical, 9)
              .background(Color.surface, in: Capsule())
          }
        }.padding(.vertical, 6)
        if model.signedOut {
          VStack(alignment: .leading, spacing: 10) {
            Label(
              model.signInPrompt ?? "Sign in to your server in Settings to see readings.",
              systemImage: "person.crop.circle.badge.exclamationmark")
            Button("Sign in") { model.tab = 2 }.bold()
          }.panel()
        }
        if let error = model.error, !model.signedOut {
          VStack(alignment: .leading, spacing: 10) {
            Label(error, systemImage: "exclamationmark.circle")
            HStack {
              Button(model.server == nil ? "Open Settings" : "Try again") {
                if model.server == nil { model.tab = 2 } else { Task { await model.refresh() } }
              }.bold()
              if model.offline { Text("Showing saved data").font(.footnote) }
            }
          }.panel()
        }
        if let sensor = model.sensor, model.latest == nil {
          Label(sensor.phase(at: model.now).title, systemImage: "clock").panel()
        }
        if runner.enabled && !model.demo && model.sensor != nil {
          VStack(alignment: .leading, spacing: 10) {
            HStack {
              Circle().fill(runner.snapshot.progress.handshakeCompleted ? Color.leaf : Color.quiet)
                .frame(width: 7, height: 7)
              Text(readerPhaseTitle).font(.caption.bold()).foregroundStyle(Color.quiet)
              Spacer()
              Button("Sync now") { runner.syncNow() }.font(.caption.bold())
            }
            if let latest = runner.snapshot.lastSampleAt {
              Text("Last sensor sample: \(latest.formatted(date: .omitted, time: .shortened))")
                .font(.footnote).foregroundStyle(Color.quiet)
            }
            if let remaining = runner.snapshot.telemetry.remainingWearMinutes {
              Text("Sensor reports \(remaining / 1440)d \(remaining % 1440 / 60)h remaining")
                .font(.footnote).foregroundStyle(Color.quiet)
            }
          }.panel()
        }
        if model.summary != nil || model.latest != nil {
          VStack(alignment: .leading, spacing: 18) {
            HStack {
              Text("GLUCOSE").tracking(1.6)
              Spacer()
              if let latest = model.latest {
                TimelineView(.periodic(from: .now, by: 30)) { context in
                  let age = max(0, Int(context.date.timeIntervalSince(latest.date) / 60))
                  HStack(spacing: 6) {
                    Circle().fill(age > 5 ? Color.orange : Color.leaf).frame(width: 7, height: 7)
                    Text(
                      age == 0
                        ? "Just now" : latest.date.formatted(.relative(presentation: .numeric)))
                  }
                }
              }
            }.font(.caption.bold()).foregroundStyle(Color.quiet)
            HStack(spacing: 13) {
              Text(model.latest?.displayValue ?? "—")
                .font(.system(size: 78, weight: .semibold, design: .rounded)).tracking(-3)
                .minimumScaleFactor(0.5).lineLimit(1).contentTransition(.numericText())
              VStack(alignment: .leading, spacing: 4) {
                if let trend = model.trend {
                  Label(trend.1, systemImage: trend.0).font(.headline).foregroundStyle(Color.leaf)
                }
                Text("mg/dL").font(.subheadline.weight(.medium)).foregroundStyle(Color.quiet)
              }
            }
            Graph(model: model)
              .containerRelativeFrame(.vertical) { height, _ in
                min(340, max(140, height - 520))
              }
            HStack(spacing: 0) {
              ForEach(Window.allCases, id: \.self) { period in
                Button {
                  if model.window != period {
                    model.window = period
                    model.reset()
                  }
                } label: {
                  Text(period.rawValue).font(.subheadline.bold())
                    .frame(maxWidth: .infinity, minHeight: 34)
                    .foregroundStyle(period == model.window ? Color.black : Color.quiet)
                    .background(period == model.window ? Color.gold : .clear, in: Capsule())
                }.accessibilityAddTraits(period == model.window ? .isSelected : [])
              }
            }.padding(4).background(Color.ground, in: Capsule())
          }.panel()
          if let summary = model.summary, summary.count > 0 {
            HStack {
              metric("Low", summary.min, "arrow.down")
              Divider()
              metric("Average", summary.avg, "equal")
              Divider()
              metric("High", summary.max, "arrow.up")
            }.panel()
          }
        } else if model.loading {
          ProgressView("Loading readings").frame(maxWidth: .infinity, minHeight: 300)
        } else if model.error == nil, !model.signedOut {
          ContentUnavailableView {
            Label("No sensors yet", systemImage: "sensor")
          } actions: {
            Button("Add a sensor") { model.tab = 1 }
          }.panel()
        }
        Button {
          model.tab = 2
        } label: {
          HealthRow(model: model).panel()
        }
      }.padding(16)
    }.foregroundStyle(Color.ink).background(Color.ground).refreshable { await model.refresh() }
  }

  private var readerPhaseTitle: String {
    switch runner.phase {
    case .idle: return "BLE reader idle"
    case .leasing: return "Leasing sensor"
    case .waitingForLease(let until):
      return
        "Another device holds the lease until \(Date(timeIntervalSince1970: Double(until)).formatted(date: .omitted, time: .shortened))"
    case .capturing: return runner.snapshot.phase.label
    case .uploading: return "Uploading readings"
    case .releasingLease: return "Releasing lease"
    case .cooldown(let seconds): return "Next pull in \(Int(seconds.rounded()))s"
    case .retryBackoff(let seconds, let reason):
      return "Retrying in \(Int(seconds.rounded()))s: \(reason)"
    case .stopped: return "BLE reader stopped"
    case .ended: return "Sensor ended"
    }
  }

  func metric(_ name: String, _ value: Double?, _ icon: String) -> some View {
    VStack(spacing: 7) {
      HStack(spacing: 4) {
        Image(systemName: icon)
        Text(name)
      }.font(.caption.weight(.medium)).foregroundStyle(Color.quiet)
      Text(value?.formatted(.number.precision(.fractionLength(0))) ?? "—").font(
        .title2.bold().monospacedDigit())
    }.frame(maxWidth: .infinity)
  }
}

struct Graph: View {
  let model: Model
  @State private var selection: Date?
  var body: some View {
    let start = Date(timeIntervalSince1970: Double(model.now - model.window.seconds))
    let end = Date(timeIntervalSince1970: Double(model.now))
    let low = max(0, floor(((model.summary?.min ?? 80) - 10) / 20) * 20)
    let high = max(low + 60, ceil(((model.summary?.max ?? 140) + 10) / 20) * 20)
    let selected = selection.flatMap { time in
      model.points.min {
        abs($0.date.timeIntervalSince(time)) < abs($1.date.timeIntervalSince(time))
      }
    }
    if model.points.isEmpty {
      ContentUnavailableView(
        "No readings", systemImage: "chart.xyaxis.line", description: Text("Try a longer window."))
    } else {
      Chart {
        ForEach(model.points) { reading in
          AreaMark(
            x: .value("Time", reading.date), yStart: .value("Base", low),
            yEnd: .value("Glucose", Double(reading.valueMgdl))
          )
          .foregroundStyle(
            LinearGradient(
              colors: [Color.leaf.opacity(0.23), Color.leaf.opacity(0.01)],
              startPoint: .top, endPoint: .bottom))
          LineMark(x: .value("Time", reading.date), y: .value("Glucose", Double(reading.valueMgdl)))
            .foregroundStyle(Color.leaf).lineStyle(StrokeStyle(lineWidth: 2.5, lineJoin: .round))
        }
        if let point = selected ?? model.points.last {
          PointMark(x: .value("Time", point.date), y: .value("Glucose", Double(point.valueMgdl)))
            .symbol {
              Circle().fill(Color.gold).stroke(Color.ink, lineWidth: 2).frame(width: 10, height: 10)
            }
        }
        if let selected {
          RuleMark(x: .value("Selected", selected.date)).foregroundStyle(Color.quiet)
            .annotation(
              position: .top, overflowResolution: .init(x: .fit(to: .chart), y: .disabled)
            ) {
              Text(
                "\(selected.displayValue) · \(selected.date.formatted(date: .abbreviated, time: .shortened))"
              )
              .font(.caption.bold()).padding(6).background(Color.surface, in: Capsule())
            }
        }
      }
      .chartXScale(domain: start...end)
      .chartYScale(domain: low...high)
      .chartYAxis {
        AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { _ in
          AxisGridLine(stroke: StrokeStyle(dash: [3, 4]))
          AxisValueLabel()
        }
      }
      .chartXAxis {
        AxisMarks(
          values: [1, 3, 5, 7].map {
            start.addingTimeInterval(Double(model.window.seconds * $0) / 8)
          }
        ) { value in
          AxisValueLabel {
            if let date = value.as(Date.self) {
              Text(
                model.window.seconds > 86400
                  ? date.formatted(.dateTime.month(.abbreviated).day())
                  : date.formatted(date: .omitted, time: .shortened))
            }
          }
        }
      }.chartXSelection(value: $selection)
    }
  }
}

struct HealthRow: View {
  let model: Model
  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: "heart.fill").font(.title3).foregroundStyle(.pink)
        .frame(width: 38, height: 38).background(
          .pink.opacity(0.1), in: RoundedRectangle(cornerRadius: 11))
      VStack(alignment: .leading, spacing: 3) {
        Text("Apple Health").font(.headline)
        Text(model.healthStatus).font(.subheadline).foregroundStyle(Color.quiet)
      }
      Spacer()
      if model.tab == 0 {
        Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.quiet)
      }
    }
  }
}
