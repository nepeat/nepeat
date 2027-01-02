import Foundation
import ProtocolKit

/// What the Bluetooth central reports to `HeldLink`.
public enum LinkCentralEvent: Equatable, Sendable {
  case poweredOn
  /// Bluetooth is off, resetting, unsupported or not allowed. Every link and
  /// pending connect is gone; `poweredOn` follows when it is usable again.
  case unavailable(String)
  /// Peripherals iOS handed back after it relaunched the app. Delivered
  /// before `poweredOn`, when no command is accepted yet.
  case restored([RestoredPeripheral])
  case discovered(UUID, name: String?)
  case connected(UUID)
  case failedToConnect(UUID, reason: String)
  case disconnected(UUID, reason: String?)
}

public struct RestoredPeripheral: Equatable, Sendable {
  public let id: UUID
  public let connected: Bool

  public init(id: UUID, connected: Bool) {
    self.id = id
    self.connected = connected
  }
}

/// The one Bluetooth central of the app. It outlives sensors, settings changes
/// and links; `HeldLink` drives it and tests script it.
public protocol LinkCentral: Sendable {
  /// Events from now on, preceded by everything that arrived while nobody was
  /// listening and by the current state. A new subscriber replaces the old one.
  func events() -> AsyncStream<LinkCentralEvent>
  func isKnown(_ id: UUID) async -> Bool
  /// Asks for a connection without a time limit. iOS keeps the request while
  /// the app is suspended or ended, and starts it after `delay` seconds.
  func connect(_ id: UUID, after delay: TimeInterval) async
  /// Ends a link or a pending connect. An established link reports
  /// `disconnected`; a pending connect reports nothing.
  func cancel(_ id: UUID) async
  /// Like `cancel`, but returns once the link is down.
  func cancelAndWait(_ id: UUID) async
  func startScan() async
  func stopScan() async
  /// The session of a connected peripheral, `nil` when it is not connected.
  func session(for id: UUID) async -> (any LinkSession)?
}

public struct LinkNotification: Sendable {
  public let channel: DataPlaneChannel
  public let fragment: Data

  public init(channel: DataPlaneChannel, fragment: Data) {
    self.channel = channel
    self.fragment = fragment
  }
}

/// One established link to the sensor.
public protocol LinkSession: Sendable {
  /// Finds the sensor's services and subscribes to the handshake channels.
  func prepare() async throws
  func makeTransport() -> any PairingTransport
  /// Data notifications since the link came up, finished when it ends.
  func notifications() -> AsyncStream<LinkNotification>
  /// Turns on all data notifications. The sensor drops a link that leaves
  /// some of them off.
  func arm() async throws
  func writeControl(_ frame: Data) async throws
  /// The link's last known strength in dBm; asks the phone for a new one.
  func signal() -> Int?
  func close()
}

/// What is needed to keep reading an established link after iOS ended and
/// relaunched the app: the link's own keys and the last outgoing sequence
/// number. Worthless once the link is down.
public struct SavedLinkSession: Codable, Equatable, Sendable {
  public var peripheralID: UUID
  public var kEnc: Data
  public var ivEnc: Data
  public var lastSequence: UInt16
  public var connectedAt: Date

  public init(
    peripheralID: UUID, kEnc: Data, ivEnc: Data, lastSequence: UInt16, connectedAt: Date
  ) {
    self.peripheralID = peripheralID
    self.kEnc = kEnc
    self.ivEnc = ivEnc
    self.lastSequence = lastSequence
    self.connectedAt = connectedAt
  }
}
