import Foundation

/// Collapses duplicate `syncIdentifier`s within one capture and remembers what
/// has already been handed to Health so a later capture does not rewrite it.
public struct SampleDeduplicator: Sendable {
  private var seen: Set<String> = []
  private let includeKind: Bool

  public init(includeKind: Bool = false) {
    self.includeKind = includeKind
  }

  private func key(_ sample: GlucoseSample) -> String {
    includeKind ? "\(sample.syncIdentifier):\(sample.origin.uploadKind)" : sample.syncIdentifier
  }

  public mutating func take(_ samples: [GlucoseSample]) -> [GlucoseSample] {
    var out: [GlucoseSample] = []
    for sample in samples where seen.insert(key(sample)).inserted {
      out.append(sample)
    }
    return out
  }

  public func contains(_ syncIdentifier: String) -> Bool {
    seen.contains(syncIdentifier)
  }
}
