import Foundation
import SensorCore
import SwiftUI

/// What the sync status bar shows, derived from the engine phase, the reader
/// snapshot and the upload counters. Pure, so it is unit-tested.
struct SyncStatus: Equatable {
  enum Tone: Equatable { case idle, working, good, warning }

  struct Fact: Equatable, Identifiable {
    let label: String
    let value: String
    var id: String { label }
  }

  var title: String
  var detail: String?
  var tone: Tone
  /// History backfill progress, 0...1, while one is known.
  var progress: Double?
  var progressLabel: String?
  var facts: [Fact]
  /// When the current wait ends (next pull or retry), for a countdown.
  var nextAt: Date?
  var nextLabel: String?

  static func make(
    phase: EnginePhase, since: Date, snapshot: ReaderSnapshot, sync: SyncStats,
    fullResyncPending: Bool = false, diagnostics: LinkDiagnostics? = nil, now: Date = Date()
  ) -> SyncStatus {
    var status = SyncStatus(title: "", detail: nil, tone: .idle, facts: [])
    let progress = snapshot.progress
    switch phase {
    case .idle:
      status.title = "Reader idle"
    case .leasing:
      status.title = "Requesting the sensor lease"
      status.tone = .working
    case .waitingForLease(let until):
      status.title = "Another device is reading the sensor"
      status.detail =
        "It holds the lease until \(Date(timeIntervalSince1970: Double(until)).formatted(date: .omitted, time: .shortened))."
      status.tone = .warning
    case .capturing:
      status.tone = .working
      status.detail = snapshot.phaseDetail
      switch snapshot.phase {
      case .streaming(let remaining):
        status.tone = .good
        if progress.backfillDraining {
          status.title = "Streaming · pulling history"
        } else if progress.backfillStalled {
          status.title = "Streaming · history paused"
          status.detail = "The sensor stopped sending history. It resumes on the next connection."
          status.tone = .warning
        } else if !progress.patchStatusReceived, progress.totalSampleCount == 0 {
          status.title = "Connected · waiting for the sensor"
        } else {
          status.title = "Streaming live"
        }
        if let remaining, !progress.backfillDraining {
          status.nextAt = Date().addingTimeInterval(remaining)
          status.nextLabel = "Releases the link"
        }
      case .idle:
        status.title = "Starting the sensor link"
      default:
        status.title = snapshot.phase.label
      }
    case .uploading:
      status.title = "Uploading readings"
      status.tone = .working
    case .releasingLease:
      status.title = "Releasing the sensor lease"
      status.tone = .working
    case .cooldown(let seconds):
      status.title = "Waiting for the next pull"
      status.tone = .good
      status.nextAt = since.addingTimeInterval(seconds)
      status.nextLabel = "Next pull"
    case .retryBackoff(let seconds, let reason):
      status.title = "Retrying soon"
      status.detail = reason
      status.tone = .warning
      status.nextAt = since.addingTimeInterval(seconds)
      status.nextLabel = "Next attempt"
    case .keyRejected(let seconds):
      status.title = "Sensor won't connect"
      status.detail = "If this doesn't pass, pair it again."
      status.tone = .warning
      status.nextAt = since.addingTimeInterval(seconds)
      status.nextLabel = "Next try"
    case .stopped:
      status.title = "Reader stopped"
    case .ended:
      status.title = "Sensor ended"
      status.tone = .warning
    }
    if fullResyncPending, !progress.backfillSent, status.tone != .warning {
      status.detail = status.detail ?? "Full resync queued: history is requested on connect."
    }

    if let fraction = progress.backfillFraction,
      progress.backfillDraining || progress.backfillStalled || fraction < 1
    {
      status.progress = fraction
      let covered = progress.historicCoveredThrough ?? 0
      let target = progress.backfillTarget ?? 0
      status.progressLabel =
        "History \(Int((fraction * 100).rounded(.down)))% · \(Self.span(minutes: covered)) of \(Self.span(minutes: target))"
    } else if progress.backfillSent, progress.backfillTarget != nil {
      status.progressLabel = "History complete"
    }

    if let diagnostics {
      status.facts = held(diagnostics, pending: sync.pending, now: now)
      if let error = sync.lastUploadError {
        status.detail = "Upload failed, will retry: \(error)"
        status.tone = .warning
      }
      return status
    }

    if case .capturing = phase {
      status.facts.append(Fact(label: "Live", value: String(progress.liveSampleCount)))
      status.facts.append(
        Fact(
          label: "History",
          value: String(progress.historicSampleCount + progress.fastSampleCount)))
    }
    if sync.uploaded > 0 || sync.pending > 0 || sync.uploading {
      status.facts.append(Fact(label: "Uploaded", value: String(sync.uploaded)))
    }
    if sync.pending > 0 {
      status.facts.append(Fact(label: "Pending", value: String(sync.pending)))
    }
    if let at = snapshot.lastSampleAt {
      status.facts.append(
        Fact(label: "Last sample", value: at.formatted(date: .omitted, time: .standard)))
    }
    if let at = sync.lastUploadAt {
      status.facts.append(
        Fact(label: "Last upload", value: at.formatted(date: .omitted, time: .standard)))
    }
    if let error = sync.lastUploadError {
      status.detail = "Upload failed, will retry: \(error)"
      status.tone = .warning
    }
    return status
  }

  private static func held(_ diagnostics: LinkDiagnostics, pending: Int, now: Date) -> [Fact] {
    func clock(_ date: Date?) -> String {
      guard let date else { return "–" }
      let today = Calendar.current.isDate(date, inSameDayAs: now)
      return date.formatted(date: today ? .omitted : .abbreviated, time: .shortened)
    }
    var facts = [
      Fact(label: "Connected", value: diagnostics.connectedSince.map { "since " + clock($0) } ?? "no"),
      Fact(label: "Last reading", value: clock(diagnostics.lastReadingAt)),
      Fact(label: "Reconnects today", value: String(diagnostics.reconnectsToday(at: now))),
      Fact(label: "Missed minutes", value: String(diagnostics.missedToday(at: now))),
    ]
    // One or two wait for the next upload all the time; more means trouble.
    if pending > 5 { facts.append(Fact(label: "Not uploaded", value: String(pending))) }
    return facts
  }

  /// Sensor life minutes as "1d 9h" / "5h 40m" / "35m".
  static func span(minutes: Int) -> String {
    let value = max(0, minutes)
    let days = value / 1440
    let hours = value % 1440 / 60
    let mins = value % 60
    if days > 0 { return "\(days)d \(hours)h" }
    if hours > 0 { return "\(hours)h \(mins)m" }
    return "\(mins)m"
  }
}

struct SyncStatusBar: View {
  let runner: SensorRunner
  var pair: () -> Void = {}

  var body: some View {
    let status = SyncStatus.make(
      phase: runner.phase, since: runner.phaseSince, snapshot: runner.snapshot, sync: runner.sync,
      fullResyncPending: runner.fullResyncPending, diagnostics: runner.diagnostics)
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Circle().fill(color(status.tone)).frame(width: 8, height: 8)
        Text(status.title).font(.subheadline.bold())
        Spacer()
        if let next = status.nextAt, let label = status.nextLabel {
          TimelineView(.periodic(from: .now, by: 1)) { context in
            let left = max(0, Int(next.timeIntervalSince(context.date).rounded()))
            Text("\(label) in \(left)s").font(.caption.monospacedDigit())
              .foregroundStyle(Color.quiet)
          }
        } else {
          Button("Sync now") { runner.syncNow() }.font(.caption.bold())
        }
      }
      if let detail = status.detail {
        Text(detail).font(.footnote).foregroundStyle(
          status.tone == .warning ? Color.orange : Color.quiet)
      }
      if case .keyRejected = runner.phase {
        HStack(spacing: 24) {
          Button("Pair again", action: pair).bold()
          Button("Try again") { runner.reconnect() }
        }.font(.subheadline).frame(minHeight: 44).padding(.vertical, -12)
      }
      if let progress = status.progress {
        ProgressView(value: progress).tint(Color.leaf)
      }
      if let label = status.progressLabel {
        Text(label).font(.caption.monospacedDigit()).foregroundStyle(Color.quiet)
      }
      if !status.facts.isEmpty {
        LazyVGrid(
          columns: [
            GridItem(.adaptive(minimum: runner.diagnostics == nil ? 92 : 130), alignment: .leading)
          ], alignment: .leading,
          spacing: 8
        ) {
          ForEach(status.facts) { fact in
            VStack(alignment: .leading, spacing: 1) {
              Text(fact.label.uppercased()).font(.caption2).tracking(0.6)
                .foregroundStyle(Color.quiet)
              Text(fact.value).font(.footnote.weight(.semibold).monospacedDigit())
            }
          }
        }
      }
      if let remaining = runner.snapshot.telemetry.remainingWearMinutes {
        Text(
          remaining > 0
            ? "Sensor reports \(remaining / 1440)d \(remaining % 1440 / 60)h remaining"
            : "Past wear time"
        )
          .font(.caption).foregroundStyle(Color.quiet)
      }
    }
    .panel()
    .accessibilityElement(children: .combine)
  }

  private func color(_ tone: SyncStatus.Tone) -> Color {
    switch tone {
    case .idle: Color.quiet
    case .working: Color.gold
    case .good: Color.leaf
    case .warning: .orange
    }
  }
}
