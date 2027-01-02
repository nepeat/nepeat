import Foundation
import ProtocolKit

/// Pure, CoreBluetooth-free glue between a completed Phase 6 and glucose
/// samples. One instance per BLE connection: `kEnc`/`ivEnc` are sensor-chosen
/// per connection and the outgoing patch-control sequence restarts at 1.
public final class DataPlaneSession: @unchecked Sendable {
  public let decoder: DataPlaneDecoder
  public let crypto: DataPlaneCrypto
  private let assembler: DataPlaneNotificationAssembler
  private let lock = NSLock()
  private var outSequence: UInt16

  public enum Received {
    /// Part of a frame; the rest is still to come.
    case incomplete
    case packet(DataPlaneDecodedPacket)
    /// A whole frame that this link's keys do not open.
    case undecodable
  }

  public var lastSequence: UInt16 {
    lock.lock()
    defer { lock.unlock() }
    return outSequence
  }

  public convenience init(sessionMaterial: Phase6SessionMaterial) throws {
    try self.init(crypto: DataPlaneCrypto(sessionMaterial: sessionMaterial), lastSequence: 0)
  }

  /// Continues a link whose keys were saved. `lastSequence` is the last one
  /// written, so no nonce is used twice.
  public init(crypto: DataPlaneCrypto, lastSequence: UInt16) throws {
    self.outSequence = lastSequence
    self.crypto = crypto
    self.decoder = DataPlaneDecoder(crypto: crypto, family: .sensor)
    self.assembler = DataPlaneNotificationAssembler(family: .sensor)
  }

  /// Feed one raw notify fragment for a data-plane characteristic. Returns a
  /// decoded packet once a full frame (57 B on glucoseData, whole body on the
  /// other channels) has been assembled and authenticated.
  public func ingest(fragment: Data, channel: DataPlaneChannel) -> DataPlaneDecodedPacket? {
    if case .packet(let packet) = receive(fragment: fragment, channel: channel) { return packet }
    return nil
  }

  /// Like `ingest`, but tells a frame that cannot be opened from one that is
  /// not complete yet.
  public func receive(fragment: Data, channel: DataPlaneChannel) -> Received {
    switch assembler.ingest(fragment: fragment, channel: channel) {
    case .complete(let frameBytes):
      guard let frame = try? DataFrame.parse(frameBytes),
        let packet = try? decoder.decrypt(frame: frame, channel: channel)
      else { return .undecodable }
      return .packet(packet)
    case .pending, .overflow, .emptyFragment:
      return .incomplete
    }
  }

  /// Encrypted patch-control frame for the next outgoing sequence number.
  public func patchControlFrame(for command: PatchControlCommand) throws -> DataFrame {
    lock.lock()
    outSequence &+= 1
    let sequence = outSequence
    lock.unlock()
    return try crypto.encrypt(
      plaintext: command.plaintext, sequence: sequence, kind: .patchControlWrite)
  }

  /// Backfill requests the sensor expects after a patchStatus, bounded by the
  /// anchors this reader has already seen.
  public func backfillCommands(currentLifeCount: Int, anchor: BackfillAnchor)
    -> [PatchControlCommand]
  {
    PatchControlCommand.sensorBackfillCommands(
      currentLifeCount: currentLifeCount,
      lastHistoricLifeCountReceived: anchor.lastHistoricLifeCount,
      lastLifeCountReceived: anchor.lastLifeCount
    )
  }
}
