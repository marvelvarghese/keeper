import KeeperFrame
import SwiftUI

/// What each of the app's places shows, under the button for the side menu.
struct PlaceScreen: View {
    let app: AppModel
    @Environment(\.openMenu) private var openMenu

    var body: some View {
        List {
            switch app.screen {
            case .home: home
            case .pages: pages
            case .meetings: meetings
            case .inbox: inbox
            case .settings:
                title("Settings")
                SettingsRows(app: app)
            case .ask: EmptyView()
            }
            Color.clear.frame(height: 90).plain()
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 0)
        .scrollContentBackground(.hidden)
        .background(Ink.paper)
        .id(app.screen)
        .safeAreaInset(edge: .top, spacing: 0) {
            HStack {
                IconButton(symbol: "line.3.horizontal", name: "Menu", act: openMenu)
                Spacer()
                // All that says there is no connection: the app goes on with what is on the phone.
                if app.source.reach == .off { Image(systemName: "icloud.slash").foregroundStyle(Ink.quiet).padding(.trailing, 14).accessibilityLabel("No connection") }
            }
            .padding(.leading, 6).frame(minHeight: 52).background(Ink.paper)
        }
        .refreshable { app.refresh() }
    }

    @ViewBuilder private var home: some View {
        let who = app.source.account
        title(greeting(hour: Calendar.current.component(.hour, from: Date()), displayName: who.displayName, email: who.email), above: Date().formatted(.dateTime.weekday(.wide).month(.wide).day().locale(Locale(identifier: "en_US"))))
        if let next = app.ahead.rows?.first, next.shows {
            section("Next meeting")
            Line(icon: nil, symbol: "calendar", title: next.meeting.title, more: "\(comingWhen(next.meeting.from, now: Date())) · \(othersWords(next.meeting.others))", at: nil, marked: false) { app.open(next) }.plain()
            if !next.open.isEmpty { BriefGroups(groups: next.open) { app.open($0) }.padding(.leading, 60).padding(.trailing, 24).plain() }
        }
        let waiting = (app.meetings.rows ?? []).filter(\.waits)
        if !waiting.isEmpty {
            section("Waiting for notes")
            ForEach(waiting) { meeting($0) }
        }
        section("Recent pages")
        state(app.library, empty: "Nothing here yet. Write something below.")
        ForEach((app.library.rows ?? []).prefix(8)) { page($0) }
    }

    @ViewBuilder private var pages: some View {
        title("All pages")
        state(app.library, empty: "No pages yet.")
        ForEach(byDay(app.library.rows ?? [], now: Date()) { $0.updatedAt }, id: \.day) { group in
            section(group.day)
            ForEach(group.rows) { row in
                let starred = app.isFavorite(row)
                page(row).swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    Button("Trash", systemImage: "trash", role: .destructive) { app.trash(row) }
                    Button(starred ? "Remove" : "Favorite", systemImage: starred ? "star.slash" : "star") { app.favorite(row, !starred) }.tint(Color(uiColor: Ink.colour(0x5C5A72)))
                }
            }
        }
    }

    @ViewBuilder private var meetings: some View {
        title("Meetings")
        state(app.meetings, empty: "No meetings yet.")
        ForEach(byDay(app.meetings.rows ?? [], now: Date()) { $0.at }, id: \.day) { group in
            section(group.day)
            ForEach(group.rows) { meeting($0) }
        }
    }

    @ViewBuilder private var inbox: some View {
        title("Inbox")
        state(app.inbox, empty: "Nothing new.")
        ForEach(app.inbox.rows ?? []) { row in
            let what = ["mention": "Mentioned you", "comment": "Mentioned you in a comment", "reply": "Replied to you", "reminder": "Reminder"][row.kind] ?? "Automation"
            Line(icon: nil, symbol: "tray", title: row.pageTitle, more: row.snippet.isEmpty ? what : "\(what): \(row.snippet)", at: row.at, marked: row.unread) { app.open(row) }.plain()
        }
    }

    private func title(_ words: String, above: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if let above { Text(above).font(.subheadline).foregroundStyle(Ink.quiet) }
            Text(words).font(Titles.large).accessibilityAddTraits(.isHeader)
        }
        .padding(.horizontal, 24).padding(.bottom, 8).plain()
    }

    private func section(_ words: String) -> some View {
        Text(words).font(.footnote.weight(.semibold)).foregroundStyle(Ink.quiet).accessibilityAddTraits(.isHeader)
            .padding(EdgeInsets(top: 20, leading: 24, bottom: 4, trailing: 24)).plain()
    }

    private func quiet(_ words: String) -> some View { Text(words).foregroundStyle(Ink.quiet).padding(.horizontal, 24).padding(.vertical, 12).plain() }

    /// Loading, failed or empty.
    @ViewBuilder private func state<Row>(_ shelf: Shelf<Row>, empty: String) -> some View {
        if let problem = shelf.problem {
            quiet(problem)
        } else if shelf.rows == nil {
            ForEach(0 ..< 5, id: \.self) { _ in
                Capsule().fill(Ink.shade).frame(height: 14).padding(.leading, 60).padding(.trailing, 90).frame(height: 60).plain().accessibilityHidden(true)
            }
        } else if shelf.rows?.isEmpty == true {
            quiet(empty)
        }
    }

    private func page(_ row: PageRow) -> some View {
        Line(icon: row.icon, symbol: "doc.text", title: row.title, more: row.under, at: row.updatedAt, marked: false) { app.open(row) }.plain()
    }

    private func meeting(_ row: MeetingRow) -> some View {
        let state = switch row.state {
        case "recording": "Recording"
        case "transcribing": "Being written out"
        case "failed": "Could not be written out"
        case "ready": row.notes ? "Notes ready" : "Waiting for notes"
        default: "Not recorded"
        }
        return Line(icon: nil, symbol: "waveform", title: row.title, more: state, at: row.at, marked: row.waits) { app.open(id: row.pageId, title: row.title) }.plain()
    }
}

extension View {
    /// A list's row without the list's own margins and lines.
    func plain() -> some View {
        frame(maxWidth: .infinity, alignment: .leading).listRowInsets(EdgeInsets()).listRowSeparator(.hidden).listRowBackground(Ink.paper)
    }
}

struct Line: View {
    let icon: String?
    let symbol: String
    let title: String
    let more: String?
    let at: Date?
    let marked: Bool
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            HStack(spacing: 12) {
                Group { if let icon { Text(icon) } else { Image(systemName: symbol).foregroundStyle(Ink.quiet) } }.frame(width: 24).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.callout.weight(.semibold)).lineLimit(1)
                    Text([more, at.map { ago($0, now: Date()) }].compactMap { $0 }.joined(separator: " · ")).font(.footnote).foregroundStyle(Ink.quiet).lineLimit(1)
                }
                Spacer(minLength: 0)
                if marked { Circle().fill(Ink.mark).frame(width: 9, height: 9) }
            }
            .padding(.horizontal, 24).padding(.vertical, 8).frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Search over everything, from the side menu.
struct SearchScreen: View {
    let app: AppModel
    @State private var words = ""
    @State private var hits: [Hit]?
    @State private var problem: String?
    @FocusState private var typing: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                IconButton(symbol: "chevron.left", name: "Back") { app.searching = false }
                TextField("Search", text: $words).focused($typing).autocorrectionDisabled().submitLabel(.search)
                    .padding(.horizontal, 18).frame(height: 46).background(Ink.shade, in: Capsule())
            }
            .padding(.leading, 6).padding(.trailing, 14).frame(height: 62)
            List {
                if let problem { Text(problem).foregroundStyle(Ink.quiet).padding(24).plain() }
                if let hits {
                    if hits.isEmpty { Text("Nothing with these words.").foregroundStyle(Ink.quiet).padding(24).plain() }
                    ForEach(hits) { hit in
                        Line(icon: hit.page.icon, symbol: "doc.text", title: hit.page.title, more: hit.snippet.isEmpty ? hit.page.under : hit.snippet, at: hit.page.updatedAt, marked: false) { app.open(hit.page) }.plain()
                    }
                } else {
                    ForEach((app.library.rows ?? []).prefix(8)) { row in
                        Line(icon: row.icon, symbol: "doc.text", title: row.title, more: row.under, at: row.updatedAt, marked: false) { app.open(row) }.plain()
                    }
                }
            }
            .listStyle(.plain).environment(\.defaultMinListRowHeight, 0)
            .accessibilityIdentifier("found")
        }
        .background(Ink.paper)
        .onAppear { typing = true }
        .task(id: words) {
            guard !words.trimmingCharacters(in: .whitespaces).isEmpty else { return hits = nil }
            do {
                try await Task.sleep(for: .milliseconds(250))
                hits = try await app.source.search(words)
                problem = nil
            } catch { if !Task.isCancelled { problem = said(error) } }
        }
    }
}

/// What the box at the foot opens: a note that becomes a page, or a question, as large as it needs.
struct NoteSheet: View {
    let words: String
    let button: String
    var start = ""
    let onSave: (String) -> Void
    @State private var text = ""
    @FocusState private var typing: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Button("Cancel") { dismiss() }
                Spacer()
                Button(button) { onSave(text) }.bold().disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .frame(minHeight: 44)
            TextEditor(text: $text).focused($typing).font(.title3).scrollContentBackground(.hidden).accessibilityLabel(words).accessibilityIdentifier("note")
                .overlay(alignment: .topLeading) {
                    if text.isEmpty { Text(words).font(.title3).foregroundStyle(Ink.quiet).padding(.horizontal, 5).padding(.vertical, 8).allowsHitTesting(false).accessibilityHidden(true) }
                }
        }
        .padding(.horizontal, 18).padding(.top, 10)
        .foregroundStyle(Ink.ink).tint(Ink.ink)
        .background(Ink.paper)
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(!text.isEmpty)
        .onAppear { (text, typing) = (start, true) }
    }
}
