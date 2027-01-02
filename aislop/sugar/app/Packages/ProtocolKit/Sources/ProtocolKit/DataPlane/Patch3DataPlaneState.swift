import Foundation

public enum Patch3DataPlaneStateUpdate: Equatable, Sendable {
    case patchStatus(PatchStatus, lifecycle: SensorLifecycle)
    case realtimeGlucose(RealtimeGlucoseReading, assessment: Patch3GlucoseQualityAssessment)
    case historicalReadingPage(HistoricalReadingPage)
    case clinicalReadingRecord(ClinicalReadingRecord)
    case sensorRealtime(ProtocolRealtimeReading)
    case sensorHistoricalPage(ProtocolHistoricalPage)
    case sensorFastData(ProtocolFastData)
    case raw(DataPlaneDecodedPacket)
}

/// Last Protocol realtime glucose block seen on a given channel, with its raw
/// words and quality flag. No eligibility policy is applied here (that is
/// ProtocolCore's job): a flagged reading is recorded too, with
/// `qualityFlag == true` and no numeric value.
public struct ProtocolGlucoseSnapshot: Equatable, Sendable {
    public let channel: Int
    public let lifeCount: UInt16
    public let historicLifeCount: UInt16
    public let block: ProtocolAnalyteBlock

    /// Bit 15 of the capped word.
    public var qualityFlag: Bool {
        block.capped.qualityFlag
    }

    public var rangeBits: UInt8 {
        block.capped.rangeBits
    }
}

public struct Patch3DataPlaneState: Equatable, Sendable {
    public let warmupDurationMinutes: Int
    public let wearDurationMinutes: Int?
    public private(set) var latestPatchStatus: PatchStatus?
    public private(set) var latestLifecycle: SensorLifecycle?
    public private(set) var latestRealtimeGlucose: RealtimeGlucoseReading?
    public private(set) var latestQualityAssessment: Patch3GlucoseQualityAssessment?
    public private(set) var lastAcceptedGlucoseLifeCount: UInt16?
    public private(set) var lastAcceptedGlucoseMgDL: UInt16?
    public private(set) var historicalBackfill: HistoricalBackfill
    /// Latest Protocol realtime frame (any content).
    public private(set) var latestProtocolRealtime: ProtocolRealtimeReading?
    /// Latest Protocol glucose block per glucose channel index (0 or 1).
    public private(set) var latestProtocolGlucoseByChannel: [Int: ProtocolGlucoseSnapshot] = [:]
    public private(set) var sensorHistoricalPages: [ProtocolHistoricalPage] = []
    public private(set) var latestProtocolFastData: ProtocolFastData?
    /// Highest lifeCount received in Protocol realtime or fast data frames.
    public private(set) var lastProtocolLifeCountReceived: UInt16?
    /// Highest lifeCount of a non-flagged value received in a Protocol
    /// historical page or as the historic word of a fast-data frame.
    public private(set) var lastProtocolHistoricLifeCountReceived: UInt16?

    public init(
        warmupDurationMinutes: Int = SensorLifecycle.defaultWarmupDurationMinutes,
        wearDurationMinutes: Int? = nil,
        latestPatchStatus: PatchStatus? = nil,
        lastAcceptedGlucoseLifeCount: UInt16? = nil,
        lastAcceptedGlucoseMgDL: UInt16? = nil,
        historicalBackfill: HistoricalBackfill = HistoricalBackfill()
    ) {
        self.warmupDurationMinutes = max(0, warmupDurationMinutes)
        self.wearDurationMinutes = wearDurationMinutes.map { max(0, $0) }
        self.latestPatchStatus = latestPatchStatus
        self.latestLifecycle = latestPatchStatus.map {
            $0.lifecycle(
                warmupDurationMinutes: max(0, warmupDurationMinutes),
                wearDurationMinutes: wearDurationMinutes.map { max(0, $0) }
            )
        }
        self.latestRealtimeGlucose = nil
        self.latestQualityAssessment = nil
        self.lastAcceptedGlucoseLifeCount = lastAcceptedGlucoseLifeCount
        self.lastAcceptedGlucoseMgDL = lastAcceptedGlucoseMgDL
        self.historicalBackfill = historicalBackfill
    }

    /// Seed reconnect state from persisted sensor state. When `warmup`/`wear`
    /// are not supplied, fall back to the sensor's persisted cycle (captured at
    /// pairing) and only then to the assumed default, so reconnects reflect the
    /// sensor's reported warmup/wear without re-scanning NFC.
    public init(
        sensorState: Patch3SensorState,
        warmupDurationMinutes: Int? = nil,
        wearDurationMinutes: Int? = nil,
        latestPatchStatus: PatchStatus? = nil,
        historicalBackfill: HistoricalBackfill = HistoricalBackfill()
    ) {
        self.init(
            warmupDurationMinutes: warmupDurationMinutes
                ?? sensorState.warmupDurationMinutes
                ?? SensorLifecycle.defaultWarmupDurationMinutes,
            wearDurationMinutes: wearDurationMinutes ?? sensorState.wearDurationMinutes,
            latestPatchStatus: latestPatchStatus,
            lastAcceptedGlucoseLifeCount: sensorState.lastGlucoseLifeCount,
            lastAcceptedGlucoseMgDL: sensorState.lastGlucoseMgDL,
            historicalBackfill: historicalBackfill
        )
    }

    /// Seed the data-plane state with warmup/wear durations taken from the NFC
    /// patch info, so lifecycle reflects the sensor's reported cycle rather
    /// than the assumed defaults.
    public init(
        patchInfo: Patch3NFCPatchInfo,
        latestPatchStatus: PatchStatus? = nil,
        lastAcceptedGlucoseLifeCount: UInt16? = nil,
        lastAcceptedGlucoseMgDL: UInt16? = nil,
        historicalBackfill: HistoricalBackfill = HistoricalBackfill()
    ) {
        self.init(
            warmupDurationMinutes: SensorLifecycle.warmupDurationMinutes(for: patchInfo),
            wearDurationMinutes: SensorLifecycle.wearDurationMinutes(for: patchInfo),
            latestPatchStatus: latestPatchStatus,
            lastAcceptedGlucoseLifeCount: lastAcceptedGlucoseLifeCount,
            lastAcceptedGlucoseMgDL: lastAcceptedGlucoseMgDL,
            historicalBackfill: historicalBackfill
        )
    }

    public init(
        sensorState: Patch3SensorState,
        patchInfo: Patch3NFCPatchInfo,
        latestPatchStatus: PatchStatus? = nil,
        historicalBackfill: HistoricalBackfill = HistoricalBackfill()
    ) {
        self.init(
            patchInfo: patchInfo,
            latestPatchStatus: latestPatchStatus,
            lastAcceptedGlucoseLifeCount: sensorState.lastGlucoseLifeCount,
            lastAcceptedGlucoseMgDL: sensorState.lastGlucoseMgDL,
            historicalBackfill: historicalBackfill
        )
    }

    public var lifecyclePhase: SensorLifecyclePhase? {
        latestLifecycle?.phase
    }

    public var isInWarmup: Bool {
        latestLifecycle?.isWarmingUp ?? false
    }

    public var latestSensorAttention: Patch3SensorAttention {
        latestPatchStatus?.sensorAttention ?? .none
    }

    public var shouldNotifyUser: Bool {
        latestSensorAttention.shouldNotifyUser
    }

    public var shouldNotifyReplaceSensor: Bool {
        latestSensorAttention.isReplaceSensor
    }

    public mutating func record(_ packet: DataPlaneDecodedPacket) -> Patch3DataPlaneStateUpdate {
        switch packet.payload {
        case .patchStatus(let status):
            let lifecycle = status.lifecycle(
                warmupDurationMinutes: warmupDurationMinutes,
                wearDurationMinutes: wearDurationMinutes
            )
            latestPatchStatus = status
            latestLifecycle = lifecycle
            if let latestRealtimeGlucose {
                let assessment = latestRealtimeGlucose.currentGlucoseQualityAssessment(lifecycle: lifecycle)
                latestQualityAssessment = assessment
                recordAcceptedGlucoseIfUsable(latestRealtimeGlucose, assessment: assessment)
            }
            return .patchStatus(status, lifecycle: lifecycle)

        case .realtimeGlucose(let reading):
            let assessment = assess(reading)
            latestRealtimeGlucose = reading
            latestQualityAssessment = assessment
            recordAcceptedGlucoseIfUsable(reading, assessment: assessment)
            return .realtimeGlucose(reading, assessment: assessment)

        case .historicalReadingPage(let page):
            historicalBackfill.append(page)
            return .historicalReadingPage(page)

        case .clinicalReadingRecord(let record):
            // Pass through unchanged. Apps that want minute-resolution
            // backfill consume the record's currentGlucose at its
            // lifeCount; we don't fold clinical records into
            // historicalBackfill because the two streams have different
            // commit cadences and different per-value semantics.
            return .clinicalReadingRecord(record)

        case .sensorRealtime(let reading):
            recordProtocolRealtime(reading)
            return .sensorRealtime(reading)

        case .sensorHistoricalPage(let page):
            sensorHistoricalPages.append(page)
            if let last = page.samples.last(where: { $0.word.isValid })?.lifeCount {
                lastProtocolHistoricLifeCountReceived = max(lastProtocolHistoricLifeCountReceived ?? 0, last)
            }
            return .sensorHistoricalPage(page)

        case .sensorFastData(let fastData):
            latestProtocolFastData = fastData
            lastProtocolLifeCountReceived = max(lastProtocolLifeCountReceived ?? 0, fastData.lifeCount)
            if fastData.historic.isValid, fastData.historicLifeCount > 0 {
                lastProtocolHistoricLifeCountReceived = max(
                    lastProtocolHistoricLifeCountReceived ?? 0,
                    fastData.historicLifeCount
                )
            }
            return .sensorFastData(fastData)

        case .raw:
            return .raw(packet)
        }
    }

    public func assess(_ reading: RealtimeGlucoseReading) -> Patch3GlucoseQualityAssessment {
        reading.currentGlucoseQualityAssessment(lifecycle: latestLifecycle)
    }

    private mutating func recordAcceptedGlucoseIfUsable(
        _ reading: RealtimeGlucoseReading,
        assessment: Patch3GlucoseQualityAssessment
    ) {
        guard assessment.isUsable, let mgDL = reading.currentGlucoseMgDL else {
            return
        }
        lastAcceptedGlucoseLifeCount = reading.lifeCount
        lastAcceptedGlucoseMgDL = mgDL
    }

    /// Records a Protocol realtime frame. Raw values only: the glucose
    /// snapshot is kept per channel whether or not it carries the quality
    /// flag. `lastAcceptedGlucoseLifeCount`/`MgDL` (the persisted reconnect
    /// anchor) only move when the uncapped word (what Juggluco stores) has
    /// no quality flag, so an invalid word never becomes a number.
    private mutating func recordProtocolRealtime(_ reading: ProtocolRealtimeReading) {
        latestProtocolRealtime = reading
        lastProtocolLifeCountReceived = max(lastProtocolLifeCountReceived ?? 0, reading.lifeCount)
        guard let channel = reading.channel, let block = reading.glucose else {
            return
        }
        latestProtocolGlucoseByChannel[channel] = ProtocolGlucoseSnapshot(
            channel: channel,
            lifeCount: reading.lifeCount,
            historicLifeCount: reading.historicLifeCount,
            block: block
        )
        if let mgDL = block.uncapped.mgDL {
            lastAcceptedGlucoseLifeCount = reading.lifeCount
            lastAcceptedGlucoseMgDL = mgDL
        }
    }

    /// Latest Protocol glucose snapshot on the most recent frame's glucose channel.
    public var latestProtocolGlucose: ProtocolGlucoseSnapshot? {
        guard let channel = latestProtocolRealtime?.channel else {
            return nil
        }
        return latestProtocolGlucoseByChannel[channel]
    }

    public var reconnectBackfillLowerBoundLifeCount: UInt16? {
        lastAcceptedGlucoseLifeCount
    }

    /// Backfill requests for the given family.
    ///
    /// - `.patch3`: upstream behaviour, `>= lastAcceptedGlucoseLifeCount`.
    /// - `.sensor`: `PatchControlCommand.sensorBackfillCommands` with the §6.1
    ///   conditions; needs a patch status (`currentLifeCount`), otherwise `[]`.
    ///   `lastLifeCountReceived` falls back to the persisted
    ///   `lastAcceptedGlucoseLifeCount`.
    /// - `.unknown`: always `[]`.
    public func reconnectBackfillCommands(
        selector: UInt8 = 0x01,
        includeClinical: Bool = true,
        family: SensorFamily = .patch3
    ) -> [PatchControlCommand] {
        switch family {
        case .unknown:
            return []
        case .sensor:
            guard let current = latestPatchStatus?.currentLifeCount else {
                return []
            }
            return PatchControlCommand.sensorBackfillCommands(
                currentLifeCount: Int(current),
                lastHistoricLifeCountReceived: lastProtocolHistoricLifeCountReceived.map(Int.init),
                lastLifeCountReceived: (lastProtocolLifeCountReceived ?? lastAcceptedGlucoseLifeCount).map(Int.init),
                selector: selector,
                includeClinical: includeClinical
            )
        case .patch3:
            break
        }
        guard let lifeCount = reconnectBackfillLowerBoundLifeCount else {
            return []
        }

        var commands = [
            PatchControlCommand.historicalBackfillGreaterEqual(
                lifeCount: lifeCount,
                selector: selector
            )
        ]
        if includeClinical {
            commands.append(
                PatchControlCommand.clinicalBackfillGreaterEqual(
                    lifeCount: lifeCount,
                    selector: selector
                )
            )
        }
        return commands
    }
}
