import KeeperFrame
import XCTest

/// The same as AskTest.kt.
final class AskTests: XCTestCase {
    private let running = Talk(id: "a", mine: false, words: "", going: .running)

    func testAnAnswerGrowsAsItArrives() {
        var looks = running
        looks.looking = "Searching"
        let first = [Talk(id: "q", mine: true, words: "When?", going: .done), looks].after(.more(id: "a", words: "In ")).after(.more(id: "a", words: "March"))
        XCTAssertEqual(first[1].words, "In March")
        XCTAssertNil(first[1].looking)
        // It looked again: what comes next is a paragraph of its own.
        var reads = first[1]
        (reads.looking, reads.open) = ("Reading", false)
        let again = first.after(.whole(reads)).after(.more(id: "a", words: "Or April."))
        XCTAssertEqual(again[1].words, "In March\n\nOr April.")
        let done = again.after(.whole(Talk(id: "a", mine: false, words: "In March [1].", going: .done)))
        XCTAssertEqual(done[1].words, "In March [1].")
        XCTAssertEqual(done.after(.more(id: "a", words: "late")), done)
        XCTAssertEqual(done.after(.idle), done)
        XCTAssertEqual(done.after(.whole(Talk(id: "b", mine: false, words: "", going: .running))).count, 3)
    }

    func testAnAnswerIsReadInParagraphs() {
        let read = paragraphs("## The plan\nTwo lines\nof one.\n\n- First\n  goes on\n    - Inside\n2. Second\n> Said\n> so\n---\n```kotlin\nval a = 1\n\n**b**\n```\nEnd")
        XCTAssertEqual(read.map(\.shape), [.heading, .text, .bullet, .bullet, .number, .quote, .code, .text])
        XCTAssertEqual(read.map { $0.pieces.map(\.text).joined() }, ["The plan", "Two lines of one.", "First goes on", "Inside", "Second", "Said so", "val a = 1\n\n**b**", "End"])
        XCTAssertEqual(read.map(\.depth), [0, 0, 0, 2, 0, 0, 0, 0])
        XCTAssertEqual(read[4].number, "2")
        XCTAssertEqual(paragraphs("| Who | When |\n|---|:-:|\n| Ada | May |").map(\.pieces[0].text), ["Who · When", "Ada · May"])
        XCTAssertEqual(paragraphs("```\nopen").map(\.pieces[0].text), ["open"])
    }

    func testWordsHaveTheirLook() {
        XCTAssertEqual(pieces("It is **due** *soon*: `x*y`"), [Piece("It is "), Piece("due", bold: true), Piece(" "), Piece("soon", italic: true), Piece(": "), Piece("x*y", code: true)])
        XCTAssertEqual(pieces("***both***"), [Piece("both", bold: true, italic: true)])
        // Marks that are only letters.
        for plain in ["2 * 3 * 4", "snake_case_name", "a ** b", "half `open", "5*", "**"] { XCTAssertEqual(pieces(plain), [Piece(plain)]) }
        XCTAssertEqual(pieces(#"\[2\] \*no\*"#), [Piece("[2] *no*")])
    }

    func testWhatItCitesIsANumber() {
        XCTAssertEqual(pieces("In March [4]. Agreed [7@12:40, 9]"), [Piece("In March "), Piece("4", source: true), Piece(". Agreed "), Piece("7", source: true), Piece("9", source: true)])
        XCTAssertEqual(Found(n: 7, pageId: "p", title: "Weekly", meeting: true, ms: 760_000).label, "Weekly, 12:40")
        XCTAssertEqual(Found(n: 1, pageId: "p", title: " ", meeting: true).label, "Untitled meeting")
        XCTAssertEqual(Found(n: 1, pageId: "p", title: "").label, "Untitled")
    }

    func testNothingLeadsAnywhere() {
        XCTAssertEqual(pieces("See [the site](https://example.com/a?b=c) now"), [Piece("See the site now")])
        XCTAssertEqual(pieces(#"![a cat](https://example.com/x.png "t")"#), [Piece("a cat")])
    }

    func testWhatWentWrongIsSaid() {
        XCTAssertEqual(notTaken("chat_busy")?.contains("still"), true)
        XCTAssertNil(notTaken("other"))
        XCTAssertTrue(endedEarly(nil).hasSuffix("Ask again."))
    }

    /// Android reads the same words in AskJsonTest.kt.
    func testWhatTheServerSaysIsRead() throws {
        func read(_ text: String) throws -> Live? { try JSONDecoder().decode(LiveMessage.self, from: Data(text.utf8)).event }
        guard case let .whole(talk) = try read(#"{"type":"message","message":{"id":"msg_1","seq":2,"role":"assistant","status":"running","error":null,"tokens":0,"createdAt":"2026-12-31T10:00:00.000Z","parts":[{"type":"text","text":"One"},{"type":"tool","id":"t","name":"search_pages","label":"Looking for plans","status":"running"}]}}"#) else { return XCTFail() }
        XCTAssertEqual(talk, Talk(id: "msg_1", mine: false, words: "One", going: .running, looking: "Looking for plans", open: false))
        guard case let .whole(done) = try read(#"{"type":"message","message":{"id":"msg_1","seq":2,"role":"assistant","status":"done","error":null,"tokens":9,"createdAt":"2026-12-31T10:00:00.000Z","parts":[{"type":"text","text":"One [1]"},{"type":"source","n":1,"kind":"meeting","pageId":"pg_1","title":"Weekly","meetingId":"mtg_1","ms":61000},{"type":"proposal","id":"p","state":"open","change":{"kind":"append"}}]}}"#) else { return XCTFail() }
        XCTAssertEqual(done.found, [Found(n: 1, pageId: "pg_1", title: "Weekly", meeting: true, ms: 61000)])
        XCTAssertTrue(done.proposes)
        guard case let .more(id, words) = try read(#"{"type":"text","messageId":"msg_1","text":" two"}"#) else { return XCTFail() }
        XCTAssertEqual([id, words], ["msg_1", " two"])
        guard case .idle = try read(#"{"type":"idle"}"#) else { return XCTFail() }
        XCTAssertNil(try read(#"{"type":"later"}"#))
    }
}
