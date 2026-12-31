import XCTest

/// The editor on an iPhone, with the document's crate built for it. Android's are in WritingTest.kt.
final class WritingTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = false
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
        XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 10), "a tap in \(id) does not start writing\n\(app.debugDescription)")
    }

    private func scroll(to element: XCUIElement) {
        for _ in 0 ..< 20 where !(element.exists && element.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(element.isHittable, "\(element) is not on the screen")
    }

    private func wait(_ what: String, _ until: @escaping () -> Bool) {
        let done = expectation(for: NSPredicate { _, _ in until() }, evaluatedWith: nil)
        done.expectationDescription = what
        wait(for: [done], timeout: 10)
    }

    func testWordsGoInAndReturnMakesALine() {
        caret(in: "title")
        app.typeText(", at last")
        wait("the words are in") { self.words("title") == "Onboarding, third version, at last" }
        app.typeText("\nWho it is for")
        let made = app.textViews.matching(NSPredicate(format: "value == %@", "Who it is for")).firstMatch
        XCTAssertTrue(made.waitForExistence(timeout: 10))
        XCTAssertEqual(made.label, "Text")
        XCTAssertEqual(words("title"), "Onboarding, third version, at last")
        app.buttons["Undo"].tap()
        wait("undo takes it back") { !made.exists }
    }

    func testBackspaceAtTheStart() {
        scroll(to: field("h2"))
        XCTAssertEqual(field("h2").label, "Heading 2")
        caret(in: "h2", atStart: true)
        app.typeText(XCUIKeyboardKey.delete.rawValue)
        wait("the heading is text") { self.field("h2").label == "Text" }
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
        wait("it is a quote") { self.field("title").label == "Quote" }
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
