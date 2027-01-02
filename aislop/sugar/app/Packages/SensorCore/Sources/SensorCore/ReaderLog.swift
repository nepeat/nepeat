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
  private var entries: [LogEntry] = []
  private let limit: Int

  public init(limit: Int = 400) {
    self.limit = limit
  }

  public func append(_ level: LogLevel, _ message: String) {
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
