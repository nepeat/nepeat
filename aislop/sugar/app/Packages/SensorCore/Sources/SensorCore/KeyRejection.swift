import Foundation
import ProtocolKit

/// Recognises a sensor that refuses the stored key or PIN. It sends its
/// challenge whatever the key is and has no negative answer: it drops the link
/// once it has checked Phase 5. A weak link can look the same once, so callers
/// count several in a row before they act on it.
public enum KeyRejection {
  public static func matches(_ error: Error) -> Bool {
    switch error as? PairingFlowError {
    case .phase6VerificationFailed: return true
    case .authenticationInterrupted(let phase, let evidence):
      return phase == .phase6 && evidence.linkLost
    default: return false
    }
  }
}
