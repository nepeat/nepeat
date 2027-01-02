import Foundation
import ProtocolKit

/// Installs the bundled app identity at startup, before any pairing. The
/// identity is the app's own pairing credential (P-256 private key, phone
/// certificate, patch-signing public key) — not per-sensor material.
///
/// Fail soft: a missing or malformed resource is logged and cached reconnect
/// keeps working; only full pairing and NFC pairing need it.
public enum AppIdentityBootstrap {
  /// Install from a bundled `AppIdentity.json`. Returns nil when the
  /// resource is missing or rejected (already installed or not).
  @discardableResult
  public static func installFromBundle(
    named resourceName: String = "AppIdentity",
    in bundle: Bundle = .main,
    log: ((String) -> Void)? = nil
  ) -> Bool {
    guard let url = bundle.url(forResource: resourceName, withExtension: "json") else {
      log?("app identity resource \(resourceName).json not found in bundle; full pairing disabled")
      return false
    }
    do {
      let data = try Data(contentsOf: url)
      try AppIdentities.install(json: data)
      return true
    } catch {
      log?("app identity resource rejected: \(error); full pairing disabled")
      return false
    }
  }
}
