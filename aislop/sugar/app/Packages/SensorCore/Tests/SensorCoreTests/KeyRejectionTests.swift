import Foundation
import ProtocolKit
import XCTest

@testable import SensorCore

/// A scripted sensor that checks Phase 5 like the real one: the challenge goes
/// out whatever the phone holds, and a wrong key or PIN only drops the link.
/// All values are invented.
final class KeyRejectionTests: XCTestCase {
  private let key = Data((0x40..<0x50).map(UInt8.init))
  private let pin = Data([0xde, 0xad, 0xbe, 0xef])

  private func handshake(
    key: Data, pin: Data, failAt: RefusingSensor.Step? = nil
  ) async -> (Error?, [UInt8]) {
    let sensor = RefusingSensor(key: self.key, pin: self.pin, failAt: failAt)
    do {
      _ = try await CachedReconnectStrategy().handshake(
        transport: sensor,
        credentials: ReaderCredentials(accountID: "a421", kAuth: key, blePin: pin),
        commandTimeout: 1)
      return (nil, await sensor.commands)
    } catch {
      return (error, await sensor.commands)
    }
  }

  func testCurrentKeyAndPinReachPhase6() async {
    let (error, commands) = await handshake(key: key, pin: pin)
    XCTAssertNil(error)
    XCTAssertEqual(commands, [0x11, 0x08])
  }

  func testStaleKeyOrPinIsARejectionAndNamesTheStep() async throws {
    for (key, pin) in [
      (Data(repeating: 0x99, count: 16), self.pin), (self.key, Data([1, 2, 3, 4])),
    ] {
      let (error, commands) = await handshake(key: key, pin: pin)
      let failure = try XCTUnwrap(error)
      XCTAssertTrue(KeyRejection.matches(failure))
      let detail = ReaderErrorText.detail(failure)
      XCTAssertTrue(detail.contains("interrupted at phase6"), detail)
      XCTAssertTrue(detail.contains("last command 0x08"), detail)
      XCTAssertEqual(commands, [0x11, 0x08], "never the full handshake")
    }
  }

  func testDropBeforeTheChallengeIsNotARejection() async throws {
    let (error, _) = await handshake(key: key, pin: pin, failAt: .startAuthorization)
    let failure = try XCTUnwrap(error)
    XCTAssertFalse(KeyRejection.matches(failure))
    let detail = ReaderErrorText.detail(failure)
    XCTAssertTrue(detail.contains("interrupted at challenge"), detail)
  }

  func testSilenceAfterPhase5IsNotARejection() async throws {
    let (error, _) = await handshake(key: key, pin: pin, failAt: .silentPhase6)
    let failure = try XCTUnwrap(error)
    XCTAssertFalse(KeyRejection.matches(failure))
    let detail = ReaderErrorText.detail(failure)
    XCTAssertTrue(detail.contains("interrupted at phase6"), detail)
  }
}

private actor RefusingSensor: CommandPairingTransport {
  enum Step { case startAuthorization, silentPhase6 }

  private let key: Data
  private let pin: Data
  private let failAt: Step?
  private let r1 = Data((0x10..<0x20).map(UInt8.init))
  private let nonce = Data([0x21, 0x04, 0x00, 0x00, 0x8f, 0x8c, 0x4b])
  private let phase6Nonce = Data([0x22, 0x04, 0x00, 0x00, 0x7f, 0x43, 0x8e])
  private var phase5: Data?
  private var phase6: Data?
  private(set) var commands: [UInt8] = []

  init(key: Data, pin: Data, failAt: Step?) {
    self.key = key
    self.pin = pin
    self.failAt = failAt
  }

  private var dropped: Error {
    SensorSessionError.disconnected("The specified device has disconnected from us.")
  }

  func writeCommand(_ command: UInt8) async throws {
    commands.append(command)
    if command == 0x11, failAt == .startAuthorization { throw dropped }
    guard command == 0x08 else { return }
    let aes = AESCCM.commonCryptoBlockEncrypt(key: key)
    let wire = phase5 ?? Data()
    guard
      let plain = try? AESCCM.decrypt(
        nonce: nonce, ciphertext: Data(wire.prefix(36)), tag: Data(wire.dropFirst(36).prefix(4)),
        aes: aes),
      plain.prefix(16) == r1, plain.suffix(4) == pin
    else { throw dropped }
    let (ct, tag) = try AESCCM.encrypt(
      nonce: phase6Nonce,
      plaintext: Data(plain.dropFirst(16).prefix(16)) + r1 + Data(repeating: 0x50, count: 24),
      tagLength: 4, aes: aes)
    phase6 = ct + tag + phase6Nonce
  }

  func awaitCommandResponse(timeout: TimeInterval) async throws -> Data { Data([0x08]) }

  func write(_ message: Data, to characteristic: BleCharRef) async throws { phase5 = message }

  func awaitNotify(on characteristic: BleCharRef, exactly n: Int) async throws -> Data {
    if phase6 != nil, failAt == .silentPhase6 {
      throw SensorSessionTransportError.notifyTimeout(characteristic: "test", seconds: 10)
    }
    return phase6 ?? (r1 + nonce)
  }
}
