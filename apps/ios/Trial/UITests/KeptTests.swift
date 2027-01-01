import XCTest

/// Notes without a connection, against a server inside the app that is there
/// or not (keeper-phones KZ-18). Android's are in KeptOnThePhoneTest.kt.
final class KeptOnThePhoneTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() { continueAfterFailure = false }

    private func see(_ element: XCUIElement, _ what: String) {
        guard !element.waitForExistence(timeout: 20) else { return }
        let words = [app.staticTexts, app.buttons, app.textFields].flatMap { $0.allElementsBoundByIndex.map { "\($0.label) \($0.value as? String ?? "")" } }
        XCTFail("not there: \(what). On the screen: \(words.joined(separator: " | "))")
    }
    private func row(_ title: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch }

    /// The app is closed, and opened again.
    private func start(_ more: String...) {
        app.terminate()
        app.launchArguments = ["-messagesStay", "YES", "-pretend"] + more
        app.launch()
    }

    private var email: XCUIElement { app.textFields["Email on the test copy"] }

    private func signIn() {
        see(email, "the sign-in")
        email.tap()
        email.typeText("ada@example.com")
        app.buttons["Send me a code"].tap()
        let code = app.textFields["Code from the email"]
        see(code, "the code")
        code.tap()
        code.typeText("123456")
        app.buttons["Sign in"].tap()
        see(app.staticTexts["Recent pages"], "Home")
    }

    func testANoteWrittenWithoutAConnectionIsKeptAndSentLater() {
        start("-anew")
        signIn()

        // Another start, without a connection: still signed in.
        start("-offline")
        see(app.staticTexts["Recent pages"], "Home, without a connection")
        see(app.images["No connection"], "the cloud")
        app.buttons["Write anything"].tap()
        see(app.textViews["note"], "the note")
        app.typeText("Trip\nBring the tickets")
        app.buttons["Save"].tap()
        see(row("Trip"), "the new page")

        // And another: it is there, to read and to write in.
        start("-offline")
        see(row("Trip"), "the page after a restart")
        row("Trip").tap()
        let line = app.textViews.matching(NSPredicate(format: "value BEGINSWITH 'Bring the tickets'")).firstMatch
        see(line, "its words")
        line.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        line.typeText(" and a map")
        see(app.staticTexts["Kept on this phone"], "that it is kept")

        // The connection is back: it goes by itself, and the server has it.
        start()
        see(row("Trip"), "the page, from the server")
        row("Trip").tap()
        see(app.textViews.matching(NSPredicate(format: "value == 'Bring the tickets and a map'")).firstMatch, "all its words")
        see(app.staticTexts["Saved"], "that it is saved")
        XCTAssertFalse(app.images["No connection"].exists)
        app.buttons["Menu"].tap()
        app.buttons["Settings"].tap()
        let leave = app.buttons["Sign out"]
        for _ in 0 ..< 6 where !leave.isHittable { app.swipeUp() }
        leave.tap()
        see(app.staticTexts["Your notes stay in your workspace."], "nothing waits")
        app.alerts.buttons["Sign out"].tap()
        see(email, "the sign-in")
        start("-offline")
        see(email, "the sign-in, after a restart")
    }

    func testARecordingThatTheAppWasClosedInIsSentLater() {
        start("-anew", "-deaf")
        signIn()
        app.buttons["places"].tap()
        app.buttons["place-Meetings"].tap()
        see(app.buttons["Record now"], "the way to record")
        app.buttons["Record now"].tap()
        let recording = app.staticTexts["recording"]
        see(recording, "that it is recording")
        // Its first part is whole after half a minute, and does not get through.
        let whole = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label MATCHES '.*0:(3[2-9]|4[0-9])'"), object: recording)
        XCTAssertEqual(XCTWaiter.wait(for: [whole], timeout: 90), .completed)

        // The app is closed without Stop, and opened again: the part goes, and then the end.
        start()
        see(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'A recording from before'")).firstMatch, "what became of it")
        app.buttons["places"].tap()
        app.buttons["place-Meetings"].tap()
        see(row("Heard 1 and the end"), "the meeting, as the server has it")
    }
}
