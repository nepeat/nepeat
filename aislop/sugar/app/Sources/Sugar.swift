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
  static let low = pair(0xc62838, 0xff7b85)
  static let high = pair(0xa15c00, 0xffb84d)
  static let inkOnGold = Color.black
}

extension View {
  func panel() -> some View {
    padding(18).frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.surface, in: RoundedRectangle(cornerRadius: 22))
  }
}

/// Two columns on the open Duo; one column on a phone.
enum Layout {
  static let wideThreshold: CGFloat = 700
  static let settingsWidth: CGFloat = 560
  static let sensorWidth: CGFloat = 330
}

@main struct Sugar: App {
  @UIApplicationDelegateAdaptor private var delegate: SugarDelegate
  @State private var model = Model()
  @State private var runner = SensorRunner.shared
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
        #if targetEnvironment(simulator)
          if let preview = ProcessInfo.processInfo.environment["SUGAR_SYNC_PREVIEW"] {
            runner.loadPreview(preview)
          }
        #endif
      }
      .task(id: "\(model.revision)-\(phase)") {
        while phase == .active && !Task.isCancelled {
          await model.refresh()
          runner.remember(server: model.server, sensor: model.sensor, demo: model.demo)
          // Picks up changed sensor credentials (for example after a takeover).
          runner.configure(server: model.server, sensor: model.sensor, demo: model.demo)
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
  @Environment(\.dynamicTypeSize) private var typeSize
  @ScaledMetric(relativeTo: .largeTitle) private var valueSize: CGFloat = 78
  @ScaledMetric(relativeTo: .largeTitle) private var statusSize: CGFloat = 44

  var body: some View {
    GeometryReader { geometry in
      let wide = geometry.size.width >= Layout.wideThreshold
      ScrollView {
        VStack(spacing: 16) {
          header
          if model.signedOut {
            VStack(alignment: .leading, spacing: 10) {
              Label(
                model.signInPrompt ?? "Sign in to your server in Settings to see readings.",
                systemImage: "person.crop.circle.badge.exclamationmark")
              Button("Sign in") { model.tab = 2 }.bold().frame(minHeight: 44)
            }.panel()
          }
          if let error = model.error, !model.signedOut {
            let layout =
              typeSize.isAccessibilitySize
              ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
              : AnyLayout(HStackLayout(spacing: 12))
            layout {
              Label(error, systemImage: "exclamationmark.circle")
                .frame(maxWidth: .infinity, alignment: .leading)
              Button("Try again") { Task { await model.refresh() } }.bold()
                .frame(minHeight: 44)
            }.panel()
          }
          if runner.showsReader(model: model) {
            SyncStatusBar(runner: runner) {
              model.pairingRequested = true
              model.tab = 1
            }
          }
          if model.summary != nil || model.latest != nil {
            if wide {
              HStack(alignment: .top, spacing: 16) {
                VStack(spacing: 16) {
                  readingPanel(graph: false)
                  if let summary = model.summary, summary.count > 0 {
                    stats(summary, stacked: typeSize.isAccessibilitySize)
                  }
                  healthIfNeeded
                }.frame(maxWidth: .infinity)
                if showsGraph {
                  VStack(spacing: 18) {
                    Graph(model: model)
                      .frame(height: max(220, geometry.size.height - 230))
                    windowPicker
                  }.panel()
                }
              }
            } else {
              VStack(spacing: 16) {
                readingPanel(graph: true)
                if let summary = model.summary, summary.count > 0 {
                  stats(summary, stacked: typeSize.isAccessibilitySize)
                }
                healthIfNeeded
              }
            }
          } else if model.loading {
            ProgressView("Loading readings").frame(maxWidth: .infinity, minHeight: 300)
          } else if model.error == nil, !model.signedOut {
            ContentUnavailableView {
              Label("No sensors yet", systemImage: "sensor")
            } actions: {
              Button("Add a sensor") { model.tab = 1 }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }.panel()
          }
          Text("Not a medical device").font(.footnote).foregroundStyle(Color.quiet)
            .frame(maxWidth: .infinity, alignment: .center).padding(.top, 4)
        }.padding(16)
      }.foregroundStyle(Color.ink).background(Color.ground).refreshable { await model.refresh() }
    }
  }

  private var header: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 10) {
        logo
        Text("Sugar").font(.title.bold()).tracking(-1)
        Spacer(minLength: 8)
        sensorPill
      }
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 10) {
          logo
          Text("Sugar").font(.title.bold()).tracking(-1)
        }
        sensorPill
      }
    }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
  }

  private var logo: some View {
    Image(systemName: "waveform.path.ecg").font(.title3.bold()).foregroundStyle(.black)
      .frame(width: 36, height: 36).background(
        Color.gold, in: RoundedRectangle(cornerRadius: 11))
      .dynamicTypeSize(.large)
  }

  private var sensorPill: some View {
    Menu {
      ForEach(model.sensors) { sensor in
        Button {
          guard model.selected != sensor.id else { return }
          model.selected = sensor.id
          model.reset()
        } label: {
          if model.selected == sensor.id {
            Label(sensor.title, systemImage: "checkmark")
          } else {
            Text(sensor.title)
          }
        }
      }
    } label: {
      HStack(spacing: 6) {
        if model.demo { Image(systemName: "play.circle.fill") }
        Text(model.sensor?.title ?? "No sensor").lineLimit(1)
        Image(systemName: "chevron.down").font(.caption2.bold())
      }.font(.subheadline.weight(.medium)).padding(.horizontal, 13).frame(minHeight: 44)
        .background(Color.surface, in: Capsule())
    }.disabled(model.sensors.isEmpty)
      .accessibilityLabel(
        "\(model.demo ? "Demo sensor" : "Sensor"): \(model.sensor?.title ?? "none")")
  }

  /// The Apple Health card lives on the dashboard only when it needs attention.
  @ViewBuilder private var healthIfNeeded: some View {
    if !model.demo, HealthAccess.showsOnDashboard(model.healthState) {
      Button {
        model.tab = 2
      } label: {
        HealthRow(model: model).panel()
      }.buttonStyle(.plain)
    }
  }

  /// Warmup has nothing to plot; ended sensors keep the window buttons so
  /// older readings stay reachable.
  private var showsGraph: Bool {
    switch model.sensor?.phase(at: model.now) {
    case .warming, .pending: false
    default: true
    }
  }

  /// The age keeps counting between refreshes, so a hanging request cannot
  /// leave an old number looking current.
  private func readingPanel(graph: Bool) -> some View {
    VStack(alignment: .leading, spacing: 18) {
      TimelineView(.periodic(from: .now, by: 15)) { context in
        let display = ReadingDisplay.make(
          sensor: model.sensor, latest: model.latest,
          now: max(model.now, Int(context.date.timeIntervalSince1970)), range: model.range,
          trend: model.trend)
        VStack(alignment: .leading, spacing: 18) {
          HStack {
            Text("GLUCOSE").tracking(1.6)
            Spacer()
            if let age = display?.age {
              Circle().fill(Color.leaf).frame(width: 7, height: 7)
              Text(age).lineLimit(1)
            }
          }.font(.caption.bold()).foregroundStyle(Color.quiet).accessibilityHidden(true)
          if let display { headline(display) }
        }
      }
      if graph, showsGraph {
        if model.points.isEmpty {
          Graph(model: model)
        } else {
          Graph(model: model).containerRelativeFrame(.vertical) { height, _ in
            min(340, max(typeSize.isAccessibilitySize ? 260 : 180, height - 520))
          }
        }
        windowPicker
      }
    }.panel()
  }

  private func headline(_ display: ReadingDisplay) -> some View {
    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(alignment: .center, spacing: 13))
    return VStack(alignment: .leading, spacing: 4) {
      switch display.kind {
      case .status:
        Text(display.headline)
          .font(.system(size: statusSize, weight: .semibold, design: .rounded)).tracking(-1)
          .minimumScaleFactor(0.5).lineLimit(2)
        if let detail = display.detail {
          Text(detail).font(.title3.weight(.medium)).foregroundStyle(Color.quiet)
        }
      case .old:
        // Drawn, because the rounded em dash glyph reads as a thick white bar.
        Capsule().fill(Color.quiet).frame(width: 46, height: 6).frame(height: 56)
        if let caption = display.caption {
          Text(caption).font(.headline).foregroundStyle(Color.quiet)
        }
      case .current, .aging:
        layout {
          Text(display.headline)
            .font(.system(size: valueSize, weight: .semibold, design: .rounded)).tracking(-3)
            .minimumScaleFactor(0.5).lineLimit(1).contentTransition(.numericText())
            .foregroundStyle(display.kind == .current ? levelColor(display.level) : Color.quiet)
          VStack(alignment: .leading, spacing: 4) {
            if let trend = display.trend {
              Label(trend.word, systemImage: trend.symbol).font(.headline)
                .foregroundStyle(Color.ink)
            }
            HStack(spacing: 6) {
              if let word = display.level.word {
                Text(word).font(.headline).foregroundStyle(levelColor(display.level))
              }
              if let slot = display.slot {
                Text(slot)
                  .font(display.kind == .aging ? .headline : .subheadline.weight(.medium))
                  .foregroundStyle(Color.quiet)
              }
            }
          }
        }
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(display.accessibility)
  }

  private func levelColor(_ level: GlucoseLevel) -> Color {
    switch level {
    case .normal: Color.ink
    case .low: Color.low
    case .high: Color.high
    }
  }

  private var windowPicker: some View {
    HStack(spacing: 0) {
      ForEach(Window.allCases, id: \.self) { period in
        Button {
          if model.window != period {
            model.window = period
            model.reset()
          }
        } label: {
          Text(period.rawValue).font(.subheadline.bold())
            .lineLimit(1).minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(period == model.window ? Color.inkOnGold : Color.quiet)
            .background(period == model.window ? Color.gold : .clear, in: Capsule())
        }.accessibilityAddTraits(period == model.window ? .isSelected : [])
      }
    }.dynamicTypeSize(...DynamicTypeSize.accessibility1)
      .padding(4).background(Color.ground, in: Capsule())
  }

  @ViewBuilder private func stats(_ summary: Summary, stacked: Bool) -> some View {
    if stacked {
      VStack(spacing: 14) {
        metric("Low", summary.min, "arrow.down")
        Divider()
        metric("Average", summary.avg, "equal")
        Divider()
        metric("High", summary.max, "arrow.up")
      }.panel()
    } else {
      HStack(spacing: 0) {
        metric("Low", summary.min, "arrow.down")
        Divider()
        metric("Average", summary.avg, "equal")
        Divider()
        metric("High", summary.max, "arrow.up")
      }.fixedSize(horizontal: false, vertical: true).panel()
    }
  }

  func metric(_ name: String, _ value: Double?, _ icon: String) -> some View {
    VStack(spacing: 7) {
      HStack(spacing: 4) {
        Image(systemName: icon)
        Text(name)
      }.font(.caption.weight(.medium)).foregroundStyle(Color.quiet)
        .lineLimit(1).minimumScaleFactor(0.7)
      Text(value?.formatted(.number.precision(.fractionLength(0))) ?? "—").font(
        .title2.bold().monospacedDigit())
    }.frame(maxWidth: .infinity)
      .accessibilityElement(children: .combine)
  }
}

struct Graph: View {
  let model: Model
  @State private var selection: Date?
  @Environment(\.dynamicTypeSize) private var typeSize
  @ScaledMetric(relativeTo: .headline) private var labelSpace: CGFloat = 40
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
      emptyGraph
    } else {
      GeometryReader { geometry in
        Chart {
          if model.range.low < high, model.range.high > low {
            RectangleMark(
              yStart: .value("Range low", max(low, model.range.low)),
              yEnd: .value("Range high", min(high, model.range.high))
            )
            .foregroundStyle(Color.leaf.opacity(0.07))
          }
          ForEach(model.points) { reading in
            AreaMark(
              x: .value("Time", reading.date), yStart: .value("Base", low),
              yEnd: .value("Glucose", Double(reading.valueMgdl))
            )
            .foregroundStyle(
              LinearGradient(
                colors: [Color.leaf.opacity(0.23), Color.leaf.opacity(0.01)],
                startPoint: .top, endPoint: .bottom))
            LineMark(
              x: .value("Time", reading.date), y: .value("Glucose", Double(reading.valueMgdl))
            )
            .foregroundStyle(Color.leaf).lineStyle(StrokeStyle(lineWidth: 2.5, lineJoin: .round))
          }
          if let selected {
            RuleMark(x: .value("Selected", selected.date)).foregroundStyle(Color.quiet)
              .annotation(
                position: .top, spacing: 6,
                overflowResolution: .init(x: .fit(to: .chart), y: .disabled)
              ) {
                let value = Text(selected.displayValue).font(.headline.bold().monospacedDigit())
                let time = Text(selected.date, format: timestamp).font(.subheadline.weight(.medium))
                Text("\(value)  \(time)")
                  .lineLimit(1).minimumScaleFactor(0.6)
                  .foregroundStyle(Color.inkOnGold).padding(.horizontal, 12).padding(.vertical, 5)
                  .background(Color.gold, in: Capsule())
                  .frame(maxWidth: geometry.size.width)
              }
          }
          if let point = selected ?? model.points.last {
            PointMark(x: .value("Time", point.date), y: .value("Glucose", Double(point.valueMgdl)))
              .symbol {
                Circle().fill(Color.gold).stroke(Color.ink, lineWidth: 2).frame(
                  width: 10, height: 10)
              }
          }
        }
        .chartXScale(domain: start...end)
        .chartYScale(domain: low...high)
        .chartYAxis {
          AxisMarks(position: .leading, values: .automatic(desiredCount: typeSize.isAccessibilitySize ? 2 : 4)) { _ in
            AxisGridLine(stroke: StrokeStyle(dash: [3, 4]))
            AxisValueLabel()
          }
        }
        .chartXAxis {
          AxisMarks(values: xAxisValues(start: start)) { value in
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
      .padding(.top, labelSpace).padding(.trailing, 10)
    }
  }

  private var timestamp: Date.FormatStyle {
    let time = Date.FormatStyle.dateTime.hour().minute()
    return model.window.seconds >= 86400 ? time.month(.abbreviated).day() : time
  }

  /// Two time labels at large text sizes so they do not overlap.
  private func xAxisValues(start: Date) -> [Date] {
    let fractions = typeSize.isAccessibilitySize ? [0, 4] : [1, 3, 5, 7]
    return fractions.map { start.addingTimeInterval(Double(model.window.seconds * $0) / 8) }
  }

  /// No readings: only an active sensor is told to try a longer window.
  @ViewBuilder private var emptyGraph: some View {
    let phase = model.sensor?.phase(at: model.now)
    if case .active = phase {
      ContentUnavailableView(
        "No readings", systemImage: "chart.xyaxis.line", description: Text("Try a longer window."))
    } else {
      Text("No readings in this window").font(.subheadline).foregroundStyle(Color.quiet)
        .frame(maxWidth: .infinity, minHeight: 60)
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
        .dynamicTypeSize(.large)
      VStack(alignment: .leading, spacing: 3) {
        Text("Apple Health").font(.headline)
        Text(model.healthStatus).font(.subheadline).foregroundStyle(Color.quiet)
          .lineLimit(2).minimumScaleFactor(0.8)
      }
      Spacer(minLength: 0)
      if model.tab == 0 {
        Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.quiet)
      }
    }
  }
}
