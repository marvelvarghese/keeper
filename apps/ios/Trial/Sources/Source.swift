import Foundation
import KeeperDocument
import KeeperEditor
import KeeperFrame

struct Account {
    var workspace = ""
    var displayName: String?
    var email: String?
}

struct PageRow: Identifiable, Hashable {
    let id: String
    let title: String
    let icon: String?
    let updatedAt: Date
    var under: String?
    var kind = "page"
}

struct MeetingRow: Identifiable {
    let id: String
    let pageId: String
    let title: String
    var state: String
    let at: Date
    var notes: Bool
    /// Not recorded, and it may still be to come.
    var coming = false
    var waits: Bool { state == "ready" && !notes }
}

struct InboxRow: Identifiable {
    let id: String
    let pageId: String
    let pageTitle: String
    let kind: String
    let snippet: String
    let at: Date
    let unread: Bool
    /// It is said in a comment.
    var comment = false
}

struct Hit: Identifiable {
    let page: PageRow
    let snippet: String
    var id: String { page.id }
}

struct ChatRow: Identifiable {
    let id: String
    let title: String
    let at: Date
}

/// A question that was taken, and the answer that is being written.
struct Asked {
    let chat: String
    let question: Talk
    let answer: Talk
}

/// Is there a connection: yes, no, or the server wants the person to sign in again.
enum Reach { case on, off, out }

/// Where the app's pages come from: Keeper's test copy, or a sample that stays on the phone. Android's is `Source.kt`.
@MainActor
protocol Source: AnyObject {
    var account: Account { get }
    var reach: Reach { get }
    /// How much was done here that the server has not got.
    var waiting: Int { get }
    /// Sends what waits and brings what is worth having here; answers what to tell the person.
    func sync() async -> [String]
    /// What the server did not take.
    func refused() -> [Refused]
    func forget(_ one: Refused)
    /// Another takes its place: nothing more is written here.
    func end()
    func library() async throws -> [PageRow]
    func favorites() async throws -> [PageRow]
    func meetings() async throws -> [MeetingRow]
    func inbox() async throws -> [InboxRow]
    func search(_ words: String) async throws -> [Hit]
    func create(title: String, words: String) async throws -> PageRow
    func favorite(_ page: String, _ on: Bool) async throws
    func trash(_ page: String) async throws
    func restore(_ page: String) async throws
    func open(_ page: PageRow) async throws -> EditorModel
    func chats() async throws -> [ChatRow]
    func chat(_ id: String) async throws -> [Talk]
    /// In `chat`, or a new one: about one page, or everything the person can open.
    func ask(_ chat: String?, _ words: String, page: String?) async throws -> Asked
    /// The answer being written, until it is over; throws when the connection is lost.
    func follow(_ chat: String, _ say: (Live) -> Void) async throws
    func stop(_ chat: String) async throws
    /// What a recording is made with.
    func microphone() -> Microphone
    /// A meeting, and its page, to record now.
    func startMeeting() async throws -> MeetingRow
    /// The workspace's rule for it, when one applies.
    func recordingRule(_ meeting: String) async throws -> Verdict?
    /// The person read `rule` and confirms it; answers the rule that still applies.
    func confirmRule(_ meeting: String, _ rule: Verdict) async throws -> Verdict?
    /// What to tell the people who are recorded, with a link to see and stop it.
    func recordingNotice(_ meeting: String) async throws -> String
    /// The microphone is open for this meeting: from here its sound is kept until the server has it.
    func listening(_ meeting: String)
    func keepChunk(_ meeting: String, _ chunk: Chunk)
    func sendChunk(_ meeting: String, _ chunk: Chunk) async throws
    func stopMeeting(_ meeting: String) async throws
    func meeting(_ id: String) async throws -> MeetingRow
    /// The next meeting in the person's calendar; nil without one.
    func ahead() async throws -> Ahead?
    /// The page to write in at that meeting, made when it is not there yet.
    func notepad(_ of: Coming) async throws -> PageRow
    /// What was left open for a meeting that is still to come.
    func brief(_ of: MeetingRow) async throws -> Brief?
    /// Has the notes written into the meeting's page.
    func writeNotes(_ meeting: String) async throws
    func comments(_ page: String) async throws -> [Discussion]
    /// On a block, or in the discussion `answers`.
    func comment(_ page: String, on block: String, _ words: String, answers: String?) async throws
    func resolve(_ page: String, _ discussion: String, _ on: Bool) async throws
    func people() async throws -> [Person]
    func readInbox(_ id: String) async throws
    func access(_ page: String) async throws -> Access
    func share(_ page: String, _ change: Change) async throws
    /// Its public address, when it has one.
    func published(_ page: String) async throws -> String?
    func publish(_ page: String, _ on: Bool) async throws
    /// Where the website has it, for who can open it.
    func address(_ page: String) -> String?
    func database(_ id: String) async throws -> Database
    /// The view's rows from a cursor on.
    func rows(_ database: String, _ view: DataView, from: String?, _ days: Within?) async throws -> Rows
    func setValue(_ row: String, _ property: Property, _ value: Value?) async throws
    func addRow(_ database: String, _ title: String, _ values: [String: Value]) async throws
    /// The person's own name, for everyone in the workspace.
    func rename(_ name: String?) async throws
    func members() async throws -> [Member]
    func habits() async throws -> Habits
    func keep(_ habits: Habits) async throws
    func trashed() async throws -> [PageRow]
    func signOut() async throws
}

/// Invented pages, to try the app without an account. What is written stays until the app closes.
@MainActor
final class Sample: Source {
    private(set) var account = Account(workspace: "Example workspace", displayName: "Ada Example")
    private var kept = Habits(writeNotes: false, hideNumbers: true)

    let reach = Reach.on
    let waiting = 0
    func sync() async -> [String] { [] }
    func refused() -> [Refused] { [] }
    func forget(_: Refused) {}
    func end() {}
    func rename(_ name: String?) async throws { account.displayName = name }
    func members() async throws -> [Member] {
        [Member(id: ada.id, name: account.displayName ?? ada.name, email: ada.email, role: "Owner"), Member(id: grace.id, name: grace.name, email: grace.email, role: "Builder")]
    }

    func habits() async throws -> Habits { kept }
    func keep(_ habits: Habits) async throws { kept = habits }
    func trashed() async throws -> [PageRow] { Array(gone.values) }
    func signOut() async throws {}

    private struct Documents: Decodable {
        struct One: Decodable { let state: Data }
        let schemaVersion: UInt32
        let documents: [One]
    }

    private static let every = "every"
    private static let empty = "AQcHAAcBCGRvY3VtZW50AwpibG9ja0dyb3VwBwAHAAMOYmxvY2tDb250YWluZXIHAAcBAwlwYXJhZ3JhcGgoAAcBAmlkAXcFZmlyc3QoAAcCD2JhY2tncm91bmRDb2xvcgF3B2RlZmF1bHQoAAcCCXRleHRDb2xvcgF3B2RlZmF1bHQoAAcCDXRleHRBbGlnbm1lbnQBdwRsZWZ0AA=="
    private let fixtures: Documents
    private var pages: [PageRow]
    private var starred: Set = ["onboarding", "reading"]
    private var gone: [String: PageRow] = [:]
    private var opened: [String: EditorModel] = [:]
    private var met = [
        MeetingRow(id: "m1", pageId: "weekly", title: "Weekly review", state: "ready", at: Sample.back(2), notes: true),
        MeetingRow(id: "m2", pageId: "research", title: "Call with a customer", state: "ready", at: Sample.back(27), notes: false),
        MeetingRow(id: "m3", pageId: "onboarding", title: "Planning", state: "ready", at: Sample.back(24 * 4), notes: true),
    ]

    init?() {
        guard let url = Bundle.main.url(forResource: "documents", withExtension: "json"),
              let all = try? JSONDecoder().decode(Documents.self, from: Data(contentsOf: url)) else { return nil }
        fixtures = all
        func page(_ id: String, _ title: String, _ icon: String?, _ hours: Double, _ under: String? = nil) -> PageRow {
            PageRow(id: id, title: title, icon: icon, updatedAt: Self.back(hours), under: under)
        }
        pages = [
            page(Self.every, "Every kind of block", "🧱", 0),
            page("onboarding", "Onboarding plan", "🌱", 3, "Product"),
            page("weekly", "Weekly review", nil, 26),
            page("research", "What people ask for", "🔎", 60, "Product"),
            page("reading", "Reading list", "📚", 24 * 5),
            page("trip", "Trip ideas", "🧭", 24 * 12),
            page("budget", "Budget, second draft", nil, 24 * 40, "Team"),
        ]
        var tasks = page("tasks", "Launch tasks", "🚀", 24 * 6)
        tasks.kind = "database"
        pages.append(tasks)
    }

    private static func back(_ hours: Double) -> Date { Date().addingTimeInterval(-hours * 3600) }

    func library() async throws -> [PageRow] { pages }
    func favorites() async throws -> [PageRow] { pages.filter { starred.contains($0.id) } }

    func meetings() async throws -> [MeetingRow] { met }
    func meeting(_ id: String) async throws -> MeetingRow { met.first { $0.id == id }! }

    private let next = Coming(key: "sample:1", title: "Catch-up with Grace", from: Calendar.current.startOfDay(for: Date()).addingTimeInterval(34.5 * 3600), until: Calendar.current.startOfDay(for: Date()).addingTimeInterval(35 * 3600), others: ["Grace Example"])

    /// The names are the server's.
    private var reminder: Brief? {
        let at = ISO8601DateFormatter().string(from: Self.back(24 * 4))
        func said(_ text: String) -> [String: Any] { ["text": text, "pageId": "onboarding", "title": "Onboarding plan", "at": at] }
        let all: [String: Any] = [
            "people": [["name": grace.name, "email": grace.email ?? ""]],
            "promised": [said("Send Grace the second draft"), said("Book a room for the first day")],
            "questions": [said("Who writes the welcome letter?")],
            "unfinished": [["pageId": "reading", "title": "Reading list", "why": "2 boxes to tick"]],
            "lastTime": ["pageId": "onboarding", "title": "Onboarding plan", "at": at, "decisions": ["The first week has no meetings"]] as [String: Any],
        ]
        return try? JSONDecoder().decode(Brief.self, from: JSONSerialization.data(withJSONObject: all))
    }

    func ahead() async throws -> Ahead? { Ahead(meeting: next, brief: reminder) }
    func brief(_: MeetingRow) async throws -> Brief? { reminder }

    func notepad(_ of: Coming) async throws -> PageRow {
        if let there = met.first(where: { $0.id == of.key }), let page = pages.first(where: { $0.id == there.pageId }) { return page }
        let made = try await create(title: of.title, words: "")
        met.insert(MeetingRow(id: of.key, pageId: made.id, title: made.title, state: "idle", at: of.from, notes: false, coming: true), at: 0)
        return made
    }
    func microphone() -> Microphone { SampleMicrophone() }
    func recordingRule(_: String) async throws -> Verdict? { nil }
    func confirmRule(_: String, _: Verdict) async throws -> Verdict? { nil }
    func recordingNotice(_: String) async throws -> String { noticeText(workspace: nil, own: nil, link: nil) }

    func startMeeting() async throws -> MeetingRow {
        let made = try await create(title: "New meeting", words: "")
        let row = MeetingRow(id: UUID().uuidString, pageId: made.id, title: made.title, state: "recording", at: Date(), notes: false)
        met.insert(row, at: 0)
        return row
    }

    /// Nothing leaves the phone, and nothing is kept.
    func listening(_: String) {}
    func keepChunk(_: String, _: Chunk) {}
    func sendChunk(_: String, _: Chunk) async throws {}

    func stopMeeting(_ meeting: String) async throws {
        for i in met.indices where met[i].id == meeting { met[i].state = "ready" }
    }

    func writeNotes(_ meeting: String) async throws {
        guard let i = met.firstIndex(where: { $0.id == meeting }), let page = pages.first(where: { $0.id == met[i].pageId }) else { return }
        try await open(page).editor.typed("first", "These are sample notes: nothing was heard, so there is nothing to write.", at: 0)
        met[i].notes = true
    }

    private var read: Set<String> = []
    private let tasks = Database(id: "tasks", title: "Launch tasks", properties: [
        Property("p1", "Stage", "status", options: [Option("o1", "To do", "gray"), Option("o2", "Doing", "blue"), Option("o3", "Done", "green")]),
        Property("p2", "Due", "date"), Property("p3", "Who", "person"), Property("p4", "Price", "number", format: "currency"),
        Property("p5", "Tags", "multi_select", options: [Option("t1", "Paper", "red"), Option("t2", "Web", "purple")]), Property("p6", "Paid", "checkbox"), Property("p7", "Link", "url"),
    ], views: [DataView("v1", "All", "table"), DataView("v2", "Board", "board"), DataView("v3", "Names", "list", shown: ["p2", "p5"]), DataView("v4", "Month", "calendar"), DataView("v5", "Chart", "chart")])
    private lazy var lines = [
        DataRow(id: "r1", title: "Print the poster", values: ["p1": .words("o2"), "p2": .day(isoDay(Date()), until: nil), "p3": .many([ada.id]), "p4": .number(240), "p5": .many(["t1"])]),
        DataRow(id: "r2", title: "Write the page", values: ["p1": .words("o1"), "p2": .day(isoDay(Self.back(-72)), until: nil), "p3": .many([grace.id]), "p5": .many(["t2"])]),
        DataRow(id: "r3", title: "Pick the name", values: ["p1": .words("o3"), "p6": .flag(true)]),
    ]

    func database(_: String) async throws -> Database { tasks }
    func rows(_: String, _: DataView, from _: String?, _ days: Within?) async throws -> Rows { Rows(rows: lines.filter { days == nil || $0.values[days!.property] != nil }, next: nil) }
    func setValue(_ row: String, _ property: Property, _ value: Value?) async throws { if let i = lines.firstIndex(where: { $0.id == row }) { lines[i].values[property.id] = value } }
    func addRow(_: String, _ title: String, _ values: [String: Value]) async throws { lines.append(DataRow(id: UUID().uuidString, title: title, values: values)) }

    private var doors: [String: Access] = [:]
    private var open: Set<String> = []

    func access(_ page: String) async throws -> Access { doors[page] ?? Access(canShare: true, closed: false, grants: [Grant("own", .member(ada.id), .full)]) }

    func share(_ page: String, _ change: Change) async throws {
        var now = try await access(page)
        switch change {
        case .close: now.closed = true
        case .open:
            now.closed = false
            now.grants.removeAll { $0.who == .everyone }
        case let .take(id): now.grants.removeAll { $0.id == id }
        case let .give(who, role):
            now.grants.removeAll { $0.who == who }
            now.grants.append(Grant(UUID().uuidString, who, role))
        }
        doors[page] = now
    }

    /// Nothing goes on the web from here: the address is an example.
    func published(_ page: String) async throws -> String? { open.contains(page) ? "https://example.com/s/sample" : nil }
    func publish(_ page: String, _ on: Bool) async throws { if on { open.insert(page) } else { open.remove(page) } }
    func address(_: String) -> String? { nil }

    private let ada = Person(id: "usr_" + String(repeating: "a", count: 32), name: "Ada Example", email: "ada@example.com")
    private let grace = Person(id: "usr_" + String(repeating: "b", count: 32), name: "Grace Example", email: "grace@example.com")
    private lazy var said = ["onboarding": [Discussion(id: "c1", block: "first", resolved: false, comments: [
        Comment(id: "c1", author: grace.id, body: "@[\(ada.id)] can you look at the second step?", at: Self.back(0.7)),
    ])]]

    func people() async throws -> [Person] { [ada, grace] }
    func comments(_ page: String) async throws -> [Discussion] { said[page] ?? [] }

    func comment(_ page: String, on block: String, _ words: String, answers: String?) async throws {
        let made = Comment(id: UUID().uuidString, author: ada.id, body: words, at: Date())
        var all = said[page] ?? []
        if let i = all.firstIndex(where: { $0.id == answers }) {
            all[i].comments.append(made)
            all[i].count += 1
        } else { all.append(Discussion(id: made.id, block: block, resolved: false, comments: [made])) }
        said[page] = all
    }

    func resolve(_ page: String, _ discussion: String, _ on: Bool) async throws {
        guard var all = said[page], let i = all.firstIndex(where: { $0.id == discussion }) else { return }
        all[i].resolved = on
        said[page] = all
    }

    func readInbox(_ id: String) async throws { read.insert(id) }

    func inbox() async throws -> [InboxRow] {
        [
            InboxRow(id: "i1", pageId: "onboarding", pageTitle: "Onboarding plan", kind: "mention", snippet: "Can you look at the second step?", at: Self.back(0.7), unread: !read.contains("i1"), comment: true),
            InboxRow(id: "i2", pageId: "budget", pageTitle: "Budget, second draft", kind: "reply", snippet: "Changed, thank you.", at: Self.back(30), unread: false),
        ]
    }

    func search(_ words: String) async throws -> [Hit] {
        pages.filter { $0.title.localizedCaseInsensitiveContains(words.trimmingCharacters(in: .whitespaces)) }.map { Hit(page: $0, snippet: "") }
    }

    func create(title: String, words: String) async throws -> PageRow {
        let made = PageRow(id: UUID().uuidString, title: title.isEmpty ? "Untitled" : title, icon: nil, updatedAt: Date())
        pages.insert(made, at: 0)
        if !words.isEmpty { try await open(made).editor.typed("first", words, at: words.utf16.count) }
        return made
    }

    func favorite(_ page: String, _ on: Bool) async throws {
        if on { starred.insert(page) } else { starred.remove(page) }
    }

    func trash(_ page: String) async throws {
        gone[page] = pages.first { $0.id == page }
        pages.removeAll { $0.id == page }
    }

    func restore(_ page: String) async throws {
        guard let back = gone.removeValue(forKey: page) else { return }
        pages = (pages + [back]).sorted { $0.updatedAt > $1.updatedAt }
    }

    func open(_ page: PageRow) async throws -> EditorModel {
        if let model = opened[page.id] { return model }
        let state = page.id == Self.every ? fixtures.documents[0].state : Data(base64Encoded: Self.empty)!
        let model = EditorModel(try PageDoc.open(state: state, schemaVersion: fixtures.schemaVersion), home: nil)
        opened[page.id] = model
        return model
    }

    private struct Chat {
        let row: ChatRow
        var talks: [Talk]
        let page: String?
    }

    private var asked: [Chat] = []

    private func index(_ id: String) -> Int { asked.firstIndex { $0.row.id == id }! }

    func chats() async throws -> [ChatRow] { asked.map(\.row) }
    func chat(_ id: String) async throws -> [Talk] { asked[index(id)].talks }

    func ask(_ chat: String?, _ words: String, page: String?) async throws -> Asked {
        let id = chat ?? UUID().uuidString
        if chat == nil { asked.insert(Chat(row: ChatRow(id: id, title: words, at: Date()), talks: [], page: page), at: 0) }
        let question = Talk(id: UUID().uuidString, mine: true, words: words, going: .done)
        let answer = Talk(id: UUID().uuidString, mine: false, words: "", going: .running)
        asked[index(id)].talks += [question, answer]
        return Asked(chat: id, question: question, answer: answer)
    }

    /// No one is asked: it compares the question with the titles, and says so.
    func follow(_ chat: String, _ say: (Live) -> Void) async throws {
        func keep(_ talk: Talk) {
            let i = index(chat)
            asked[i].talks[asked[i].talks.count - 1] = talk
        }
        var answer = asked[index(chat)].talks.last!
        answer.looking = "Looking at the titles"
        keep(answer)
        say(.whole(answer))
        try await Task.sleep(for: .milliseconds(300))
        let of = asked[index(chat)]
        let question = of.talks[of.talks.count - 2].words.lowercased().split { !$0.isLetter && !$0.isNumber }.filter { $0.count > 3 }
        let fit = pages.filter { page in of.page.map { $0 == page.id } ?? question.contains { page.title.lowercased().contains($0) } }
        let words = fit.isEmpty
            ? "These are sample pages, so I only look at titles. None fits your question."
            : "These are sample pages, so I only look at titles. This fits:\n\n" + fit.enumerated().map { "- **\($1.title)** [\($0 + 1)]" }.joined(separator: "\n")
        answer.looking = nil
        for word in words.split(separator: " ", omittingEmptySubsequences: false) {
            guard asked[index(chat)].talks.last?.going == .running else { return }
            let more = (answer.words.isEmpty ? "" : " ") + String(word)
            answer.words += more
            answer.open = true
            keep(answer)
            say(.more(id: answer.id, words: more))
            try await Task.sleep(for: .milliseconds(40))
        }
        answer = Talk(id: answer.id, mine: false, words: words, going: .done, found: fit.enumerated().map { Found(n: $0 + 1, pageId: $1.id, title: $1.title) })
        keep(answer)
        say(.whole(answer))
    }

    func stop(_ chat: String) async throws {
        let i = index(chat)
        guard var last = asked[i].talks.last else { return }
        (last.going, last.looking) = (.stopped, nil)
        asked[i].talks[asked[i].talks.count - 1] = last
    }
}
