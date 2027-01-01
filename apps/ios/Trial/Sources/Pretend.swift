#if DEBUG
import Foundation
import KeeperDocument

/// A server inside the app, for the tests of notes without a connection
/// (`-pretend`): it knows pages, with their real documents, and keeps them
/// between two starts. With `-offline` there is no reaching it. Android's
/// tests have one of their own.
final class Pretend: URLProtocol {
    private struct Everything: Codable {
        var titles: [String: String] = [:]
        var docs: [String: Data] = [:]
        var stars: Set<String> = []
        /// The page of the one meeting there can be, how many parts of its sound came, and whether its end did.
        var meeting: String?
        var heard: Set<String> = []
        var over = false
    }

    private static let file = URL.temporaryDirectory.appending(path: "pretend.json")
    private static let lock = NSLock()
    private static var isAway: Bool { ProcessInfo.processInfo.arguments.contains("-offline") }

    static var isOn: Bool { ProcessInfo.processInfo.arguments.contains("-pretend") }
    /// Everything gets through but sound.
    private static var isDeaf: Bool { ProcessInfo.processInfo.arguments.contains("-deaf") }

    static func begin() {
        let said = ProcessInfo.processInfo.arguments
        guard isOn else { return }
        if said.contains("-anew") {
            try? FileManager.default.removeItem(at: file)
            MainActor.assumeIsolated { Phone.wipe() }
        }
        URLProtocol.registerClass(Pretend.self)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard !Self.isAway, let url = request.url, !(Self.isDeaf && url.path.contains("/audio/")) else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let (status, said) = Self.lock.withLock { Self.answer(request.httpMethod ?? "GET", url.path, body()) }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["content-type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: (try? JSONSerialization.data(withJSONObject: said)) ?? Data())
        client?.urlProtocolDidFinishLoading(self)
    }

    private func body() -> [String: Any] {
        guard let stream = request.httpBodyStream else { return [:] }
        stream.open()
        defer { stream.close() }
        var all = Data()
        var some = [UInt8](repeating: 0, count: 16_384)
        while case let count = stream.read(&some, maxLength: some.count), count > 0 { all.append(contentsOf: some[..<count]) }
        return (try? JSONSerialization.jsonObject(with: all)) as? [String: Any] ?? [:]
    }

    private static func answer(_ method: String, _ path: String, _ body: [String: Any]) -> (Int, [String: Any]) {
        var all = (try? JSONDecoder().decode(Everything.self, from: Data(contentsOf: file))) ?? Everything()
        defer { try? JSONEncoder().encode(all).write(to: file, options: .atomic) }
        func ok(_ name: String, _ value: Any) -> (Int, [String: Any]) { (200, ["data": [name: value]]) }
        func page(_ id: String) -> [String: Any] { ["id": id, "title": all.titles[id] ?? "", "updatedAt": "2027-01-01T00:00:00Z", "kind": "page"] }
        func meeting() -> [String: Any] {
            ["id": "mtg_1", "pageId": all.meeting ?? "", "state": all.over ? "ready" : "recording", "createdAt": "2027-01-01T00:00:00Z", "title": all.over ? "Heard \(all.heard.count) and the end" : "New meeting"]
        }
        switch path {
        case "/v1/auth/login/start": return ok("challengeId", "c")
        case "/v1/auth/login/complete": return ok("token", "t")
        case "/v1/auth/session": return ok("user", ["id": "usr_1", "displayName": "Ada Example"])
        case "/v1/organizations": return ok("organizations", [["id": "org_1", "name": "Example", "slug": "example"]])
        default: break
        }
        let parts = path.replacingOccurrences(of: "/v1/organizations/org_1/", with: "").split(separator: "/").map(String.init)
        let id = parts.count > 1 ? parts[1] : ""
        switch (method, parts[0], parts.count) {
        case ("GET", "pages", 1): return ok("pages", all.titles.keys.sorted().map(page))
        case ("POST", "pages", 1):
            guard let made = body["id"] as? String else { break }
            if all.titles[made] == nil {
                all.titles[made] = body["title"] as? String
                all.docs[made] = seed(page: made)
            }
            return ok("page", page(made))
        case ("GET", "favorites", 1): return ok("favorites", all.stars.sorted().map { ["page": page($0)] })
        case ("PUT", "favorites", 2):
            all.stars.insert(id)
            return ok("favorite", [:])
        case (_, "pages", 3) where parts[2] == "doc":
            guard let state = all.docs[id], let doc = try? PageDoc.open(state: state, schemaVersion: 9) else { break }
            if method == "GET" { return (200, ["data": ["state": state.base64EncodedString(), "schemaVersion": 9]]) }
            guard let update = (body["update"] as? String).flatMap({ Data(base64Encoded: $0) }), let vector = (body["stateVector"] as? String).flatMap({ Data(base64Encoded: $0) }),
                  (try? doc.apply(update: update)) != nil, let theirs = try? doc.changesSince(stateVector: vector) else { break }
            all.docs[id] = doc.state()
            return ok("update", theirs.base64EncodedString())
        case ("POST", "meetings", 1):
            let made = "pg_" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
            (all.meeting, all.titles[made], all.docs[made]) = (made, "New meeting", seed(page: made))
            return ok("meeting", meeting())
        case ("GET", "meetings", 1): return ok("meetings", all.meeting == nil ? [] : [meeting()])
        case ("GET", "meetings", 2): return ok("meeting", meeting())
        case ("GET", "meetings", 3) where parts[2] == "recording-check": return ok("rule", NSNull())
        case ("PUT", "meetings", 4) where parts[2] == "audio" && !all.over:
            all.heard.insert(parts[3])
            return ok("chunk", [:])
        case ("POST", "meetings", 3) where parts[2] == "stop":
            all.over = true
            return ok("meeting", meeting())
        case ("GET", "inbox", _): return ok("items", [])
        case ("GET", "chats", _): return ok("chats", [])
        case ("GET", "trash", _): return ok("pages", [])
        case ("GET", "members", _): return ok("members", [])
        case ("GET", "pages", 3) where parts[2] == "comments": return ok("threads", [])
        default: break
        }
        return (404, ["error": ["code": "not_found", "message": "No."]])
    }
}
#endif
