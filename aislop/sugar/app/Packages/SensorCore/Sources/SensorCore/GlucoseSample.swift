import Foundation
import ProtocolKit

public enum ReadingOrigin: String, Equatable, Sendable {
  case live
  case historicPage
  case embeddedHistoric
  case fastData
  case fastHistoric

  public var uploadKind: String {
    switch self {
    case .live:
      return "realtime"
    case .historicPage, .embeddedHistoric, .fastHistoric:
      return "historic"
    case .fastData:
      return "clinical"
    }
  }
}

/// One glucose value ready for HealthKit. `measuredAt` is
/// `activationEpoch + 60 * lifeCount` (the same rule Lingclose uses), so the
/// timestamp never depends on the phone clock at receive time.
public struct GlucoseSample: Equatable, Sendable, Identifiable {
  public let lifeCount: Int
  public let valueMgDL: Int
  public let measuredAt: Date
  public let origin: ReadingOrigin
  public let trend: UInt8?
  public let rateCenti: Int16?
  /// `HKMetadataKeySyncIdentifier`: session UUID + lifeCount. Retries and
  /// overlapping sources (live frame's embedded historic word, historic page,
  /// fast data) collapse onto one sample.
  public let syncIdentifier: String

  public var id: String { syncIdentifier }

  public init(
    lifeCount: Int,
    valueMgDL: Int,
    measuredAt: Date,
    origin: ReadingOrigin,
    trend: UInt8?,
    rateCenti: Int16?,
    syncIdentifier: String
  ) {
    self.lifeCount = lifeCount
    self.valueMgDL = valueMgDL
    self.measuredAt = measuredAt
    self.origin = origin
    self.trend = trend
    self.rateCenti = rateCenti
    self.syncIdentifier = syncIdentifier
  }
}

public enum HealthSyncID {
  /// `<session-uuid>:<lifeCount>`, e.g. `3f0c…-…:14345`.
  public static func make(sessionID: String, lifeCount: Int) -> String {
    "\(sessionID):\(lifeCount)"
  }
}

/// Pure mapping from Protocol payloads to HealthKit samples. Policy:
/// - only the glucose channel (type code 1) is used;
/// - a word with the bit-15 quality flag is never turned into a number;
/// - lifeCount below the warm-up period (default 60 min) is skipped;
/// - values outside 39...501 mg/dL are skipped;
/// - a missing `activationEpoch` means no timestamp can be computed, so no
///   samples are produced.
public struct GlucoseSampleMapper: Sendable {
  public static let validRange = 39...501

  public let sessionID: String
  public let activationEpoch: Int64
  public let warmupMinutes: Int
  public let wearDurationMinutes: Int?

  public init(
    sessionID: String,
    activationEpoch: Int64,
    warmupMinutes: Int = 60,
    wearDurationMinutes: Int? = nil
  ) {
    self.sessionID = sessionID
    self.activationEpoch = activationEpoch
    self.warmupMinutes = warmupMinutes
    self.wearDurationMinutes = wearDurationMinutes
  }

  public func measuredAt(lifeCount: Int) -> Date {
    Date(timeIntervalSince1970: TimeInterval(activationEpoch + 60 * Int64(lifeCount)))
  }

  public func live(from reading: ProtocolRealtimeReading) -> [GlucoseSample] {
    guard let block = reading.glucose else { return [] }
    var out: [GlucoseSample] = []
    if let sample = make(
      lifeCount: Int(reading.lifeCount),
      word: block.uncapped,
      origin: .live,
      trend: block.trend,
      rateCenti: block.rateCenti
    ) {
      out.append(sample)
    }
    if reading.historicLifeCount > 0,
      let sample = make(
        lifeCount: Int(reading.historicLifeCount),
        word: block.historicUncapped,
        origin: .embeddedHistoric,
        trend: nil,
        rateCenti: nil
      )
    {
      out.append(sample)
    }
    return out
  }

  public func historic(from page: ProtocolHistoricalPage) -> [GlucoseSample] {
    page.samples.compactMap { sample in
      make(
        lifeCount: Int(sample.lifeCount),
        word: sample.word,
        origin: .historicPage,
        trend: nil,
        rateCenti: nil
      )
    }
  }

  public func fast(from fast: ProtocolFastData) -> [GlucoseSample] {
    var out: [GlucoseSample] = []
    if let sample = make(
      lifeCount: Int(fast.lifeCount),
      word: fast.current,
      origin: .fastData,
      trend: nil,
      rateCenti: nil
    ) {
      out.append(sample)
    }
    if fast.historicLifeCount > 0,
      let sample = make(
        lifeCount: Int(fast.historicLifeCount),
        word: fast.historic,
        origin: .fastHistoric,
        trend: nil,
        rateCenti: nil
      )
    {
      out.append(sample)
    }
    return out
  }

  public func make(
    lifeCount: Int,
    word: ProtocolReadingWord,
    origin: ReadingOrigin,
    trend: UInt8?,
    rateCenti: Int16?
  ) -> GlucoseSample? {
    guard lifeCount >= warmupMinutes else { return nil }
    if let wearDurationMinutes, lifeCount >= wearDurationMinutes { return nil }
    guard let value = word.mgDL else { return nil }
    let mgDL = Int(value)
    guard Self.validRange.contains(mgDL) else { return nil }
    return GlucoseSample(
      lifeCount: lifeCount,
      valueMgDL: mgDL,
      measuredAt: measuredAt(lifeCount: lifeCount),
      origin: origin,
      trend: trend,
      rateCenti: rateCenti,
      syncIdentifier: HealthSyncID.make(sessionID: sessionID, lifeCount: lifeCount)
    )
  }
}

/// Remembers the highest lifeCount already queued per origin family, so a
/// hold-mode stream only asks the sensor for history it has not seen yet.
public struct BackfillAnchor: Equatable, Sendable {
  public var lastHistoricLifeCount: Int?
  public var lastLifeCount: Int?

  public init(lastHistoricLifeCount: Int? = nil, lastLifeCount: Int? = nil) {
    self.lastHistoricLifeCount = lastHistoricLifeCount
    self.lastLifeCount = lastLifeCount
  }

  public mutating func observe(_ samples: [GlucoseSample]) {
    for sample in samples {
      lastLifeCount = max(lastLifeCount ?? 0, sample.lifeCount)
      switch sample.origin {
      case .historicPage, .embeddedHistoric:
        lastHistoricLifeCount = max(lastHistoricLifeCount ?? 0, sample.lifeCount)
      case .live, .fastData, .fastHistoric:
        break
      }
    }
  }
}
