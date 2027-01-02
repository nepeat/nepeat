import Foundation

public enum LogLevel: String, Codable, Sendable {
  case debug
  case info
  /// What explains a gap later: iOS stores it for days, `info` only briefly.
  case notice
  case warning
  case error
}

/// Categories of the unified log, subsystem `com.nepeat.sugar`.
public enum LogCategory: String, Codable, Sendable, CaseIterable {
  case bluetooth, pairing, sync, upload, app
  case signIn = "sign-in"
  case health
}

public struct LogEntry: Identifiable, Codable, Equatable, Sendable {
  public let id: UUID
  public let date: Date
  public let level: LogLevel
  public let message: String
  /// `nil` in entries written before categories existed.
  public let category: LogCategory?

  public init(
    date: Date = Date(), level: LogLevel, message: String, category: LogCategory? = nil
  ) {
    self.category = category
    self.id = UUID()
    self.date = date
    self.level = level
    self.message = message
  }
}

/// Bounded log. Never pass secrets (kAuth, PIN, R1/R2, session keys), sensor
/// identifiers or readings into it. Error texts from elsewhere may quote one, so
/// `protect` takes the known values and every message is checked for them.
public actor ReaderLog {
  public typealias Sink = @Sendable (LogEntry) -> Void

  private var entries: [LogEntry] = []
  private let limit: Int
  private let sink: Sink?
  private let file: URL?
  private var lines = 0
  private var secrets: [String] = []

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
  public func trace(_ message: String, category: LogCategory = .bluetooth) {
    sink?(LogEntry(level: .debug, message: redacted(message), category: category))
  }

  /// Values that must never appear, for example the serial and the token.
  public func protect(_ values: [String?]) {
    for case let value? in values where value.count >= 4 && !secrets.contains(value) {
      secrets.append(value)
    }
  }

  private func redacted(_ message: String) -> String {
    secrets.reduce(message) {
      $0.replacingOccurrences(of: $1, with: "<private>", options: .caseInsensitive)
    }
  }

  public func append(
    _ level: LogLevel, _ message: String, category: LogCategory = .bluetooth
  ) {
    let entry = LogEntry(level: level, message: redacted(message), category: category)
    sink?(entry)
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
