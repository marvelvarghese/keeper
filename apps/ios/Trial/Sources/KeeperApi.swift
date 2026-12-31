import Foundation

/// What the server said when it said no.
struct ApiError: Error {
    let status: Int
    let code: String
    let message: String
}

struct PageRow: Identifiable, Decodable {
    let id: String
    let title: String
    let icon: String?
    let kind: String
}

/// The few calls the trial makes, on Keeper's test copy. Android's is `KeeperApi.kt`.
@MainActor
final class KeeperApi {
    private let edge = "https://keeper-api-edge-stage.cookpool.workers.dev"
    private var token: String?

    private struct Answer<T: Decodable>: Decodable { let data: T }
    private struct Refusal: Decodable {
        struct Inner: Decodable { let code: String?; let message: String? }
        let error: Inner?
    }

    /// Sends a code to `email`; answers the challenge it belongs to.
    func startLogin(_ email: String) async throws -> String {
        struct Started: Decodable { let challengeId: String }
        return try await call(Started.self, "POST", "/v1/auth/login/start", ["email": email]).challengeId
    }

    func completeLogin(_ challenge: String, _ code: String) async throws {
        struct Done: Decodable { let token: String }
        token = try await call(Done.self, "POST", "/v1/auth/login/complete", ["challengeId": challenge, "code": code]).token
    }

    /// The first workspace the person is in.
    func workspace() async throws -> String? {
        struct All: Decodable {
            struct One: Decodable { let id: String }
            let organizations: [One]
        }
        return try await call(All.self, "GET", "/v1/organizations").organizations.first?.id
    }

    func pages(_ org: String) async throws -> [PageRow] {
        struct All: Decodable { let pages: [PageRow] }
        return try await call(All.self, "GET", "/v1/organizations/\(org)/pages?all=1&sort=edited").pages
            .filter { $0.kind != "database" }
            .map { PageRow(id: $0.id, title: $0.title.isEmpty ? "Untitled" : $0.title, icon: $0.icon, kind: $0.kind) }
    }

    struct LoadedDoc: Decodable {
        let state: Data
        let schemaVersion: UInt32
    }

    func doc(_ org: String, _ page: String) async throws -> LoadedDoc {
        try await call(LoadedDoc.self, "GET", "/v1/organizations/\(org)/pages/\(page)/doc")
    }

    /// Sends a change; answers what the server has that this phone lacks.
    func save(_ org: String, _ page: String, update: Data, stateVector: Data, schemaVersion: Int) async throws -> Data {
        struct Saved: Decodable { let update: Data }
        return try await call(Saved.self, "POST", "/v1/organizations/\(org)/pages/\(page)/doc", [
            "update": update.base64EncodedString(), "stateVector": stateVector.base64EncodedString(), "schemaVersion": schemaVersion,
        ]).update
    }

    private func call<T: Decodable>(_: T.Type, _ method: String, _ path: String, _ body: [String: Any]? = nil) async throws -> T {
        var request = URLRequest(url: URL(string: edge + path)!)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status < 400 else {
            let refusal = try? JSONDecoder().decode(Refusal.self, from: data)
            throw ApiError(status: status, code: refusal?.error?.code ?? "", message: refusal?.error?.message ?? "")
        }
        return try JSONDecoder().decode(Answer<T>.self, from: data).data
    }
}
