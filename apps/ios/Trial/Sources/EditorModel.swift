import Foundation
import KeeperDocument
import KeeperEditor

/// The version of the blocks this app was built for: what `native/keeper-doc` says.
let schemaVersion = 9

enum Saved: String {
    case here = "Sample", saving = "Saving", yes = "Saved", offline = "Not saved yet", readOnly = "Read only"
}

/// Where a page goes when it changes; none for the sample, which stays on the phone.
struct Home {
    let api: KeeperApi
    let org: String
    let page: String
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
    /// Asked for and not yet given: the field that takes it calls `took`.
    private(set) var caret: Caret?
    private(set) var canUndo = false
    private(set) var canRedo = false
    private(set) var saved: Saved
    var writing: Writing?

    /// The fields on the screen, by their block.
    @ObservationIgnored private let fields = NSMapTable<NSString, BlockText.Coordinator>.strongToWeakObjects()
    @ObservationIgnored private let home: Home?
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var askedAt = 0.0
    /// What the server is known to have.
    @ObservationIgnored private var sent: Data
    @ObservationIgnored private var sentEdits = 0
    @ObservationIgnored private var saving: Task<Void, Never>?

    init(_ doc: PageDoc, home: Home?) {
        editor = Editor(doc)
        blocks = editor.blocks
        saved = !editor.writable ? .readOnly : home == nil ? .here : .yes
        sent = editor.stateVector()
        self.home = home
        editor.onChange = { [weak self] in self?.changed() }
    }

    func field(_ block: String) -> BlockText.Coordinator? { fields.object(forKey: block as NSString) }
    func shown(_ field: BlockText.Coordinator, _ block: String) { fields.setObject(field, forKey: block as NSString) }

    /// What the keyboard gave to the field of `from`: a letter, a Return, or
    /// "" for a Backspace. iOS goes on giving letters to a field for a while
    /// after the caret has left it, so where the caret is decides. False: it is
    /// that field's own.
    func elsewhere(from: String, _ words: String) -> Bool {
        if let asked = caret, asked.block != from, let field = field(asked.block), field.take(asked) {
            field.put(words)
            return true
        }
        if typedAhead(from: from, words) { return true }
        guard let at = writing, at.block != from, let field = field(at.block), field.hasCaret else { return false }
        field.put(words)
        return true
    }

    /// After Return the caret needs a moment to reach the new line, on a slow
    /// phone a long one. What is typed meanwhile still comes from the old
    /// field: it goes where the caret was asked to be, a Return or a Backspace too.
    private func typedAhead(from: String, _ words: String) -> Bool {
        // Five seconds without the caret arriving: it never will, and the field is itself again.
        let now = ProcessInfo.processInfo.systemUptime
        guard let asked = caret, asked.block != from, now - askedAt < 5,
              let was = editor.blocks.first(where: { $0.id == asked.block })?.words as NSString? else { return false }
        askedAt = now
        let at = min(asked.at, was.length)
        if words.isEmpty, at == 0 {
            editor.backspaceAtStart(asked.block)
            return true
        }
        // A Backspace takes a whole letter, however many units it has.
        let taken = words.isEmpty ? was.rangeOfComposedCharacterSequence(at: at - 1) : NSRange(location: at, length: 0)
        let after = taken.location + words.utf16.count
        editor.typed(asked.block, was.replacingCharacters(in: taken, with: words), at: after)
        if caret == asked { caret = Caret(block: asked.block, at: after, turn: asked.turn) }
        return true
    }

    /// A field that comes back on the screen later must not take the caret again.
    func took(_ asked: Caret) { if caret == asked { caret = nil } }

    private func changed() {
        blocks = editor.blocks
        if let asked = editor.caret, asked.turn != turn {
            turn = asked.turn
            caret = asked
            askedAt = ProcessInfo.processInfo.systemUptime
        }
        canUndo = editor.canUndo
        canRedo = editor.canRedo
        if home != nil, editor.writable, editor.edits > sentEdits { later() }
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
            saved = .saving
            do {
                let answer = try await home.api.save(home.org, home.page, update: try editor.changes(since: sent), stateVector: now, schemaVersion: schemaVersion)
                sent = now
                sentEdits = edits
                saved = .yes
                editor.takeIn(answer)
            } catch let error as ApiError where error.status < 500 {
                saved = error.code == "schema_too_new" || error.status == 403 ? .readOnly : .offline
            } catch {
                saved = .offline
                saving = nil
                later(after: .seconds(5))
            }
        }
    }
}
