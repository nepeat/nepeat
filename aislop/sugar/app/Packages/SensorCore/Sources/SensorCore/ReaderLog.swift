import Foundation

public enum LogLevel: String, Codable, Sendable {
  case debug
  case info
  case warning
  case error
}

public struct LogEntry: Identifiable, Codable, Equatable, Sendable {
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
  private let file: URL?
  private var lines = 0

  /// `file` keeps the log across launches, without `debug` messages: those can
  /// contain readings. `sink` mirrors every message (for example to the unified system log).
  /// The same rule applies to it: no secrets and no sensor identifiers.
  public init(limit: Int = 400, file: URL? = nil, sink: Sink? = nil) {
    self.limit = limit
    self.file = file
    self.sink = sink
    guard let file, let text = try? String(contentsOf: file, encoding: .utf8) else { return }
    let decoder = JSONDecoder()
    let stored = text.split(separator: "\n")
    lines = stored.count
    entries = stored.suffix(limit).compactMap {
      try? decoder.decode(LogEntry.self, from: Data($0.utf8))
    }
  }

  /// High-volume detail that goes to the sink only and is not kept in memory.
  public func trace(_ message: String) {
    sink?(.debug, message)
  }

  public func append(_ level: LogLevel, _ message: String) {
    sink?(level, message)
    let entry = LogEntry(level: level, message: message)
    entries.append(entry)
    if entries.count > limit {
      entries.removeFirst(entries.count - limit)
    }
    if level != .debug { write(entry) }
  }

  private func write(_ entry: LogEntry) {
    guard let file else { return }
    let encoder = JSONEncoder()
    func line(_ entry: LogEntry) -> Data {
      ((try? encoder.encode(entry)) ?? Data()) + Data("\n".utf8)
    }
    lines += 1
    if lines <= 4 * limit, let handle = try? FileHandle(forWritingTo: file) {
      defer { try? handle.close() }
      _ = try? handle.seekToEnd()
      try? handle.write(contentsOf: line(entry))
      return
    }
    let kept = entries.filter { $0.level != .debug }
    try? kept.reduce(into: Data()) { $0 += line($1) }.write(to: file, options: .atomic)
    lines = kept.count
  }

  public func all() -> [LogEntry] {
    entries
  }

  public func clear() {
    entries.removeAll()
    lines = 0
    if let file { try? FileManager.default.removeItem(at: file) }
  }
}
