import XCTest

/// The editor on an iPhone, with the document's crate built for it. Android's are in WritingTest.kt.
final class WritingTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = false
        app.launch()
        // A simulator that has just started can be slow to say what is on its first screen: that is waited for too.
        XCTAssertTrue(app.buttons["Try it with sample pages"].waitForExistence(timeout: 90))
        app.buttons["Try it with sample pages"].tap()
        let every = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Every kind of block")).firstMatch
        XCTAssertTrue(every.waitForExistence(timeout: 90))
        every.tap()
        XCTAssertTrue(field("title").waitForExistence(timeout: 90))
    }

    private func field(_ id: String) -> XCUIElement { app.textViews[id] }

    private func words(_ id: String) -> String { field(id).value as? String ?? "" }

    /// Puts the caret behind the last letter, or before the first.
    private func caret(in id: String, atStart: Bool = false) {
        let view = field(id)
        view.coordinate(withNormalizedOffset: CGVector(dx: atStart ? 0 : 0.98, dy: atStart ? 0.2 : 0.9)).tap()
        XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 10), "a tap in \(id) does not start writing. \(seen())")
    }

    /// Until it is well on the screen and the page is still: a tap on a page that glides only stops it.
    private func scroll(to element: XCUIElement) {
        let low = app.frame.height * 0.8
        for _ in 0 ..< 20 where !(element.exists && element.isHittable && element.frame.maxY < low) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(element.isHittable, "\(element) is not on the screen")
        var was = CGRect.zero
        wait("the page is still") {
            defer { was = element.frame }
            return element.frame == was
        }
    }

    /// The fields on the screen, for a failure to say what it found.
    private func seen() -> String {
        app.textViews.allElementsBoundByIndex.map { "\($0.label) [\($0.value as? String ?? "")]" }.joined(separator: " ")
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
        XCTAssertTrue(app.buttons["Undo"].exists, "the writing goes on in the line above")
    }

    /// Without a rest between Return and the next letter.
    func testTypingOnAfterReturnLosesNothing() {
        caret(in: "title")
        let lines = ["Who it is for", "And why", "What comes before", "Then the export", "Who answers them", "When it is done"]
        app.typeText(lines.map { "\n" + $0 }.joined())
        wait("each line has its words") { lines.allSatisfy { written($0).exists } }
        XCTAssertEqual(words("title"), "Onboarding, third version")
        // A Backspace right after Return joins the lines again.
        app.typeText("\n" + XCUIKeyboardKey.delete.rawValue + " and why not")
        wait("the last line goes on") { written("When it is done and why not").exists }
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
        // The caret first: while the keyboard comes, a slow simulator can take a double tap for two taps.
        caret(in: "title")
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
        wait("it is ticked, at \(box.frame)") { box.isSelected != was }
    }
}
