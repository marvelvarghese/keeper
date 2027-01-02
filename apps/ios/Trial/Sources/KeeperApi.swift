import Foundation
import KeeperDocument
import KeeperEditor
import KeeperFrame

/// What the server said when it said no.
struct ApiError: Error {
    let status: Int
    let code: String
    let message: String
    /// A rule's own words, when one refused.
    var detail: String?
}

/// The server's no to a page written by a newer app: it stays here until this one is newer too.
let tooNew = "schema_too_new"

/// The few calls the app makes, on Keeper's test copy, and what stays on the
/// phone for when there is no connection. Android's is `KeeperApi.kt`.
@MainActor @Observable
final class KeeperApi: Source {
    private let edge = "https://keeper-api-edge-stage.cookpool.workers.dev"
    private let web = "https://keeper-web-console-next-stage.cookpool.workers.dev"
    private var token: String?
    private var org = ""
    private var slug: String?
    /// Each view's own filter, as the server wrote it: a calendar asks with it and its days.
    private var filters: [String: Any] = [:]
    private(set) var account = Account()
    private(set) var reach = Reach.on
    private(set) var waiting = 0
    @ObservationIgnored private var kept: Kept!
    @ObservationIgnored private var sending = false
    @ObservationIgnored private var ended = false
    /// Pages that were opened, to not send for one that sends for itself.
    @ObservationIgnored private var opened: [String: EditorModel] = [:]
    /// The invites of what is coming, by the event's key, and of the meetings made from one, by their id.
    @ObservationIgnored private var invites: [String: [String: Any]] = [:]
    /// The meeting that is being recorded now: `Recording` sends its sound.
    @ObservationIgnored private var recorded: String?
    private var signedIn: Bool { !org.isEmpty }

    /// Someone is signed in here since before: false when not.
    func resume() -> Bool {
        if let (session, token) = Phone.session { enter(session, token) }
        return signedIn
    }

    private func enter(_ session: Session, _ token: String) {
        self.token = token
        org = "/v1/organizations/\(session.org)"
        slug = session.slug
        account = Account(workspace: session.workspace, displayName: session.displayName, email: session.email)
        kept = Kept(Phone.home(session))
        count()
    }

    private func count() { waiting = kept.ops.count + kept.unsent().count + kept.meetings().filter { $0 != recorded }.count }

    private struct Told<T: Decodable>: Decodable { let data: T }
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
        struct Known: Decodable {
            struct User: Decodable { let id: String; let displayName: String?; let email: String? }
            let user: User
        }
        struct All: Decodable {
            struct One: Decodable { let id: String; let name: String; let slug: String? }
            let organizations: [One]
        }
        let token = try await call(Done.self, "POST", "/v1/auth/login/complete", ["challengeId": challenge, "code": code]).token
        self.token = token
        let user = try await call(Known.self, "GET", "/v1/auth/session").user
        guard let first = try await call(All.self, "GET", "/v1/organizations").organizations.first else { return false }
        let session = Session(user: user.id, org: first.id, slug: first.slug, workspace: first.name, displayName: user.displayName, email: user.email)
        Phone.keep(session, token: token)
        enter(session, token)
        return true
    }

    /// Asks, and keeps the answer; without a connection the last answer is it.
    private func read<T: Decodable>(_ type: T.Type, _ path: String, _ method: String = "GET", _ body: [String: Any]? = nil) async throws -> T {
        let words = try body.map { try JSONSerialization.data(withJSONObject: $0, options: .sortedKeys) }
        let question = path + String(decoding: words ?? Data(), as: UTF8.self)
        let bytes: Data
        do {
            bytes = try await ask(method, path, words, "application/json")
            kept.keep(bytes, to: question)
        } catch {
            guard isLater(error), let last = kept.answer(to: question) else { throw error }
            bytes = last
        }
        return try JSONDecoder().decode(Told<T>.self, from: bytes).data
    }

    /// What was kept, without asking.
    private func last<T: Decodable>(_: T.Type, _ path: String) -> T? { kept.answer(to: path).flatMap { try? JSONDecoder().decode(Told<T>.self, from: $0).data } }

    private func isLater(_ error: Error) -> Bool {
        if let error = error as? ApiError { return answer(of: error.status) == .later }
        return error is URLError
    }

    private func isRefused(_ error: Error) -> Bool { (error as? ApiError).map { answer(of: $0.status) == .refused } ?? false }

    // MARK: Changes that wait for a connection (keeper-offline section 3)

    /// Kept first, then sent. The server's no is the caller's; no connection is nobody's trouble.
    private func change(_ act: Act, _ page: String, _ title: String, _ method: String, _ path: String, _ body: [String: Any]? = nil) async throws {
        let words = try body.map { String(decoding: try JSONSerialization.data(withJSONObject: $0), as: UTF8.self) }
        let op = Op(act, page: page, title: title, method, path, body: words)
        kept.add(op)
        count()
        try await sendWaiting(mine: op.key)
    }

    /// A page that was just made goes into the list that is here: without a connection it would be missing until the list comes again.
    private func list(_ said: Data) {
        func data(_ bytes: Data?) -> [String: Any]? { bytes.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }?["data"] as? [String: Any] }
        guard let made = data(said)?["page"] as? [String: Any], let id = made["id"] as? String,
              var all = data(kept.answer(to: allPages)), let pages = all["pages"] as? [[String: Any]], !pages.contains(where: { $0["id"] as? String == id }) else { return }
        all["pages"] = [made] + pages
        if let bytes = try? JSONSerialization.data(withJSONObject: ["data": all]) { kept.keep(bytes, to: allPages) }
    }

    /// Sends what waits, in its order; answers what the server did not take, but throws its no to `mine`.
    @discardableResult
    private func sendWaiting(mine: String? = nil) async throws -> [String] {
        // One at a time: what another has begun may well send this one too.
        while sending {
            await Task.yield()
            try? await Task.sleep(for: .milliseconds(30))
        }
        sending = true
        defer {
            sending = false
            count()
        }
        var news: [String] = []
        while let op = kept.ops.first {
            do {
                let said = try await ask(op.method, op.path, op.body.map { Data($0.utf8) }, "application/json", ["idempotency-key": op.key])
                if op.act == .create { list(said) }
                kept.remove([op])
            } catch {
                guard isRefused(error), let status = (error as? ApiError)?.status else { break }
                let gone = fallen(with: op, status, kept.ops)
                // A page that was not made: what was written in it is not lost with it.
                if op.act == .create { putAside(op.page) }
                kept.remove(gone)
                if op.key == mine { throw error }
                news.append("The server did not take a change to “\(titled(op.title))”. \(said(error))")
            }
        }
        return news
    }

    func sync() async -> [String] {
        var news = (try? await sendWaiting()) ?? []
        if reach == .off {
            // Is there a connection again?
            guard (try? await call(Nothing.self, "GET", "/v1/auth/session")) != nil else { return news }
            news += (try? await sendWaiting()) ?? []
        }
        guard reach == .on else { return news }
        for id in kept.unsent() where opened[id]?.owes != true {
            guard let mine = kept.page(id), let doc = try? PageDoc.open(state: mine.state, schemaVersion: UInt32(mine.version)), let update = try? doc.changesSince(stateVector: mine.sent) else { continue }
            let now = doc.stateVector()
            do {
                try doc.apply(update: try await save(id, update: update, stateVector: now, schemaVersion: schemaVersion))
                // Someone may have opened it, and written on, meanwhile.
                if kept.page(id)?.state == mine.state {
                    kept.keep(KeptPage(id: id, title: mine.title, state: doc.state(), sent: now, version: mine.version, seen: mine.seen, opened: mine.opened, unsent: false))
                }
            } catch {
                if isRefused(error) {
                    if (error as? ApiError)?.code != tooNew { news.append("What you wrote in “\(mine.title)” was not taken. It is in Settings.") }
                } else { break }
            }
        }
        news += await sendSound()
        await fill()
        count()
        return news
    }

    /// Favourites and what was opened lately come to the phone, one at a time.
    private func fill() async {
        guard let pages = last(Pages.self, allPages)?.pages.filter({ ($0.kind ?? "page") == "page" }), !pages.isEmpty else { return }
        let stars = last(Stars.self, "\(org)/favorites")?.favorites.map(\.page) ?? []
        let starred = Set(stars.map(\.id))
        let all = Dictionary((pages + stars).map { ($0.id, $0) }) { first, _ in first }
        let (fetch, drop) = worthKeeping(all.values.map { Candidate($0.id, changed: $0.updatedAt, starred: starred.contains($0.id)) }, kept.all(), now: milliseconds())
        for id in drop where opened[id]?.owes != true { kept.drop(id) }
        for id in fetch {
            guard let row = all[id] else { continue }
            do {
                let got = try await call(Loaded.self, "GET", "\(org)/pages/\(id)/doc")
                let had = kept.page(id)
                guard opened[id]?.owes != true, had?.unsent != true, let sent = try? PageDoc.open(state: got.state, schemaVersion: got.schemaVersion).stateVector() else { continue }
                kept.keep(KeptPage(id: id, title: titled(row.title), state: got.state, sent: sent, version: Int(got.schemaVersion), seen: row.updatedAt, opened: had?.opened ?? 0, unsent: false))
            } catch {
                if !isRefused(error) { return }
            }
        }
    }

    /// The words of a page that cannot be sent stay, in Settings, until the person puts them away.
    private func putAside(_ id: String) {
        guard let mine = kept.page(id) else { return }
        if mine.unsent {
            let words = (try? PageDoc.open(state: mine.state, schemaVersion: UInt32(mine.version)))?.blocks().map(\.words).joined(separator: "\n")
            kept.refuse("\(id) \(milliseconds())", mine.title, words ?? "")
        }
        kept.drop(id)
    }

    func refused() -> [Refused] { signedIn ? kept.refused() : [] }
    func forget(_ one: Refused) { kept.forget(one) }
    func end() {
        ended = true
        reach = .out
        if signedIn { kept.end() }
    }

    private struct Pages: Decodable { let pages: [Page] }
    private struct Stars: Decodable {
        struct One: Decodable { let page: Page }
        let favorites: [One]
    }

    private var allPages: String { "\(org)/pages?all=1&sort=edited&limit=100" }

    /// A page as it is known here, by an op that says little of it.
    private func row(of op: Op) -> PageRow {
        last(Pages.self, allPages)?.pages.first { $0.id == op.page }?.row ?? PageRow(id: op.page, title: titled(op.title), icon: nil, updatedAt: Date(timeIntervalSince1970: Double(op.at) / 1000))
    }

    private func title(of page: String) -> String {
        [allPages, "\(org)/trash?limit=100"].lazy.compactMap { self.last(Pages.self, $0)?.pages.first { $0.id == page }?.title }.first ?? kept.page(page)?.title ?? ""
    }

    func library() async throws -> [PageRow] {
        try await read(Pages.self, allPages).pages.map(\.row).with(kept.ops, adds: [.create, .restore], takes: [.trash], id: \.id, make: row(of:))
    }

    func favorites() async throws -> [PageRow] {
        try await read(Stars.self, "\(org)/favorites").favorites.map(\.page.row).with(kept.ops, adds: [.star], takes: [.unstar, .trash], id: \.id, make: row(of:))
    }

    private struct Meeting: Decodable {
        let id: String, pageId: String, state: String, createdAt: String
        let title: String?, startedAt: String?, notesAt: String?
        let calendarEvent: Anything?
        var invite: [String: Any]? { calendarEvent?.json as? [String: Any] }

        var row: MeetingRow {
            let coming = state == "idle" && mayStillBe(ends: (invite?["endsAt"] as? String).map(moment), made: moment(createdAt), now: Date())
            return MeetingRow(id: id, pageId: pageId, title: titled(title ?? ""), state: state, at: moment(startedAt ?? createdAt), notes: notesAt != nil, coming: coming)
        }
    }

    private struct OneMeeting: Decodable { let meeting: Meeting }
    private struct Checked: Decodable { let rule: Verdict? }

    func meetings() async throws -> [MeetingRow] {
        let all = try await read(Meetings.self, "\(org)/meetings").meetings
        for one in all { if let invite = one.invite { invites[one.id] = invite } }
        return all.map(\.row)
    }

    private struct Meetings: Decodable { let meetings: [Meeting] }

    // MARK: Before a meeting (keeper-knowledge KE-9)

    /// An event of the calendar, as `GET …/calendar/events` has it. Its invite, as a meeting keeps it, goes into `invites`.
    private func coming(_ event: [String: Any]) -> Coming? {
        guard let provider = event["provider"] as? String, let id = event["id"] as? String, let key = event["key"] as? String,
              let starts = event["startsAt"] as? String, let ends = event["endsAt"] as? String else { return nil }
        let people = event["attendees"] as? [[String: Any]] ?? []
        let title = (event["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        func short(_ value: Any?) -> Any { if let text = value as? String { String(text.prefix(320)) } else { NSNull() } }
        var invite: [String: Any] = [
            "provider": provider, "eventId": id, "title": title.isEmpty ? "Untitled event" : String(title.prefix(500)), "startsAt": starts, "endsAt": ends, "day": isoDay(moment(starts)),
            "attendees": people.prefix(100).map { ["name": short($0["name"]), "email": short($0["email"])] },
        ]
        if let own = people.first(where: { $0["self"] as? Bool == true && $0["email"] is String })?["email"] { invite["ownAddress"] = own }
        if let series = event["seriesId"] as? String { invite["seriesId"] = series }
        invites[key] = invite
        let others = people.filter { $0["self"] as? Bool != true }.compactMap { one in
            [one["name"] as? String, one["email"] as? String].compactMap { $0 }.first { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        }
        return Coming(key: key, title: invite["title"] as! String, from: moment(starts), until: moment(ends), others: others, aside: event["allDay"] as? Bool == true || event["declined"] as? Bool == true)
    }

    private func brief(_ about: [String: Any]) async throws -> Brief? {
        struct Answer: Decodable { let brief: Brief? }
        return try await read(Answer.self, "\(org)/meeting-briefs", "POST", account.displayName.map { about.merging(["names": [$0]]) { first, _ in first } } ?? about).brief
    }

    func ahead() async throws -> Ahead? {
        struct Events: Decodable { let events: [Anything] }
        let window = comingWindow(Date()), write = ISO8601DateFormatter()
        let all = try await read(Events.self, "\(org)/integrations/calendar/events?from=\(write.string(from: window.from))&to=\(write.string(from: window.to))").events
        guard let next = nextMeeting(all.compactMap { event in (event.json as? [String: Any]).flatMap { coming($0) } }, now: Date()), let invite = invites[next.key] else { return nil }
        // The meeting stands without what was left open, when that does not come.
        return Ahead(meeting: next, brief: try? await brief(["event": invite]))
    }

    func brief(_ of: MeetingRow) async throws -> Brief? {
        if let invite = invites[of.id] { return try await brief(["event": invite, "pageId": of.pageId]) }
        return namedByHand(of.title) ? try await brief(["title": of.title, "pageId": of.pageId]) : nil
    }

    func notepad(_ of: Coming) async throws -> PageRow {
        func page(_ one: Meeting) -> PageRow { PageRow(id: one.pageId, title: one.row.title, icon: nil, updatedAt: Date()) }
        let key = of.key.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? of.key
        let there = try await call(Meetings.self, "GET", "\(org)/meetings?calendarEvent=\(key)").meetings
        if let one = there.first(where: { one in one.invite.map { "\($0["provider"] ?? ""):\($0["eventId"] ?? "")" } == of.key }) { return page(one) }
        return page(try await call(OneMeeting.self, "POST", "\(org)/meetings", ["title": of.title, "calendarEvent": invites[of.key] ?? [:]]).meeting)
    }

    func meeting(_ id: String) async throws -> MeetingRow { try await call(OneMeeting.self, "GET", "\(org)/meetings/\(id)").meeting.row }
    func startMeeting() async throws -> MeetingRow { try await call(OneMeeting.self, "POST", "\(org)/meetings", [:]).meeting.row }
    func microphone() -> Microphone {
        #if DEBUG
        // A simulator's own microphone hears whatever its Mac does.
        if Pretend.isOn { return SampleMicrophone() }
        #endif
        return PhoneMicrophone()
    }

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

    func listening(_ meeting: String) {
        recorded = meeting
        kept.listen(to: meeting)
    }

    func keepChunk(_ meeting: String, _ chunk: Chunk) { kept.keep(chunk, of: meeting) }

    func sendChunk(_ meeting: String, _ chunk: Chunk) async throws {
        do {
            // The microphone alone: who spoke is told apart by the voices, from the whole of it.
            _ = try await send(Nothing.self, "PUT", "\(org)/meetings/\(meeting)/audio/\(chunk.seq)?sources=1", chunk.bytes, "audio/webm", ["x-audio-duration-ms": "\(chunk.durationMs)"])
        } catch let error as ApiError {
            if recordingEnded(error.code, message: error.detail) != nil { silence(meeting) } else if isRefused(error) { kept.drop(chunk.seq, of: meeting) }
            throw error
        }
        kept.drop(chunk.seq, of: meeting)
    }

    func stopMeeting(_ meeting: String) async throws {
        do { _ = try await call(Nothing.self, "POST", "\(org)/meetings/\(meeting)/stop", ["day": today()]) } catch {
            if isRefused(error) { silence(meeting) }
            throw error
        }
        silence(meeting)
    }

    private func silence(_ meeting: String) {
        kept.silence(meeting)
        if recorded == meeting { recorded = nil }
        count()
    }

    /// A recording that the app was closed in: the rest of its sound goes, then its end. Answers what to tell the person.
    private func sendSound() async -> [String] {
        var news: [String] = []
        for meeting in kept.meetings() where meeting != recorded {
            for seq in kept.chunks(of: meeting) {
                guard let chunk = kept.chunk(seq, of: meeting) else { continue }
                do { try await sendChunk(meeting, chunk) } catch {
                    guard isRefused(error), let error = error as? ApiError else { return news }
                    // Never dropped without a word.
                    let why = recordingEnded(error.code, message: error.detail) ?? "Part of a recording from before was not taken: the meeting was already over."
                    if !news.contains(why) { news.append(why) }
                }
            }
            guard kept.meetings().contains(meeting) else { continue }
            do {
                try await stopMeeting(meeting)
                news.append("A recording from before is with the server now. It is being written out.")
            } catch {
                if !isRefused(error) { return news }
            }
        }
        return news
    }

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
        return try await read(All.self, "\(org)/inbox?filter=all").items.map {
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
        do {
            return try await call(All.self, "GET", "\(org)/search?q=\(query)").results.map { one in
                // The matched words come between two control characters.
                Hit(page: one.page.row, snippet: String(one.snippet.unicodeScalars.filter { $0.value >= 32 }.map(Character.init)))
            }
        } catch let error as URLError where error.code != .cancelled {
            // Without a connection, by their names.
            return try await library().filter { $0.title.localizedCaseInsensitiveContains(words.trimmingCharacters(in: .whitespaces)) }.map { Hit(page: $0, snippet: "") }
        }
    }

    /// Made here, so it works without a connection: its id, and its first bytes, are the ones the server would make.
    func create(title: String, words: String) async throws -> PageRow {
        let id = "pg_" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        let now = milliseconds()
        let doc = try PageDoc.open(state: seed(page: id) ?? Data(), schemaVersion: UInt32(schemaVersion))
        let first = doc.stateVector()
        let full = !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if full { Editor(doc).write(words) }
        kept.keep(KeptPage(id: id, title: titled(title), state: doc.state(), sent: first, version: schemaVersion, seen: "", opened: now, unsent: full))
        try await change(.create, id, title, "POST", "\(org)/pages", ["id": id, "title": title])
        return PageRow(id: id, title: titled(title), icon: nil, updatedAt: Date())
    }

    func favorite(_ page: String, _ on: Bool) async throws { try await change(on ? .star : .unstar, page, title(of: page), on ? "PUT" : "DELETE", "\(org)/favorites/\(page)") }
    func trash(_ page: String) async throws { try await change(.trash, page, title(of: page), "DELETE", "\(org)/pages/\(page)") }
    func restore(_ page: String) async throws { try await change(.restore, page, title(of: page), "POST", "\(org)/pages/\(page)/restore") }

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
        let all = try await read(Said.self, "\(org)/databases/\(id)").database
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
        let got = try await read(Said.self, "\(org)/databases/\(database)/query", "POST", asked)
        // What was set here and is not sent yet.
        let changes = kept.ops.filter { $0.act == .set }
        func values(_ row: Said.Row) -> [String: Value] {
            var all = row.values
            for op in changes where op.page == row.id { all.merge((op.body.flatMap { try? JSONDecoder().decode([String: Anything].self, from: Data($0.utf8)) }) ?? [:]) { $1 } }
            return all.compactMapValues(\.value)
        }
        return Rows(rows: got.rows.map { DataRow(id: $0.id, title: $0.title, icon: $0.icon, values: values($0)) }, next: got.nextCursor, names: (got.related ?? [:]).mapValues { titled($0.title ?? "") })
    }

    func setValue(_ row: String, _ property: Property, _ value: Value?) async throws {
        try await change(.set, row, property.name, "PATCH", "\(org)/pages/\(row)/values", [property.id: value.map(json) ?? NSNull()])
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

    func rename(_ name: String?) async throws {
        _ = try await call(Nothing.self, "PATCH", "/v1/auth/profile", ["displayName": name as Any? ?? NSNull()] as [String: Any])
        account.displayName = name
        if var (session, token) = Phone.session {
            session.displayName = name
            Phone.keep(session, token: token)
        }
    }

    func members() async throws -> [Member] {
        struct All: Decodable {
            struct Part: Decodable { let role: String, scopeKind: String }
            struct One: Decodable { let id: String, subjectType: String; let displayName: String?, email: String?, roles: [Part]? }
            let members: [One]
        }
        return try await call(All.self, "GET", "\(org)/members").members.filter { $0.subjectType == "user" }.map { one in
            let role = one.roles?.first { $0.scopeKind == "organization" }?.role ?? "member"
            return Member(id: one.id, name: one.displayName ?? one.email ?? "Someone", email: one.email, role: role.prefix(1).uppercased() + role.dropFirst().replacingOccurrences(of: "_", with: " "))
        }
    }

    func habits() async throws -> Habits {
        struct Said: Decodable {
            struct Prefs: Decodable { let autoEnhance: Bool?, hideNumbers: Bool?, noticeText: String? }
            let prefs: Prefs
        }
        let now = try await call(Said.self, "GET", "\(org)/meeting-prefs").prefs
        return Habits(writeNotes: now.autoEnhance ?? false, hideNumbers: now.hideNumbers ?? false, notice: now.noticeText)
    }

    func keep(_ habits: Habits) async throws {
        _ = try await call(Nothing.self, "PATCH", "\(org)/meeting-prefs", ["autoEnhance": habits.writeNotes, "hideNumbers": habits.hideNumbers, "noticeText": habits.notice as Any? ?? NSNull()] as [String: Any])
    }

    func trashed() async throws -> [PageRow] {
        try await read(Pages.self, "\(org)/trash?limit=100").pages.map(\.row).with(kept.ops, adds: [.trash], takes: [.restore], id: \.id, make: row(of:))
    }

    func signOut() async throws {
        defer {
            token = nil
            end()
            Phone.wipe()
        }
        _ = try await call(Nothing.self, "POST", "/v1/auth/logout")
    }

    func readInbox(_ id: String) async throws { _ = try await call(Nothing.self, "PATCH", "\(org)/inbox/\(id)", ["read": true]) }

    private struct Loaded: Decodable { let state: Data; let schemaVersion: UInt32 }

    /// The page as the server has it.
    func state(_ page: String) async throws -> Data { try await call(Loaded.self, "GET", "\(org)/pages/\(page)/doc").state }

    private func isMade(_ page: String) -> Bool { !kept.ops.contains { $0.act == .create && $0.page == page } }

    /// From the server, with what was written here and is not there yet; without a connection, as this phone has it.
    func open(_ page: PageRow) async throws -> EditorModel {
        if let one = opened[page.id], one.owes { return one }
        let mine = kept.page(page.id)
        var got: Loaded?
        if mine == nil || isMade(page.id) {
            do { got = try await call(Loaded.self, "GET", "\(org)/pages/\(page.id)/doc") } catch {
                if isRefused(error) {
                    putAside(page.id)
                    count()
                }
                guard mine != nil, isLater(error) else { throw error }
            }
        }
        let version = got.map { Int($0.schemaVersion) } ?? mine?.version ?? schemaVersion
        let doc = try PageDoc.open(state: got?.state ?? mine?.state ?? Data(), schemaVersion: UInt32(version))
        let sent = got == nil ? mine?.sent ?? Data() : doc.stateVector()
        let owes = mine?.unsent == true
        if owes, got != nil, let mine { try doc.apply(update: mine.state) }
        let home = Home(api: self, page: page.id, title: page.title, version: version, seen: got == nil ? mine?.seen ?? "" : "")
        home.keep(doc.state(), sent: sent, unsent: owes)
        let model = EditorModel(doc, home: home, sent: sent, owes: owes)
        if opened.count > 50 { opened = opened.filter(\.value.owes) }
        opened[page.id] = model
        return model
    }

    func keep(_ page: KeptPage) {
        kept.keep(page)
        count()
    }

    /// Sends a change; answers what the server has that this phone lacks.
    func save(_ page: String, update: Data, stateVector: Data, schemaVersion: Int) async throws -> Data {
        struct Saved: Decodable { let update: Data }
        // The page itself comes first, when it was made here.
        if !isMade(page) {
            try await sendWaiting()
            if !isMade(page) { throw URLError(.notConnectedToInternet) }
        }
        do {
            return try await call(Saved.self, "POST", "\(org)/pages/\(page)/doc", [
                "update": update.base64EncodedString(), "stateVector": stateVector.base64EncodedString(), "schemaVersion": schemaVersion,
            ]).update
        } catch {
            // Others are writing in it at this moment: the server asks for the same again, in a while.
            if let error = error as? ApiError, error.status == 409, error.code == "conflict" { throw URLError(.resourceUnavailable) }
            if isRefused(error), (error as? ApiError)?.code != tooNew {
                putAside(page)
                count()
            }
            throw error
        }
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
        let bytes = try await ask(method, path, body, kind, headers, wait: wait)
        if let nothing = Nothing() as? T { return nothing }
        return try JSONDecoder().decode(Told<T>.self, from: bytes).data
    }

    private func ask(_ method: String, _ path: String, _ body: Data?, _ kind: String, _ headers: [String: String] = [:], wait: Double = 60) async throws -> Data {
        if ended { throw ApiError(status: 401, code: "ended", message: "") }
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
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await URLSession.shared.data(for: request) } catch {
            if let error = error as? URLError, error.code != .cancelled { reach = .off }
            throw error
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        reach = status == 401 && signedIn ? .out : .on
        guard status < 400 else {
            let refusal = try? JSONDecoder().decode(Refusal.self, from: data)
            throw ApiError(status: status, code: refusal?.error?.code ?? "", message: refusal?.error?.message ?? "", detail: refusal?.error?.details?.rule?.message)
        }
        return data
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
