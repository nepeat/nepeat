import Foundation
import ProtocolKit

/// Turns reader, pairing and transport errors into text. Swift enums that are
/// not `LocalizedError` bridge to NSError as "<Type> error <ordinal>" through
/// `localizedDescription`, which is what surfaced as "error 4" and "error 0"
/// in the UI; this is the single place that decides what is shown instead.
public enum ReaderErrorText {
  /// One sentence for the UI.
  public static func message(_ error: Error) -> String {
    if error is CancellationError { return "Cancelled." }
    if let localized = error as? LocalizedError, let text = localized.errorDescription {
      return text
    }
    if Mirror(reflecting: error).displayStyle == .enum {
      return String(describing: error)
    }
    return error.localizedDescription
  }

  /// English diagnostic detail for the reader log: the semantic case with its
  /// associated values. Never contains key material; handshake evidence is
  /// reduced to the phase, the last command byte and the transport cause.
  public static func detail(_ error: Error) -> String {
    if let flow = error as? PairingFlowError {
      switch flow {
      case .authenticationInterrupted(let phase, let evidence):
        let command = evidence.lastCommandSent.map { String(format: "0x%02x", $0) } ?? "none"
        return
          "authentication interrupted at \(phase.rawValue) after \(String(format: "%.1f", evidence.elapsed))s, last command \(command): \(evidence.underlying)"
      case .phase6VerificationFailed(let detail):
        return "phase 6 verification failed: \(detail)"
      case .writeTimeout(let label, let seconds):
        return "write timeout at \(label) after \(Int(seconds))s"
      case .unexpectedCommandResponse(let label, _, _):
        return "unexpected command response at \(label)"
      default:
        return String(describing: flow)
      }
    }
    if error is CancellationError { return "cancelled" }
    if Mirror(reflecting: error).displayStyle == .enum {
      return String(describing: error)
    }
    let ns = error as NSError
    return "\(ns.localizedDescription) [\(ns.domain) \(ns.code)]"
  }
}
