import Foundation
import ProtocolKit
import os

#if canImport(CoreBluetooth)
  @preconcurrency import CoreBluetooth

  /// `LinkCentral` on CoreBluetooth. Create one at every launch, before the
  /// launch finishes: iOS matches the restoration identifier to the state it
  /// kept and hands the link back.
  public final class CoreBluetoothCentral: NSObject, LinkCentral, @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.nepeat.sugar.link", qos: .userInitiated)
    private var manager: CBCentralManager!
    // Everything below is used on `queue` only.
    /// CoreBluetooth does not retain peripherals, and a released one silently
    /// loses its pending connect.
    private var peripherals: [UUID: CBPeripheral] = [:]
    private var sessions: [UUID: CoreBluetoothSession] = [:]
    private var continuation: AsyncStream<LinkCentralEvent>.Continuation?
    private var backlog: [LinkCentralEvent] = []

    public init(restorationIdentifier: String) {
      super.init()
      manager = CBCentralManager(
        delegate: self, queue: queue,
        options: [CBCentralManagerOptionRestoreIdentifierKey: restorationIdentifier])
    }

    public func events() -> AsyncStream<LinkCentralEvent> {
      AsyncStream { continuation in
        queue.async {
          self.continuation?.finish()
          self.continuation = continuation
          for event in self.backlog { continuation.yield(event) }
          if self.backlog.isEmpty, let state = Self.event(for: self.manager.state) {
            continuation.yield(state)
          }
          self.backlog = []
        }
      }
    }

    public func isKnown(_ id: UUID) async -> Bool {
      await onQueue { self.peripheral(id) != nil }
    }

    public func connect(_ id: UUID, after delay: TimeInterval) async {
      await onQueue {
        guard let peripheral = self.peripheral(id) else { return }
        let options: [String: Any]? =
          delay > 0 ? [CBConnectPeripheralOptionStartDelayKey: NSNumber(value: Int(delay))] : nil
        self.manager.connect(peripheral, options: options)
      }
    }

    public func cancel(_ id: UUID) async {
      await onQueue {
        guard let peripheral = self.peripheral(id) else { return }
        self.manager.cancelPeripheralConnection(peripheral)
      }
    }

    public func cancelAndWait(_ id: UUID) async {
      await cancel(id)
      for _ in 0..<30 {
        if await onQueue({ self.peripherals[id]?.state ?? .disconnected }) == .disconnected { return }
        try? await Task.sleep(nanoseconds: 100_000_000)
      }
    }

    public func startScan() async {
      await onQueue {
        self.manager.scanForPeripherals(withServices: [PatchSensorGATT.serviceUUID])
      }
    }

    public func stopScan() async {
      await onQueue { self.manager.stopScan() }
    }

    public func session(for id: UUID) async -> (any LinkSession)? {
      await onQueue { self.sessions[id] }
    }

    private func onQueue<T: Sendable>(_ body: @escaping @Sendable () -> T) async -> T {
      await withCheckedContinuation { continuation in
        queue.async { continuation.resume(returning: body()) }
      }
    }

    private func peripheral(_ id: UUID) -> CBPeripheral? {
      if let held = peripherals[id] { return held }
      guard manager.state == .poweredOn,
        let found = manager.retrievePeripherals(withIdentifiers: [id]).first
      else { return nil }
      peripherals[id] = found
      return found
    }

    private func emit(_ event: LinkCentralEvent) {
      if let continuation { continuation.yield(event) } else { backlog.append(event) }
    }

    private static func event(for state: CBManagerState) -> LinkCentralEvent? {
      switch state {
      case .poweredOn: return .poweredOn
      case .poweredOff: return .unavailable("Bluetooth is off.")
      case .unauthorized: return .unavailable("Sugar is not allowed to use Bluetooth.")
      case .unsupported: return .unavailable("This device has no usable Bluetooth.")
      case .resetting: return .unavailable("Bluetooth is restarting.")
      case .unknown: return nil
      @unknown default: return nil
      }
    }

    /// Opening the session here, inside the delegate call, makes it the
    /// peripheral's delegate before CoreBluetooth delivers the next message.
    private func open(_ peripheral: CBPeripheral) {
      peripherals[peripheral.identifier] = peripheral
      sessions[peripheral.identifier] = CoreBluetoothSession(peripheral: peripheral, queue: queue)
    }
  }

  extension CoreBluetoothCentral: CBCentralManagerDelegate {
    public func centralManagerDidUpdateState(_ central: CBCentralManager) {
      if central.state != .poweredOn {
        for session in sessions.values { session.end(error: nil) }
        sessions = [:]
        // iOS invalidates these objects; they are looked up again by identifier.
        peripherals = [:]
      }
      if let event = Self.event(for: central.state) { emit(event) }
    }

    public func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
      let restored = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral] ?? []
      for peripheral in restored {
        peripherals[peripheral.identifier] = peripheral
        if peripheral.state == .connected { open(peripheral) }
      }
      emit(
        .restored(
          restored.map { RestoredPeripheral(id: $0.identifier, connected: $0.state == .connected) }))
    }

    public func centralManager(
      _ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
      advertisementData: [String: Any], rssi RSSI: NSNumber
    ) {
      peripherals[peripheral.identifier] = peripheral
      let advertised = advertisementData[CBAdvertisementDataLocalNameKey] as? String
      emit(.discovered(peripheral.identifier, name: peripheral.name ?? advertised))
    }

    public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
      open(peripheral)
      emit(.connected(peripheral.identifier))
    }

    public func centralManager(
      _ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?
    ) {
      emit(
        .failedToConnect(
          peripheral.identifier, reason: error?.localizedDescription ?? "unknown"))
    }

    public func centralManager(
      _ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?
    ) {
      sessions.removeValue(forKey: peripheral.identifier)?.end(error: error)
      emit(.disconnected(peripheral.identifier, reason: error?.localizedDescription))
    }
  }

  final class CoreBluetoothSession: LinkSession, @unchecked Sendable {
    private let session: SensorSession
    private let stream: AsyncStream<LinkNotification>
    private let pump: Task<Void, Never>
    private let lastSignal = OSAllocatedUnfairLock<Int?>(initialState: nil)

    init(peripheral: CBPeripheral, queue: DispatchQueue) {
      let session = SensorSession(peripheral: peripheral, queue: queue)
      self.session = session
      session.onSignal = { [lastSignal] value in
        if let value { lastSignal.withLock { $0 = value } }
      }
      session.readSignal()
      let raw = session.notifications()
      let (stream, continuation) = AsyncStream.makeStream(of: LinkNotification.self)
      self.stream = stream
      pump = Task {
        for await event in raw {
          guard let channel = DataPlaneChannel(uuidString: event.characteristic.uuidString) else {
            continue
          }
          continuation.yield(LinkNotification(channel: channel, fragment: event.fragment))
        }
        continuation.finish()
      }
    }

    deinit { pump.cancel() }

    func prepare() async throws { try await session.discoverAndSubscribe() }
    func makeTransport() -> any PairingTransport { SensorSessionTransport(session: session) }
    func notifications() -> AsyncStream<LinkNotification> { stream }

    func arm() async throws {
      for uuid in ReaderEngine.dataPlaneSubscriptionOrder {
        try await session.setNotify(false, for: uuid, timeout: 15)
        try await session.setNotify(true, for: uuid, timeout: 15)
      }
    }

    func writeControl(_ frame: Data) async throws {
      try await session.writeRaw(frame, to: PatchSensorGATT.Char.patchControl)
    }

    func signal() -> Int? {
      session.readSignal()
      return lastSignal.withLock { $0 }
    }

    func close() { end(error: nil) }
    func end(error: Error?) { session.handleDisconnect(error: error) }
  }
#endif
