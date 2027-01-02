import Foundation

public enum LogLevel: String, Sendable {
  case debug
  case info
  case warning
  case error
}

public struct LogEntry: Identifiable, Equatable, Sendable {
  public let id: UUID
  public let date: Date
  public let level: LogLevel
  public let message: String

  public init(date: Date = Date(), level: LogLevel, message: String) {
    self.id = UUID()
    self.date = date
    self.level = level
    self.message = message
  }
}

/// Bounded in-memory log. Never pass secrets (kAuth, PIN, R1/R2, session keys)
/// into it: the transport logger is intentionally not wired to this sink.
public actor ReaderLog {
  public typealias Sink = @Sendable (LogLevel, String) -> Void

  private var entries: [LogEntry] = []
  private let limit: Int
  private let sink: Sink?

  /// `sink` mirrors every message (for example to the unified system log).
  /// The same rule applies to it: no secrets and no sensor identifiers.
  public init(limit: Int = 400, sink: Sink? = nil) {
    self.limit = limit
    self.sink = sink
  }

  /// High-volume detail that goes to the sink only and is not kept in memory.
  public func trace(_ message: String) {
    sink?(.debug, message)
  }

  public func append(_ level: LogLevel, _ message: String) {
    sink?(level, message)
    entries.append(LogEntry(level: level, message: message))
    if entries.count > limit {
      entries.removeFirst(entries.count - limit)
    }
  }

  public func all() -> [LogEntry] {
    entries
  }

  public func clear() {
    entries.removeAll()
  }
}
