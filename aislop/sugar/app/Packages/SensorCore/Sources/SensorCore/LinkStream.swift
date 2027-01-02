import Foundation
import ProtocolKit

/// Decodes one link's notifications and decides what to ask the sensor for.
/// No Bluetooth, no clock of its own and no timers, so a test can replay any
/// sequence of messages.
struct LinkStream {
  struct Output {
    var samples: [GlucoseSample] = []
    /// Minutes the sensor reported, including those without a usable value.
    var minutes: [(lifeCount: Int, live: Bool)] = []
    var commands: [PatchControlCommand] = []
    var notes: [String] = []
    var decoded = false
  }

  /// Minutes between the last reading before an interruption and the first
  /// one after it, until the sensor delivered them or has nothing to give.
  private struct Gap {
    var missing: Set<Int>
    var latest: Int
    var requests = 0
    var quietReadings = 0
  }

  static let maxMinuteGap = 1440
  static let maxUndecodedFrames = 3

  let data: DataPlaneSession
  private let mapper: GlucoseSampleMapper
  private let warmupMinutes: Int
  private let wearDurationMinutes: Int?
  private(set) var snapshot: ReaderSnapshot
  /// Covered without a hole; safe to store once the samples are stored.
  private(set) var anchor: BackfillAnchor
  private(set) var undecodedFrames = 0
  private var drain: BackfillDrain?
  private var gap: Gap?
  private var minuteValues: Set<Int> = []
  private var historicValues: Set<Int> = []
  private var historicRequestedAt: Int?

  init(
    data: DataPlaneSession, serial: String, activationEpoch: Int64, warmupMinutes: Int,
    wearDurationMinutes: Int?, anchor: BackfillAnchor, snapshot: ReaderSnapshot
  ) {
    self.data = data
    self.mapper = GlucoseSampleMapper(
      sessionID: serial, activationEpoch: activationEpoch, warmupMinutes: warmupMinutes,
      wearDurationMinutes: wearDurationMinutes)
    self.warmupMinutes = warmupMinutes
    self.wearDurationMinutes = wearDurationMinutes
    self.anchor = anchor
    self.snapshot = snapshot
    self.snapshot.progress = CaptureProgress(handshakeCompleted: true)
    self.snapshot.anchor = anchor
  }

  var draining: Bool { drain?.state == .draining }

  mutating func ingest(_ notification: LinkNotification, known: MinuteLedger, now: Date) -> Output {
    var out = Output()
    switch data.receive(fragment: notification.fragment, channel: notification.channel) {
    case .incomplete:
      return out
    case .undecodable:
      undecodedFrames += 1
      return out
    case .packet(let packet):
      undecodedFrames = 0
      out.decoded = true
      handle(packet.payload, known: known, now: now, out: &out)
    }
    sync()
    return out
  }

  /// Asks again when a history transfer went quiet.
  mutating func tick(now: Date) -> Output {
    var out = Output()
    guard var current = drain, current.state == .draining else { return out }
    switch current.tick(at: now) {
    case .none: break
    case .request(let from):
      if let lifeCount = UInt16(exactly: from) {
        out.commands.append(.historicalBackfillGreaterEqual(lifeCount: lifeCount, family: .sensor))
      }
    case .finished:
      out.notes.append(
        "historic backfill stalled at lc \(current.coveredThrough) of \(current.target)")
    }
    drain = current
    sync()
    return out
  }

  private mutating func handle(
    _ payload: DataPlaneDecodedPayload, known: MinuteLedger, now: Date, out: inout Output
  ) {
    switch payload {
    case .sensorRealtime(let reading):
      let lifeCount = Int(reading.lifeCount)
      snapshot.lastRealtime = reading
      snapshot.telemetry.update(reading: reading)
      let samples = take(mapper.live(from: reading), known: known)
      if let live = samples.first(where: { $0.origin == .live }) {
        snapshot.progress.liveSampleCount += 1
        snapshot.lastValueMgDL = live.valueMgDL
        snapshot.lastLifeCount = live.lifeCount
        snapshot.lastSampleAt = now
      }
      out.samples += samples
      out.minutes.append((lifeCount, true))
      if reading.historicLifeCount > 0 {
        let historic = Int(reading.historicLifeCount)
        noteHistoric(start: historic, end: historic, page: false, now: now)
      }
      noteMinute(lifeCount, live: true, out: &out)
      requestHistory(current: lifeCount, now: now, out: &out)
    case .sensorFastData(let fast):
      let samples = take(mapper.fast(from: fast), known: known)
      snapshot.lastFastData = fast
      snapshot.progress.fastSampleCount += samples.count
      out.samples += samples
      out.minutes.append((Int(fast.lifeCount), false))
      noteMinute(Int(fast.lifeCount), live: false, out: &out)
    case .sensorHistoricalPage(let page):
      let samples = take(mapper.historic(from: page), known: known)
      snapshot.progress.historicSampleCount += samples.count
      out.samples += samples
      let wasDraining = draining
      noteHistoric(
        start: Int(page.lifeCount), end: Int(page.lastLifeCount ?? page.lifeCount), page: true,
        now: now)
      if wasDraining, let drain, drain.state == .complete {
        out.notes.append(
          "historic backfill complete through lc \(drain.coveredThrough) (\(drain.pageCount) page(s), \(drain.requestCount) request(s))"
        )
      }
    case .patchStatus(let status):
      snapshot.progress.patchStatusReceived = true
      snapshot.lastStatus = status
      var telemetry = SensorTelemetry(
        status: status, warmupMinutes: warmupMinutes, wearDurationMinutes: wearDurationMinutes)
      telemetry.ended = status.hasEnded(wearDurationMinutes: wearDurationMinutes)
      snapshot.telemetry = telemetry
      snapshot.lastPatchStatus = telemetry.lastStatusText
      if status.currentLifeCount >= 0 {
        requestHistory(current: Int(status.currentLifeCount), now: now, out: &out)
      }
    default:
      break
    }
  }

  /// One minute value and one five-minute value per life count, whichever way
  /// they come, and none that was stored before a relaunch.
  private mutating func take(_ samples: [GlucoseSample], known: MinuteLedger) -> [GlucoseSample] {
    var out: [GlucoseSample] = []
    for sample in samples {
      switch sample.origin {
      case .live, .fastData:
        guard !known.contains(sample.lifeCount), minuteValues.insert(sample.lifeCount).inserted
        else { continue }
      case .historicPage, .embeddedHistoric, .fastHistoric:
        guard sample.lifeCount > (anchor.lastHistoricLifeCount ?? 0),
          historicValues.insert(sample.lifeCount).inserted
        else { continue }
      }
      out.append(sample)
    }
    return out
  }

  private mutating func noteMinute(_ lifeCount: Int, live: Bool, out: inout Output) {
    if var open = gap {
      if lifeCount > open.latest {
        if lifeCount > open.latest + 1 {
          open.missing.formUnion((open.latest + 1)..<lifeCount)
        }
        open.latest = lifeCount
      }
      if open.missing.remove(lifeCount) != nil {
        open.quietReadings = 0
      } else if live {
        open.quietReadings += 1
      }
      gap = open
      settleGap(out: &out)
      return
    }
    guard let last = anchor.lastLifeCount else {
      if live { anchor.lastLifeCount = lifeCount }
      return
    }
    guard lifeCount > last else { return }
    let first = max(last + 1, warmupMinutes, lifeCount - Self.maxMinuteGap)
    if live, first < lifeCount {
      gap = Gap(missing: Set(first..<lifeCount), latest: lifeCount)
      settleGap(out: &out)
    } else if live || lifeCount == last + 1 {
      anchor.lastLifeCount = lifeCount
    }
  }

  private mutating func settleGap(out: inout Output) {
    guard var open = gap else { return }
    if open.missing.isEmpty || (open.requests >= 2 && open.quietReadings >= 2) {
      if !open.missing.isEmpty {
        out.notes.append("the sensor has no minute values for \(open.missing.count) minute(s)")
      }
      anchor.lastLifeCount = open.latest
      gap = nil
      return
    }
    if open.requests == 0 || open.quietReadings >= 2, let from = open.missing.min(),
      let lifeCount = UInt16(exactly: from)
    {
      open.requests += 1
      open.quietReadings = 0
      out.commands.append(.clinicalBackfillGreaterEqual(lifeCount: lifeCount, family: .sensor))
    }
    gap = open
  }

  /// Once per link as soon as the sensor's position is known, and again only
  /// when the values sent along with the readings left a hole.
  private mutating func requestHistory(current: Int, now: Date, out: inout Output) {
    guard !draining, let plan = BackfillDrain.plan(currentLifeCount: current, anchor: anchor, now: now)
    else { return }
    if let asked = historicRequestedAt {
      guard current - asked >= 10, plan.target - (anchor.lastHistoricLifeCount ?? 0) >= 10 else {
        return
      }
    }
    guard let from = UInt16(exactly: plan.from) else { return }
    historicRequestedAt = current
    drain = plan
    snapshot.progress.backfillSent = true
    out.commands.append(.historicalBackfillGreaterEqual(lifeCount: from, family: .sensor))
  }

  private mutating func noteHistoric(start: Int, end: Int, page: Bool, now: Date) {
    if page, var current = drain {
      if current.ingest(pageStart: start, pageEnd: end, at: now) {
        anchor.lastHistoricLifeCount = max(
          anchor.lastHistoricLifeCount ?? 0, current.coveredThrough)
      }
      drain = current
    } else if !draining, let last = anchor.lastHistoricLifeCount,
      start <= last + BackfillDrain.sampleSpacing, end > last
    {
      anchor.lastHistoricLifeCount = end
      drain?.cover(through: end)
    }
  }

  private mutating func sync() {
    snapshot.anchor = anchor
    guard let drain else { return }
    snapshot.progress.backfillDraining = drain.state == .draining
    snapshot.progress.backfillStalled = drain.state == .stalled
    snapshot.progress.backfillFrom = drain.from
    snapshot.progress.backfillTarget = drain.target
    snapshot.progress.historicCoveredThrough = drain.coveredThrough
    snapshot.progress.historicPageCount = drain.pageCount
    snapshot.progress.backfillRequestCount = drain.requestCount
  }
}
