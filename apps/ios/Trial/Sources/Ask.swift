import KeeperFrame
import SwiftUI

/// One conversation with the notes, and the ones before it. Android's is `Ask.kt`.
@MainActor @Observable
final class Asking {
    @ObservationIgnored private let source: Source
    @ObservationIgnored private var chat: String?
    @ObservationIgnored private var following: Task<Void, Never>?
    let earlier: Shelf<ChatRow>
    private(set) var talks: [Talk] = []
    /// The page it is about, when it is about one.
    private(set) var about: String?
    /// On its way to the server.
    private(set) var sending: String?
    private(set) var problem: String?
    /// Words that were not taken are still the person's.
    private(set) var unsent = ""

    init(_ source: Source) {
        self.source = source
        earlier = Shelf { try await source.chats() }
    }

    var running: Bool { talks.last?.going == .running }
    var empty: Bool { talks.isEmpty && sending == nil }

    func fresh() {
        following?.cancel()
        (chat, talks, about, sending, problem) = (nil, [], nil, nil, nil)
    }

    /// `about`: a new conversation about that page. Without one, this conversation goes on.
    func ask(_ words: String, about page: PageRow? = nil) {
        if sending != nil || running && page == nil {
            unsent = words
            problem = notTaken("chat_busy")
            return
        }
        if let page {
            fresh()
            about = page.title
        }
        (problem, unsent, sending) = (nil, "", words)
        following = Task {
            do {
                let asked = try await source.ask(chat, words, page: page?.id)
                guard !Task.isCancelled else { return }
                chat = asked.chat
                talks += [asked.question, asked.answer]
                sending = nil
                Task { await earlier.load() }
                await follow(asked.chat)
            } catch {
                guard !Task.isCancelled else { return }
                (sending, unsent) = (nil, words)
                problem = (error as? ApiError).flatMap { notTaken($0.code) } ?? said(error)
            }
        }
    }

    /// A connection that drops is opened again; what the server kept is read when it says no more.
    private func follow(_ id: String) async {
        for wait in [1, 2, 5, 5, 5, 10] {
            do {
                try await source.follow(id) { event in
                    if !Task.isCancelled { talks = talks.after(event) }
                }
                guard !Task.isCancelled, running else { return ended() }
                let kept = try await source.chat(id)
                guard !Task.isCancelled else { return }
                // An answer still being written is ahead here of what was kept of it.
                if kept.last?.going != .running { talks = kept }
                if !running { return ended() }
            } catch {}
            try? await Task.sleep(for: .seconds(wait))
            if Task.isCancelled { return }
        }
        problem = "The connection was lost. Open this chat again to see the answer."
    }

    private func ended() {
        if !Task.isCancelled { UIAccessibility.post(notification: .announcement, argument: "The answer is there") }
    }

    func open(_ row: ChatRow) {
        fresh()
        (chat, sending) = (row.id, "")
        following = Task {
            do {
                let kept = try await source.chat(row.id)
                guard !Task.isCancelled else { return }
                (talks, sending) = (kept, nil)
                if running { await follow(row.id) }
            } catch {
                guard !Task.isCancelled else { return }
                (sending, problem) = (nil, said(error))
            }
        }
    }

    func stop() {
        guard let id = chat else { return }
        Task {
            do {
                try await source.stop(id)
                let kept = try await source.chat(id)
                if chat == id, kept.last?.going != .running { talks = kept }
            } catch { problem = "It could not be stopped. " + said(error) }
        }
    }
}

private let ideas = ["What did we decide in this week's meetings?", "Which of my tasks are due soon?", "What changed in the last few days?"]

/// Asking everything the person can open. What is typed is typed in the sheet the foot opens.
struct AskScreen: View {
    let app: AppModel
    @Environment(\.openMenu) private var openMenu

    var body: some View {
        let asking = app.asking
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if asking.empty { start(asking) } else { conversation(asking) }
                    Color.clear.frame(height: 90)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            // The question just asked goes to the top, and its answer is written under it.
            .onChange(of: asking.talks.count) { _, count in
                if count > 2, let last = asking.talks.last(where: \.mine) { withAnimation { scroll.scrollTo(last.id, anchor: .top) } }
            }
        }
        .background(Ink.paper)
        .safeAreaInset(edge: .top, spacing: 0) {
            HStack(spacing: 4) {
                IconButton(symbol: "line.3.horizontal", name: "Menu", act: openMenu)
                Text(asking.about.map { "About \($0)" } ?? "").font(.headline).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                if !asking.empty { IconButton(symbol: "plus", name: "New chat") { asking.fresh() } }
            }
            .padding(.horizontal, 6).frame(height: 52).background(Ink.paper)
        }
    }

    @ViewBuilder private func start(_ asking: Asking) -> some View {
        Text("Ask").font(Titles.large).accessibilityAddTraits(.isHeader).padding(.horizontal, 24).padding(.bottom, 8)
        if let problem = asking.problem { Quiet(words: problem) }
        ForEach(ideas, id: \.self) { idea in
            Button { asking.ask(idea) } label: {
                Text(idea).multilineTextAlignment(.leading).padding(.horizontal, 16).padding(.vertical, 13).background(Ink.side, in: RoundedRectangle(cornerRadius: 20))
            }
            .buttonStyle(.plain).padding(.horizontal, 20).padding(.vertical, 5)
        }
        if let earlier = asking.earlier.rows, !earlier.isEmpty {
            Text("Earlier").font(.footnote.weight(.semibold)).foregroundStyle(Ink.quiet).accessibilityAddTraits(.isHeader).padding(EdgeInsets(top: 20, leading: 24, bottom: 4, trailing: 24))
            ForEach(earlier) { row in
                Line(icon: nil, symbol: "bubble.left", title: row.title, more: nil, at: row.at, marked: false) { asking.open(row) }
            }
        }
    }

    @ViewBuilder private func conversation(_ asking: Asking) -> some View {
        ForEach(asking.talks) { talk in
            Group {
                if talk.mine { Question(words: talk.words) } else {
                    Answer(talk: talk, onStop: asking.stop) { app.open(id: $0.pageId, title: $0.title) }
                }
            }
            .id(talk.id)
        }
        if let words = asking.sending {
            if !words.isEmpty { Question(words: words) }
            Busy(words: words.isEmpty ? "Opening" : "Asking")
        }
        if let problem = asking.problem { Quiet(words: problem) }
    }
}

private struct Quiet: View {
    let words: String
    var body: some View { Text(verbatim: words).foregroundStyle(Ink.quiet).padding(.horizontal, 24).padding(.vertical, 12) }
}

private struct Question: View {
    let words: String

    var body: some View {
        Text(verbatim: words).padding(.horizontal, 16).padding(.vertical, 11).background(Ink.shade, in: RoundedRectangle(cornerRadius: 20))
            .frame(maxWidth: .infinity, alignment: .trailing).padding(EdgeInsets(top: 18, leading: 56, bottom: 6, trailing: 20))
    }
}

private struct Busy: View {
    let words: String

    var body: some View {
        HStack(spacing: 10) {
            ProgressView().controlSize(.small).accessibilityHidden(true)
            Text(verbatim: words).font(.subheadline).foregroundStyle(Ink.quiet)
        }
        .padding(.horizontal, 24).padding(.vertical, 10)
    }
}

private struct Answer: View {
    let talk: Talk
    let onStop: () -> Void
    let onSource: (Found) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(paragraphs(talk.words).enumerated()), id: \.offset) { _, para in paragraph(para) }
            if talk.going == .running {
                HStack {
                    Busy(words: talk.looking ?? (talk.words.isEmpty ? "Thinking" : "Writing"))
                    Spacer()
                    Button("Stop", action: onStop).bold().frame(minWidth: 44, minHeight: 44).padding(.trailing, 20)
                }
            }
            if talk.going == .stopped { Quiet(words: "Stopped.") }
            if talk.going == .failed { Quiet(words: endedEarly(talk.error)) }
            if talk.proposes { Quiet(words: "It suggests a change to your notes. Nothing is changed until you look at it and apply it, on the website for now.") }
            ForEach(talk.found, id: \.n) { one in
                Button { onSource(one) } label: {
                    HStack(spacing: 10) {
                        Text(verbatim: "\(one.n)").font(.footnote.bold()).foregroundStyle(link).frame(minWidth: 18, alignment: .leading)
                        Text(verbatim: one.label).font(.subheadline.weight(.semibold)).lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 24).frame(minHeight: 48).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityIdentifier("source-\(one.n)")
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private func paragraph(_ para: Para) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            switch para.shape {
            case .bullet: Text(verbatim: "•").frame(width: 18, alignment: .leading)
            case .number: Text(verbatim: "\(para.number).").frame(minWidth: 26, alignment: .leading)
            default: EmptyView()
            }
            switch para.shape {
            case .heading: Text(verbatim: para.pieces.map(\.text).joined()).font(Titles.small).padding(.top, 6).accessibilityAddTraits(.isHeader)
            case .code:
                ScrollView(.horizontal, showsIndicators: false) { Text(verbatim: para.pieces[0].text).font(.footnote.monospaced()).padding(14) }
                    .frame(maxWidth: .infinity, alignment: .leading).background(Ink.shade, in: RoundedRectangle(cornerRadius: 12))
            case .quote:
                written(para.pieces).lineSpacing(5).padding(.leading, 15).overlay(alignment: .leading) { Rectangle().fill(Ink.quiet).frame(width: 3) }
            default: written(para.pieces).lineSpacing(5)
            }
        }
        .padding(EdgeInsets(top: 5, leading: 24 + 18 * CGFloat(para.depth), bottom: 5, trailing: 24))
    }

    /// Word for word: nothing in an answer is read as a link, or can be pressed.
    private func written(_ pieces: [Piece]) -> Text {
        pieces.reduce(Text(verbatim: "")) { all, piece in
            if piece.source { return all + Text(verbatim: "\u{A0}\(piece.text)").font(.footnote.bold()).foregroundColor(link) }
            var words = Text(verbatim: piece.text)
            if piece.code { words = words.font(.callout.monospaced()) }
            if piece.bold { words = words.bold() }
            if piece.italic { words = words.italic() }
            return all + words
        }
    }

    private var link: Color { Ink.link }
}
