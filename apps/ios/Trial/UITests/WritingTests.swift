import XCTest

/// The editor on an iPhone, with the document's crate built for it. Android's are in WritingTest.kt.
final class WritingTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = false
        app.launchArguments = ["-trace"]
        app.launch()
        app.buttons["Open the sample page"].tap()
        XCTAssertTrue(field("title").waitForExistence(timeout: 20))
    }

    private func field(_ id: String) -> XCUIElement { app.textViews[id] }

    private func words(_ id: String) -> String { field(id).value as? String ?? "" }

    /// Puts the caret behind the last letter, or before the first.
    private func caret(in id: String, atStart: Bool = false) {
        let view = field(id)
        view.coordinate(withNormalizedOffset: CGVector(dx: atStart ? 0 : 0.98, dy: atStart ? 0.2 : 0.9)).tap()
        XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 10), "a tap in \(id) does not start writing. \(seen())")
    }

    private func scroll(to element: XCUIElement) {
        for _ in 0 ..< 20 where !(element.exists && element.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(element.isHittable, "\(element) is not on the screen")
    }

    /// The fields on the screen, for a failure to say what it found.
    private func seen() -> String {
        app.textViews.allElementsBoundByIndex.map { "\($0.label) [\($0.value as? String ?? "")]" }.joined(separator: " ").prefix(200) + " TRACE " + app.staticTexts["trace"].label.components(separatedBy: " / ").filter { !$0.contains("draw") || $0.contains("[]") || $0.contains("W") }.prefix(80).joined(separator: " / ")
    }

    private func wait(_ what: String, _ until: () -> Bool) {
        let end = Date().addingTimeInterval(10)
        while !until() {
            guard Date() < end else { return XCTFail("not in time: \(what). \(seen())") }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
    }

    private func written(_ text: String) -> XCUIElement { app.textViews.matching(NSPredicate(format: "value == %@", text)).firstMatch }

    func testWordsGoInAndReturnMakesALine() {
        caret(in: "title")
        app.typeText(", at last")
        wait("the words are in") { words("title") == "Onboarding, third version, at last" }
        app.typeText("\n")
        wait("the new line is there") { written("").exists }
        app.typeText("Who it is for")
        wait("the new line has its words") { written("Who it is for").exists }
        XCTAssertEqual(written("Who it is for").label, "Text")
        XCTAssertEqual(words("title"), "Onboarding, third version, at last")
        app.buttons["Undo"].tap()
        wait("undo takes it back") { !written("Who it is for").exists }
    }

    /// Without a rest between Return and the next letter.
    func testTypingOnAfterReturnLosesNothing() {
        caret(in: "title")
        app.typeText("\nWho it is for\nAnd why")
        wait("both lines have their words") { written("Who it is for").exists && written("And why").exists }
        XCTAssertEqual(words("title"), "Onboarding, third version")
    }

    func testBackspaceAtTheStart() {
        scroll(to: field("h2"))
        XCTAssertEqual(field("h2").label, "Heading 2")
        caret(in: "h2", atStart: true)
        app.typeText(XCUIKeyboardKey.delete.rawValue)
        wait("the heading is text") { field("h2").label == "Text" }
        XCTAssertEqual(words("h2"), "What they do first")
    }

    func testBoldAndTheKindOfABlock() {
        field("title").doubleTap()
        let bold = app.buttons["Bold"]
        XCTAssertTrue(bold.waitForExistence(timeout: 10))
        wait("a word is chosen") { bold.isEnabled }
        XCTAssertFalse(bold.isSelected)
        bold.tap()
        wait("it is bold") { bold.isSelected }
        app.buttons["Kind of block"].tap()
        app.buttons["Quote"].tap()
        wait("it is a quote") { field("title").label == "Quote" }
        XCTAssertEqual(words("title"), "Onboarding, third version")
    }

    func testAToDoIsTicked() {
        let box = app.buttons["Done: Send the export"]
        scroll(to: box)
        let was = box.isSelected
        box.tap()
        wait("it is ticked") { box.isSelected != was }
    }
}
