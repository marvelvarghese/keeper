import Foundation
import KeeperDocument

/// What the server said when it said no.
struct ApiError: Error {
    let status: Int
    let code: String
    let message: String
}

/// The few calls the app makes, on Keeper's test copy. Android's is `KeeperApi.kt`.
@MainActor
final class KeeperApi: Source {
    private let edge = "https://keeper-api-edge-stage.cookpool.workers.dev"
    private var token: String?
    private var org = ""
    private(set) var account = Account()

    private struct Answer<T: Decodable>: Decodable { let data: T }
    private struct Refusal: Decodable {
        struct Inner: Decodable { let code: String?; let message: String? }
        let error: Inner?
    }
    private struct Nothing: Decodable {}

    private struct Page: Decodable {
        struct Root: Decodable { let id: String; let title: String }
        let id: String
        let title: String
        let icon: String?
        let kind: String?
        let updatedAt: String
        let root: Root?

        var row: PageRow {
            PageRow(id: id, title: titled(title), icon: icon, updatedAt: moment(updatedAt), under: root.flatMap { $0.id == id ? nil : titled($0.title) }, kind: kind ?? "page")
        }
    }

    /// Sends a code to `email`; answers the challenge it belongs to.
    func startLogin(_ email: String) async throws -> String {
        struct Started: Decodable { let challengeId: String }
        return try await call(Started.self, "POST", "/v1/auth/login/start", ["email": email]).challengeId
    }

    /// Signs in, to the first workspace the person is in; false when there is none.
    func completeLogin(_ challenge: String, _ code: String) async throws -> Bool {
        struct Done: Decodable { let token: String }
        struct Session: Decodable {
            struct User: Decodable { let displayName: String?; let email: String? }
            let user: User
        }
        struct All: Decodable {
            struct One: Decodable { let id: String; let name: String }
            let organizations: [One]
        }
        token = try await call(Done.self, "POST", "/v1/auth/login/complete", ["challengeId": challenge, "code": code]).token
        let user = try await call(Session.self, "GET", "/v1/auth/session").user
        guard let first = try await call(All.self, "GET", "/v1/organizations").organizations.first else { return false }
        org = "/v1/organizations/\(first.id)"
        account = Account(workspace: first.name, displayName: user.displayName, email: user.email)
        return true
    }

    func library() async throws -> [PageRow] {
        struct All: Decodable { let pages: [Page] }
        return try await call(All.self, "GET", "\(org)/pages?all=1&sort=edited&limit=100").pages.map(\.row)
    }

    func favorites() async throws -> [PageRow] {
        struct All: Decodable {
            struct One: Decodable { let page: Page }
            let favorites: [One]
        }
        return try await call(All.self, "GET", "\(org)/favorites").favorites.map(\.page.row)
    }

    func meetings() async throws -> [MeetingRow] {
        struct All: Decodable {
            struct One: Decodable {
                let id: String, pageId: String, title: String, state: String, createdAt: String
                let startedAt: String?, notesAt: String?
            }
            let meetings: [One]
        }
        return try await call(All.self, "GET", "\(org)/meetings").meetings.map {
            MeetingRow(id: $0.id, pageId: $0.pageId, title: titled($0.title), state: $0.state, at: moment($0.startedAt ?? $0.createdAt), notes: $0.notesAt != nil)
        }
    }

    func inbox() async throws -> [InboxRow] {
        struct All: Decodable {
            struct One: Decodable {
                let id: String, pageId: String, pageTitle: String, kind: String, snippet: String, createdAt: String
                let readAt: String?
            }
            let items: [One]
        }
        return try await call(All.self, "GET", "\(org)/inbox?filter=all").items.map {
            InboxRow(id: $0.id, pageId: $0.pageId, pageTitle: titled($0.pageTitle), kind: $0.kind, snippet: $0.snippet, at: moment($0.createdAt), unread: $0.readAt == nil)
        }
    }

    func search(_ words: String) async throws -> [Hit] {
        struct All: Decodable {
            struct One: Decodable { let page: Page; let snippet: String }
            let results: [One]
        }
        var safe = CharacterSet.alphanumerics
        safe.insert(charactersIn: "-._~")
        let query = words.addingPercentEncoding(withAllowedCharacters: safe) ?? ""
        return try await call(All.self, "GET", "\(org)/search?q=\(query)").results.map { one in
            // The matched words come between two control characters.
            Hit(page: one.page.row, snippet: String(one.snippet.unicodeScalars.filter { $0.value >= 32 }.map(Character.init)))
        }
    }

    func create(title: String, words: String) async throws -> PageRow {
        struct Made: Decodable { let page: Page }
        var body: [String: Any] = ["title": title]
        if !words.isEmpty { body["content"] = ["markdown": words] }
        return try await call(Made.self, "POST", "\(org)/pages", body).page.row
    }

    func favorite(_ page: String, _ on: Bool) async throws { _ = try await call(Nothing.self, on ? "PUT" : "DELETE", "\(org)/favorites/\(page)") }
    func trash(_ page: String) async throws { _ = try await call(Nothing.self, "DELETE", "\(org)/pages/\(page)") }
    func restore(_ page: String) async throws { _ = try await call(Nothing.self, "POST", "\(org)/pages/\(page)/restore") }

    func open(_ page: PageRow) async throws -> EditorModel {
        struct Loaded: Decodable { let state: Data; let schemaVersion: UInt32 }
        let doc = try await call(Loaded.self, "GET", "\(org)/pages/\(page.id)/doc")
        return EditorModel(try PageDoc.open(state: doc.state, schemaVersion: doc.schemaVersion), home: Home(api: self, page: page.id))
    }

    /// Sends a change; answers what the server has that this phone lacks.
    func save(_ page: String, update: Data, stateVector: Data, schemaVersion: Int) async throws -> Data {
        struct Saved: Decodable { let update: Data }
        return try await call(Saved.self, "POST", "\(org)/pages/\(page)/doc", [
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
        if let nothing = Nothing() as? T { return nothing }
        return try JSONDecoder().decode(Answer<T>.self, from: data).data
    }
}

private func titled(_ title: String) -> String { title.trimmingCharacters(in: .whitespaces).isEmpty ? "Untitled" : title }

/// The server's times, with or without a fraction of a second.
private func moment(_ text: String) -> Date {
    let format = ISO8601DateFormatter()
    if let date = format.date(from: text) { return date }
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return format.date(from: text) ?? .distantPast
}
