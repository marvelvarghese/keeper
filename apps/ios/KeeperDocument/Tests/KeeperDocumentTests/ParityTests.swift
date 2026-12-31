import Foundation
import KeeperDocument
import XCTest

/// The same documents and edits as native/keeper-doc/tests/parity.rs, from the side of the iPhone app.
final class ParityTests: XCTestCase {
    struct Documents: Decodable {
        struct One: Decodable {
            let name: String
            let state: Data
        }
        let schemaVersion: UInt32
        let documents: [One]
    }

    /// `after` holds a block as [id, kind, depth].
    enum Cell: Decodable, Equatable {
        case text(String)
        case number(Int)
        init(from decoder: Decoder) throws {
            let box = try decoder.singleValueContainer()
            if let number = try? box.decode(Int.self) { self = .number(number) } else { self = .text(try box.decode(String.self)) }
        }
    }

    struct Edits: Decodable {
        struct Replace: Decodable {
            let at: UInt32
            let remove: UInt32
            let text: String
        }
        struct One: Decodable {
            let name: String
            let document: String
            let block: String
            let replace: Replace?
            let checked: Bool?
            let after: [[Cell]]?
            let update: Data
        }
        let edits: [One]
    }

    static func fixture<T: Decodable>(_ name: String) throws -> T {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../native/keeper-doc/fixtures")
        return try JSONDecoder().decode(T.self, from: Data(contentsOf: root.appendingPathComponent(name)))
    }

    private let documents: Documents = try! fixture("documents.json")
    private let edits: Edits = try! fixture("edits.json")

    private func open(_ name: String) throws -> PageDoc {
        try PageDoc.open(state: documents.documents.first { $0.name == name }!.state, schemaVersion: documents.schemaVersion)
    }

    private func words(_ doc: PageDoc, _ id: String) -> String {
        doc.blocks().first { $0.id == id }!.spans.map { $0.atom == nil ? $0.text : "\u{FFFC}" }.joined()
    }

    func testReadsEveryBlock() throws {
        let blocks = try open("every").blocks()
        XCTAssertGreaterThan(blocks.count, 30)
        XCTAssertTrue(blocks.allSatisfy(\.known))
        XCTAssertEqual(blocks.first { $0.id == "bullet-in-in" }?.parent, "bullet-in")
        // NSString's count of the characters, which a text view uses, is the one that `at` and `remove` are in.
        for block in blocks {
            XCTAssertEqual(block.spans.reduce(0) { $0 + ($1.atom == nil ? ($1.text as NSString).length : 1) }, Int(block.length), block.id)
        }
    }

    func testMakesEachEditAsTheWebsiteCheckedIt() throws {
        XCTAssertGreaterThan(edits.edits.count, 20)
        for edit in edits.edits where edit.after == nil {
            let mine = try open(edit.document)
            let sent: Data
            if let replace = edit.replace {
                sent = try mine.replace(block: edit.block, at: replace.at, remove: replace.remove, text: replace.text)
            } else {
                sent = try mine.setChecked(block: edit.block, checked: edit.checked!)
            }
            let checked = try open(edit.document)
            try checked.apply(update: edit.update)
            XCTAssertEqual(mine.blocks(), checked.blocks(), edit.name)
            XCTAssertEqual(words(mine, edit.block), words(checked, edit.block), edit.name)
            let theirs = try open(edit.document)
            try theirs.apply(update: sent)
            XCTAssertEqual(theirs.blocks(), mine.blocks(), edit.name)
        }
    }

    func testTakesInTheEditsOfWholeBlocks() throws {
        for edit in edits.edits {
            guard let after = edit.after else { continue }
            let doc = try open(edit.document)
            try doc.apply(update: edit.update)
            XCTAssertEqual(doc.blocks().map { [.text($0.id), .text($0.kind), .number(Int($0.depth))] }, after, edit.name)
        }
    }

    func testSplitsJoinsStylesAndUndoes() throws {
        let doc = try open("every")
        let before = doc.blocks().map(\.id)
        let split = try doc.split(block: "todo", at: 4, newId: "new")
        XCTAssertEqual(split.block, "new")
        _ = try doc.joinBack(block: "new")
        let joined = try doc.joinBack(block: "new")
        XCTAssertEqual(joined.block, "todo")
        XCTAssertEqual(joined.at, 4)
        _ = try doc.style(block: "todo", at: 0, length: 4, style: "bold", value: "", on: true)
        XCTAssertEqual(doc.blocks().first { $0.id == "todo" }?.spans.first?.marks.map(\.name), ["bold"])
        while doc.canUndo() { _ = doc.undo() }
        XCTAssertEqual(doc.blocks().map(\.id), before)
        XCTAssertEqual(words(doc, "todo"), "Send the export")
    }

    func testLeavesWhatItDoesNotKnow() throws {
        let doc = try open("future")
        let future = doc.blocks().first { $0.id == "future" }!
        XCTAssertFalse(future.known)
        XCTAssertEqual(future.kind, "hologram")
        XCTAssertThrowsError(try doc.replace(block: "future", at: 0, remove: 0, text: "x"))
        let newer = try PageDoc.open(state: open("every").state(), schemaVersion: documents.schemaVersion + 1)
        XCTAssertFalse(newer.writable())
        XCTAssertThrowsError(try newer.replace(block: "title", at: 0, remove: 0, text: "x"))
    }
}
