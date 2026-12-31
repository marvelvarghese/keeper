import Foundation
import KeeperDocument
import KeeperEditor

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
    let state: String
    let at: Date
    let notes: Bool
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
}

struct Hit: Identifiable {
    let page: PageRow
    let snippet: String
    var id: String { page.id }
}

/// Where the app's pages come from: Keeper's test copy, or a sample that stays on the phone. Android's is `Source.kt`.
@MainActor
protocol Source: AnyObject {
    var account: Account { get }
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
}

/// Invented pages, to try the app without an account. What is written stays until the app closes.
@MainActor
final class Sample: Source {
    let account = Account(workspace: "Example workspace", displayName: "Ada Example")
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
    }

    private static func back(_ hours: Double) -> Date { Date().addingTimeInterval(-hours * 3600) }

    func library() async throws -> [PageRow] { pages }
    func favorites() async throws -> [PageRow] { pages.filter { starred.contains($0.id) } }

    func meetings() async throws -> [MeetingRow] {
        [
            MeetingRow(id: "m1", pageId: "weekly", title: "Weekly review", state: "ready", at: Self.back(2), notes: true),
            MeetingRow(id: "m2", pageId: "research", title: "Call with a customer", state: "ready", at: Self.back(27), notes: false),
            MeetingRow(id: "m3", pageId: "onboarding", title: "Planning", state: "ready", at: Self.back(24 * 4), notes: true),
        ]
    }

    func inbox() async throws -> [InboxRow] {
        [
            InboxRow(id: "i1", pageId: "onboarding", pageTitle: "Onboarding plan", kind: "mention", snippet: "Can you look at the second step?", at: Self.back(0.7), unread: true),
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
}
