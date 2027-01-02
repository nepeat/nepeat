import Foundation

/// OAuth 2.0 device authorization grant, proxied by the Sugar server:
/// `POST /auth/device/start` → show the user code and open the verification
/// URL → poll `POST /auth/device/token` with backoff on `slow_down` until the
/// server mints the device credential. It is the only way the app signs in.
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
    /// The provider approved; a signed-in person must still confirm this
    /// device in the browser at `confirmUrl` (single use, short TTL).
    case pendingConfirmation(confirmUrl: URL, deviceName: String?, expiresIn: Int, tokenExpiresInDays: Int?)
    case ok(token: String, tokenId: String, expiresAt: Int?, user: User)
    case expired
    case denied
    case rateLimited
    case providerUnavailable
  }

  struct User: Codable, Equatable {
    var id: String
    var email: String?
    var name: String?
    var role: String?
    var accountId: String? = nil
  }

  enum Failure: LocalizedError {
    case badStart, badPoll, unavailable

    var errorDescription: String? {
      switch self {
      case .badStart: "The server did not return a usable sign-in code."
      case .badPoll: "The server returned an unexpected sign-in response."
      case .unavailable: "Sign-in is unavailable on this server."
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
    case .pendingConfirmation:
      return (interval, .awaitConfirmation)
    case .ok:
      return (interval, .finish)
    case .expired:
      return (interval, .restart)
    case .denied:
      return (interval, .showDenied)
    case .rateLimited:
      return (interval, .showRateLimited)
    case .providerUnavailable:
      return (interval, .showUnavailable)
    }
  }

  enum Action: Equatable {
    case waitAndPoll, awaitConfirmation, finish, restart, showDenied, showRateLimited, showUnavailable
  }

  // MARK: transport (thin, mockable)

  protocol Transport {
    func start(base: URL, deviceName: String, client: String) async throws -> Start
    func poll(base: URL, deviceCode: String, deviceName: String) async throws -> Poll
  }

  struct HTTPTransport: Transport {
    func start(base: URL, deviceName: String, client: String) async throws -> Start {
      var request = URLRequest(url: base.appending(path: "auth/device/start"))
      request.httpMethod = "POST"
      request.timeoutInterval = 15
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(["deviceName": deviceName, "client": client])
      let (data, response) = try await URLSession.shared.data(for: request)
      guard let http = response as? HTTPURLResponse else { throw Failure.badStart }
      if http.statusCode == 502 || http.statusCode == 404 { throw Failure.unavailable }
      guard http.statusCode == 200 else { throw Failure.badStart }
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
        var expiresAt: Int?
        var user: User
      }
      struct Confirmation: Codable {
        var status: String
        var confirmUrl: URL
        var deviceName: String?
        var expiresIn: Int
        var tokenExpiresInDays: Int?
      }
      struct Pending: Codable {
        var status: String
      }
      switch http.statusCode {
      case 200:
        let ok = try JSONDecoder().decode(Ok.self, from: data)
        guard ok.status == "ok", ok.token.hasPrefix("sgr_") else { throw Failure.badPoll }
        return .ok(token: ok.token, tokenId: ok.tokenId, expiresAt: ok.expiresAt, user: ok.user)
      case 202:
        let pending = try JSONDecoder().decode(Pending.self, from: data)
        if pending.status == "slow_down" { return .slowDown }
        if pending.status == "pending_confirmation" {
          let confirmation = try JSONDecoder().decode(Confirmation.self, from: data)
          return .pendingConfirmation(
            confirmUrl: confirmation.confirmUrl, deviceName: confirmation.deviceName,
            expiresIn: confirmation.expiresIn,
            tokenExpiresInDays: confirmation.tokenExpiresInDays)
        }
        return .pending
      case 410:
        return .expired
      case 403:
        return .denied
      case 429:
        return .rateLimited
      case 502, 404:
        return .providerUnavailable
      default:
        throw Failure.badPoll
      }
    }
  }

  /// Client string sent with /auth/device/start.
  static var client: String { "sugar-ios/\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?")" }

  /// Runs the whole flow with the real transport: start (with device name and
  /// client), poll at `interval` (backing off on slow_down) until a terminal
  /// state, respecting the overall expiry. When the server asks for browser
  /// confirmation, `onConfirmation` is called once with the confirm URL and
  /// the device name so the UI can show it and open the URL; polling continues.
  static func run(
    server: Server, transport: Transport = HTTPTransport(), deviceName: String,
    sleep: (TimeInterval) async -> Void = { try? await Task.sleep(for: .seconds($0)) },
    onConfirmation: (URL, String?) async -> Void = { _, _ in }
  ) async throws -> (token: String, expiresAt: Int?, user: User?) {
    let start = try await transport.start(
      base: server.base!, deviceName: deviceName, client: client)
    let deadline = Date().addingTimeInterval(Double(start.expiresIn))
    var interval = max(1, start.interval)
    var confirmed = false
    while Date() < deadline {
      let poll: Poll
      do {
        poll = try await transport.poll(
          base: server.base!, deviceCode: start.deviceCode, deviceName: deviceName)
      } catch Failure.unavailable {
        poll = .providerUnavailable
      } catch Failure.badPoll {
        throw Failure.badPoll
      } catch {
        poll = .pending
      }
      let (nextInterval, action) = nextStep(after: poll, interval: interval)
      switch action {
      case .finish:
        if case .ok(let token, _, let expiresAt, let user) = poll {
          return (token, expiresAt, user)
        }
        throw Failure.badPoll
      case .awaitConfirmation:
        if case .pendingConfirmation(let url, let name, _, _) = poll, !confirmed {
          confirmed = true
          await onConfirmation(url, name ?? deviceName)
        }
        interval = nextInterval
        await sleep(TimeInterval(interval))
      case .waitAndPoll:
        interval = nextInterval
        await sleep(TimeInterval(interval))
      case .restart:
        return try await run(
          server: server, transport: transport, deviceName: deviceName, sleep: sleep,
          onConfirmation: onConfirmation)
      case .showDenied:
        throw Problem("Sign-in was not allowed for this account.")
      case .showRateLimited:
        throw Problem("Too many sign-in attempts. Try again later.")
      case .showUnavailable:
        throw Failure.unavailable
      }
    }
    throw Problem("Sign-in expired. Start again.")
  }
}
