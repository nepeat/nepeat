import Foundation
import ProtocolKit
import SensorCore
import os

/// The app's one log. Every entry goes to the unified log of iOS (subsystem
/// `com.nepeat.sugar`) and, without debug messages, to `reader.log`. Both are
/// read from the Mac with `tools/phone-log`. Nothing in it is a reading, a key,
/// a PIN, a token or an identifier.
enum AppLog {
  static let shared: ReaderLog = {
    let loggers = Dictionary(
      uniqueKeysWithValues: LogCategory.allCases.map {
        ($0, Logger(subsystem: "com.nepeat.sugar", category: $0.rawValue))
      })
    let bluetooth = loggers[.bluetooth]
    BLETiming.setLogger { bluetooth?.debug("\($0, privacy: .public)") }
    return ReaderLog(
      limit: 600, file: LocalStore.directory().appending(path: "reader.log"),
      sink: { entry in
        loggers[entry.category ?? .app]?.log(
          level: entry.level.system, "\(entry.message, privacy: .public)")
      })
  }()

  static func note(_ category: LogCategory, _ message: String, level: LogLevel = .notice) {
    Task { await shared.append(level, message, category: category) }
  }
}

extension LogLevel {
  /// iOS keeps `default` and above on disk; `info` and `debug` only in memory.
  var system: OSLogType {
    switch self {
    case .debug: .debug
    case .info: .info
    case .notice: .default
    case .warning, .error: .error
    }
  }
}
