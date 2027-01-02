import Foundation
import ProtocolKit

public enum LeaseResult: Equatable, Sendable {
  case granted(until: Date)
  /// Another device of this person reads the sensor.
  case denied(until: Date)
  /// No answer from the server. Reading goes on: the sensor serves one link,
  /// so two devices cannot read it at once anyway.
  case unreachable
  case ended
}

public enum UploadResult: Equatable, Sendable {
  case sent(accepted: Int, duplicates: Int, pending: Int)
  case failed(reason: String, pending: Int)
  /// The app is uploading the same readings already.
  case busy
  case ended
}

/// Everything `HeldLink` needs besides Bluetooth.
public protocol HeldLinkHost: Sendable {
  func lease(ttlSeconds: Int) async -> LeaseResult
  func releaseLease() async
  /// Returns once the samples, and then the anchor, survive the end of the app.
  func store(_ samples: [GlucoseSample], anchor: BackfillAnchor) async
  func pendingCount() async -> Int
  func upload() async -> UploadResult
  func loadSession() async -> SavedLinkSession?
  func saveSession(_ session: SavedLinkSession?) async
  func remember(peripheralID: UUID, name: String?) async
  func reportEnded() async
  /// Asks iOS not to suspend the app until the returned closure is called.
  func beginBackgroundWork(_ name: String) -> @Sendable () -> Void
}

/// Keeps one link to the sensor for as long as the sensor lives.
///
/// The sensor's message each minute is the only thing that wakes the app.
/// After a drop the connect request stays with iOS, which waits for the
/// sensor while the app sleeps. Nothing here depends on a timer that would
/// have to fire while the app is suspended: what is due is checked whenever a
/// message arrives.
public actor HeldLink {
  public struct Configuration: Sendable {
    public var serial: String
    public var activationEpoch: Int64
    public var warmupMinutes: Int
    public var wearDurationMinutes: Int?
    public var credentials: ReaderCredentials
    public var peripheralID: UUID?
    public var expectedName: String?
    public var anchor: BackfillAnchor
    public var diagnostics: LinkDiagnostics
    public var pairing: any PairingStrategy
    public var leaseSeconds = 900
    /// Seconds a connect may stay pending in the foreground before a scan
    /// looks for the sensor as well.
    public var scanFallback: TimeInterval = 90
    /// Without a message for this long, a link that still looks up is dead.
    public var silenceLimit: TimeInterval = 150
    /// Refused handshakes in a row before the person is told and the sensor is
    /// asked only every `rejectedRetryInterval`. A dropped link does not prove
    /// that the key is wrong, so this never stops for good.
    public var rejectionLimit = 3
    /// The same key was refused before this start: the first refusal counts as
    /// the last one, until an attempt ends any other way.
    public var refusedBefore = false
    public var rejectedRetryInterval: TimeInterval = 300
    /// Ends a link that outlived the app instead of taking it up, to test the
    /// handshake.
    public var dropsRestoredLink = false

    public init(
      serial: String, activationEpoch: Int64, warmupMinutes: Int, wearDurationMinutes: Int?,
      credentials: ReaderCredentials, peripheralID: UUID?, expectedName: String?,
      anchor: BackfillAnchor, diagnostics: LinkDiagnostics = LinkDiagnostics(),
      pairing: any PairingStrategy = CachedReconnectStrategy()
    ) {
      self.serial = serial
      self.activationEpoch = activationEpoch
      self.warmupMinutes = warmupMinutes
      self.wearDurationMinutes = wearDurationMinutes
      self.credentials = credentials
      self.peripheralID = peripheralID
      self.expectedName = expectedName
      self.anchor = anchor
      self.diagnostics = diagnostics
      self.pairing = pairing
    }
  }

  public struct Status: Sendable {
    public var phase: EnginePhase = .idle
    public var snapshot = ReaderSnapshot()
    public var sync = SyncStats()
    public var anchor = BackfillAnchor()
    public var diagnostics = LinkDiagnostics()
  }

  private let configuration: Configuration
  private let central: any LinkCentral
  private let host: any HeldLinkHost
  private let log: ReaderLog
  private let now: @Sendable () -> Date
  private let onStatus: @Sendable (Status) -> Void

  private var status = Status()
  private var loop: Task<Void, Never>?
  private var running = false
  private var poweredOn = false
  private var foreground: Bool
  private var peripheralID: UUID?
  private var restoredLink: UUID?

  private var session: (any LinkSession)?
  private var stream: LinkStream?
  private var streamTask: Task<Void, Never>?
  private var drainTask: Task<Void, Never>?
  private var scanTask: Task<Void, Never>?
  private var saved: SavedLinkSession?
  private var lastMessageAt: Date?
  private var lastSignal: Int?
  private var loggedDisconnectReasons: [Int8?] = []

  private var failures = 0
  private var rejections = 0
  private var lastFailure: String?
  private var leaseUntil: Date?
  private var deniedUntil: Date?
  private var leaseAsked = false

  private var uploadTask: Task<Void, Never>?
  private var hasPending = false
  /// When the oldest live reading arrived that is not uploaded yet.
  private var oldestReadingAt: Date?
  private var uploadFailures = 0
  private var lastUploadAttempt: Date?

  public init(
    configuration: Configuration, central: any LinkCentral, host: any HeldLinkHost,
    log: ReaderLog = ReaderLog(), foreground: Bool,
    now: @escaping @Sendable () -> Date = { Date() },
    onStatus: @escaping @Sendable (Status) -> Void = { _ in }
  ) {
    self.configuration = configuration
    self.central = central
    self.host = host
    self.log = log
    self.foreground = foreground
    self.now = now
    self.onStatus = onStatus
    self.peripheralID = configuration.peripheralID
    self.rejections = configuration.refusedBefore ? configuration.rejectionLimit - 1 : 0
    status.anchor = configuration.anchor
    status.diagnostics = configuration.diagnostics
    status.diagnostics.connectedSince = nil
  }

  public func currentStatus() -> Status { status }

  // MARK: - Control

  public func start() {
    guard loop == nil, !finished else { return }
    running = true
    let events = central.events()
    loop = Task { [weak self] in
      await self?.prepareStart()
      for await event in events {
        guard let self, await self.isRunning else { return }
        await self.handle(event)
      }
    }
  }

  /// Lets go of the sensor and returns once the link is down, so a pairing or
  /// another reader can have it.
  public func stop() async {
    guard running else { return }
    running = false
    scanTask?.cancel()
    await central.stopScan()
    session?.close()
    closeLink()
    if let peripheralID { await central.cancelAndWait(peripheralID) }
    loop?.cancel()
    loop = nil
    await host.saveSession(nil)
    status.diagnostics.stopped()
    if status.phase != .ended { status.phase = .stopped }
    publish()
    await host.releaseLease()
  }

  public func setForeground(_ value: Bool) async {
    guard foreground != value else { return }
    foreground = value
    guard running else { return }
    if value {
      await checkNow()
    } else {
      scanTask?.cancel()
      scanTask = nil
      await central.stopScan()
    }
  }

  /// The app is open or the person asked: skip every wait.
  public func checkNow() async {
    guard running, !finished else { return }
    if stream != nil {
      if let lastMessageAt, now().timeIntervalSince(lastMessageAt) > configuration.silenceLimit {
        await log.append(.warning, "no message from the sensor for too long; reconnecting")
        await drop()
      }
    } else if poweredOn, session == nil, !settingUp, !refused {
      failures = 0
      if deniedUntil != nil { leaseAsked = false }
      if let peripheralID { await central.cancel(peripheralID) }
      await connect()
    }
    uploadIfDue(force: true)
  }

  /// A link is up and about to get its session; asking for a new one now would
  /// end it.
  private var settingUp = false
  private var isRunning: Bool { running }

  private var finished: Bool { status.phase == .ended }
  private var refused: Bool { rejections >= configuration.rejectionLimit }

  private func prepareStart() async {
    saved = await host.loadSession()
    let pending = await host.pendingCount()
    status.sync.pending = pending
    hasPending = pending > 0
    publish()
  }

  // MARK: - Link

  private func handle(_ event: LinkCentralEvent) async {
    let done = host.beginBackgroundWork("sensor link")
    defer { done() }
    switch event {
    case .restored(let peripherals):
      await log.append(.notice, "iOS restored \(peripherals.count) Bluetooth link(s)")
      restoredLink = peripherals.first { $0.connected && $0.id == peripheralID }?.id
    case .poweredOn:
      guard !poweredOn else { return }
      poweredOn = true
      // A link that completed first is being used already.
      guard session == nil else { return }
      // A connect sent before this point is dropped by CoreBluetooth, so a
      // restored pending connect is requested again here.
      if let id = restoredLink {
        restoredLink = nil
        if configuration.dropsRestoredLink {
          await log.append(.notice, "test launch: ending the restored link")
          await central.cancel(id)
        } else {
          await takeUp(id)
        }
      } else {
        await setSaved(nil)
        await connect()
      }
    case .unavailable(let reason):
      poweredOn = false
      restoredLink = nil
      closeLink()
      await setSaved(nil)
      guard !finished else { return }
      status.phase = .capturing
      show(.connecting, detail: reason)
    case .discovered(let id, let name):
      await found(id, name: name)
    case .connected(let id):
      guard id == peripheralID, session == nil else { return }
      await setUp(id)
    case .failedToConnect(let id, let reason):
      guard id == peripheralID else { return }
      await fail(reason)
      await connect()
    case .disconnected(let id, let reason):
      guard id == peripheralID else { return }
      restoredLink = nil
      let wasReading = stream != nil
      closeLink()
      await setSaved(nil)
      await log.append(
        running ? .warning : .notice,
        "link down: \(reason ?? "closed by Sugar"); \(signalText), last message \(lastMessageAt.map { "\(Int(now().timeIntervalSince($0)))s ago" } ?? "never"), app \(foreground ? "open" : "in the background")"
      )
      if wasReading { uploadIfDue(force: true) }
      guard running, poweredOn, !finished else { return }
      await connect()
    }
  }

  private var signalText: String { "signal \(lastSignal.map { "\($0) dBm" } ?? "unknown")" }

  private func connect() async {
    guard running, poweredOn, session == nil, !finished else { return }
    guard let id = peripheralID, await central.isKnown(id) else {
      await scan(detail: "Looking for the sensor")
      return
    }
    if !leaseAsked { await renewLease() }
    guard running, session == nil, !finished else { return }
    var delay = Self.backoff(failures: failures)
    if let deniedUntil { delay = max(delay, deniedUntil.timeIntervalSince(now()).rounded(.up)) }
    if let deniedUntil {
      status.phase = .waitingForLease(expiresAt: Int(deniedUntil.timeIntervalSince1970))
      publish()
    } else if refused {
      delay = configuration.rejectedRetryInterval
      status.phase = .keyRejected(retryIn: delay)
      publish()
    } else if delay > 0 {
      status.phase = .retryBackoff(
        seconds: delay, reason: lastFailure ?? "The sensor ended the connection.")
      publish()
    } else {
      status.phase = .capturing
      show(.connecting, detail: "Waiting for the sensor")
    }
    await central.connect(id, after: max(0, delay))
    await log.append(
      .notice,
      delay > 0
        ? "connect left with iOS, starting in \(Int(delay))s"
        : "connect left with iOS, no time limit")
    if delay <= 0 { scheduleScan() }
  }

  /// The first three attempts follow each other; the sensor itself spaces them
  /// about a minute apart. A weak signal can fail several in a row, so the
  /// wait stays short for a while.
  static func backoff(failures: Int) -> TimeInterval {
    if failures < 3 { return 0 }
    return failures < 10 ? 60 : 300
  }

  private func scheduleScan() {
    scanTask?.cancel()
    guard foreground else { return }
    let wait = configuration.scanFallback
    scanTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
      guard !Task.isCancelled else { return }
      await self?.scan(detail: "Looking for the sensor")
    }
  }

  /// Scanning costs the most power, so it runs only while the app is open.
  private func scan(detail: String) async {
    guard running, poweredOn, session == nil else { return }
    status.phase = .capturing
    guard foreground else {
      show(.connecting, detail: "Open Sugar near the sensor to find it")
      return
    }
    show(.scanning, detail: detail)
    await central.startScan()
  }

  private func found(_ id: UUID, name: String?) async {
    guard session == nil, running else { return }
    if let expected = configuration.expectedName?.uppercased(), name?.uppercased() != expected {
      return
    }
    await central.stopScan()
    if let old = peripheralID, old != id { await central.cancel(old) }
    peripheralID = id
    status.snapshot.peripheralName = name
    await host.remember(peripheralID: id, name: name)
    await connect()
  }

  /// Continues a link that outlived the app, or sets up one that came up
  /// while the app was gone.
  private func takeUp(_ id: UUID) async {
    guard let saved, saved.peripheralID == id,
      let crypto = try? DataPlaneCrypto(kEnc: saved.kEnc, ivEnc: saved.ivEnc),
      let data = try? DataPlaneSession(crypto: crypto, lastSequence: saved.lastSequence),
      let session = await central.session(for: id)
    else {
      await setUp(id)
      return
    }
    self.session = session
    await log.append(.notice, "link taken up again after a relaunch")
    begin(data, on: session, since: saved.connectedAt, resumed: true)
    do {
      // Needed for requests to the sensor only; messages already flow.
      try await session.prepare()
    } catch {
      await fail(ReaderErrorText.message(error))
      await drop()
    }
  }

  private func setUp(_ id: UUID) async {
    settingUp = true
    defer { settingUp = false }
    scanTask?.cancel()
    await central.stopScan()
    if deniedUntil != nil {
      deniedUntil = nil
      await renewLease()
      guard deniedUntil == nil, !finished else {
        await central.cancel(id)
        return
      }
    }
    guard let session = await central.session(for: id) else { return }
    self.session = session
    await log.append(.notice, "connected; setting up the link")
    status.phase = .capturing
    show(.handshaking, detail: nil)
    let began = now()
    func elapsed() -> String { String(format: "%.1fs", now().timeIntervalSince(began)) }
    do {
      try await session.prepare()
      await log.append(.notice, "services found after \(elapsed())")
      let result = try await configuration.pairing.handshake(
        transport: session.makeTransport(), credentials: configuration.credentials,
        commandTimeout: 2)
      let data = try DataPlaneSession(sessionMaterial: result.sessionMaterial)
      await setSaved(
        SavedLinkSession(
          peripheralID: id, kEnc: result.sessionMaterial.kEnc,
          ivEnc: result.sessionMaterial.ivEnc, lastSequence: 0, connectedAt: now()))
      await log.append(.notice, "handshake accepted after \(elapsed())")
      show(.handshaking, detail: "Turning on the sensor's messages")
      try await session.arm()
      guard running else { return }
      lastSignal = session.signal() ?? lastSignal
      await log.append(.notice, "link up, all notifications on after \(elapsed()), \(signalText)")
      failures = 0
      rejections = 0
      lastFailure = nil
      begin(data, on: session, since: saved?.connectedAt ?? now(), resumed: false)
      await host.remember(peripheralID: id, name: status.snapshot.peripheralName)
    } catch {
      guard running else { return }
      await log.append(
        .warning, "link setup failed after \(elapsed()): \(ReaderErrorText.detail(error))")
      await fail(ReaderErrorText.message(error))
      rejections = KeyRejection.matches(error) ? rejections + 1 : 0
      if refused {
        await log.append(
          .error, "the sensor refuses the stored key, \(rejections) time(s) in a row")
      }
      await drop()
    }
  }

  private func begin(
    _ data: DataPlaneSession, on session: any LinkSession, since: Date, resumed: Bool
  ) {
    status.snapshot.peripheralUUID = peripheralID
    // The stream starts from this snapshot and would bring the text back.
    status.snapshot.phaseDetail = nil
    stream = LinkStream(
      data: data, serial: configuration.serial, activationEpoch: configuration.activationEpoch,
      warmupMinutes: configuration.warmupMinutes,
      wearDurationMinutes: configuration.wearDurationMinutes, anchor: status.anchor,
      snapshot: status.snapshot)
    lastMessageAt = now()
    status.phase = .capturing
    status.diagnostics.connected(at: now(), resumed: resumed)
    status.diagnostics.connectedSince = since
    show(.streaming(remaining: nil), detail: nil)
    let notifications = session.notifications()
    streamTask = Task { [weak self] in
      for await notification in notifications {
        guard !Task.isCancelled, let self else { return }
        await self.receive(notification)
      }
    }
  }

  private func fail(_ reason: String) async {
    failures += 1
    lastFailure = reason
  }

  /// Ends the link; `disconnected` follows and asks for the next one.
  private func drop() async {
    guard let peripheralID else { return }
    await central.cancel(peripheralID)
  }

  private func closeLink() {
    session?.close()
    session = nil
    stream = nil
    streamTask?.cancel()
    streamTask = nil
    drainTask?.cancel()
    drainTask = nil
    status.diagnostics.connectedSince = nil
    publish()
  }

  private func setSaved(_ value: SavedLinkSession?) async {
    guard saved != value else { return }
    saved = value
    await host.saveSession(value)
  }

  // MARK: - Messages

  private func receive(_ notification: LinkNotification) async {
    guard stream != nil, !finished else { return }
    let done = host.beginBackgroundWork("sensor message")
    defer { done() }
    let time = now()
    if let lastMessageAt, time.timeIntervalSince(lastMessageAt) > configuration.silenceLimit {
      await log.append(
        .warning,
        "first message after \(Int(time.timeIntervalSince(lastMessageAt)))s of silence on the same link"
      )
    }
    lastMessageAt = time
    guard let out = stream?.ingest(notification, known: status.diagnostics.minutes, now: time)
    else { return }
    if let stream, stream.undecodedFrames >= LinkStream.maxUndecodedFrames {
      await log.append(.warning, "the link's keys no longer fit; reconnecting")
      await fail("The sensor's messages could not be read.")
      await drop()
      return
    }
    guard out.decoded else { return }
    if out.minutes.contains(where: \.live) { lastSignal = session?.signal() ?? lastSignal }
    await apply(out, at: time)
    await logDisconnectReasons()
    if status.snapshot.telemetry.ended {
      await finish()
      return
    }
    // In the background one upload a minute, with the reading. Its other
    // messages go along or wait for the next one.
    if foreground || out.minutes.contains(where: \.live) { uploadIfDue(force: false) }
  }

  private func apply(_ out: LinkStream.Output, at time: Date) async {
    guard let stream else { return }
    status.snapshot = stream.snapshot
    status.snapshot.phase = .streaming(remaining: nil)
    if !out.samples.isEmpty || stream.anchor != status.anchor {
      status.anchor = stream.anchor
      await host.store(out.samples, anchor: stream.anchor)
      if !out.samples.isEmpty {
        status.sync.pending += out.samples.count
        hasPending = true
        if out.samples.contains(where: { $0.origin == .live }) {
          oldestReadingAt = oldestReadingAt ?? time
        }
      }
    }
    // After storing: a minute that counts as received is never stored again.
    for minute in out.minutes where minute.lifeCount >= configuration.warmupMinutes {
      status.diagnostics.received(minute: minute.lifeCount, at: time, live: minute.live)
    }
    for note in out.notes { await log.append(.notice, note, category: .sync) }
    for command in out.commands { await send(command) }
    if stream.draining {
      startDrainTimer()
    } else {
      drainTask?.cancel()
      drainTask = nil
    }
    publish()
  }

  private func send(_ command: PatchControlCommand) async {
    guard let data = stream?.data, let session else { return }
    do {
      let frame = try data.patchControlFrame(for: command)
      if var next = saved {
        next.lastSequence = data.lastSequence
        await setSaved(next)
      }
      try await session.writeControl(frame.raw)
      await log.append(.notice, "asked the sensor for \(command.label)", category: .sync)
    } catch {
      await log.append(
        .warning, "request \(command.label) not sent: \(ReaderErrorText.detail(error))",
        category: .sync
      )
    }
  }

  /// Runs only while the sensor sends history, which takes seconds and keeps
  /// the app awake by itself.
  private func startDrainTimer() {
    guard drainTask == nil else { return }
    let done = host.beginBackgroundWork("sensor history")
    drainTask = Task { [weak self] in
      defer { done() }
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        guard !Task.isCancelled, let self, await self.drainTick() else { return }
      }
    }
  }

  private func drainTick() async -> Bool {
    let time = now()
    guard let out = stream?.tick(now: time) else { return false }
    await apply(out, at: time)
    return stream?.draining == true
  }

  /// The sensor says why an earlier link ended; worth having when links drop.
  private func logDisconnectReasons() async {
    let telemetry = status.snapshot.telemetry
    let reasons = [telemetry.stackDisconnectReason, telemetry.appDisconnectReason]
    guard telemetry.patchState != nil, reasons != loggedDisconnectReasons else { return }
    loggedDisconnectReasons = reasons
    await log.append(
      .notice,
      "sensor's last disconnect reasons: stack \(reasons[0].map(String.init) ?? "-"), app \(reasons[1].map(String.init) ?? "-")"
    )
  }

  private func finish() async {
    await log.append(.notice, "the sensor reports that it has ended")
    status.phase = .ended
    publish()
    await uploadTask?.value
    await upload()
    await host.reportEnded()
    await setSaved(nil)
    await drop()
    await host.releaseLease()
  }

  // MARK: - Server

  /// Every reading goes up at once: the sensor sends it a minute after the
  /// time it carries, so sharing an upload would make half of them more than
  /// two minutes old. After three failures in a row the server is tried every
  /// five minutes; readings stay stored.
  private func uploadIfDue(force: Bool) {
    guard uploadTask == nil, hasPending else { return }
    let time = now()
    if !force, uploadFailures >= 3, let lastUploadAttempt,
      time.timeIntervalSince(lastUploadAttempt) < 290
    {
      return
    }
    let done = host.beginBackgroundWork("upload")
    uploadTask = Task { [weak self] in
      await self?.upload()
      await self?.uploadFinished()
      done()
    }
  }

  private func uploadFinished() async {
    uploadTask = nil
    guard running, !finished else { return }
    if let leaseUntil,
      leaseUntil.timeIntervalSince(now()) > Double(configuration.leaseSeconds) / 2
    {
      return
    }
    guard uploadFailures == 0 else { return }
    await renewLease()
    if deniedUntil != nil {
      await log.append(.warning, "another device took over the sensor; letting go")
      await drop()
    }
  }

  private func upload() async {
    lastUploadAttempt = now()
    status.sync.uploading = true
    publish()
    let waitingSince = oldestReadingAt
    oldestReadingAt = nil
    hasPending = false
    let result = await host.upload()
    status.sync.uploading = false
    switch result {
    case .sent(let accepted, let duplicates, let pending):
      uploadFailures = 0
      status.sync.uploaded += accepted
      status.sync.duplicates += duplicates
      status.sync.pending = pending
      status.sync.lastUploadAt = now()
      status.sync.lastUploadError = nil
      if let waitingSince {
        let wait = now().timeIntervalSince(waitingSince)
        status.diagnostics.uploaded(after: wait, at: now())
        await log.append(
          .info, "uploaded \(accepted) reading(s), the oldest waited \(Int(wait))s",
          category: .upload
        )
      }
      if pending > 0 { hasPending = true }
    case .failed(let reason, let pending):
      uploadFailures += 1
      status.sync.pending = pending
      status.sync.lastUploadError = reason
      hasPending = true
      oldestReadingAt = waitingSince ?? oldestReadingAt
      await log.append(
        .warning, "upload failed, \(pending) reading(s) stay stored: \(reason)", category: .upload)
    case .busy:
      hasPending = true
      oldestReadingAt = waitingSince ?? oldestReadingAt
    case .ended:
      await end()
    }
    publish()
  }

  private func renewLease() async {
    leaseAsked = true
    switch await host.lease(ttlSeconds: configuration.leaseSeconds) {
    case .granted(let until):
      leaseUntil = until
      deniedUntil = nil
    case .denied(let until):
      leaseUntil = nil
      deniedUntil = max(until, now().addingTimeInterval(5))
    case .unreachable:
      // Asked again after the next upload instead of holding up the sensor.
      leaseUntil = nil
      deniedUntil = nil
    case .ended:
      await end()
    }
  }

  /// The server closed this sensor, for example from the web page.
  private func end() async {
    status.phase = .ended
    publish()
    await setSaved(nil)
    await drop()
  }

  // MARK: - Status

  private func show(_ phase: ReaderPhase, detail: String?) {
    status.snapshot.phase = phase
    status.snapshot.phaseDetail = detail
    publish()
  }

  private func publish() { onStatus(status) }
}
