import Foundation

enum APIError: LocalizedError {
    case badURL
    case http(Int)

    var errorDescription: String? {
        switch self {
        case .badURL: return "Server address is not valid."
        case .http(401): return "Pair code missing or wrong (HTTP 401)."
        case .http(let code): return "Server answered with HTTP \(code)."
        }
    }
}

final class APIClient {
    static let defaultBase = "https://aipetros.xyz/petros-call/"
    private let defaultsKey = "petros.serverBaseURL"
    private let tokenKey = "petros.accessToken"

    var baseURL: URL {
        get {
            let stored = UserDefaults.standard.string(forKey: defaultsKey) ?? Self.defaultBase
            let normalized = stored.hasSuffix("/") ? stored : stored + "/"
            return URL(string: normalized) ?? URL(string: Self.defaultBase)!
        }
        set {
            var value = newValue.absoluteString
            if !value.hasSuffix("/") { value += "/" }
            UserDefaults.standard.set(value, forKey: defaultsKey)
        }
    }

    /// The server's 6-digit pair code (`PAIR_CODE`), sent as a bearer token.
    var accessToken: String {
        get { UserDefaults.standard.string(forKey: tokenKey) ?? "" }
        set { UserDefaults.standard.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: tokenKey) }
    }

    private func url(_ path: String) throws -> URL {
        guard let target = URL(string: path, relativeTo: baseURL) else { throw APIError.badURL }
        return target
    }

    private func request<T: Decodable>(
        _ path: String,
        method: String = "GET",
        body: [String: Any]? = nil
    ) async throws -> T {
        var req = URLRequest(url: try url(path))
        req.httpMethod = method
        req.timeoutInterval = 12
        if !accessToken.isEmpty {
            req.setValue("Bearer \(accessToken)", forHTTPHeaderField: "authorization")
        }
        if let body {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "content-type")
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw APIError.http(status) }
        return try JSONDecoder().decode(T.self, from: data)
    }

    func state() async throws -> ServerSnapshot {
        try await request("api/state")
    }

    func health() async throws -> HealthResponse {
        try await request("api/health")
    }

    func send(threadId: String, text: String) async throws -> ServerSnapshot {
        try await request("api/send", method: "POST", body: ["threadId": threadId, "text": text])
    }

    func markRead(threadId: String) async throws -> ServerSnapshot {
        try await request("api/threads/\(threadId)/read", method: "POST", body: [:])
    }

    func registerDevice(token: String, sandbox: Bool) async throws {
        struct Ack: Decodable { var ok: Bool }
        let _: Ack = try await request(
            "api/devices",
            method: "POST",
            body: ["token": token, "platform": "ios", "sandbox": sandbox]
        )
    }
}
