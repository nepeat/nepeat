import Foundation

/// OAuth 2.0 device authorization grant, proxied by the Sugar server:
/// `POST /auth/device/start` → show the user code and open the verification
/// URL → poll `POST /auth/device/token` with backoff on `slow_down` until the
/// server mints a personal access token. The pasted-token path stays as the
/// fallback when the provider has no device endpoint (502 `oidc_unavailable`).
enum DeviceSignIn {
  struct Start: Codable, Equatable {
    var deviceCode: String
    var userCode: String
    var verificationUri: String
    var verificationUriComplete: String?
    var expiresIn: Int
    var interval: Int
  }

  enum Poll: Equatable {
    case pending
    case slowDown
    case ok(token: String, tokenId: String, user: User)
    case expired
    case denied
    case providerUnavailable
  }

  struct User: Codable, Equatable {
    var id: String
    var email: String?
    var name: String?
    var role: String?
  }

  enum Failure: LocalizedError {
    case badStart, badPoll

    var errorDescription: String? {
      switch self {
      case .badStart: "The server did not return a usable sign-in code."
      case .badPoll: "The server returned an unexpected sign-in response."
      }
    }
  }

  // MARK: state machine (pure, unit-tested)

  /// Decides what to do after each poll response. `interval` starts at the
  /// server's `interval` seconds and grows on `slow_down`.
  static func nextStep(after poll: Poll, interval: Int) -> (interval: Int, action: Action) {
    switch poll {
    case .pending:
      return (interval, .waitAndPoll)
    case .slowDown:
      return (min(30, max(5, interval + 5)), .waitAndPoll)
    case .ok:
      return (interval, .finish)
    case .expired:
      return (interval, .restart)
    case .denied:
      return (interval, .showDenied)
    case .providerUnavailable:
      return (interval, .showManualFallback)
    }
  }

  enum Action: Equatable {
    case waitAndPoll, finish, restart, showDenied, showManualFallback
  }

  // MARK: transport (thin, mockable)

  protocol Transport {
    func start(base: URL) async throws -> Start
    func poll(base: URL, deviceCode: String, deviceName: String) async throws -> Poll
  }

  struct HTTPTransport: Transport {
    func start(base: URL) async throws -> Start {
      var request = URLRequest(url: base.appending(path: "auth/device/start"))
      request.httpMethod = "POST"
      request.timeoutInterval = 15
      let (data, response) = try await URLSession.shared.data(for: request)
      guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
        throw Failure.badStart
      }
      return try JSONDecoder().decode(Start.self, from: data)
    }

    func poll(base: URL, deviceCode: String, deviceName: String) async throws -> Poll {
      var request = URLRequest(url: base.appending(path: "auth/device/token"))
      request.httpMethod = "POST"
      request.timeoutInterval = 15
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(
        ["deviceCode": deviceCode, "deviceName": deviceName])
      let (data, response) = try await URLSession.shared.data(for: request)
      guard let http = response as? HTTPURLResponse else { throw Failure.badPoll }
      struct Ok: Codable {
        var status: String
        var token: String
        var tokenId: String
        var user: User
      }
      struct Pending: Codable {
        var status: String
      }
      switch http.statusCode {
      case 200:
        let ok = try JSONDecoder().decode(Ok.self, from: data)
        guard ok.status == "ok", ok.token.hasPrefix("sgr_") else { throw Failure.badPoll }
        return .ok(token: ok.token, tokenId: ok.tokenId, user: ok.user)
      case 202:
        let pending = try JSONDecoder().decode(Pending.self, from: data)
        return pending.status == "slow_down" ? .slowDown : .pending
      case 410:
        return .expired
      case 403:
        return .denied
      case 502:
        return .providerUnavailable
      default:
        throw Failure.badPoll
      }
    }
  }

  /// Runs the whole flow with the real transport: start, poll at `interval`
  /// (backing off on slow_down) until a terminal state, respecting the
  /// overall expiry.
  static func run(
    server: Server, transport: Transport = HTTPTransport(), deviceName: String,
    sleep: (TimeInterval) async -> Void = { try? await Task.sleep(for: .seconds($0)) }
  ) async throws -> (token: String, user: User?) {
    let start = try await transport.start(base: server.base!)
    let deadline = Date().addingTimeInterval(Double(start.expiresIn))
    var interval = max(1, start.interval)
    while Date() < deadline {
      let poll: Poll
      do {
        poll = try await transport.poll(
          base: server.base!, deviceCode: start.deviceCode, deviceName: deviceName)
      } catch {
        poll = .providerUnavailable
      }
      let (nextInterval, action) = nextStep(after: poll, interval: interval)
      switch action {
      case .finish:
        if case .ok(let token, _, let user) = poll {
          return (token, user)
        }
        throw Failure.badPoll
      case .waitAndPoll:
        interval = nextInterval
        await sleep(TimeInterval(interval))
      case .restart:
        return try await run(
          server: server, transport: transport, deviceName: deviceName, sleep: sleep)
      case .showDenied:
        throw Problem("Sign-in was not allowed for this account.")
      case .showManualFallback:
        throw Problem("Sign-in is unavailable right now. Paste a token instead.")
      }
    }
    throw Problem("Sign-in expired. Start again.")
  }
}
