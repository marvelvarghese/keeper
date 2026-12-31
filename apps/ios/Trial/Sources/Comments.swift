import KeeperEditor
import KeeperFrame
import SwiftUI

/// What is said beside the page that is open. Android's is `Comments.kt`.
@MainActor @Observable
final class Comments {
    private(set) var all: [Discussion] = []
    private(set) var people: [Person] = []
    private(set) var problem: String?
    private(set) var sending = false
    /// The sheet is there.
    var shown = false
    var resolved = false
    /// What the next one is on, or the discussion that it answers.
    private(set) var block: String?
    var answers: Discussion?
    @ObservationIgnored private var page: String?
    @ObservationIgnored private let source: Source

    init(_ source: Source) { self.source = source }

    var open: Int { all.count { !$0.resolved } }

    func of(_ page: String?) {
        self.page = page
        (all, problem, shown) = ([], nil, false)
        if page != nil { Task { await load() } }
    }

    /// `on`: the block to say something about.
    func show(on: String? = nil) { (block, answers, resolved, shown) = (on, nil, false, true) }

    func load() async {
        guard let of = page else { return }
        do {
            let now = try await source.comments(of)
            if of == page { all = now }
            if people.isEmpty { people = try await source.people() }
            problem = nil
        } catch is CancellationError {} catch { problem = said(error) }
    }

    private func change(_ work: @escaping (String) async throws -> Void) {
        guard let of = page, !sending else { return }
        sending = true
        Task {
            do {
                try await work(of)
                await load()
            } catch { problem = said(error) }
            sending = false
        }
    }

    /// `done` once it was taken: until then the words are still in the box.
    func say(_ words: String, first: String, done: @escaping () -> Void) {
        let (to, block) = (answers, block)
        change {
            try await self.source.comment($0, on: to?.block ?? block ?? first, words, answers: to?.id)
            (self.answers, self.resolved) = (nil, false)
            done()
        }
    }

    func resolve(_ one: Discussion, _ on: Bool) { change { try await self.source.resolve($0, one.id, on) } }
}

/// Over the page: what was said, and a box to say something.
struct CommentsSheet: View {
    let app: AppModel
    @Bindable var comments: Comments
    let model: EditorModel
    @State private var text = ""
    @State private var picked: [Person] = []

    var body: some View {
        let rows = inOrder(comments.all.filter { $0.resolved == comments.resolved }, model.blocks.map(\.id))
        VStack(spacing: 0) {
            HStack {
                Text("Comments").font(Titles.small).accessibilityAddTraits(.isHeader)
                Spacer()
                Button(comments.resolved ? "Show open" : "Show resolved") { comments.resolved.toggle() }
                Button("Done") { comments.shown = false }.bold().padding(.leading, 8)
            }
            .frame(minHeight: 44).padding(.horizontal, 22).padding(.top, 12)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 20) {
                    if rows.isEmpty { Text(comments.resolved ? "Nothing resolved yet." : "No comments yet.").foregroundStyle(Ink.quiet) }
                    ForEach(rows) { discussion($0) }
                    if let problem = comments.problem { Text(problem).foregroundStyle(.red) }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(22)
            }
            .scrollDismissesKeyboard(.interactively)
            box
        }
        .foregroundStyle(Ink.ink).tint(Ink.ink).background(Ink.paper)
        .presentationDetents([.medium, .large])
        .task {
            while !Task.isCancelled {
                await comments.load()
                try? await Task.sleep(for: .seconds(30))
            }
        }
    }

    private func name(_ id: String) -> String { comments.people.first { $0.id == id }?.name ?? "Someone" }

    private func words(of block: String?) -> String? {
        model.blocks.first { $0.id == block }.map { $0.words.trimmingCharacters(in: .whitespaces).isEmpty ? "an empty line" : $0.words }
    }

    private func discussion(_ one: Discussion) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(words(of: one.block).map { "On: \($0)" } ?? "On something that is no longer in the page").font(.subheadline).foregroundStyle(Ink.quiet).lineLimit(1)
            ForEach(one.comments) { comment in
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 8) {
                        Text(comment.byAgent ? "An agent" : name(comment.author)).font(.subheadline.weight(.semibold))
                        Text(ago(comment.at, now: Date())).font(.subheadline).foregroundStyle(Ink.quiet)
                    }
                    if comment.deleted { Text("Deleted").foregroundStyle(Ink.quiet) } else {
                        Text(spoken(comment.body, people: comments.people, pages: Dictionary((app.library.rows ?? []).map { ($0.id, $0.title) }) { first, _ in first }))
                    }
                }
            }
            if one.count > one.comments.count { Text("\(one.count - one.comments.count) more on the web").font(.subheadline).foregroundStyle(Ink.quiet) }
            HStack(spacing: 18) {
                if !one.resolved { Button("Reply") { comments.answers = one } }
                Button(one.resolved ? "Open again" : "Resolve") { comments.resolve(one, !one.resolved) }.disabled(comments.sending)
            }
            .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
        }
    }

    private var box: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let typed = naming(text) {
                ForEach(fitting(comments.people, typed)) { one in
                    Button(one.name) {
                        text = named(text, one)
                        picked.append(one)
                    }
                    .bold().frame(minHeight: 44).accessibilityIdentifier("name-\(one.name)")
                }
            }
            HStack {
                Text(comments.answers.map { "Answering \($0.comments.first.map { name($0.author) } ?? "someone")" } ?? "On: \(words(of: comments.block ?? model.blocks.first?.id) ?? "the page")")
                    .font(.subheadline).foregroundStyle(Ink.quiet).lineLimit(1)
                Spacer()
                if comments.answers != nil { Button("Cancel") { comments.answers = nil }.font(.subheadline) }
            }
            HStack(alignment: .bottom) {
                TextField("Write a comment", text: $text, axis: .vertical).lineLimit(1 ... 5).padding(.vertical, 10).accessibilityIdentifier("comment")
                Button("Send") {
                    guard let first = model.blocks.first?.id else { return }
                    comments.say(addressed(text, picked), first: first) { (text, picked) = ("", []) }
                }
                .bold().frame(minWidth: 52, minHeight: 44)
                .disabled(comments.sending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(.horizontal, 22).padding(.vertical, 8).background(Ink.shade)
    }
}
