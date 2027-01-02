import XCTest
import ProtocolKit

/// Plain `import ProtocolKit`, not `@testable`: these tests double as the pin on
/// what the account-derivation API exposes publicly.
final class Patch3ReceiverIDTests: XCTestCase {
    /// DiaBLE's documented sample account, not a real one.
    private let sampleAccountID = "2977dec2-492a-11ea-9702-0242ac110002"

    func testSampleAccountFoldsToBothDocumentedReceiverIDs() {
        XCTAssertEqual(
            Patch3ReceiverID(accountID: sampleAccountID, derivation: .freeStylePatch3).value,
            524_381_581
        )
        XCTAssertEqual(
            Patch3ReceiverID(accountID: sampleAccountID, derivation: .alternate).value,
            2_203_515_335
        )

        // 2203515335 is 0x8356f9c7; c7f95683 is that value on the wire.
        XCTAssertEqual(
            Patch3ReceiverID(accountID: sampleAccountID, derivation: .alternate).littleEndianHex,
            "c7f95683"
        )
        XCTAssertEqual(
            Patch3ReceiverID(accountID: sampleAccountID, derivation: .alternate).bigEndianHex,
            "8356f9c7"
        )
        XCTAssertEqual(
            Patch3ReceiverID(accountID: sampleAccountID, derivation: .alternate).littleEndianData,
            Data([0xc7, 0xf9, 0x56, 0x83])
        )
    }

    func testBigEndianHexIsDisplayOrderAndWireStaysLittleEndian() {
        // Receiver ID from the account "a421" (demo value, not a real account).
        let receiverID = Patch3ReceiverID(0x6134_3231)
        XCTAssertEqual(receiverID.bigEndianHex, "61343231")
        XCTAssertEqual(receiverID.littleEndianHex, "31323461")
        XCTAssertEqual(receiverID.littleEndianData, Data([0x31, 0x32, 0x34, 0x61]))
        // The NFC command body carries the receiver ID little-endian after the time.
        let body = NFCActivationCommand.metcrc(timeSeconds: 0x69ee_2bfc, receiverID: receiverID.value)
        XCTAssertEqual(body.hex, "fc2bee69313234615900")
    }

    /// The classic derivation must stay bit-identical to the long-validated
    /// `accountlessValue(from:)` path. These are the two receiver IDs captured
    /// from accepted activations, also pinned in `NFCActivationCommandTests`.
    func testFreeStylePatch3DerivationMatchesAccountlessFoldOnCapturedVectors() {
        for uniqueID in ["5abb0ad8-dc2e-4ede-9e2d-67472a3e630e", "6147368e-c060-44a5-9e96-1c02333f43c0"] {
            XCTAssertEqual(
                Patch3ReceiverID(accountID: uniqueID, derivation: .freeStylePatch3),
                Patch3ReceiverID(accountlessUniqueID: uniqueID)
            )
        }

        XCTAssertEqual(
            Patch3ReceiverID(accountID: "5abb0ad8-dc2e-4ede-9e2d-67472a3e630e", derivation: .freeStylePatch3).littleEndianHex,
            "78830d6f"
        )
        XCTAssertEqual(
            Patch3ReceiverID(accountID: "6147368e-c060-44a5-9e96-1c02333f43c0", derivation: .freeStylePatch3).littleEndianHex,
            "231f25c3"
        )
    }

    /// Account-ID entry points normalize case. `accountlessValue(from:)` does
    /// not, which is why the uppercase spelling only agrees with the lowercase
    /// one through this API.
    func testAccountIDDerivationsNormalizeCase() {
        for derivation in Patch3ReceiverID.Derivation.allCases {
            XCTAssertEqual(
                Patch3ReceiverID(accountID: sampleAccountID.uppercased(), derivation: derivation),
                Patch3ReceiverID(accountID: sampleAccountID, derivation: derivation)
            )
        }

        XCTAssertNotEqual(
            Patch3ReceiverID(accountlessUniqueID: sampleAccountID.uppercased()),
            Patch3ReceiverID(accountlessUniqueID: sampleAccountID)
        )
    }

    /// A trailing partial word is left-padded rather than dropped or
    /// right-padded. A 36-character account ID cannot reach this path, so the
    /// vector is a truncated one.
    func testShortTrailingWordIsLeftPadded() {
        // "2977dec2-4" -> 0x32393737 + 0x64656332 + 0x2d34
        XCTAssertEqual(
            Patch3ReceiverID(accountID: "2977dec2-4", derivation: .alternate).value,
            0x32393737 &+ 0x64656332 &+ 0x0000_2d34
        )
    }

    func testDerivationRoundTripsThroughItsRawValueForPersistence() throws {
        for derivation in Patch3ReceiverID.Derivation.allCases {
            let encoded = try JSONEncoder().encode(derivation)
            XCTAssertEqual(
                try JSONDecoder().decode(Patch3ReceiverID.Derivation.self, from: encoded),
                derivation
            )
        }

        XCTAssertEqual(Patch3ReceiverID.Derivation.freeStylePatch3.rawValue, "freeStylePatch3")
        XCTAssertEqual(Patch3ReceiverID.Derivation.alternate.rawValue, "alternate")
    }
}
