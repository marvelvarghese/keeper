import Foundation
import KeeperDocument
import KeeperEditor
import KeeperFrame

enum Screen: String, CaseIterable {
    case home = "Home", meetings = "Meetings", ask = "Ask", pages = "All pages", inbox = "Inbox", settings = "Settings"
    var place: Place? { Place(rawValue: rawValue) }
}

/// A list from the source: the last one stays while a new one is on its way, or when it does not come.
@MainActor @Observable
final class Shelf<Row> {
    var rows: [Row]?
    private(set) var problem: String?
    @ObservationIgnored private let read: () async throws -> [Row]

    init(_ read: @escaping () async throws -> [Row]) { self.read = read }

    func load() async {
        do {
            rows = try await read()
            problem = nil
        } catch { problem = said(error) }
    }
}

func said(_ error: Error) -> String {
    if let error = error as? ApiError {
        if error.code == "sign_in_paused" { return "Too many tries. Wait an hour and try again." }
        return error.message.isEmpty ? "The server said no (\(error.status))." : error.message
    }
    return error is DocError || error is DecodingError ? "This could not be read." : "No connection. Check the internet and try again."
}

struct OpenPage: Identifiable {
    let row: PageRow
    let model: EditorModel
    var id: String { row.id }
}

/// A line at the foot for a moment, with one thing to press.
struct Notice: Identifiable {
    let id = UUID()
    let words: String
    var button: String?
    var act: () -> Void = {}
}

/// Android's is `AppModel.kt`.
@MainActor @Observable
final class AppModel {
    @ObservationIgnored let source: Source
    private(set) var screen = Screen.home
    private(set) var page: OpenPage? { didSet { if page?.id != oldValue?.id { comments.of(page?.id) } } }
    /// The database that is open, under `page` when one of its rows is.
    private(set) var base: Base?
    var writing = false
    var searching = false
    var notice: Notice?
    let library: Shelf<PageRow>
    let favorites: Shelf<PageRow>
    let meetings: Shelf<MeetingRow>
    let inbox: Shelf<InboxRow>
    /// The next meeting, for Home: none or one.
    let ahead: Shelf<Ahead>
    @ObservationIgnored private var lookedAhead = Date.distantPast
    private var before: Reminder?
    @ObservationIgnored private var reminding: Task<Void, Never>?
    let asking: Asking
    /// The sheet to write a question in.
    var wondering = false
    let recording: Recording
    let comments: Comments
    let sharing: Sharing
    /// Words to pass on, on the share sheet.
    var passing: ShareSheet.Words?
    private(set) var composing = false
    let members: Shelf<Member>
    let habits: Shelf<Habits>
    let trashed: Shelf<PageRow>
    @ObservationIgnored private let onLeft: () -> Void
    /// Something done here has not reached the server.
    var unsaved: Bool { source.waiting > 0 }
    /// Writing that the server did not take.
    private(set) var refused: [Refused] = []
    @ObservationIgnored private var syncing = false

    init(_ source: Source, onLeft: @escaping () -> Void = {}) {
        (self.source, self.onLeft) = (source, onLeft)
        library = Shelf { try await source.library() }
        favorites = Shelf { try await source.favorites() }
        meetings = Shelf { try await source.meetings() }
        inbox = Shelf { try await source.inbox() }
        ahead = Shelf { try await source.ahead().map { [$0] } ?? [] }
        members = Shelf { try await source.members() }
        habits = Shelf { [try await source.habits()] }
        trashed = Shelf { try await source.trashed() }
        asking = Asking(source)
        recording = Recording(source)
        comments = Comments(source)
        sharing = Sharing(source)
        recording.onStarted = { [weak self] made in
            // Its page is there to write in while it is recorded.
            self?.attempt {
                guard let self else { return }
                await self.library.load()
                self.open(PageRow(id: made.pageId, title: made.title, icon: nil, updatedAt: made.at))
            }
        }
        recording.onEnded = { [weak self] in self?.follow($0) }
        refresh()
        Task { [weak self] in
            // Often while something waits or there is no connection, seldom otherwise.
            var quiet = 0
            while let source = self?.source, source.reach != .out {
                try? await Task.sleep(for: .seconds(10))
                let away = source.reach == .off
                quiet += 1
                if source.waiting == 0, !away, quiet < 12 { continue }
                quiet = 0
                await self?.catchUp()
                if away, source.reach == .on { self?.refresh() }
            }
        }
    }

    /// What waits here goes to the server, and what is worth having comes.
    private func catchUp() async {
        guard !syncing else { return }
        syncing = true
        defer { syncing = false }
        if let news = await source.sync().first { notice = Notice(words: news) }
        refused = source.refused()
    }

    func forget(_ one: Refused) {
        source.forget(one)
        refused = source.refused()
    }

    func refresh() {
        refused = source.refused()
        Task {
            await library.load()
            await favorites.load()
            await catchUp()
        }
        Task { await meetings.load() }
        Task { await inbox.load() }
        Task { await asking.earlier.load() }
        // The calendar is somebody else's: not asked each time Home is opened.
        if screen == .home, Date().timeIntervalSince(lookedAhead) > 60 {
            lookedAhead = Date()
            Task { await ahead.load() }
        }
        guard screen == .settings else { return }
        Task { await members.load() }
        Task { await habits.load() }
        Task { await trashed.load() }
    }

    func go(_ to: Screen) {
        (page, base) = (nil, nil)
        screen = to
        refresh()
    }

    func open(_ row: PageRow) {
        if row.kind == "database" { return (page, base, searching) = (nil, Base(source, row), false) }
        attempt {
            self.page = try await self.opened(row)
            self.searching = false
        }
    }

    /// What the inbox tells of is read then; one that was said in a comment shows the comments.
    func open(_ row: InboxRow) {
        attempt {
            let of = self.library.rows?.first { $0.id == row.pageId } ?? PageRow(id: row.pageId, title: row.pageTitle, icon: nil, updatedAt: row.at)
            self.page = try await self.opened(of)
            if row.comment { self.comments.show() }
            if row.unread {
                try await self.source.readInbox(row.id)
                await self.inbox.load()
            }
        }
    }

    func open(_ row: BriefRow) { if let page = row.page { open(id: page, title: row.title) } }

    func open(id: String, title: String) {
        open(library.rows?.first { $0.id == id } ?? PageRow(id: id, title: title, icon: nil, updatedAt: Date()))
    }

    /// The page to write in at the next meeting.
    func open(_ next: Ahead) {
        attempt {
            let row = try await self.source.notepad(next.meeting)
            await self.meetings.load()
            self.page = try await self.opened(row)
            await self.library.load()
        }
    }

    /// What the open page has above its own words: what was left open for its meeting, until that is recorded.
    var reminder: [BriefGroup] {
        guard let page, let before, before.page == page.id, meetings.rows?.contains(where: { $0.pageId == page.id && $0.coming }) == true else { return [] }
        return before.brief.whole(now: Date())
    }

    /// It may take the server a moment to read the notes: what is there is shown, and asked for again.
    private func remind(_ page: String) {
        reminding?.cancel()
        before = nil
        reminding = Task { [weak self] in
            if self?.meetings.rows == nil { await self?.meetings.load() }
            guard let of = self?.meetings.rows?.first(where: { $0.pageId == page && $0.coming }) else { return }
            for _ in 0 ..< 10 {
                guard let brief = try? await self?.source.brief(of), !Task.isCancelled else { return }
                self?.before = Reminder(page: page, brief: brief)
                guard brief.writing == true else { return }
                try? await Task.sleep(for: .seconds(3))
                if Task.isCancelled { return }
            }
        }
    }

    /// From a row's page back to its database.
    func back() {
        page = nil
        base?.load()
        refresh()
    }

    func newPage() {
        attempt {
            let made = try await self.source.create(title: "", words: "")
            await self.library.load()
            self.page = try await self.opened(made)
        }
    }

    /// What was written in the box, as a page of its own.
    func save(_ text: String) {
        writing = false
        let (title, words) = note(of: text)
        guard !title.isEmpty else { return }
        attempt {
            let made = try await self.source.create(title: title, words: words)
            await self.library.load()
            self.notice = Notice(words: "Saved as a new page", button: "Open") { self.open(made) }
            await self.catchUp()
        }
    }

    /// From a page, a question is about that page, in a conversation of its own.
    func ask(_ text: String) {
        wondering = false
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        asking.ask(words, about: page?.row)
        (page, base) = (nil, nil)
        screen = .ask
    }

    /// The meeting of the page that is open, when its notes are still to be written.
    var unwritten: MeetingRow? { page.flatMap { open in meetings.rows?.first { $0.pageId == open.id && $0.waits } } }

    func writeNotes(_ of: MeetingRow) {
        guard !composing else { return }
        composing = true
        attempt {
            defer { self.composing = false }
            try await self.source.writeNotes(of.id)
            await self.meetings.load()
            if let page = self.page, page.id == of.pageId { try await page.model.refresh() }
        }
    }

    func tellOthers() {
        attempt { if let words = try await self.recording.notice() { self.passing = ShareSheet.Words(text: words) } }
    }

    /// After Stop the server writes out what was said: its row changes when that is done.
    private func follow(_ meeting: MeetingRow) {
        attempt {
            await self.meetings.load()
            self.notice = Notice(words: "The recording is saved. It is being written out.")
            for _ in 0 ..< 60 {
                let now = try await self.source.meeting(meeting.id)
                if now.state != "transcribing", now.state != "recording" { return await self.meetings.load() }
                try await Task.sleep(for: .seconds(10))
            }
        }
    }

    func call(_ name: String) {
        attempt {
            let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
            try await self.source.rename(name.isEmpty ? nil : String(name.prefix(100)))
            await self.members.load()
        }
    }

    /// Shown at once; when the server says no, what it has comes back.
    func keep(_ now: Habits) {
        habits.rows = [now]
        attempt {
            do { try await self.source.keep(now) } catch {
                await self.habits.load()
                throw error
            }
            await self.habits.load()
        }
    }

    func restore(_ row: PageRow) {
        attempt {
            try await self.source.restore(row.id)
            await self.trashed.load()
            await self.library.load()
            self.notice = Notice(words: "Put back")
        }
    }

    func leave() {
        guard recording.phase == .idle else { return notice = Notice(words: "Stop the recording first") }
        // Gone from the phone whether or not the server hears of it.
        Task {
            try? await source.signOut()
            onLeft()
        }
    }

    private func opened(_ row: PageRow) async throws -> OpenPage {
        let model = try await source.open(row)
        remind(row.id)
        return OpenPage(row: row, model: model)
    }

    func isFavorite(_ row: PageRow) -> Bool { favorites.rows?.contains { $0.id == row.id } ?? false }

    func favorite(_ row: PageRow, _ on: Bool) {
        attempt {
            try await self.source.favorite(row.id, on)
            await self.favorites.load()
        }
    }

    func trash(_ row: PageRow) {
        attempt {
            try await self.source.trash(row.id)
            self.library.rows?.removeAll { $0.id == row.id }
            await self.favorites.load()
            self.notice = Notice(words: "Moved to the trash", button: "Undo") {
                self.attempt {
                    try await self.source.restore(row.id)
                    await self.library.load()
                }
            }
        }
    }

    private func attempt(_ work: @escaping () async throws -> Void) {
        Task {
            do { try await work() } catch { notice = Notice(words: said(error)) }
        }
    }
}
