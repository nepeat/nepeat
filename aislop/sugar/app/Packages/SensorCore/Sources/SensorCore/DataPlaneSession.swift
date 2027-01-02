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
  private var outSequence: UInt16 = 0

  public init(sessionMaterial: Phase6SessionMaterial) throws {
    let crypto = try DataPlaneCrypto(sessionMaterial: sessionMaterial)
    self.crypto = crypto
    self.decoder = DataPlaneDecoder(crypto: crypto, family: .sensor)
    self.assembler = DataPlaneNotificationAssembler(family: .sensor)
  }

  /// Feed one raw notify fragment for a data-plane characteristic. Returns a
  /// decoded packet once a full frame (57 B on glucoseData, whole body on the
  /// other channels) has been assembled and authenticated.
  public func ingest(fragment: Data, channel: DataPlaneChannel) -> DataPlaneDecodedPacket? {
    switch assembler.ingest(fragment: fragment, channel: channel) {
    case .complete(let frameBytes):
      do {
        let frame = try DataFrame.parse(frameBytes)
        return try decoder.decrypt(frame: frame, channel: channel)
      } catch {
        return nil
      }
    case .pending, .overflow, .emptyFragment:
      return nil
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
