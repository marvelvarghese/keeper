import Foundation
import KeeperDocument
import KeeperEditor

/// The version of the blocks this app was built for: what `native/keeper-doc` says.
let schemaVersion = 9

enum Saved: String {
    case here = "Sample", saving = "Saving", yes = "Saved", offline = "Kept on this phone", readOnly = "Read only"
}

/// Where a page goes when it changes: this phone, then the server. None for the sample, which only stays while the app is open.
@MainActor
struct Home {
    let api: KeeperApi
    let page: String
    let title: String
    let version: Int
    let seen: String
    var opened = milliseconds()

    /// `sent`: what the server is known to have.
    func keep(_ state: Data, sent: Data, unsent: Bool) {
        api.keep(KeptPage(id: page, title: title, state: state, sent: sent, version: version, seen: seen, opened: opened, unsent: unsent))
    }
}

/// Where the person is writing.
struct Writing: Equatable {
    let block: String
    let from: Int
    let until: Int
}

@MainActor @Observable
final class EditorModel {
    let editor: Editor
    private(set) var blocks: [Block]
    /// Asked for while no field has it, and not yet given: the field that takes it calls `took`.
    private(set) var caret: Caret?
    private(set) var canUndo = false
    private(set) var canRedo = false
    private(set) var saved: Saved
    var writing: Writing?

    /// Which field each block is written in, and back; one that is not here has the field of its own name.
    private var views: [String: String] = [:]
    @ObservationIgnored private var held: [String: String] = [:]
    /// The field with the caret.
    @ObservationIgnored weak var focus: BlockText.Coordinator?
    @ObservationIgnored private let home: Home?
    @ObservationIgnored private var turn = 0
    /// What the server is known to have.
    @ObservationIgnored private var sent: Data
    @ObservationIgnored private var sentEdits = 0
    @ObservationIgnored private var saving: Task<Void, Never>?
    @ObservationIgnored private let doc: PageDoc
    /// There is writing here that the server has not got.
    @ObservationIgnored private(set) var owes: Bool

    /// `sent`: what the server has of it; `owes`: there is writing in it from before, that the server has not got.
    init(_ doc: PageDoc, home: Home?, sent: Data? = nil, owes: Bool = false) {
        (self.doc, self.owes) = (doc, owes)
        editor = Editor(doc)
        blocks = editor.blocks
        saved = !editor.writable ? .readOnly : home == nil ? .here : .yes
        self.sent = sent ?? editor.stateVector()
        self.home = home
        editor.onChange = { [weak self] in self?.changed() }
        if owes, editor.writable { later(after: .zero) }
    }

    /// A block and the field it is written in.
    struct Row: Identifiable {
        /// The field, which can go from one block to another.
        let id: String
        let block: Block
    }

    var rows: [Row] { blocks.map { Row(id: views[$0.id] ?? $0.id, block: $0) } }

    /// The block that a field is for, now.
    func block(in view: String) -> String { held[view] ?? view }

    /// The field with the caret goes to the block that the caret goes to, and
    /// that block's own field, there or not yet, goes where it was. iOS gives
    /// letters to a field for a while after the caret has left it, so in fast
    /// typing the caret must not leave: the line above gets the new field.
    private func trade(_ one: String, _ other: String) {
        let (first, second) = (views[one] ?? one, views[other] ?? other)
        (views[one], views[other]) = (second, first)
        (held[second], held[first]) = (one, other)
    }

    /// A field that comes back on the screen later must not take the caret again.
    func took(_ asked: Caret) { if caret == asked { caret = nil } }

    private func changed() {
        let before = blocks
        blocks = editor.blocks
        if let asked = editor.caret, asked.turn != turn {
            turn = asked.turn
            if let focus {
                if focus.block != asked.block { trade(focus.block, asked.block) }
                focus.settle(at: asked.at)
            } else {
                caret = asked
            }
        } else if let focus, !blocks.contains(where: { $0.id == focus.block }), let index = before.firstIndex(where: { $0.id == focus.block }),
                  let near = before[..<index].last(where: { one in one.editable && blocks.contains { $0.id == one.id } }) {
            // Undo took the line away: the writing goes on in the one above.
            trade(focus.block, near.id)
            focus.settle(at: blocks.first { $0.id == near.id }?.words.utf16.count ?? 0)
        }
        canUndo = editor.canUndo
        canRedo = editor.canRedo
        if home != nil, editor.writable, editor.edits > sentEdits {
            owes = true
            later()
        }
    }

    /// What was written on the server meanwhile comes into the page; what was typed here stays.
    func refresh() async throws {
        if let home { editor.takeIn(try await home.api.state(home.page)) }
    }

    /// Once the typing rests. What did not get through is in the next try: the server takes the same change twice as once.
    private func later(after: Duration = .milliseconds(800)) {
        guard let home, saved != .saving else { return }
        saving?.cancel()
        // It holds this model, so a page left at once is still sent.
        saving = Task {
            do { try await Task.sleep(for: after) } catch { return }
            let now = editor.stateVector()
            let edits = editor.edits
            // On the phone first: whatever happens to the app or the connection, it is written.
            home.keep(doc.state(), sent: sent, unsent: true)
            saved = .saving
            do {
                let answer = try await home.api.save(home.page, update: try editor.changes(since: sent), stateVector: now, schemaVersion: schemaVersion)
                sent = now
                sentEdits = edits
                saved = .yes
                owes = editor.edits > edits
                editor.takeIn(answer)
                home.keep(doc.state(), sent: sent, unsent: owes)
            } catch {
                switch (error as? ApiError).map({ answer(of: $0.status) }) {
                case .refused:
                    saved = .readOnly
                    owes = false
                case .signIn:
                    // Signing in again opens the page anew, with this in it.
                    saved = .offline
                default:
                    saved = .offline
                    saving = nil
                    later(after: .seconds(5))
                }
            }
        }
    }
}
