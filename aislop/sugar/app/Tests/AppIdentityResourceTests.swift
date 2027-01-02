import ProtocolKit
import SensorCore
import XCTest

@testable import Sugar

/// The bundled app identity resource and the startup install path. These
/// tests read the repository's own app-identity resource: the app's pairing
/// credential, not per-sensor material.
final class AppIdentityResourceTests: XCTestCase {
  private func resourceData() throws -> Data {
    // The resource is bundled with the app target; tests run in the app host.
    for bundle in [Bundle.main, Bundle(for: AppIdentityResourceTests.self)] {
      if let url = bundle.url(forResource: "AppIdentity", withExtension: "json") {
        return try Data(contentsOf: url)
      }
    }
    throw XCTSkip("AppIdentity.json is not in the test bundle; run via the app host")
  }

  override func tearDown() {
    AppIdentities.uninstall()
    super.tearDown()
  }

  func testBundledIdentityLoadsAndInstalls() throws {
    let data = try resourceData()
    AppIdentities.uninstall()
    try AppIdentities.install(json: data)
    XCTAssertTrue(AppIdentities.isInstalled)
    let identities = try AppIdentities.installed()
    XCTAssertEqual(identities.map(\.label), ["sensor-v3"])
    XCTAssertEqual(identities[0].productTypes, [9])
    XCTAssertEqual(identities[0].securityVersions, [3])
  }

  func testBundledIdentityServesSensorFamily() throws {
    let data = try resourceData()
    AppIdentities.uninstall()
    try AppIdentities.install(json: data)
    let sensor = try XCTUnwrap(AppIdentities.identity(for: .sensor))
    XCTAssertEqual(sensor.label, "sensor-v3")
    XCTAssertNotNil(sensor.patchSigningPublicKey)
    XCTAssertNil(try AppIdentities.identity(for: .unknown))
    XCTAssertNil(try AppIdentities.identity(for: .patch3))

    // The signing key list for the sensor family is exactly the declared key.
    let keys = PatchSigningKeys.keys(for: .sensor, identities: try AppIdentities.installed())
    XCTAssertEqual(keys, [sensor.patchSigningPublicKey!])
    XCTAssertFalse(keys.contains(Patch3PatchSigningKey.level0))
    XCTAssertFalse(keys.contains(Patch3PatchSigningKey.level1))
  }

  func testBootstrapInstallsFromBundle() throws {
    _ = try resourceData()
    AppIdentities.uninstall()
    XCTAssertFalse(AppIdentities.isInstalled)
    // The resource is bundled with the app target; Bundle.main is the app.
    XCTAssertTrue(AppIdentityBootstrap.installFromBundle())
    XCTAssertTrue(AppIdentities.isInstalled)
    XCTAssertEqual(try AppIdentities.identity(for: .sensor)?.label, "sensor-v3")
  }

  func testBootstrapFailsSoftWhenResourceIsMissing() {
    AppIdentities.uninstall()
    let installed = AppIdentityBootstrap.installFromBundle(named: "NoSuchResource")
    XCTAssertFalse(installed)
    XCTAssertFalse(AppIdentities.isInstalled)
  }

  func testMalformedIdentityIsRejectedWithoutInstalling() {
    AppIdentities.uninstall()
    let broken = Data(#"{"format":99,"curve":"P-256","identities":[]}"#.utf8)
    XCTAssertThrowsError(try AppIdentities.install(json: broken))
    XCTAssertFalse(AppIdentities.isInstalled)
  }

  func testFullHandshakeStrategyRequiresInstalledIdentity() async throws {
    AppIdentities.uninstall()
    let strategy = FullHandshakeStrategy(family: .sensor)
    XCTAssertThrowsError(try strategy.resolveIdentity()) { error in
      XCTAssertEqual(error as? PairingStrategyError, .identityMissing)
    }
    let credentials = try ReaderCredentials(
      accountID: "a421", kAuthHex: String(repeating: "ab", count: 16), blePinHex: "deadbeef")
    let recorder = SilentPairingTransport()
    do {
      _ = try await strategy.handshake(
        transport: recorder, credentials: credentials, commandTimeout: 2)
      XCTFail("expected identityMissing before any transport use")
    } catch let error as PairingStrategyError {
      XCTAssertEqual(error, .identityMissing)
    }
    let commands = await recorder.commands
    XCTAssertTrue(commands.isEmpty, "no transport use without an installed identity")
  }
}

private actor SilentPairingTransport: CommandPairingTransport {
  private(set) var commands: [UInt8] = []

  func write(_ message: Data, to characteristic: BleCharRef) async throws {
    throw TransportNotExpected()
  }

  func awaitNotify(on characteristic: BleCharRef, exactly n: Int) async throws -> Data {
    throw TransportNotExpected()
  }

  func writeCommand(_ command: UInt8) async throws {
    commands.append(command)
  }

  func awaitCommandResponse(timeout: TimeInterval) async throws -> Data {
    throw TransportNotExpected()
  }
}

private struct TransportNotExpected: Error {}
