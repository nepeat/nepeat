import Foundation

#if os(iOS) && canImport(CoreNFC)
@preconcurrency import CoreNFC

@available(iOS 17.0, *)
public final class Patch3NFCActivationReader: NSObject, @unchecked Sendable {
    /// Optional gate called with the parsed `0xA1` patch info before any
    /// activation command is sent. Throw to abort the scan without writing.
    private let patchInfoValidator: (@Sendable (Patch3NFCPatchInfo) throws -> Void)?
    private let queue = DispatchQueue(label: "org.roundwhitedisc.nfc", qos: .userInitiated)
    private let lock = NSLock()
    private var session: NFCTagReaderSession?
    private var continuation: CheckedContinuation<Patch3NFCScanResult, Error>?
    private var mode: Patch3NFCScanMode?

    public init(patchInfoValidator: (@Sendable (Patch3NFCPatchInfo) throws -> Void)? = nil) {
        self.patchInfoValidator = patchInfoValidator
        super.init()
    }

    public func scan(mode: Patch3NFCScanMode) async throws -> Patch3NFCScanResult {
        guard NFCTagReaderSession.readingAvailable else {
            throw Patch3NFCError.readerUnavailable
        }

        return try await withCheckedThrowingContinuation { continuation in
            lock.lock()
            if self.continuation != nil {
                lock.unlock()
                continuation.resume(throwing: Patch3NFCError.sessionAlreadyActive)
                return
            }
            self.continuation = continuation
            self.mode = mode
            lock.unlock()

            let session = NFCTagReaderSession(pollingOption: [.iso15693], delegate: self, queue: queue)
            session?.alertMessage = LocalizedString(
                "Hold the TOP of your iPhone very close to the Sensor",
                comment: "NFC system sheet prompt while waiting for the sensor. TOP is capitalised deliberately: the antenna is at the iPhone's top edge, not its back."
            )
            self.session = session
            session?.begin()
        }
    }

    private func complete(_ result: Result<Patch3NFCScanResult, Error>, message: String? = nil) {
        lock.lock()
        let continuation = self.continuation
        self.continuation = nil
        self.mode = nil
        let session = self.session
        self.session = nil
        lock.unlock()

        switch result {
        case .success(let value):
            session?.alertMessage = message ?? LocalizedString(
                "NFC scan complete.",
                comment: "NFC system sheet, generic success when no more specific message applies"
            )
            session?.invalidate()
            continuation?.resume(returning: value)
        case .failure(let error):
            session?.invalidate(errorMessage: message ?? String(describing: error))
            continuation?.resume(throwing: error)
        }
    }

    /// The command sequence lives in `Patch3NFCActivationSequence` (testable on
    /// macOS): `0xA1` with up to 3 reads in this tag session, then at most one
    /// `0xA0`/`0xA8`.
    private func run(tag: NFCISO15693Tag, in session: NFCTagReaderSession) async {
        do {
            guard let mode else {
                throw Patch3NFCError.noTag
            }
            let result = try await Patch3NFCActivationSequence.run(
                mode: mode, validate: patchInfoValidator
            ) { code, parameters in
                try await customCommand(tag: tag, code: code, parameters: parameters)
            }
            complete(.success(result), message: Self.successMessage(for: result.commandCode))
        } catch {
            complete(.failure(error))
        }
    }

    private static func successMessage(for commandCode: NFCActivationCommandCode?) -> String {
        switch commandCode {
        case nil:
            return LocalizedString(
                "Sensor read.",
                comment: "NFC system sheet, success after reading patch info without changing the sensor"
            )
        case .activate:
            return LocalizedString(
                "Sensor activated.",
                comment: "NFC system sheet, success after activating a fresh sensor"
            )
        case .switchReceiver:
            return LocalizedString(
                "Receiver switched.",
                comment: "NFC system sheet, success after binding an already-active sensor to this phone"
            )
        }
    }

    private func customCommand(tag: NFCISO15693Tag, code: UInt8, parameters: Data) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            tag.customCommand(
                requestFlags: [.highDataRate],
                customCommandCode: Int(code),
                customRequestParameters: parameters
            ) { result in
                continuation.resume(with: result)
            }
        }
    }
}

@available(iOS 17.0, *)
extension Patch3NFCActivationReader: NFCTagReaderSessionDelegate {
    public func tagReaderSessionDidBecomeActive(_ session: NFCTagReaderSession) {}

    public func tagReaderSession(_ session: NFCTagReaderSession, didInvalidateWithError error: Error) {
        lock.lock()
        let continuation = self.continuation
        self.continuation = nil
        self.mode = nil
        self.session = nil
        lock.unlock()
        continuation?.resume(throwing: error)
    }

    public func tagReaderSession(_ session: NFCTagReaderSession, didDetect tags: [NFCTag]) {
        guard tags.count == 1, let tag = tags.first else {
            session.alertMessage = LocalizedString(
                "More than one tag detected.",
                comment: "NFC system sheet, several tags in range so the sensor is ambiguous. Polling restarts after this."
            )
            session.restartPolling()
            complete(.failure(tags.isEmpty ? Patch3NFCError.noTag : Patch3NFCError.multipleTags))
            return
        }

        guard case .iso15693(let isoTag) = tag else {
            complete(.failure(Patch3NFCError.nonISO15693Tag))
            return
        }

        Task { [weak self] in
            do {
                try await session.connect(to: tag)
                await self?.run(tag: isoTag, in: session)
            } catch {
                self?.complete(.failure(error))
            }
        }
    }
}
#endif
