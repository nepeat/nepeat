import Foundation

public struct Patch3SensorState: Equatable, Sendable {
    public let serialNumber: String?
    public let bleAddress: String?
    public let blePIN: Data
    public let receiverID: Patch3ReceiverID?
    public let source: String?
    public let lastGlucoseLifeCount: UInt16?
    public let lastGlucoseMgDL: UInt16?
    public let warmupDurationMinutes: Int?
    public let wearDurationMinutes: Int?
    /// NFC `productType` (4 Patch 3, 9 Protocol). `nil` in state saved before T-02.
    public let productType: UInt8?
    /// NFC `securityVersion`. `nil` in state saved before T-02.
    public let securityVersion: UInt16?
    /// Label of the `AppIdentity` that paired this sensor.
    public let identityLabel: String?
    /// Sensor family recorded at pairing time.
    public let family: SensorFamily?

    public init(
        serialNumber: String?,
        blePIN: Data,
        bleAddress: String? = nil,
        receiverID: Patch3ReceiverID? = nil,
        source: String? = nil,
        lastGlucoseLifeCount: UInt16? = nil,
        lastGlucoseMgDL: UInt16? = nil,
        warmupDurationMinutes: Int? = nil,
        wearDurationMinutes: Int? = nil,
        productType: UInt8? = nil,
        securityVersion: UInt16? = nil,
        identityLabel: String? = nil,
        family: SensorFamily? = nil
    ) throws {
        guard blePIN.count == 4 else {
            throw Patch3SensorStateError.wrongBlePINSize(blePIN.count)
        }
        self.serialNumber = serialNumber
        self.bleAddress = bleAddress
        self.blePIN = blePIN
        self.receiverID = receiverID
        self.source = source
        self.lastGlucoseLifeCount = lastGlucoseLifeCount
        self.lastGlucoseMgDL = lastGlucoseMgDL
        self.warmupDurationMinutes = warmupDurationMinutes.map { max(0, $0) }
        self.wearDurationMinutes = wearDurationMinutes.map { max(0, $0) }
        self.productType = productType
        self.securityVersion = securityVersion
        self.identityLabel = identityLabel
        self.family = family
    }

    /// Copy with the pairing identity label set.
    public func applyingIdentityLabel(_ label: String?) throws -> Patch3SensorState {
        try Patch3SensorState(
            serialNumber: serialNumber,
            blePIN: blePIN,
            bleAddress: bleAddress,
            receiverID: receiverID,
            source: source,
            lastGlucoseLifeCount: lastGlucoseLifeCount,
            lastGlucoseMgDL: lastGlucoseMgDL,
            warmupDurationMinutes: warmupDurationMinutes,
            wearDurationMinutes: wearDurationMinutes,
            productType: productType,
            securityVersion: securityVersion,
            identityLabel: label,
            family: family
        )
    }

    public func updatingLastGlucose(lifeCount: UInt16, mgDL: UInt16?) throws -> Patch3SensorState {
        try Patch3SensorState(
            serialNumber: serialNumber,
            blePIN: blePIN,
            bleAddress: bleAddress,
            receiverID: receiverID,
            source: source,
            lastGlucoseLifeCount: lifeCount,
            lastGlucoseMgDL: mgDL,
            warmupDurationMinutes: warmupDurationMinutes,
            wearDurationMinutes: wearDurationMinutes,
            productType: productType,
            securityVersion: securityVersion,
            identityLabel: identityLabel,
            family: family
        )
    }

    /// Persist the sensor's warmup/wear cycle taken from the NFC patch info, so
    /// reconnects (which do not re-scan NFC) can build lifecycle from the
    /// sensor's reported durations rather than the assumed defaults. Also
    /// records `productType`, `securityVersion` and `family`.
    public func applyingSensorCycle(from patchInfo: Patch3NFCPatchInfo) throws -> Patch3SensorState {
        try Patch3SensorState(
            serialNumber: serialNumber,
            blePIN: blePIN,
            bleAddress: bleAddress,
            receiverID: receiverID,
            source: source,
            lastGlucoseLifeCount: lastGlucoseLifeCount,
            lastGlucoseMgDL: lastGlucoseMgDL,
            warmupDurationMinutes: Int(patchInfo.warmupMinutes),
            wearDurationMinutes: Int(patchInfo.wearDurationMinutes),
            productType: patchInfo.productType,
            securityVersion: patchInfo.securityVersion,
            identityLabel: identityLabel,
            family: patchInfo.family
        )
    }

    public func updatingLastAcceptedGlucose(from dataPlaneState: Patch3DataPlaneState) throws -> Patch3SensorState {
        guard let lifeCount = dataPlaneState.lastAcceptedGlucoseLifeCount else {
            return self
        }
        return try updatingLastGlucose(
            lifeCount: lifeCount,
            mgDL: dataPlaneState.lastAcceptedGlucoseMgDL
        )
    }
}

public enum Patch3SensorStateError: Error, Equatable {
    case invalidJSON
    case missingBlePIN
    case invalidBlePIN(String)
    case invalidReceiverID(String)
    case wrongBlePINSize(Int)
}

public enum Patch3SensorStateLoader {
    private struct JSONState: Codable {
        let serialNumber: String?
        let bleAddress: String?
        let blePIN: String?
        let receiverID: String?
        let source: String?
        let lastGlucoseLifeCount: UInt16?
        let lastGlucoseMgDL: UInt16?
        let warmupDurationMinutes: Int?
        let wearDurationMinutes: Int?
        // T-02 additions, all optional so pre-T-02 JSON keeps loading.
        // `family` is stored as its raw string; an unrecognised value decodes
        // as `nil` instead of failing the whole state.
        let productType: UInt8?
        let securityVersion: UInt16?
        let identityLabel: String?
        let family: String?
    }

    public static func load(fromJSON jsonData: Data) throws -> Patch3SensorState {
        let decoded: JSONState
        do {
            decoded = try JSONDecoder().decode(JSONState.self, from: jsonData)
        } catch {
            throw Patch3SensorStateError.invalidJSON
        }
        guard let rawPIN = decoded.blePIN else {
            throw Patch3SensorStateError.missingBlePIN
        }
        let pin = try parsePIN(rawPIN)
        let receiverID = try decoded.receiverID.map { raw in
            guard let value = Patch3ReceiverID.parseLittleEndianHex(raw) ?? parseUInt32(raw) else {
                throw Patch3SensorStateError.invalidReceiverID(raw)
            }
            return Patch3ReceiverID(value)
        }
        return try Patch3SensorState(
            serialNumber: decoded.serialNumber,
            blePIN: pin,
            bleAddress: decoded.bleAddress,
            receiverID: receiverID,
            source: decoded.source,
            lastGlucoseLifeCount: decoded.lastGlucoseLifeCount,
            lastGlucoseMgDL: decoded.lastGlucoseMgDL,
            warmupDurationMinutes: decoded.warmupDurationMinutes,
            wearDurationMinutes: decoded.wearDurationMinutes,
            productType: decoded.productType,
            securityVersion: decoded.securityVersion,
            identityLabel: decoded.identityLabel,
            family: decoded.family.flatMap(SensorFamily.init(rawValue:))
        )
    }

    public static func jsonData(from state: Patch3SensorState) throws -> Data {
        let encoded = JSONState(
            serialNumber: state.serialNumber,
            bleAddress: state.bleAddress,
            blePIN: hex(state.blePIN),
            receiverID: state.receiverID?.littleEndianHex,
            source: state.source,
            lastGlucoseLifeCount: state.lastGlucoseLifeCount,
            lastGlucoseMgDL: state.lastGlucoseMgDL,
            warmupDurationMinutes: state.warmupDurationMinutes,
            wearDurationMinutes: state.wearDurationMinutes,
            productType: state.productType,
            securityVersion: state.securityVersion,
            identityLabel: state.identityLabel,
            family: state.family?.rawValue
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(encoded)
    }

    public static func write(_ state: Patch3SensorState, to url: URL) throws {
        try jsonData(from: state).write(to: url, options: .atomic)
    }

    private static func parsePIN(_ value: String) throws -> Data {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if let hex = parseHex(trimmed) {
            return hex
        }
        if let base64 = Data(base64Encoded: trimmed) {
            return base64
        }
        throw Patch3SensorStateError.invalidBlePIN(value)
    }

    private static func parseHex(_ value: String) -> Data? {
        let compact = value.filter { !$0.isWhitespace && $0 != ":" && $0 != "-" }
        guard compact.count % 2 == 0, !compact.isEmpty else { return nil }
        var out = Data(capacity: compact.count / 2)
        var idx = compact.startIndex
        while idx < compact.endIndex {
            let next = compact.index(idx, offsetBy: 2)
            guard let byte = UInt8(compact[idx..<next], radix: 16) else {
                return nil
            }
            out.append(byte)
            idx = next
        }
        return out
    }

    private static func parseUInt32(_ raw: String) -> UInt32? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.lowercased().hasPrefix("0x") {
            return UInt32(trimmed.dropFirst(2), radix: 16)
        }
        return UInt32(trimmed, radix: 10) ?? UInt32(trimmed, radix: 16)
    }

    private static func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }
}
