import Foundation
import ProtocolKit

#if canImport(CoreBluetooth)
  @preconcurrency import CoreBluetooth

  /// Owns the BLE link and the coexistence loop. Never runs the full handshake:
  /// authorization goes through `PairingStrategy`, whose production implementation
  /// only calls `PairingFlow.runCachedReconnectHandshake` (0x11 -> Challenge ->
  /// Phase 5 with stored kAuth + blePin -> Phase 6). A full handshake would
  /// overwrite the sensor's cached kAuth and lock the vendor app out until NFC.
  public actor ReaderEngine {
    public static let dataPlaneSubscriptionOrder: [CBUUID] = [
      PatchSensorGATT.Char.patchControl,
      PatchSensorGATT.Char.eventLog,
      PatchSensorGATT.Char.historicData,
      PatchSensorGATT.Char.clinicalData,
      PatchSensorGATT.Char.factoryData,
      PatchSensorGATT.Char.glucoseData,
      PatchSensorGATT.Char.patchStatus,
    ]

    public struct Configuration: Sendable {
      public var policy: CoexistencePolicy
      public var warmupMinutes: Int
      public var wearDurationMinutes: Int?
      public var captureWindow: TimeInterval
      public var minimumHold: TimeInterval
      public var cooldown: TimeInterval
      public var connectTimeout: TimeInterval
      public var scanWindow: TimeInterval
      public var commandTimeout: TimeInterval
      public var cccdTimeout: TimeInterval
      public var peripheralUUID: UUID?
      /// Advertised local name to match while scanning. Without it the first
      /// sensor advertising the data service is taken.
      public var expectedName: String?
      /// Scan windows tried per cycle before giving up with `sensorNotFound`.
      public var scanAttempts: Int
      public var anchor: BackfillAnchor
      public var writeHealth: Bool
      public var maxCycles: Int?
      public var pairing: any PairingStrategy

      public init(
        policy: CoexistencePolicy = .default,
        warmupMinutes: Int = 60,
        wearDurationMinutes: Int? = nil,
        peripheralUUID: UUID? = nil,
        expectedName: String? = nil,
        scanAttempts: Int = 3,
        anchor: BackfillAnchor = BackfillAnchor(),
        writeHealth: Bool = true,
        maxCycles: Int? = nil,
        pairing: any PairingStrategy = CachedReconnectStrategy()
      ) {
        self.policy = policy
        self.warmupMinutes = warmupMinutes
        self.wearDurationMinutes = wearDurationMinutes
        self.captureWindow = policy.captureWindow
        self.minimumHold = policy.minimumHold
        self.cooldown = policy.cooldown
        self.connectTimeout = policy.connectTimeout
        self.scanWindow = policy.scanWindow
        self.commandTimeout = 2
        self.cccdTimeout = 15
        self.peripheralUUID = peripheralUUID
        self.expectedName = expectedName
        self.scanAttempts = scanAttempts
        self.anchor = anchor
        self.writeHealth = writeHealth
        self.maxCycles = maxCycles
        self.pairing = pairing
      }
    }

    public typealias SnapshotHandler = @Sendable (ReaderSnapshot) -> Void
    /// Receives decoded samples every few seconds while the link is up,
    /// together with the backfill position that includes them.
    public typealias SampleHandler = @Sendable ([GlucoseSample], BackfillAnchor) async -> Void

    private let credentials: ReaderCredentials
    private let sessionID: String
    private let activationEpoch: Int64
    private let configuration: Configuration
    private let health: HealthWriting?
    private let log: ReaderLog
    private let onSnapshot: SnapshotHandler?
    private let sampleHandler: SampleHandler?
    private let scanner: SensorScanner
    private var runTask: Task<Void, Never>?
    private var snapshot = ReaderSnapshot()
    private var anchor: BackfillAnchor
    private var dedupe = SampleDeduplicator()
    private var pendingSamples: [GlucoseSample] = []
    private var captureSamples: [GlucoseSample] = []
    private var drain: BackfillDrain?

    public init(
      credentials: ReaderCredentials,
      sessionID: String,
      activationEpoch: Int64,
      configuration: Configuration = Configuration(),
      health: HealthWriting? = nil,
      log: ReaderLog = ReaderLog(),
      onSnapshot: SnapshotHandler? = nil,
      sampleHandler: SampleHandler? = nil
    ) {
      self.credentials = credentials
      self.sessionID = sessionID
      self.activationEpoch = activationEpoch
      self.configuration = configuration
      self.health = health
      self.log = log
      self.onSnapshot = onSnapshot
      self.sampleHandler = sampleHandler
      self.anchor = configuration.anchor
      self.scanner = SensorScanner(configuration: .foreground)
    }

    public func currentSnapshot() -> ReaderSnapshot { snapshot }
    public func currentAnchor() -> BackfillAnchor { anchor }

    public func start() {
      guard runTask == nil else { return }
      runTask = Task { [weak self] in await self?.run() }
    }

    public func stop() {
      runTask?.cancel()
      runTask = nil
    }

    public func update(anchor: BackfillAnchor) {
      self.anchor = anchor
    }

    /// Runs one connect/capture/release cycle and returns everything decoded
    /// during it. Used by `SensorEngine` after it has acquired the server lease.
    public func captureOnce() async throws -> (
      samples: [GlucoseSample], snapshot: ReaderSnapshot, reason: ReleaseReason
    ) {
      let reason = try await captureCycle()
      return (captureSamples, snapshot, reason)
    }

    // MARK: - Loop

    private func run() async {
      var attempt = 0
      var cycles = 0
      let policy = configuration.policy

      while !Task.isCancelled {
        if let max = configuration.maxCycles, cycles >= max {
          await setPhase(.idle)
          return
        }
        do {
          let outcome = try await captureCycle()
          cycles += 1
          snapshot.cycleCount = cycles
          attempt = 0
          await setPhase(.releasing(outcome))
          let delay = policy.delayAfterRelease(reason: outcome)
          if outcome == .stoppedByUser {
            await setPhase(.idle)
            return
          }
          if delay > 0 {
            await setPhase(
              .waiting(
                reason: policy.mode == .connectAndRelease
                  ? "cooldown, vendor app has the link" : "reconnect",
                seconds: delay))
            if await sleep(delay) {
              await setPhase(.idle)
              return
            }
          }
        } catch is CancellationError {
          await setPhase(.idle)
          return
        } catch {
          if Task.isCancelled {
            await setPhase(.idle)
            return
          }
          attempt += 1
          let delay = policy.failureBackoff(attempt: attempt)
          await log.append(
            .warning, "cycle failed: \(Self.describe(error)); retrying in \(Int(delay))s")
          await setPhase(.failed(Self.describe(error)))
          await setPhase(.waiting(reason: "retry after failure", seconds: delay))
          if await sleep(delay) {
            await setPhase(.idle)
            return
          }
        }
      }
      await setPhase(.idle)
    }

    private func sleep(_ seconds: TimeInterval) async -> Bool {
      guard seconds > 0 else { return Task.isCancelled }
      do {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        return Task.isCancelled
      } catch {
        return true
      }
    }

    // MARK: - One connect / capture / release cycle

    private func captureCycle() async throws -> ReleaseReason {
      snapshot.progress = CaptureProgress()
      snapshot.phaseDetail = nil
      snapshot.anchor = anchor
      captureSamples = []
      pendingSamples = []
      drain = nil
      await emit()

      await setPhase(.connecting)
      try Task.checkCancellation()
      try await scanner.waitUntilReady()
      let session = try await connectSession()
      defer { scanner.disconnect(session) }

      snapshot.peripheralUUID = session.peripheral.identifier
      snapshot.phaseDetail = nil
      await log.append(.notice, "connected to sensor; starting cached reconnect handshake")
      await setPhase(.handshaking)

      let transport = SensorSessionTransport(session: session)
      let handshake: CachedReconnectHandshakeResult
      do {
        handshake = try await configuration.pairing.handshake(
          transport: transport,
          credentials: credentials,
          commandTimeout: configuration.commandTimeout
        )
      } catch let error as PairingStrategyError {
        // The full handshake is configured but not usable (missing identity);
        // fall back to the cached path rather than failing the cycle.
        await log.append(.warning, "full handshake unavailable (\(error)); cached reconnect")
        let flow = try PairingFlow(
          transport: transport, sensorCertSigningKeys: Patch3PatchSigningKey.known)
        handshake = try await flow.runCachedReconnectHandshake(
          tail4: credentials.blePin,
          phase5RawKey: credentials.kAuth,
          commandTimeout: configuration.commandTimeout
        )
      } catch {
        await log.append(.warning, "handshake failed: \(Self.describe(error))")
        throw error
      }
      await setDetail("Enabling sensor notifications")
      let dataPlane = try DataPlaneSession(sessionMaterial: handshake.sessionMaterial)
      snapshot.progress.handshakeCompleted = true
      await log.append(.notice, "Phase 6 OK; session keys fresh for this connection")
      await emit()

      try Task.checkCancellation()
      for uuid in Self.dataPlaneSubscriptionOrder {
        try await session.setNotify(false, for: uuid, timeout: configuration.cccdTimeout)
        try await session.setNotify(true, for: uuid, timeout: configuration.cccdTimeout)
      }
      await log.append(.notice, "data-plane notifications armed")
      await setDetail("Waiting for the sensor's first reading")

      return await streamAndDecide(session: session, dataPlane: dataPlane)
    }

    private func connectSession() async throws -> SensorSession {
      if let id = configuration.peripheralUUID {
        let known = await scanner.retrievePeripherals(withIdentifiers: [id])
        if let peripheral = known.first {
          let timeout = configuration.connectTimeout
          await setDetail(
            "Waiting for the remembered sensor to accept a connection (up to \(Int(timeout))s)")
          do {
            return try await scanner.connect(peripheral, timeout: timeout)
          } catch {
            await log.append(
              .warning,
              "connect to remembered sensor failed (\(Self.describe(error))); scanning instead")
          }
        } else {
          await log.append(.notice, "remembered sensor is unknown to Bluetooth; scanning instead")
        }
      }
      let attempts = max(1, configuration.scanAttempts)
      let window = Int(configuration.scanWindow.rounded())
      let expected = configuration.expectedName?.uppercased()
      for attempt in 1...attempts {
        try Task.checkCancellation()
        snapshot.phaseDetail =
          "Scan \(attempt) of \(attempts), up to \(window)s. The sensor advertises in bursts about a minute apart."
        await setPhase(.scanning)
        if let found = try await scanFirst(expectedName: expected) {
          await log.append(
            .notice,
            "found sensor (\(expected == nil ? "first advertiser" : "name match")) rssi=\(found.rssi) on scan \(attempt)"
          )
          snapshot.peripheralName = found.name
          snapshot.phaseDetail = "Sensor found, connecting"
          await setPhase(.connecting)
          return try await scanner.connect(found.peripheral, timeout: configuration.connectTimeout)
        }
        await log.append(
          .warning, "scan \(attempt) of \(attempts): no matching sensor advertised in \(window)s")
      }
      throw ReaderEngineError.sensorNotFound(seconds: attempts * window)
    }

    private func scanFirst(expectedName: String?) async throws -> DiscoveredSensor? {
      let stream = scanner.startScan()
      defer { scanner.stopScan() }
      let window = configuration.scanWindow
      return try await withThrowingTaskGroup(of: DiscoveredSensor?.self) { group in
        group.addTask {
          for await sensor in stream {
            guard let expectedName else { return sensor }
            if sensor.name?.uppercased() == expectedName { return sensor }
          }
          return nil
        }
        group.addTask {
          try await Task.sleep(nanoseconds: UInt64(window * 1_000_000_000))
          return nil
        }
        let first = try await group.next() ?? nil
        group.cancelAll()
        return first
      }
    }

    private func streamAndDecide(session: SensorSession, dataPlane: DataPlaneSession) async
      -> ReleaseReason
    {
      let mapper = GlucoseSampleMapper(
        sessionID: sessionID,
        activationEpoch: activationEpoch,
        warmupMinutes: configuration.warmupMinutes,
        wearDurationMinutes: configuration.wearDurationMinutes
      )
      dedupe = SampleDeduplicator()
      let startedAt = Date()
      let policy = configuration.policy

      func remaining() -> TimeInterval? {
        guard policy.mode == .connectAndRelease else { return nil }
        return max(0, configuration.captureWindow - Date().timeIntervalSince(startedAt))
      }

      let notifications = session.notifications()
      let result: ReleaseReason = await withTaskCancellationHandler {
        await withTaskGroup(of: ReleaseReason?.self) { group in
          group.addTask { [weak self] in
            for await event in notifications {
              guard let self else { return nil }
              await self.handle(
                event: event, dataPlane: dataPlane, mapper: mapper, session: session)
            }
            return .linkLost
          }
          group.addTask { [weak self] in
            while !Task.isCancelled {
              guard let self else { return nil }
              try? await Task.sleep(nanoseconds: 1_000_000_000)
              guard !Task.isCancelled else { return nil }
              await self.backfillTick(session: session, dataPlane: dataPlane)
              let snapshot = await self.snapshot
              let elapsed = Date().timeIntervalSince(startedAt)
              switch policy.decide(progress: snapshot.progress, elapsed: elapsed) {
              case .release(let reason):
                return reason
              case .keepHolding:
                await self.updateStreamingPhase(remaining: remaining())
              }
            }
            return nil
          }
          group.addTask { [weak self] in
            while !Task.isCancelled {
              try? await Task.sleep(nanoseconds: 5_000_000_000)
              guard !Task.isCancelled, let self else { return nil }
              await self.flushPendingSamples()
            }
            return nil
          }
          var reason: ReleaseReason = .linkLost
          for await first in group {
            if let first {
              reason = first
              break
            }
          }
          session.handleDisconnect(error: nil)
          group.cancelAll()
          return reason
        }
      } onCancel: {
        session.handleDisconnect(error: nil)
      }
      await flushPendingSamples()
      if Task.isCancelled { return .stoppedByUser }
      return result
    }

    private func updateStreamingPhase(remaining: TimeInterval?) async {
      let phase = ReaderPhase.streaming(remaining: remaining)
      let receiving =
        snapshot.progress.patchStatusReceived || snapshot.progress.totalSampleCount > 0
      let detail: String? = receiving ? nil : "Waiting for the sensor's first reading"
      if snapshot.phase != phase || snapshot.phaseDetail != detail {
        snapshot.phase = phase
        snapshot.phaseDetail = detail
        await emit()
      }
    }

    private func handle(
      event: NotifyEvent,
      dataPlane: DataPlaneSession,
      mapper: GlucoseSampleMapper,
      session: SensorSession
    ) async {
      guard let channel = DataPlaneChannel(uuidString: event.characteristic.uuidString) else {
        return
      }
      guard let packet = dataPlane.ingest(fragment: event.fragment, channel: channel) else {
        return
      }

      switch packet.payload {
      case .sensorRealtime(let reading):
        snapshot.lastRealtime = reading
        snapshot.telemetry.update(reading: reading)
        let samples = dedupe.take(mapper.live(from: reading))
        snapshot.progress.liveSampleCount += samples.filter { $0.origin == .live }.count
        if let live = samples.first(where: { $0.origin == .live }) {
          snapshot.lastValueMgDL = live.valueMgDL
          snapshot.lastLifeCount = live.lifeCount
          snapshot.lastSampleAt = Date()
        }
        noteMinuteData(samples)
        if reading.historicLifeCount > 0 {
          noteHistoric(
            start: Int(reading.historicLifeCount), end: Int(reading.historicLifeCount),
            page: false)
        }
        enqueue(samples)
        await log.append(
          .debug,
          "realtime lc=\(reading.lifeCount)"
        )
        await emit()
        await requestBackfillIfNeeded(
          currentLifeCount: Int(reading.lifeCount), session: session, dataPlane: dataPlane)
      case .sensorHistoricalPage(let page):
        let samples = dedupe.take(mapper.historic(from: page))
        snapshot.progress.historicSampleCount += samples.count
        let start = Int(page.lifeCount)
        let end = Int(page.lastLifeCount ?? page.lifeCount)
        let wasDraining = drain?.state == .draining
        noteHistoric(start: start, end: end, page: true)
        enqueue(samples)
        await log.trace(
          "historic page lc \(start)...\(end): \(samples.count) usable, covered \(anchor.lastHistoricLifeCount.map(String.init) ?? "-")"
        )
        if let drain {
          if wasDraining, drain.state == .complete {
            await log.append(
              .notice,
              "historic backfill complete through lc \(drain.coveredThrough) (\(drain.pageCount) page(s), \(drain.requestCount) request(s))",
              category: .sync
            )
          } else if drain.state == .draining, drain.pageCount % 50 == 0 {
            await log.append(
              .notice,
              "historic backfill at lc \(drain.coveredThrough) of \(drain.target) (\(drain.pageCount) pages)",
              category: .sync
            )
          }
        }
        await emit()
      case .sensorFastData(let fast):
        snapshot.lastFastData = fast
        let samples = dedupe.take(mapper.fast(from: fast))
        snapshot.progress.fastSampleCount += samples.count
        noteMinuteData(samples)
        enqueue(samples)
        await log.append(
          .debug, "clinical page lc=\(fast.lifeCount): \(samples.count) usable sample(s)")
        await emit()
      case .clinicalReadingRecord(let record):
        snapshot.lastClinicalRecord = record
        await log.append(
          .debug,
          "clinical record lc=\(record.lifeCount)"
        )
        await emit()
      case .patchStatus(let status):
        snapshot.progress.patchStatusReceived = true
        snapshot.lastStatus = status
        snapshot.telemetry = SensorTelemetry(
          status: status,
          warmupMinutes: configuration.warmupMinutes,
          wearDurationMinutes: configuration.wearDurationMinutes
        )
        snapshot.telemetry.ended = status.hasEnded(
          wearDurationMinutes: configuration.wearDurationMinutes)
        snapshot.lastPatchStatus = snapshot.telemetry.lastStatusText
        await log.append(
          .notice,
          "patchStatus state=\(status.patchState) lc \(status.currentLifeCount) error=\(status.errorData) disconnect reasons stack=\(Self.text(status.stackDisconnectReason)) app=\(Self.text(status.appDisconnectReason))"
        )
        await emit()
        await requestBackfillIfNeeded(
          currentLifeCount: Int(status.currentLifeCount), session: session, dataPlane: dataPlane)
      default:
        break
      }
    }

    /// Sends the backfill requests once per connection. The patch status is
    /// the usual trigger; a sensor that is already streaming may not send one
    /// after a reconnect, so the first realtime reading triggers it as well.
    private func requestBackfillIfNeeded(
      currentLifeCount current: Int, session: SensorSession, dataPlane: DataPlaneSession
    ) async {
      guard !snapshot.progress.backfillSent, !snapshot.progress.backfillChecked, current >= 0
      else { return }
      snapshot.progress.backfillChecked = true
      let plan = BackfillDrain.plan(currentLifeCount: current, anchor: anchor)
      let commands = dataPlane.backfillCommands(currentLifeCount: current, anchor: anchor)
      for command in commands {
        let historic = command.label.hasPrefix("historic")
        if await send(command, session: session, dataPlane: dataPlane), historic {
          drain = plan
        }
      }
      if commands.isEmpty {
        await log.append(
          .notice, "backfill: nothing to request at lc \(current), history is current",
          category: .sync)
      }
      snapshot.progress.backfillSent = !commands.isEmpty
      syncBackfillProgress()
      await emit()
    }

    @discardableResult
    private func send(
      _ command: PatchControlCommand, session: SensorSession, dataPlane: DataPlaneSession
    ) async -> Bool {
      do {
        let frame = try dataPlane.patchControlFrame(for: command)
        try await session.writeRaw(frame.raw, to: PatchSensorGATT.Char.patchControl)
        await log.append(.notice, "backfill request: \(command.label)", category: .sync)
        return true
      } catch {
        await log.append(
          .warning, "backfill request \(command.label) not sent: \(Self.describe(error))",
          category: .sync
        )
        return false
      }
    }

    /// Resumes a historic backfill that went quiet before reaching its target.
    private func backfillTick(session: SensorSession, dataPlane: DataPlaneSession) async {
      guard var current = drain, current.state == .draining else { return }
      let action = current.tick()
      drain = current
      switch action {
      case .none:
        return
      case .request(let from):
        await log.append(
          .notice,
          "historic backfill quiet at lc \(current.coveredThrough) of \(current.target); asking again",
          category: .sync
        )
        if let lifeCount = UInt16(exactly: from) {
          await send(
            .historicalBackfillGreaterEqual(lifeCount: lifeCount, family: .sensor),
            session: session, dataPlane: dataPlane)
        }
      case .finished:
        await log.append(
          .warning,
          "historic backfill stalled at lc \(current.coveredThrough) of \(current.target); it resumes from there on the next connection",
          category: .sync
        )
      }
      syncBackfillProgress()
      await emit()
    }

    /// Advances the historic anchor only across data that continues what is
    /// already covered, so a single recent page cannot hide an older hole.
    private func noteHistoric(start: Int, end: Int, page: Bool) {
      if page, var current = drain {
        if current.ingest(pageStart: start, pageEnd: end) {
          anchor.lastHistoricLifeCount = max(
            anchor.lastHistoricLifeCount ?? 0, current.coveredThrough)
        }
        drain = current
      } else if drain?.state != .draining, let last = anchor.lastHistoricLifeCount,
        start <= last + BackfillDrain.sampleSpacing, end > last
      {
        anchor.lastHistoricLifeCount = end
        drain?.cover(through: end)
      }
      syncBackfillProgress()
    }

    private func noteMinuteData(_ samples: [GlucoseSample]) {
      for sample in samples where sample.origin == .live || sample.origin == .fastData {
        anchor.lastLifeCount = max(anchor.lastLifeCount ?? 0, sample.lifeCount)
      }
      snapshot.anchor = anchor
    }

    private func syncBackfillProgress() {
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

    private func enqueue(_ samples: [GlucoseSample]) {
      guard !samples.isEmpty else { return }
      captureSamples.append(contentsOf: samples)
      pendingSamples.append(contentsOf: samples)
    }

    private func flushPendingSamples() async {
      if !pendingSamples.isEmpty {
        let batch = pendingSamples
        pendingSamples.removeAll()
        await writeToHealth(batch)
        await sampleHandler?(batch, anchor)
      }

    }

    private func writeToHealth(_ batch: [GlucoseSample]) async {
      guard !batch.isEmpty else { return }
      guard configuration.writeHealth, let health else { return }
      let outcome = await health.write(batch)
      snapshot.lastHealthOutcome = outcome
      switch outcome {
      case .written(let count):
        await log.append(.notice, "HealthKit wrote \(count) sample(s)", category: .health)
      case .skipped(let reason):
        await log.append(.warning, "HealthKit skipped: \(reason)", category: .health)
      case .failed(let reason):
        await log.append(.error, "HealthKit failed: \(reason)", category: .health)
      }
      await emit()
    }

    // MARK: - State helpers

    private func setPhase(_ phase: ReaderPhase) async {
      snapshot.phase = phase
      await emit()
    }

    private func setDetail(_ detail: String?) async {
      snapshot.phaseDetail = detail
      await emit()
    }

    private func emit() async {
      onSnapshot?(snapshot)
    }

    nonisolated private static func text(_ value: Int8?) -> String {
      value.map(String.init) ?? "-"
    }

    nonisolated static func describe(_ error: Error) -> String {
      ReaderErrorText.detail(error)
    }
  }

  public enum ReaderEngineError: Error, Equatable, CustomStringConvertible, LocalizedError {
    /// No (matching) sensor advertised during all scan windows of a cycle.
    case sensorNotFound(seconds: Int)

    public var description: String {
      switch self {
      case .sensorNotFound(let seconds):
        return "no sensor advertising the data service was found in \(seconds)s of scanning"
      }
    }

    public var errorDescription: String? {
      switch self {
      case .sensorNotFound(let seconds):
        return
          "The sensor was not found in \(seconds) seconds of scanning. Keep the iPhone near the sensor; it will be tried again."
      }
    }
  }
#endif
