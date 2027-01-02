import Foundation

/// Sensor family derived from the NFC patch info (`0xA1`). Only exact,
/// documented combinations map to a known family; anything else is `.unknown`
/// and must not be activated or paired.
///
/// - `.sensor`: `productType == 9 && securityVersion == 3` (Juggluco 11.5.4,
///   `nfc.cpp:100-105`, `NFC.java:41-49`; see `docs/PROTOCOLO_PROTOCOL.md` §1.3).
/// - `.patch3`: `productType == 4` (captured Patch 3 patch info).
public enum SensorFamily: String, Sendable, Codable, CaseIterable {
    case patch3
    case sensor
    case unknown

    /// The NFC `productType` byte that identifies this family, if any.
    public var productType: UInt8? {
        switch self {
        case .patch3: return 4
        case .sensor: return 9
        case .unknown: return nil
        }
    }

    public init(productType: UInt8, securityVersion: UInt16) {
        switch (productType, securityVersion) {
        case (9, 3): self = .sensor
        case (4, _): self = .patch3
        default: self = .unknown
        }
    }
}

public struct Patch3NFCPatchInfo: Sendable, Equatable {
    public let inputRaw: Data
    public let raw: Data
    public let stateByte: UInt8
    public let productType: UInt8
    public let securityVersion: UInt16
    /// 1 Europe, 2 US, 4 Australia/Canada, 8 eastern rest-of-world (per DiaBLE).
    public let region: UInt16
    public let generation: UInt16
    public let wearDurationMinutes: UInt16
    public let warmupMinutes: UInt16
    public let firmwareVersion: String
    public let serialNumber: String

    /// Length of the `firstnfc` struct (24 data bytes + CRC16), Juggluco
    /// `nfc.cpp:98` (`static_assert(sizeof==26)`).
    public static let structLength = 26
    /// `00 A5 00` + `firstnfc`.
    public static let minimumFrameLength = 3 + structLength

    /// Size guard (T-02 review, unchanged): the frame after normalisation must
    /// hold at least 29 bytes (`00 A5 00` + 26-byte `firstnfc` struct incl.
    /// CRC). Juggluco uses the same minimum for Protocol (`Patch3.java:42-44`),
    /// so this guard is not expected to reject a Protocol A1 response.
    ///
    /// Fallback (27-oct, `docs/PROTOCOLO_PROTOCOL.md` §1.7): when the direct
    /// parse fails (the response does not start with `A5`/`00 A5`), the
    /// response is searched for an embedded `A5…A5 00 + firstnfc` whose
    /// trailing CRC16 matches. The CRC is the same Abbott CRC16 as the
    /// activation command over the 24 data bytes, stored low byte first
    /// (verified with both samples in Juggluco `nfc.cpp:36-37`). Without a
    /// matching CRC the response is still rejected. The direct path does not
    /// check the CRC (behaviour unchanged).
    public init(raw: Data) throws {
        let direct = Self.normalizeResponse(Data(raw))
        let frame: Data
        if direct.count >= Self.minimumFrameLength, direct[0] == 0x00, direct[1] == 0xa5 {
            frame = direct
        } else if let embedded = Self.embeddedFrame(in: raw) {
            frame = embedded
        } else {
            throw Patch3NFCError.invalidPatchInfo(raw)
        }
        self.inputRaw = raw
        self.raw = frame
        self.securityVersion = Self.u16(frame, 3)
        self.region = Self.u16(frame, 5)
        self.generation = Self.u16(frame, 7)
        self.wearDurationMinutes = Self.u16(frame, 9)
        self.firmwareVersion = "\(Self.byte(frame, 14)).\(Self.byte(frame, 13)).\(Self.byte(frame, 12)).\(Self.byte(frame, 11))"
        self.productType = Self.byte(frame, 15)
        self.warmupMinutes = UInt16(Self.byte(frame, 16)) * 5
        self.stateByte = Self.byte(frame, 17)
        let serialBytes = frame.subdata(in: (frame.startIndex + 18)..<(frame.startIndex + 27))
        self.serialNumber = String(data: serialBytes, encoding: .ascii) ?? Self.hex(serialBytes)
    }

    /// `true` when `raw` was extracted from a longer, non-conforming response.
    public var wasExtractedFromLongerResponse: Bool {
        inputRaw.count != raw.count && !Self.isDirectFrame(inputRaw)
    }

    /// CRC16 of the `firstnfc` struct (Abbott CRC over its 24 data bytes,
    /// stored low byte first). Informative only on the direct path.
    public var hasValidCRC: Bool {
        Self.crcMatches(Array(raw.dropFirst(3).prefix(Self.structLength)))
    }

    public var recommendedCommandCode: NFCActivationCommandCode {
        stateByte == 0x01 ? .activate : .switchReceiver
    }

    /// Family derived from `productType` and `securityVersion`.
    public var family: SensorFamily {
        SensorFamily(productType: productType, securityVersion: securityVersion)
    }
}

private extension Patch3NFCPatchInfo {
    static func normalizeResponse(_ raw: Data) -> Data {
        var frame = raw
        if frame.first == 0xa5 {
            frame = Data([0x00]) + frame
        }
        if frame.count >= 2, frame[0] == 0x00, frame[1] == 0xa5 {
            var bodyStart = 2
            while bodyStart < frame.count, frame[bodyStart] == 0xa5 {
                bodyStart += 1
            }
            if bodyStart > 2 {
                return Data([0x00, 0xa5]) + frame.suffix(from: bodyStart)
            }
            return frame
        }
        return raw
    }

    static func isDirectFrame(_ raw: Data) -> Bool {
        let direct = normalizeResponse(Data(raw))
        return direct.count >= minimumFrameLength && direct[0] == 0x00 && direct[1] == 0xa5
    }

    /// First `A5…A5 00 <26 B>` inside `raw` whose CRC16 matches, as a
    /// normalised 29-byte frame `00 A5 00 <26 B>`.
    static func embeddedFrame(in raw: Data) -> Data? {
        let bytes = [UInt8](raw)
        var i = 0
        while i < bytes.count {
            guard bytes[i] == 0xa5 else {
                i += 1
                continue
            }
            var j = i
            while j < bytes.count, bytes[j] == 0xa5 {
                j += 1
            }
            // Juggluco consumes the first non-A5 byte (`nfc.cpp:79-86`); every
            // known frame has 0x00 there, so the fallback requires it.
            if j < bytes.count, bytes[j] == 0x00, j + 1 + structLength <= bytes.count {
                let body = Array(bytes[(j + 1)..<(j + 1 + structLength)])
                if crcMatches(body) {
                    return Data([0x00, 0xa5, 0x00] + body)
                }
            }
            i = j
        }
        return nil
    }

    static func crcMatches(_ body: [UInt8]) -> Bool {
        guard body.count == structLength else { return false }
        let crc = NFCActivationCommand.sensorCRC16(Data(body[0..<(structLength - 2)]))
        return body[structLength - 2] == UInt8(crc & 0xff) && body[structLength - 1] == UInt8(crc >> 8)
    }

    static func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    static func u16(_ data: Data, _ offset: Int) -> UInt16 {
        let i = data.startIndex + offset
        return UInt16(data[i]) | (UInt16(data[i + 1]) << 8)
    }

    static func byte(_ data: Data, _ offset: Int) -> UInt8 {
        data[data.startIndex + offset]
    }
}

public struct Patch3NFCActivationResponse: Sendable, Equatable {
    public let raw: Data
    public let bleAddressLittleEndian: Data
    public let blePIN: Data
    public let activationTimeRaw: Data
    public let trailingCRC: Data

    /// Size guard: a successful activation/switch response is exactly 19
    /// bytes (`struct nfc2` in Juggluco, identical for Protocol,
    /// `nfc.cpp:141-154`). A 4-byte `00 A5 01 <err>` error response
    /// (`recogn == 0x01A5`) throws `Patch3NFCActivationError(code: err)`
    /// (T-03); anything else still throws `invalidActivationResponse`.
    /// Not yet confirmed with a real Protocol capture.
    public init(raw: Data) throws {
        let frame = Self.normalizeResponse(raw)
        if frame.count == 4, frame[0] == 0x00, frame[1] == 0xa5, frame[2] == 0x01 {
            throw Patch3NFCActivationError(code: frame[3], raw: frame)
        }
        guard frame.count == 19, frame[0] == 0x00, frame[1] == 0xa5, frame[2] == 0x00 else {
            throw Patch3NFCError.invalidActivationResponse(raw)
        }
        self.raw = frame
        self.bleAddressLittleEndian = frame.subdata(in: 3..<9)
        self.blePIN = frame.subdata(in: 9..<13)
        self.activationTimeRaw = frame.subdata(in: 13..<17)
        self.trailingCRC = frame.subdata(in: 17..<19)
    }

    public var bleAddressDisplay: String {
        bleAddressLittleEndian.reversed()
            .map { String(format: "%02X", $0) }
            .joined(separator: ":")
    }

    public func sensorState(
        serialNumber: String?,
        receiverID: Patch3ReceiverID? = nil,
        patchInfo: Patch3NFCPatchInfo? = nil,
        source: String? = "NFC activation response"
    ) throws -> Patch3SensorState {
        try Patch3SensorState(
            serialNumber: serialNumber,
            blePIN: blePIN,
            bleAddress: bleAddressDisplay,
            receiverID: receiverID,
            source: source,
            warmupDurationMinutes: patchInfo.map { SensorLifecycle.warmupDurationMinutes(for: $0) },
            wearDurationMinutes: patchInfo.map { SensorLifecycle.wearDurationMinutes(for: $0) },
            productType: patchInfo?.productType,
            securityVersion: patchInfo?.securityVersion,
            family: patchInfo?.family
        )
    }
}

private extension Patch3NFCActivationResponse {
    static func normalizeResponse(_ raw: Data) -> Data {
        if raw.count >= 2, raw[0] == 0x00, raw[1] == 0xa5 {
            return raw
        }
        if raw.first == 0xa5 {
            return Data([0x00]) + raw
        }
        return raw
    }
}

/// Explicit error answer of the sensor to an activation (`0xA0`) or switch
/// (`0xA8`) command: 4 bytes `00 A5 01 <code>`.
///
/// Juggluco `interpret3NFC2` (`nfc.cpp:141-154, 219-316`,
/// `docs/PROTOCOLO_PROTOCOL.md` §1.6): `code == 0xB1` → the Receiver ID
/// (account ID) was rejected; otherwise, when the patch-info `state` byte is
/// 8 or 6 the sensor is terminated; any other combination is unclassified.
public struct Patch3NFCActivationError: Error, Sendable, Equatable {
    public static let receiverIDRejectedCode: UInt8 = 0xB1

    public enum Reason: Sendable, Equatable {
        case receiverIDRejected
        case sensorTerminated
        case other(code: UInt8)
    }

    public let code: UInt8
    /// Normalised 4-byte response (`00 A5 01 code`).
    public let raw: Data

    public init(code: UInt8, raw: Data? = nil) {
        self.code = code
        self.raw = raw ?? Data([0x00, 0xa5, 0x01, code])
    }

    public var isReceiverIDRejected: Bool {
        code == Self.receiverIDRejectedCode
    }

    /// Classification following Juggluco's order: `0xB1` first, then the
    /// patch-info state byte read before the command (6 or 8 → terminated).
    public func reason(patchStateByte: UInt8?) -> Reason {
        if isReceiverIDRejected {
            return .receiverIDRejected
        }
        if let patchStateByte, patchStateByte == 8 || patchStateByte == 6 {
            return .sensorTerminated
        }
        return .other(code: code)
    }
}

extension Patch3NFCActivationError: CustomStringConvertible, LocalizedError {
    public var description: String {
        String(format: "activationError(code=0x%02x)", code)
    }

    public var errorDescription: String? {
        description
    }
}

public struct Patch3NFCScanResult: Sendable, Equatable {
    public let patchInfo: Patch3NFCPatchInfo
    public let commandCode: NFCActivationCommandCode?
    public let commandParameters: Data?
    public let activationResponse: Patch3NFCActivationResponse?

    public init(
        patchInfo: Patch3NFCPatchInfo,
        commandCode: NFCActivationCommandCode? = nil,
        commandParameters: Data? = nil,
        activationResponse: Patch3NFCActivationResponse? = nil
    ) {
        self.patchInfo = patchInfo
        self.commandCode = commandCode
        self.commandParameters = commandParameters
        self.activationResponse = activationResponse
    }
}

public enum Patch3NFCScanMode: Sendable, Equatable {
    case readPatchInfo
    case activateFreshSensor(receiverID: UInt32, timeSeconds: UInt32? = nil)
    case switchReceiver(receiverID: UInt32, timeSeconds: UInt32? = nil)
    case activateOrSwitchReceiver(receiverID: UInt32, timeSeconds: UInt32? = nil)
    case forceActivationCommand(commandCode: NFCActivationCommandCode, receiverID: UInt32, timeSeconds: UInt32? = nil)
}

public enum Patch3NFCError: Error, Sendable, Equatable {
    case readerUnavailable
    case sessionAlreadyActive
    case noTag
    case multipleTags
    case nonISO15693Tag
    case invalidPatchInfo(Data)
    case invalidActivationResponse(Data)
    case invalidActivationResponseForPatch(
        commandCode: NFCActivationCommandCode,
        patchInfo: Patch3NFCPatchInfo,
        raw: Data
    )
    case unexpectedSensorState(patchInfo: Patch3NFCPatchInfo)
}

extension Patch3NFCError: CustomStringConvertible, LocalizedError {
    public var description: String {
        switch self {
        case .readerUnavailable:
            return "readerUnavailable"
        case .sessionAlreadyActive:
            return "sessionAlreadyActive"
        case .noTag:
            return "noTag"
        case .multipleTags:
            return "multipleTags"
        case .nonISO15693Tag:
            return "nonISO15693Tag"
        case .invalidPatchInfo(let data):
            return "invalidPatchInfo(\(data.count) bytes: \(hex(data)))"
        case .invalidActivationResponse(let data):
            return "invalidActivationResponse(\(data.count) bytes: \(hex(data)))"
        case .invalidActivationResponseForPatch(let commandCode, let patchInfo, let raw):
            return String(
                format: "invalidActivationResponse(command=0x%02x raw=%@ patchState=0x%02x serial=%@ patchRaw=%@ patchInputRaw=%@)",
                commandCode.rawValue,
                hex(raw),
                patchInfo.stateByte,
                patchInfo.serialNumber,
                hex(patchInfo.raw),
                hex(patchInfo.inputRaw)
            )
        case .unexpectedSensorState(let patchInfo):
            return String(
                format: "unexpectedSensorState(0x%02x serial=%@ raw=%@ inputRaw=%@)",
                patchInfo.stateByte,
                patchInfo.serialNumber,
                hex(patchInfo.raw),
                hex(patchInfo.inputRaw)
            )
        }
    }

    public var errorDescription: String? {
        description
    }

    private func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }
}
