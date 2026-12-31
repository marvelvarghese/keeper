import KeeperFrame
import XCTest

/// The same as CommentsTest.kt.
final class CommentsTests: XCTestCase {
    private let ada = Person(id: "usr_" + String(repeating: "a", count: 32), name: "Ada Example")
    private let short = Person(id: "usr_" + String(repeating: "b", count: 32), name: "Ada")
    private let page = "pg_" + String(repeating: "c", count: 32)

    private func on(_ id: String, _ block: String) -> Discussion {
        Discussion(id: id, block: block, resolved: false, comments: [Comment(id: id, author: ada.id, body: "", at: .distantPast)])
    }

    func testTheyStandAsTheirBlocksDo() {
        let all = [on("1", "gone"), on("2", "b"), on("3", "a"), on("4", "b"), on("5", "away")]
        XCTAssertEqual(inOrder(all, ["a", "b"]).map(\.id), ["3", "2", "4", "1", "5"])
    }

    func testNamesAreReadInThem() {
        let body = "@[\(ada.id)] look at @[\(page)], not @[usr_1] or @[usr_\(String(repeating: "d", count: 32))]"
        XCTAssertEqual(spoken(body, people: [ada], pages: [page: "Plan"]), "@Ada Example look at Plan, not @[usr_1] or @someone")
        XCTAssertEqual(spoken("@[\(page)]", people: [], pages: [:]), "a page")
    }

    func testANameBeingTypedIsOffered() {
        XCTAssertEqual(naming("Ask @"), "")
        XCTAssertEqual(naming("@exa"), "exa")
        XCTAssertNil(naming("ada@example"))
        XCTAssertNil(naming("@ada and"))
        XCTAssertEqual(fitting([ada, short], "EXA"), [ada])
        XCTAssertEqual(fitting([ada, short], "ad"), [ada, short])
        XCTAssertEqual(named("Ask @ex", ada), "Ask @Ada Example ")
    }

    func testAPickedNameIsSentAsAnId() {
        XCTAssertEqual(addressed(" @Ada Example and @Ada, not @Grace ", [short, ada, ada]), "@[\(ada.id)] and @[\(short.id)], not @Grace")
        // One that was typed and not picked is only words.
        XCTAssertEqual(addressed("@Ada", []), "@Ada")
    }
}
