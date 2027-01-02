import Foundation

public enum HealthWriteOutcome: Equatable, Sendable {
  case written(Int)
  case skipped(String)
  case failed(String)
}

public protocol HealthWriting: Sendable {
  func write(_ samples: [GlucoseSample]) async -> HealthWriteOutcome
}
