import Foundation
import KeeperDocument
import KeeperEditor
import XCTest

/// The same as EditorTest.kt.
final class EditorTests: XCTestCase {
    private struct Documents: Decodable {
        struct One: Decodable { let state: Data }
        let schemaVersion: UInt32
        let documents: [One]
    }

    private func open() throws -> Editor {
        let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../native/keeper-doc/fixtures/documents.json")
        let all = try JSONDecoder().decode(Documents.self, from: Data(contentsOf: fixtures))
        var made = 0
        return Editor(try PageDoc.open(state: all.documents[0].state, schemaVersion: all.schemaVersion)) {
            made += 1
            return "new-\(made)"
        }
    }

    private func words(_ editor: Editor, _ id: String) -> String { editor.blocks.first { $0.id == id }!.words }

    /// Types into a block as a keyboard does: a letter at a time, the caret behind each.
    private func type(_ editor: Editor, _ id: String, _ text: String) {
        var block = id
        var place = 0
        for letter in text {
            let now = words(editor, block) as NSString
            let turn = editor.caret?.turn
            editor.typed(block, now.replacingCharacters(in: NSRange(location: place, length: 0), with: String(letter)), at: place + 1)
            if let asked = editor.caret, asked.turn != turn {
                block = asked.block
                place = asked.at
            } else {
                place += 1
            }
        }
    }

    func testFindsWhatWasTyped() {
        func same(_ got: (from: Int, until: Int, words: String), _ want: (Int, Int, String)) {
            XCTAssertEqual(got.from, want.0)
            XCTAssertEqual(got.until, want.1)
            XCTAssertEqual(got.words, want.2)
        }
        same(Editor.difference("aa", "aaa", caret: 2), (1, 1, "a"))
        same(Editor.difference("aa", "aaa", caret: 3), (2, 2, "a"))
        same(Editor.difference("Hello", "Hi", caret: 2), (1, 5, "i"))
        same(Editor.difference("abc", "ab", caret: 2), (2, 3, ""))
        same(Editor.difference("a\u{1F600}", "a\u{1F601}", caret: 3), (1, 3, "\u{1F601}"))
    }

    func testWritesAPageAsAPersonDoes() throws {
        let editor = try open()
        type(editor, "empty", "# Plan\nWe start.\n- one\ntwo\n\nDone")
        let from = editor.blocks.firstIndex { $0.id == "empty" }!
        let made = editor.blocks[from ..< from + 6]
        XCTAssertEqual(made.map(\.kind), ["heading", "paragraph", "bulletListItem", "bulletListItem", "paragraph", "heading"])
        XCTAssertEqual(made.map(\.words), ["Plan", "We start.", "one", "two", "Done", "What they do first"])
    }

    func testPastesSeveralLinesAtOnce() throws {
        let editor = try open()
        editor.typed("last", "The one\ntwo\nthree end", at: 17)
        let from = editor.blocks.firstIndex { $0.id == "last" }!
        XCTAssertEqual(editor.blocks[from...].map(\.words), ["The one", "two", "three end"])
        XCTAssertEqual(editor.caret?.at, 5)
    }

    func testKeepsAMentionWhenTheWordsBesideItChange() throws {
        let editor = try open()
        let was = words(editor, "atoms")
        editor.typed("atoms", was.replacingOccurrences(of: "Ask ", with: "Ask dear "), at: 9)
        XCTAssertEqual(words(editor, "atoms").components(separatedBy: atom).count, was.components(separatedBy: atom).count)
        editor.typed("last", "The end" + atom, at: 8)
        XCTAssertEqual(words(editor, "last"), "The end")
    }

    func testStylesUndoAndWhatIsLeftToSend() throws {
        let editor = try open(), server = try open()
        let sent = editor.stateVector()
        editor.typed("last", "The", at: 3)
        XCTAssertEqual(editor.edits, 1)
        server.takeIn(try editor.changes(since: sent))
        XCTAssertEqual(words(server, "last"), "The")
        XCTAssertEqual(server.edits, 0)
        editor.toggle("title", from: 0, until: 4, "bold")
        XCTAssertTrue(editor.hasAll("title", from: 0, until: 4, "bold"))
        XCTAssertFalse(editor.hasAll("title", from: 0, until: 5, "bold"))
        while editor.canUndo { editor.undo() }
        XCTAssertEqual(words(editor, "last"), "The end")
        XCTAssertFalse(editor.hasAll("title", from: 0, until: 4, "bold"))
    }

    func testCodeKeepsItsNewLines() throws {
        let editor = try open()
        editor.typed("code", "const a = 1;\n\nconst b = 2;", at: 13)
        XCTAssertEqual(words(editor, "code"), "const a = 1;\n\nconst b = 2;")
    }
}
