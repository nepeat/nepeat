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
      public var anchor: BackfillAnchor
      public var writeHealth: Bool
      public var maxCycles: Int?
      public var pairing: any PairingStrategy

      public init(
        policy: CoexistencePolicy = .default,
        warmupMinutes: Int = 60,
        wearDurationMinutes: Int? = nil,
        peripheralUUID: UUID? = nil,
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
        self.anchor = anchor
        self.writeHealth = writeHealth
        self.maxCycles = maxCycles
        self.pairing = pairing
      }
    }

    public typealias SnapshotHandler = @Sendable (ReaderSnapshot) -> Void
    public typealias SampleHandler = @Sendable ([GlucoseSample]) async throws -> Bool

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
      captureSamples = []
      pendingSamples = []
      await emit()

      await setPhase(.connecting)
      try Task.checkCancellation()
      try await scanner.waitUntilReady()
      let session = try await connectSession()
      defer { scanner.disconnect(session) }

      snapshot.peripheralUUID = session.peripheral.identifier
      await log.append(
        .info, "connected to sensor peripheral \(session.peripheral.identifier.uuidString)")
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
      let dataPlane = try DataPlaneSession(sessionMaterial: handshake.sessionMaterial)
      snapshot.progress.handshakeCompleted = true
      await log.append(.info, "Phase 6 OK; session keys fresh for this connection")
      await emit()

      try Task.checkCancellation()
      for uuid in Self.dataPlaneSubscriptionOrder {
        try await session.setNotify(false, for: uuid, timeout: configuration.cccdTimeout)
        try await session.setNotify(true, for: uuid, timeout: configuration.cccdTimeout)
      }
      await log.append(.info, "data-plane notifications armed")
      await emit()

      return await streamAndDecide(session: session, dataPlane: dataPlane)
    }

    private func connectSession() async throws -> SensorSession {
      if let id = configuration.peripheralUUID {
        let known = await scanner.retrievePeripherals(withIdentifiers: [id])
        if let peripheral = known.first {
          do {
            return try await scanner.connect(peripheral, timeout: configuration.connectTimeout)
          } catch {
            await log.append(
              .warning,
              "connect to remembered peripheral failed (\(Self.describe(error))); scanning")
          }
        }
      }
      await setPhase(.scanning)
      let found = try await scanFirst()
      guard let found else { throw ReaderEngineError.sensorNotFound }
      await log.append(.info, "found sensor \(found.name ?? "unnamed") rssi=\(found.rssi)")
      return try await scanner.connect(found.peripheral, timeout: configuration.connectTimeout)
    }

    private func scanFirst() async throws -> DiscoveredSensor? {
      let stream = scanner.startScan()
      defer { scanner.stopScan() }
      let window = configuration.scanWindow
      return try await withThrowingTaskGroup(of: DiscoveredSensor?.self) { group in
        group.addTask {
          for await sensor in stream { return sensor }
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
      if snapshot.phase != phase {
        snapshot.phase = phase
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
        enqueue(samples)
        await log.append(
          .debug,
          "realtime lc=\(reading.lifeCount) glucose=\(snapshot.lastValueMgDL.map(String.init) ?? "-") mg/dL"
        )
        await emit()
      case .sensorHistoricalPage(let page):
        let samples = dedupe.take(mapper.historic(from: page))
        snapshot.progress.historicSampleCount += samples.count
        enqueue(samples)
        await log.append(
          .debug, "historic page from lc=\(page.lifeCount): \(samples.count) usable sample(s)")
        await emit()
      case .sensorFastData(let fast):
        snapshot.lastFastData = fast
        let samples = dedupe.take(mapper.fast(from: fast))
        snapshot.progress.fastSampleCount += samples.count
        enqueue(samples)
        await log.append(
          .debug, "clinical page lc=\(fast.lifeCount): \(samples.count) usable sample(s)")
        await emit()
      case .clinicalReadingRecord(let record):
        snapshot.lastClinicalRecord = record
        await log.append(
          .debug,
          "clinical record lc=\(record.lifeCount) current=\(record.currentGlucoseMgDL.map(String.init) ?? "-")"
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
        let terminal = status.isShutdownTerminated || status.isInsertionFailure
        let expired = configuration.wearDurationMinutes.map { Int(status.currentLifeCount) >= $0 } ?? false
        snapshot.telemetry.ended = terminal || expired
        snapshot.lastPatchStatus = snapshot.telemetry.lastStatusText
        await log.append(
          .info,
          "patchStatus state=\(status.patchState) lc \(status.currentLifeCount) error=\(status.errorData)"
        )
        await emit()
        if !snapshot.progress.backfillSent, status.currentLifeCount >= 0 {
          let commands = dataPlane.backfillCommands(
            currentLifeCount: Int(status.currentLifeCount), anchor: anchor)
          for command in commands {
            do {
              let frame = try dataPlane.patchControlFrame(for: command)
              try await session.writeRaw(frame.raw, to: PatchSensorGATT.Char.patchControl)
              await log.append(.info, "backfill \(command.label)")
            } catch {
              await log.append(
                .warning, "backfill \(command.label) not sent: \(Self.describe(error))")
            }
          }
          snapshot.progress.backfillSent = !commands.isEmpty
          await emit()
        }
      default:
        break
      }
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
      }

    }

    private func writeToHealth(_ batch: [GlucoseSample]) async {
      guard !batch.isEmpty else { return }
      guard configuration.writeHealth, let health else { return }
      let outcome = await health.write(batch)
      snapshot.lastHealthOutcome = outcome
      switch outcome {
      case .written(let count):
        await log.append(.info, "HealthKit wrote \(count) sample(s)")
      case .skipped(let reason):
        await log.append(.warning, "HealthKit skipped: \(reason)")
      case .failed(let reason):
        await log.append(.error, "HealthKit failed: \(reason)")
      }
      await emit()
    }

    // MARK: - State helpers

    private func setPhase(_ phase: ReaderPhase) async {
      snapshot.phase = phase
      await emit()
    }

    private func emit() async {
      onSnapshot?(snapshot)
    }

    nonisolated static func describe(_ error: Error) -> String {
      if let e = error as? PairingFlowError {
        switch e {
        case .authenticationInterrupted(let phase, let evidence):
          return "authentication interrupted at \(phase.rawValue): \(evidence.underlying)"
        case .phase6VerificationFailed(let detail):
          return "phase 6 verification failed: \(detail)"
        case .writeTimeout(let label, let seconds):
          return "write timeout at \(label) after \(Int(seconds))s"
        default:
          return String(describing: e)
        }
      }
      return String(describing: error)
    }
  }

  public enum ReaderEngineError: Error, CustomStringConvertible {
    case sensorNotFound

    public var description: String {
      switch self {
      case .sensorNotFound: return "no sensor advertising the data service was found"
      }
    }
  }
#endif
