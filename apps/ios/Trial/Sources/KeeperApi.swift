import Foundation
import KeeperDocument
import KeeperFrame

/// What the server said when it said no.
struct ApiError: Error {
    let status: Int
    let code: String
    let message: String
    /// A rule's own words, when one refused.
    var detail: String?
}

/// The few calls the app makes, on Keeper's test copy. Android's is `KeeperApi.kt`.
@MainActor
final class KeeperApi: Source {
    private let edge = "https://keeper-api-edge-stage.cookpool.workers.dev"
    private let web = "https://keeper-web-console-next-stage.cookpool.workers.dev"
    private var token: String?
    private var org = ""
    private var slug: String?
    /// Each view's own filter, as the server wrote it: a calendar asks with it and its days.
    private var filters: [String: Any] = [:]
    private(set) var account = Account()

    private struct Answer<T: Decodable>: Decodable { let data: T }
    private struct Refusal: Decodable {
        struct Rule: Decodable { let message: String? }
        struct Details: Decodable { let rule: Rule? }
        struct Inner: Decodable {
            let code: String?, message: String?
            let details: Details?

            private enum Keys: CodingKey { case code, message, details }
            init(from decoder: Decoder) throws {
                let all = try decoder.container(keyedBy: Keys.self)
                code = try? all.decode(String.self, forKey: .code)
                message = try? all.decode(String.self, forKey: .message)
                // Other refusals have details of other kinds.
                details = try? all.decode(Details.self, forKey: .details)
            }
        }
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
            struct One: Decodable { let id: String; let name: String; let slug: String? }
            let organizations: [One]
        }
        token = try await call(Done.self, "POST", "/v1/auth/login/complete", ["challengeId": challenge, "code": code]).token
        let user = try await call(Session.self, "GET", "/v1/auth/session").user
        guard let first = try await call(All.self, "GET", "/v1/organizations").organizations.first else { return false }
        org = "/v1/organizations/\(first.id)"
        slug = first.slug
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

    private struct Meeting: Decodable {
        let id: String, pageId: String, state: String, createdAt: String
        let title: String?, startedAt: String?, notesAt: String?

        var row: MeetingRow {
            MeetingRow(id: id, pageId: pageId, title: titled(title ?? ""), state: state, at: moment(startedAt ?? createdAt), notes: notesAt != nil)
        }
    }

    private struct OneMeeting: Decodable { let meeting: Meeting }
    private struct Checked: Decodable { let rule: Verdict? }

    func meetings() async throws -> [MeetingRow] {
        struct All: Decodable { let meetings: [Meeting] }
        return try await call(All.self, "GET", "\(org)/meetings").meetings.map(\.row)
    }

    func meeting(_ id: String) async throws -> MeetingRow { try await call(OneMeeting.self, "GET", "\(org)/meetings/\(id)").meeting.row }
    func startMeeting() async throws -> MeetingRow { try await call(OneMeeting.self, "POST", "\(org)/meetings", [:]).meeting.row }
    func microphone() -> Microphone { PhoneMicrophone() }
    func recordingRule(_ meeting: String) async throws -> Verdict? { try await call(Checked.self, "GET", "\(org)/meetings/\(meeting)/recording-check").rule }

    func confirmRule(_ meeting: String, _ rule: Verdict) async throws -> Verdict? {
        try await call(Checked.self, "POST", "\(org)/meetings/\(meeting)/recording-check", ["ruleId": rule.ruleId, "version": rule.version]).rule
    }

    func recordingNotice(_ meeting: String) async throws -> String {
        struct Words: Decodable { let noticeText: String? }
        struct Said: Decodable { let prefs: Words; let workspace: Words? }
        struct Link: Decodable { let token: String }
        let said = try await call(Said.self, "GET", "\(org)/meeting-prefs")
        let token = try await call(Link.self, "POST", "\(org)/meetings/\(meeting)/participant-link").token
        return noticeText(workspace: said.workspace?.noticeText, own: said.prefs.noticeText, link: "\(web)/r/\(token)")
    }

    func sendChunk(_ meeting: String, _ chunk: Chunk) async throws {
        // The microphone alone: who spoke is told apart by the voices, from the whole of it.
        _ = try await send(Nothing.self, "PUT", "\(org)/meetings/\(meeting)/audio/\(chunk.seq)?sources=1", chunk.bytes, "audio/webm", ["x-audio-duration-ms": "\(chunk.durationMs)"])
    }

    func stopMeeting(_ meeting: String) async throws { _ = try await call(Nothing.self, "POST", "\(org)/meetings/\(meeting)/stop", ["day": today()]) }

    func writeNotes(_ meeting: String) async throws {
        // A model writes them while this waits.
        _ = try await send(Nothing.self, "POST", "\(org)/meetings/\(meeting)/enhance", try JSONSerialization.data(withJSONObject: ["day": today()]), "application/json", wait: 180)
    }

    func inbox() async throws -> [InboxRow] {
        struct All: Decodable {
            struct One: Decodable {
                let id: String, pageId: String, pageTitle: String, kind: String, snippet: String, createdAt: String
                let readAt: String?, commentId: String?
            }
            let items: [One]
        }
        return try await call(All.self, "GET", "\(org)/inbox?filter=all").items.map {
            InboxRow(id: $0.id, pageId: $0.pageId, pageTitle: titled($0.pageTitle), kind: $0.kind, snippet: $0.snippet, at: moment($0.createdAt), unread: $0.readAt == nil, comment: $0.commentId != nil)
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

    func comments(_ page: String) async throws -> [Discussion] {
        struct All: Decodable {
            struct One: Decodable {
                let id: String, author: String, authorType: String, body: String, createdAt: String
                let deleted: Bool
            }
            struct Thread: Decodable {
                let id: String, blockId: String
                let resolvedAt: String?
                let commentCount: Int
                let comments: [One]
            }
            let threads: [Thread]
        }
        return try await call(All.self, "GET", "\(org)/pages/\(page)/comments?state=all").threads.map { one in
            Discussion(id: one.id, block: one.blockId, resolved: one.resolvedAt != nil, comments: one.comments.map {
                Comment(id: $0.id, author: $0.author, body: $0.body, at: moment($0.createdAt), deleted: $0.deleted, byAgent: $0.authorType == "agent")
            }, count: one.commentCount)
        }
    }

    func comment(_ page: String, on block: String, _ words: String, answers: String?) async throws {
        var body = ["blockId": block, "body": words]
        body["threadId"] = answers
        _ = try await call(Nothing.self, "POST", "\(org)/pages/\(page)/comments", body)
    }

    func resolve(_ page: String, _ discussion: String, _ on: Bool) async throws {
        _ = try await call(Nothing.self, "PATCH", "\(org)/pages/\(page)/comments/\(discussion)", ["resolved": on])
    }

    func people() async throws -> [Person] {
        struct All: Decodable {
            struct One: Decodable { let subjectType: String, subjectId: String; let displayName: String?, email: String? }
            let members: [One]
        }
        return try await call(All.self, "GET", "\(org)/members").members.filter { $0.subjectType == "user" }.map { one in
            Person(id: one.subjectId, name: [one.displayName, one.email].compactMap { $0 }.first { !$0.trimmingCharacters(in: .whitespaces).isEmpty } ?? "Someone", email: one.email)
        }
    }

    func access(_ page: String) async throws -> Access {
        struct Said: Decodable {
            struct Shut: Decodable { let title: String?; let inherited: Bool? }
            struct Whom: Decodable { let workspace: Bool?, userId: String?, email: String?, groupId: String? }
            struct One: Decodable { let grantId: String, principal: Whom, role: String, fromTitle: String?, inherited: Bool? }
            struct Allowed: Decodable { let publish: Bool? }
            let canShare: Bool
            let restricted: Shut?
            let entries: [One]
            let allowed: Allowed?
        }
        let said = try await call(Said.self, "GET", "\(org)/pages/\(page)/access")
        let grants = said.entries.map { one in
            let whom = one.principal
            let who: Who = whom.workspace != nil ? .everyone : whom.userId.map { .member($0) } ?? whom.email.map { .mail($0) } ?? .other(group: whom.groupId != nil)
            // A role this version does not know is shown as the least.
            return Grant(one.grantId, who, Role(rawValue: one.role) ?? .view, from: one.inherited == true ? titled(one.fromTitle ?? "") : nil)
        }
        let above = said.restricted.flatMap { $0.inherited == true ? titled($0.title ?? "") : nil }
        return Access(canShare: said.canShare, closed: said.restricted != nil, above: above, grants: grants, mayPublish: said.allowed?.publish ?? true)
    }

    func share(_ page: String, _ change: Change) async throws {
        let at = "\(org)/pages/\(page)"
        switch change {
        case .close: _ = try await call(Nothing.self, "PUT", "\(at)/restriction")
        case .open: _ = try await call(Nothing.self, "DELETE", "\(at)/restriction")
        case let .take(grant): _ = try await call(Nothing.self, "DELETE", "\(at)/grants/\(grant)")
        case let .give(who, role):
            let whom: [String: Any]
            switch who {
            case .everyone: whom = ["workspace": true]
            case let .member(id): whom = ["userId": id]
            case let .mail(address): whom = ["email": address]
            case .other: return
            }
            _ = try await call(Nothing.self, "PUT", "\(at)/grants", ["principal": whom, "role": role.rawValue])
        }
    }

    func published(_ page: String) async throws -> String? {
        struct Said: Decodable {
            struct Link: Decodable { let slug: String }
            let publicLink: Link?
        }
        return try await call(Said.self, "GET", "\(org)/pages/\(page)/public-link").publicLink.map { "\(web)/s/\($0.slug)" }
    }

    func publish(_ page: String, _ on: Bool) async throws {
        _ = try await call(Nothing.self, on ? "PUT" : "DELETE", "\(org)/pages/\(page)/public-link", on ? [:] : nil)
    }

    func address(_ page: String) -> String? { slug.map { "\(web)/w/\($0)/p/\(page)" } }

    private struct Shape: Decodable {
        struct Property: Decodable {
            struct Config: Decodable {
                struct Option: Decodable { let id: String, name: String, color: String? }
                let options: [Option]?
                let numberFormat: String?
            }
            let id: String, name: String, type: String
            let config: Config?
        }
        struct View: Decodable {
            struct Config: Decodable {
                let filter: Anything?
                let visible: [String]?
                let groupBy: String?, dateProperty: String?
                let hideEmptyGroups: Bool?
            }
            let id: String, name: String, type: String
            let config: Config?
        }
        let id: String, title: String
        let properties: [Property]
        let views: [View]
    }

    func database(_ id: String) async throws -> Database {
        struct Said: Decodable { let database: Shape }
        let all = try await call(Said.self, "GET", "\(org)/databases/\(id)").database
        for view in all.views { filters[view.id] = view.config?.filter?.json }
        return Database(id: all.id, title: titled(all.title), properties: all.properties.map { one in
            Property(one.id, one.name, one.type, options: (one.config?.options ?? []).map { Option($0.id, $0.name, $0.color ?? "") }, format: one.config?.numberFormat)
        }, views: all.views.map { one in
            DataView(one.id, one.name, one.type, shown: one.config?.visible, groupBy: one.config?.groupBy, hideEmpty: one.config?.hideEmptyGroups ?? false, dateBy: one.config?.dateProperty)
        })
    }

    func rows(_ database: String, _ view: DataView, from: String?, _ days: Within?) async throws -> Rows {
        struct Said: Decodable {
            struct Row: Decodable { let id: String, title: String, icon: String?, values: [String: Anything] }
            struct Linked: Decodable { let title: String? }
            let rows: [Row]
            let nextCursor: String?
            let related: [String: Linked]?
        }
        var asked: [String: Any] = ["limit": 100, "viewId": view.id]
        asked["cursor"] = from
        if let days {
            let within: [String: Any] = ["property": days.property, "op": "within", "value": ["start": days.first, "end": days.last]]
            asked["filter"] = ["and": [filters[view.id], within].compactMap { $0 }]
        }
        let got = try await call(Said.self, "POST", "\(org)/databases/\(database)/query", asked)
        return Rows(rows: got.rows.map { DataRow(id: $0.id, title: $0.title, icon: $0.icon, values: $0.values.compactMapValues(\.value)) }, next: got.nextCursor, names: (got.related ?? [:]).mapValues { titled($0.title ?? "") })
    }

    func setValue(_ row: String, _ property: Property, _ value: Value?) async throws {
        _ = try await call(Nothing.self, "PATCH", "\(org)/pages/\(row)/values", [property.id: value.map(json) ?? NSNull()])
    }

    func addRow(_ database: String, _ title: String, _ values: [String: Value]) async throws {
        _ = try await call(Nothing.self, "POST", "\(org)/databases/\(database)/rows", ["title": title, "values": values.mapValues(json)])
    }

    private func json(_ value: Value) -> Any {
        switch value {
        case let .words(text): return text
        case let .number(number): return number
        case let .flag(on): return on
        case let .many(ids): return ids
        case let .day(start, until): return until.map { ["start": start, "end": $0] } ?? ["start": start]
        }
    }

    func access(_ page: String) async throws -> Access {
        struct Said: Decodable {
            struct Shut: Decodable { let title: String?; let inherited: Bool? }
            struct Whom: Decodable { let workspace: Bool?, userId: String?, email: String?, groupId: String? }
            struct One: Decodable { let grantId: String, principal: Whom, role: String, fromTitle: String?, inherited: Bool? }
            struct Allowed: Decodable { let publish: Bool? }
            let canShare: Bool
            let restricted: Shut?
            let entries: [One]
            let allowed: Allowed?
        }
        let said = try await call(Said.self, "GET", "\(org)/pages/\(page)/access")
        let grants = said.entries.map { one in
            let whom = one.principal
            let who: Who = whom.workspace != nil ? .everyone : whom.userId.map { .member($0) } ?? whom.email.map { .mail($0) } ?? .other(group: whom.groupId != nil)
            // A role this version does not know is shown as the least.
            return Grant(one.grantId, who, Role(rawValue: one.role) ?? .view, from: one.inherited == true ? titled(one.fromTitle ?? "") : nil)
        }
        let above = said.restricted.flatMap { $0.inherited == true ? titled($0.title ?? "") : nil }
        return Access(canShare: said.canShare, closed: said.restricted != nil, above: above, grants: grants, mayPublish: said.allowed?.publish ?? true)
    }

    func share(_ page: String, _ change: Change) async throws {
        let at = "\(org)/pages/\(page)"
        switch change {
        case .close: _ = try await call(Nothing.self, "PUT", "\(at)/restriction")
        case .open: _ = try await call(Nothing.self, "DELETE", "\(at)/restriction")
        case let .take(grant): _ = try await call(Nothing.self, "DELETE", "\(at)/grants/\(grant)")
        case let .give(who, role):
            let whom: [String: Any]
            switch who {
            case .everyone: whom = ["workspace": true]
            case let .member(id): whom = ["userId": id]
            case let .mail(address): whom = ["email": address]
            case .other: return
            }
            _ = try await call(Nothing.self, "PUT", "\(at)/grants", ["principal": whom, "role": role.rawValue])
        }
    }

    func published(_ page: String) async throws -> String? {
        struct Said: Decodable {
            struct Link: Decodable { let slug: String }
            let publicLink: Link?
        }
        return try await call(Said.self, "GET", "\(org)/pages/\(page)/public-link").publicLink.map { "\(web)/s/\($0.slug)" }
    }

    func publish(_ page: String, _ on: Bool) async throws {
        _ = try await call(Nothing.self, on ? "PUT" : "DELETE", "\(org)/pages/\(page)/public-link", on ? [:] : nil)
    }

    func address(_ page: String) -> String? { slug.map { "\(web)/w/\($0)/p/\(page)" } }

    func readInbox(_ id: String) async throws { _ = try await call(Nothing.self, "PATCH", "\(org)/inbox/\(id)", ["read": true]) }

    private struct Loaded: Decodable { let state: Data; let schemaVersion: UInt32 }

    /// The page as the server has it.
    func state(_ page: String) async throws -> Data { try await call(Loaded.self, "GET", "\(org)/pages/\(page)/doc").state }

    func open(_ page: PageRow) async throws -> EditorModel {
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

    func chats() async throws -> [ChatRow] {
        struct All: Decodable {
            struct One: Decodable { let id: String, title: String, updatedAt: String }
            let chats: [One]
        }
        return try await call(All.self, "GET", "\(org)/chats?limit=30").chats.map { ChatRow(id: $0.id, title: titled($0.title), at: moment($0.updatedAt)) }
    }

    func chat(_ id: String) async throws -> [Talk] {
        struct One: Decodable { let messages: [ChatMessage] }
        return try await call(One.self, "GET", "\(org)/chats/\(id)").messages.map(\.talk)
    }

    func ask(_ chat: String?, _ words: String, page: String?) async throws -> Asked {
        struct Made: Decodable {
            struct One: Decodable { let id: String }
            let chat: One
        }
        struct Taken: Decodable { let question: ChatMessage; let answer: ChatMessage }
        let id: String
        if let chat { id = chat } else {
            id = try await call(Made.self, "POST", "\(org)/chats", ["scope": page.map { ["kind": "page", "pageId": $0] } ?? ["kind": "all"]]).chat.id
        }
        do {
            let taken = try await call(Taken.self, "POST", "\(org)/chats/\(id)/messages", ["text": words, "day": today()])
            return Asked(chat: id, question: taken.question.talk, answer: taken.answer.talk)
        } catch let error as ApiError {
            // The server took no question, so a chat made for it is empty: it is not kept.
            if chat == nil { _ = try? await call(Nothing.self, "DELETE", "\(org)/chats/\(id)") }
            throw error
        }
    }

    func follow(_ chat: String, _ say: (Live) -> Void) async throws {
        // As the website's: a browser cannot set `authorization` here, so the server takes the token as a protocol.
        let url = URL(string: edge.replacingOccurrences(of: "https://", with: "wss://") + "\(org)/chats/\(chat)/live")!
        let socket = URLSession.shared.webSocketTask(with: url, protocols: ["keeper.v1", "bearer.\(token ?? "")"])
        socket.maximumMessageSize = 8 << 20
        socket.resume()
        defer { socket.cancel(with: .normalClosure, reason: nil) }
        try await withTaskCancellationHandler {
            while true {
                guard case let .string(text) = try await socket.receive(),
                      let event = try? JSONDecoder().decode(LiveMessage.self, from: Data(text.utf8)).event else { continue }
                say(event)
                switch event {
                case .idle: return
                case let .whole(talk) where talk.going != .running: return
                default: continue
                }
            }
        } onCancel: { socket.cancel() }
    }

    func stop(_ chat: String) async throws { _ = try await call(Nothing.self, "POST", "\(org)/chats/\(chat)/stop") }

    private func call<T: Decodable>(_ type: T.Type, _ method: String, _ path: String, _ body: [String: Any]? = nil) async throws -> T {
        try await send(type, method, path, try body.map { try JSONSerialization.data(withJSONObject: $0) }, "application/json")
    }

    private func send<T: Decodable>(_: T.Type, _ method: String, _ path: String, _ body: Data?, _ kind: String, _ headers: [String: String] = [:], wait: Double = 60) async throws -> T {
        var request = URLRequest(url: URL(string: edge + path)!)
        request.timeoutInterval = wait
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        if let body {
            request.setValue(kind, forHTTPHeaderField: "content-type")
            request.httpBody = body
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status < 400 else {
            let refusal = try? JSONDecoder().decode(Refusal.self, from: data)
            throw ApiError(status: status, code: refusal?.error?.code ?? "", message: refusal?.error?.message ?? "", detail: refusal?.error?.details?.rule?.message)
        }
        if let nothing = Nothing() as? T { return nothing }
        return try JSONDecoder().decode(Answer<T>.self, from: data).data
    }
}

/// What the server says in a shape of its own choosing.
private struct Anything: Decodable {
    let json: Any?

    init(from decoder: Decoder) throws {
        let one = try decoder.singleValueContainer()
        if one.decodeNil() { json = nil } else if let on = try? one.decode(Bool.self) { json = on } else if let number = try? one.decode(Double.self) { json = number } else if let text = try? one.decode(String.self) { json = text } else if let all = try? one.decode([Anything].self) { json = all.map { $0.json ?? NSNull() } } else { json = try one.decode([String: Anything].self).mapValues { $0.json ?? NSNull() } }
    }

    /// A value by its shape: the server gives a computed one in the shape of its result.
    var value: Value? {
        switch json {
        case let on as Bool: .flag(on)
        case let number as Double: .number(number)
        case let text as String: text.isEmpty ? nil : .words(text)
        case let all as [Any]: all.isEmpty ? nil : .many(all.map { "\($0)" })
        case let all as [String: Any]: (all["start"] as? String).map { .day($0, until: all["end"] as? String) }
        default: nil
        }
    }
}

private func today() -> String {
    let day = DateFormatter()
    day.locale = Locale(identifier: "en_US_POSIX")
    day.dateFormat = "yyyy-MM-dd"
    return day.string(from: Date())
}

private func titled(_ title: String) -> String { title.trimmingCharacters(in: .whitespaces).isEmpty ? "Untitled" : title }

/// The server's times, with or without a fraction of a second.
private func moment(_ text: String) -> Date {
    let format = ISO8601DateFormatter()
    if let date = format.date(from: text) { return date }
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return format.date(from: text) ?? .distantPast
}
