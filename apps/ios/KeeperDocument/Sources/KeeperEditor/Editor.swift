import Foundation
import KeeperDocument

/// A thing in a line that is not text (a mention, a page's link) is one of these in what the text view holds.
public let atom = "\u{FFFC}"

/// Where the caret is asked to be. `turn` makes the same place twice two askings.
public struct Caret: Equatable, Sendable {
    public let block: String
    public let at: Int
    public let turn: Int

    public init(block: String, at: Int, turn: Int) {
        self.block = block
        self.at = at
        self.turn = turn
    }
}

extension Block {
    public var words: String { spans.map { $0.atom == nil ? $0.text : atom }.joined() }
}

/// One page being written in (keeper-phones KZ-8). It turns what a text view
/// says into edits of the document, and keeps the blocks to draw. Android's is
/// `Editor.kt`: keep the two alike. Every place in a text is in UTF-16 units,
/// as `NSRange` counts.
public final class Editor {
    private let doc: PageDoc
    private let newId: () -> String
    public private(set) var blocks: [Block]
    public private(set) var caret: Caret?
    public let writable: Bool
    /// How many changes were made here: more than were sent, and there is
    /// something to send. A state vector does not tell: taking words out leaves it as it is.
    public private(set) var edits = 0
    /// Told after each change, whoever made it.
    public var onChange: () -> Void = {}

    public init(_ doc: PageDoc, newId: @escaping () -> String = { UUID().uuidString.lowercased() }) {
        self.doc = doc
        self.newId = newId
        blocks = doc.blocks()
        writable = doc.writable()
    }

    private func block(_ id: String) -> Block? { blocks.first { $0.id == id } }

    /// The field of block `id` now holds `text`, with the caret at `at`.
    public func typed(_ id: String, _ text: String, at: Int) {
        guard let block = block(id) else { return }
        let was = block.words
        guard was != text else { return }
        let change = Self.difference(was, text, caret: at)
        let words = change.words.replacingOccurrences(of: atom, with: "")
        if block.kind != "codeBlock", words.contains("\n") {
            return lines(id, change.from, change.until - change.from, words)
        }
        run {
            _ = try self.doc.replace(block: id, at: UInt32(change.from), remove: UInt32(change.until - change.from), text: words)
            return nil
        }
        shortcut(id)
    }

    /// Return, or several lines pasted.
    private func lines(_ id: String, _ at: Int, _ remove: Int, _ text: String) {
        run {
            let parts = text.components(separatedBy: "\n")
            _ = try self.doc.replace(block: id, at: UInt32(at), remove: UInt32(remove), text: parts[0])
            var block = id
            var place = at + parts[0].utf16.count
            for part in parts.dropFirst() {
                let made = try self.doc.split(block: block, at: UInt32(place), newId: self.newId())
                block = made.block
                place = Int(made.at)
                if !part.isEmpty {
                    _ = try self.doc.replace(block: block, at: UInt32(place), remove: 0, text: part)
                    place += part.utf16.count
                }
            }
            return (block, place)
        }
    }

    private static let shortcuts: [(String, String, UInt32)] = [
        ("# ", "heading", 1), ("## ", "heading", 2), ("### ", "heading", 3),
        ("- ", "bulletListItem", 0), ("* ", "bulletListItem", 0), ("1. ", "numberedListItem", 0),
        ("[] ", "checkListItem", 0), ("[ ] ", "checkListItem", 0), ("> ", "quote", 0), ("``` ", "codeBlock", 0),
    ]

    /// Puts a note in a page that is still empty, a line to a block: what starts with "- " and the like becomes that.
    public func write(_ text: String) {
        guard var id = blocks.first?.id else { return }
        let all = text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        for (index, line) in all.enumerated() {
            run {
                if index > 0 { id = try self.doc.insertAfter(block: id, kind: "paragraph", level: 0, newId: self.newId()).block }
                _ = try self.doc.replace(block: id, at: 0, remove: 0, text: line.replacingOccurrences(of: atom, with: ""))
                return nil
            }
            shortcut(id)
        }
    }

    /// "# " at the start of a line and the like: the block becomes what they stand for.
    private func shortcut(_ id: String) {
        guard let block = block(id), block.kind == "paragraph" else { return }
        guard let (typed, kind, level) = Self.shortcuts.first(where: { block.words.hasPrefix($0.0) }) else { return }
        run {
            _ = try self.doc.replace(block: id, at: 0, remove: UInt32(typed.utf16.count), text: "")
            _ = try self.doc.turnInto(block: id, kind: kind, level: level)
            return (id, 0)
        }
    }

    /// Backspace with the caret before the first letter.
    public func backspaceAtStart(_ id: String) { place { try self.doc.joinBack(block: id) } }

    public func turnInto(_ id: String, _ kind: String, level: Int = 0, at: Int = 0) {
        run {
            _ = try self.doc.turnInto(block: id, kind: kind, level: UInt32(level))
            return (id, at)
        }
    }

    public func insertAfter(_ id: String, kind: String = "paragraph", level: Int = 0) {
        place { try self.doc.insertAfter(block: id, kind: kind, level: UInt32(level), newId: self.newId()) }
    }

    public func remove(_ id: String) { place { try self.doc.remove(block: id) } }

    public func check(_ id: String, _ checked: Bool) {
        run {
            _ = try self.doc.setChecked(block: id, checked: checked)
            return nil
        }
    }

    /// Puts a style on, or takes it off when all of it has it.
    public func toggle(_ id: String, from: Int, until: Int, _ style: String) {
        guard from < until else { return }
        let on = !hasAll(id, from: from, until: until, style)
        run {
            _ = try self.doc.style(block: id, at: UInt32(from), length: UInt32(until - from), style: style, value: "", on: on)
            return nil
        }
    }

    public func hasAll(_ id: String, from: Int, until: Int, _ style: String) -> Bool {
        var start = 0
        var any = false
        for span in block(id)?.spans ?? [] {
            let end = start + (span.atom == nil ? span.text.utf16.count : 1)
            if span.atom == nil, start < until, end > from {
                if !span.marks.contains(where: { $0.name == style }) { return false }
                any = true
            }
            start = end
        }
        return any
    }

    public var canUndo: Bool { doc.canUndo() }
    public var canRedo: Bool { doc.canRedo() }

    public func undo() {
        run {
            _ = self.doc.undo()
            return nil
        }
    }

    public func redo() {
        run {
            _ = self.doc.redo()
            return nil
        }
    }

    /// What others wrote, from the server.
    public func takeIn(_ update: Data) {
        guard (try? doc.apply(update: update)) != nil else { return }
        blocks = doc.blocks()
        onChange()
    }

    public func stateVector() -> Data { doc.stateVector() }
    public func changes(since stateVector: Data) throws -> Data { try doc.changesSince(stateVector: stateVector) }

    private func place(_ edit: @escaping () throws -> Edit) {
        run {
            let made = try edit()
            return (made.block, Int(made.at))
        }
    }

    /// Does an edit; one that this page does not allow changes nothing. Then the blocks are read again.
    private func run(_ edit: () throws -> (String, Int)?) {
        var to: (String, Int)?
        do {
            to = try edit()
            edits += 1
        } catch {}
        blocks = doc.blocks()
        if let to { caret = Caret(block: to.0, at: to.1, turn: (caret?.turn ?? 0) + 1) }
        onChange()
    }

    /// What was changed between `was` and `now`: `from..<until` of the first
    /// became `words`. The same letters can often be told apart in more than one
    /// way ("aa" to "aaa"); the caret, which stands behind what was typed, says which.
    public static func difference(_ was: String, _ now: String, caret: Int) -> (from: Int, until: Int, words: String) {
        let a = Array(was.utf16), b = Array(now.utf16)
        var after = 0
        let most = min(a.count, b.count, max(0, b.count - caret))
        while after < most, a[a.count - 1 - after] == b[b.count - 1 - after] { after += 1 }
        var before = 0
        while before < min(a.count, b.count) - after, a[before] == b[before] { before += 1 }
        // An emoji is two units: never half of one.
        if before > 0, UTF16.isLeadSurrogate(a[before - 1]) { before -= 1 }
        if after > 0, UTF16.isTrailSurrogate(a[a.count - after]) { after -= 1 }
        return (before, a.count - after, String(decoding: b[before ..< b.count - after], as: UTF16.self))
    }
}
