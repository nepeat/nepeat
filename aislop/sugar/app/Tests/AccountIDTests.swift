import SensorCore
import XCTest

@testable import Sugar

/// Mock-transport tests for the per-user sensor account ID: `GET /me` load,
/// `PATCH /me` save and failure, offline queueing, and the pairing gate.
final class AccountIDTests: XCTestCase {
  private var suite: String!
  private var previousDefaults: UserDefaults!
  private var previousAPI: ((Server) -> API)!
  private var previousCredentials: ServerCredentialStore!
  private var credentials: MemoryCredentials!

  override func setUp() async throws {
    try await super.setUp()
    suite = "sugar-account-tests-\(UUID().uuidString)"
    previousDefaults = Model.defaults
    previousAPI = Model.api
    previousCredentials = Model.credentials
    credentials = MemoryCredentials()
    Model.defaults = UserDefaults(suiteName: suite)!
    Model.defaults.removePersistentDomain(forName: suite)
    Model.defaults.set(false, forKey: "demo")
    Model.credentials = credentials
    MeStub.reset()
  }

  override func tearDown() async throws {
    Model.defaults = previousDefaults
    Model.api = previousAPI
    Model.credentials = previousCredentials
    Model.defaults.removePersistentDomain(forName: suite)
    MeStub.reset()
    try await super.tearDown()
  }

  private func mockedAPI() -> (Server) -> API {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [MeStub.self]
    let session = URLSession(configuration: config)
    return { server in API(server: server, session: session) }
  }

  private let server = Server(address: "https://example.org/v1", token: "unit")

  /// A Model on the scratch defaults suite and in-memory credentials.
  @MainActor private func makeModel() -> Model {
    let model = Model()
    model.server = nil
    model.user = nil
    return model
  }

  // MARK: AccountIDRule

  func testAccountIDRuleNormalizesAndValidates() {
    XCTAssertEqual(AccountIDRule.normalize("  demo-acct-1234 \n"), "demo-acct-1234")
    XCTAssertTrue(AccountIDRule.isValid(""))
    XCTAssertTrue(AccountIDRule.isValid("   "))
    XCTAssertTrue(AccountIDRule.isValid("demo-acct-1234"))
    XCTAssertFalse(AccountIDRule.isValid("abc"))
    XCTAssertFalse(AccountIDRule.isValid("éabcd"))
    // Same rule as the server: only the first four characters derive the receiver ID.
    XCTAssertTrue(AccountIDRule.isValid("abcdé"))
    XCTAssertFalse(AccountIDRule.isValid(String(repeating: "a", count: 65)))
    XCTAssertNil(AccountIDRule.wire("   "))
    XCTAssertEqual(AccountIDRule.wire(" demo-acct-1234 "), "demo-acct-1234")
    // The receiver ID still derives from the first four ASCII characters.
    XCTAssertEqual(
      try NFCPairingPlanner.receiverID(accountID: "demo-acct-1234"),
      try NFCPairingPlanner.receiverID(accountID: "demo"))
  }

  @MainActor func testPairingGateRequiresAccountIDFromSettings() {
    XCTAssertEqual(AccountIDRule.pairingGate(""), "Set your account ID in Settings first.")
    XCTAssertEqual(AccountIDRule.pairingGate("   "), "Set your account ID in Settings first.")
    XCTAssertEqual(
      AccountIDRule.pairingGate("abc"), "Set a valid account ID in Settings first.")
    XCTAssertNil(AccountIDRule.pairingGate("demo-acct-1234"))

    let model = makeModel()
    XCTAssertNotNil(model.pairingAccountID.failureMessage)
    model.accountID = "demo-acct-1234"
    XCTAssertEqual(model.pairingAccountID.successValue, "demo-acct-1234")
    XCTAssertNil(AccountIDRule.pairingGate(model.accountID))
  }

  // MARK: GET /me

  func testMeLoadsAccountIDFromServer() async throws {
    MeStub.user = MeStub.User(id: "u1", accountId: "demo-acct-1234")
    let api = mockedAPI()(server)
    let user = try await api.me()
    XCTAssertEqual(user.id, "u1")
    XCTAssertEqual(user.accountId, "demo-acct-1234")
    XCTAssertEqual(MeStub.requests.last?.method, "GET")
    XCTAssertEqual(MeStub.requests.last?.path, "/v1/me")
    XCTAssertEqual(MeStub.requests.last?.authorization, "Bearer unit")

    MeStub.user = MeStub.User(id: "u1", accountId: nil)
    let cleared = try await api.me()
    XCTAssertNil(cleared.accountId)
  }

  @MainActor func testModelSyncAdoptsServerAccountID() async {
    let model = makeModel()
    model.server = server
    model.accountID = "local-old-id"
    Model.api = mockedAPI()
    MeStub.user = MeStub.User(id: "u1", accountId: "demo-acct-1234")

    await model.syncAccountID()

    XCTAssertEqual(model.accountID, "demo-acct-1234")
    XCTAssertEqual(Model.defaults.string(forKey: Model.accountIDKey), "demo-acct-1234")
    XCTAssertEqual(model.user?.accountId, "demo-acct-1234")
    XCTAssertNil(model.pairingAccountID.failureMessage)
  }

  @MainActor func testModelSyncAdoptsWebClearedAccountID() async {
    let model = makeModel()
    model.server = server
    model.accountID = "demo-acct-1234"
    Model.api = mockedAPI()
    MeStub.user = MeStub.User(id: "u1", accountId: nil)

    await model.syncAccountID()

    XCTAssertEqual(model.accountID, "")
    XCTAssertEqual(Model.defaults.string(forKey: Model.accountIDKey), "")
    XCTAssertNotNil(model.pairingAccountID.failureMessage)
  }

  @MainActor func testModelSyncKeepsCachedAccountIDWhenOffline() async {
    let model = makeModel()
    model.server = server
    model.accountID = "demo-acct-1234"
    Model.api = mockedAPI()
    MeStub.failureStatus = 500

    await model.syncAccountID()

    XCTAssertEqual(model.accountID, "demo-acct-1234")
    XCTAssertEqual(Model.defaults.string(forKey: Model.accountIDKey), "demo-acct-1234")
  }

  // MARK: PATCH /me

  func testSetAccountIDSendsPatchAndDecodesUser() async throws {
    MeStub.user = MeStub.User(id: "u1", accountId: "demo-acct-1234")
    let api = mockedAPI()(server)
    let user = try await api.setAccountID("demo-acct-1234")
    XCTAssertEqual(user.accountId, "demo-acct-1234")
    XCTAssertEqual(MeStub.requests.last?.method, "PATCH")
    XCTAssertEqual(MeStub.requests.last?.path, "/v1/me")
    XCTAssertEqual(MeStub.requests.last?.body?["accountId"] as? String, "demo-acct-1234")

    MeStub.user = MeStub.User(id: "u1", accountId: nil)
    let cleared = try await api.setAccountID(nil)
    XCTAssertNil(cleared.accountId)
    XCTAssertTrue(MeStub.requests.last?.body?["accountId"] is NSNull)
  }

  @MainActor func testModelSaveAccountIDPatchesAndMarksSaved() async {
    let model = makeModel()
    model.server = server
    model.user = DeviceSignIn.User(id: "u1", email: nil, name: nil, role: nil)
    Model.api = mockedAPI()
    MeStub.user = MeStub.User(id: "u1", accountId: "demo-acct-1234")

    await model.saveAccountID("  demo-acct-1234 ")

    XCTAssertEqual(model.accountIDSave, .saved)
    XCTAssertEqual(model.accountID, "demo-acct-1234")
    XCTAssertEqual(Model.defaults.string(forKey: Model.accountIDKey), "demo-acct-1234")
    XCTAssertEqual(model.user?.accountId, "demo-acct-1234")
    XCTAssertEqual(MeStub.requests.last?.method, "PATCH")
    XCTAssertEqual(MeStub.requests.last?.body?["accountId"] as? String, "demo-acct-1234")
  }

  @MainActor func testModelSaveAccountIDFailureShowsErrorAndKeepsEdit() async {
    let model = makeModel()
    model.server = server
    model.accountID = "old-id"
    Model.api = mockedAPI()
    MeStub.failureStatus = 400
    MeStub.failureCode = "invalid_request"
    MeStub.failureMessage = "accountId must be at least 4 ASCII characters"

    await model.saveAccountID("abc")

    XCTAssertEqual(
      model.accountIDSave, .failed("Use 4–64 ASCII characters, or leave it empty."))
    XCTAssertEqual(model.accountID, "old-id")
    XCTAssertTrue(MeStub.requests.isEmpty)

    await model.saveAccountID("demo-acct-1234")
    XCTAssertEqual(model.accountIDSave, .failed("accountId must be at least 4 ASCII characters"))
    XCTAssertEqual(model.accountID, "demo-acct-1234")
    XCTAssertEqual(Model.defaults.string(forKey: Model.accountIDKey), "demo-acct-1234")
  }

  @MainActor func testModelSaveOfflineQueuesAndSyncsOnReconnect() async {
    let model = makeModel()
    model.accountID = "demo-acct-1234"
    Model.api = mockedAPI()
    MeStub.user = MeStub.User(id: "u1", accountId: "demo-acct-1234")

    await model.saveAccountID("demo-acct-5678")
    XCTAssertEqual(model.accountIDSave, .pending)
    XCTAssertTrue(MeStub.requests.isEmpty)
    XCTAssertEqual(Model.defaults.string(forKey: Model.accountIDKey), "demo-acct-5678")

    model.server = server
    await model.syncAccountID()
    XCTAssertEqual(model.accountIDSave, .saved)
    XCTAssertEqual(model.accountID, "demo-acct-5678")
    XCTAssertEqual(MeStub.requests.map(\.method), ["PATCH"])
    XCTAssertEqual(MeStub.requests.last?.body?["accountId"] as? String, "demo-acct-5678")
  }

  @MainActor func testSyncAccountIDUnauthorizedClearsCredential() async {
    let saved = Server(address: "https://example.org/v1", token: "sgr_device")
    try? credentials.save(saved)
    let model = makeModel()
    model.server = saved
    model.accountID = "demo-acct-1234"
    Model.api = mockedAPI()
    MeStub.failureStatus = 401
    MeStub.failureCode = "unauthorized"
    MeStub.failureMessage = "missing or invalid bearer token"

    await model.syncAccountID()

    XCTAssertNil(credentials.stored)
    XCTAssertNil(model.server)
    XCTAssertTrue(model.signedOut)
    XCTAssertEqual(model.signInPrompt, "Sign in to your server in Settings to see readings.")
    // The cached account ID survives so pairing still has it offline.
    XCTAssertEqual(model.accountID, "demo-acct-1234")
  }

  @MainActor func testSaveAccountIDUnauthorizedClearsCredential() async {
    let saved = Server(address: "https://example.org/v1", token: "sgr_device")
    try? credentials.save(saved)
    let model = makeModel()
    model.server = saved
    Model.api = mockedAPI()
    MeStub.failureStatus = 401
    MeStub.failureCode = "unauthorized"
    MeStub.failureMessage = "missing or invalid bearer token"

    await model.saveAccountID("demo-acct-1234")

    XCTAssertNil(credentials.stored)
    XCTAssertNil(model.server)
    XCTAssertTrue(model.signedOut)
    XCTAssertEqual(model.signInPrompt, "Sign in to your server in Settings to see readings.")
    XCTAssertEqual(model.accountID, "demo-acct-1234")
    XCTAssertEqual(Model.defaults.string(forKey: Model.accountIDKey), "demo-acct-1234")
  }

  func testPairSheetDoesNotAskForAccountID() throws {
    // The pairing sheet and the manual add form must use the Settings value
    // and show the gate instead of an Account ID text field.
    let source = try String(
      contentsOfFile: #filePath.replacingOccurrences(
        of: "Tests/AccountIDTests.swift", with: "Sources/Setup.swift"), encoding: .utf8)
    let pair = try XCTUnwrap(
      source.range(of: "struct PairSheet").map { String(source[$0.lowerBound...]) })
    let pairBody = String(pair.components(separatedBy: "struct AddSensor").first ?? pair)
    XCTAssertFalse(pairBody.contains("TextField"))
    XCTAssertFalse(pairBody.contains("$accountID"))
    XCTAssertTrue(pairBody.contains("pairingGate(model.accountID)"))
    XCTAssertTrue(pairBody.contains("Open Settings"))
    let add = try XCTUnwrap(
      source.range(of: "struct AddSensor").map { String(source[$0.lowerBound...]) })
    let addBody = String(add.components(separatedBy: "struct DiagnosticsPanel").first ?? "")
    XCTAssertFalse(addBody.contains("TextField(\"Account ID\""))
    XCTAssertTrue(addBody.contains("input.accountID = AccountIDRule.normalize(model.accountID)"))
    // The Settings section is the only Account ID text field left.
    XCTAssertEqual(source.components(separatedBy: "TextField(\"Account ID\"").count - 1, 1)
  }

  @MainActor func testSaveSkipsPatchWhenServerAlreadyHasValue() async {
    let model = makeModel()
    model.server = server
    Model.api = mockedAPI()
    MeStub.user = MeStub.User(id: "u1", accountId: "demo-acct-1234")

    await model.syncAccountID()
    XCTAssertEqual(model.accountID, "demo-acct-1234")
    XCTAssertTrue(MeStub.requests.allSatisfy { $0.method == "GET" })

    // Submit of the value GET /me just confirmed sends nothing.
    await model.saveAccountID("demo-acct-1234")
    XCTAssertEqual(model.accountIDSave, .saved)
    XCTAssertTrue(MeStub.requests.allSatisfy { $0.method == "GET" })

    // A different value is patched once.
    await model.saveAccountID("demo-acct-5678")
    XCTAssertEqual(model.accountIDSave, .saved)
    XCTAssertEqual(MeStub.requests.filter { $0.method == "PATCH" }.count, 1)
    XCTAssertEqual(MeStub.requests.last?.body?["accountId"] as? String, "demo-acct-5678")
  }

  @MainActor func testQueueSaveDebouncesInvalidInput() async {
    let model = makeModel()
    model.server = server
    model.accountID = "demo-acct-1234"
    Model.api = mockedAPI()
    MeStub.user = MeStub.User(id: "u1", accountId: "demo-acct-1234")

    model.queueAccountIDSave("demo-acct-1234")
    XCTAssertEqual(model.accountIDSave, .idle)
    model.queueAccountIDSave("ab")
    XCTAssertEqual(
      model.accountIDSave, .failed("Use 4–64 ASCII characters, or leave it empty."))
    XCTAssertTrue(MeStub.requests.isEmpty)
  }
}

private extension Result {
  var failureMessage: String? {
    if case .failure(let error) = self { return (error as? Problem)?.errorDescription }
    return nil
  }
  var successValue: String? {
    if case .success(let value) = self { return value as? String }
    return nil
  }
}

/// Minimal `GET`/`PATCH /me` server for the account ID tests.
final class MeStub: URLProtocol {
  struct User {
    var id: String
    var accountId: String?
  }
  struct Request {
    var method: String
    var path: String
    var authorization: String?
    var body: [String: Any]?
  }
  static var user = User(id: "u1", accountId: nil)
  static var failureStatus: Int?
  static var failureCode = "invalid_request"
  static var failureMessage = "bad request"
  static var requests: [Request] = []

  static func reset() {
    user = User(id: "u1", accountId: nil)
    failureStatus = nil
    failureCode = "invalid_request"
    failureMessage = "bad request"
    requests = []
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}

  override func startLoading() {
    let url = request.url!
    let method = request.httpMethod ?? "GET"
    var body: [String: Any]?
    if let stream = request.httpBodyStream {
      stream.open()
      var data = Data()
      var buffer = [UInt8](repeating: 0, count: 4096)
      while stream.hasBytesAvailable {
        let read = stream.read(&buffer, maxLength: buffer.count)
        if read <= 0 { break }
        data.append(buffer, count: read)
      }
      stream.close()
      body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    } else if let data = request.httpBody {
      body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
    Self.requests.append(
      Request(
        method: method, path: url.path,
        authorization: request.value(forHTTPHeaderField: "Authorization"), body: body))

    let status: Int
    let json: String
    if let failureStatus = Self.failureStatus {
      status = failureStatus
      json = #"{"error":{"code":"\#(Self.failureCode)","message":"\#(Self.failureMessage)"}}"#
    } else if url.path.hasSuffix("/me"), method == "PATCH" {
      if let value = body?["accountId"] as? String {
        Self.user.accountId = value
      } else if body?["accountId"] is NSNull {
        Self.user.accountId = nil
      } else {
        Self.failureStatus = 400
        Self.failureMessage = "accountId is required (a string or null)"
        client?.urlProtocol(
          self,
          didReceive: HTTPURLResponse(
            url: url, statusCode: 400, httpVersion: nil, headerFields: nil)!,
          cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(
          self,
          didLoad: Data(
            #"{"error":{"code":"invalid_request","message":"accountId is required (a string or null)"}}"#
              .utf8))
        client?.urlProtocolDidFinishLoading(self)
        return
      }
      status = 200
      json = Self.userJSON()
    } else if url.path.hasSuffix("/me"), method == "GET" {
      status = 200
      json = Self.userJSON()
    } else {
      status = 404
      json = #"{"error":{"code":"not_found","message":"no such endpoint"}}"#
    }
    client?.urlProtocol(
      self,
      didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!,
      cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(json.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }

  private static func userJSON() -> String {
    let account =
      user.accountId.map { "\"\($0)\"" } ?? "null"
    return #"{"user":{"id":"\#(user.id)","email":"demo@example.org","name":"Demo","role":"admin","bootstrap":true,"accountId":\#(account)}}"#
  }
}
