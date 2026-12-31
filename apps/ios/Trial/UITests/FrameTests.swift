import XCTest

/// The frame around the pages, on an iPhone, with the sample's pages (keeper-phones KZ-10). Android's are in FrameTest.kt.
final class FrameTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = false
        app.launchArguments = ["-messagesStay", "YES"]
        app.launch()
        app.buttons["Try it with sample pages"].tap()
        XCTAssertTrue(app.staticTexts["Recent pages"].waitForExistence(timeout: 20))
    }

    private var shade: XCUIElement { app.buttons["close-menu"] }
    private var places: XCUIElement { app.buttons["places"] }

    private func row(_ title: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch }

    private func at(_ x: Double, _ y: Double) -> XCUICoordinate { app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)) }

    private func see(_ element: XCUIElement, _ what: String) { XCTAssertTrue(element.waitForExistence(timeout: 10), "not there: \(what)") }

    private func gone(_ element: XCUIElement, _ what: String) { XCTAssertTrue(element.waitForNonExistence(timeout: 10), "still there: \(what)") }

    func testTheSideMenuFollowsAPull() {
        XCTAssertFalse(shade.exists)
        at(0.2, 0.5).press(forDuration: 0.05, thenDragTo: at(0.9, 0.5))
        see(shade, "the menu")
        XCTAssertTrue(app.staticTexts["Example workspace"].isHittable)
        at(0.95, 0.5).press(forDuration: 0.05, thenDragTo: at(0.2, 0.5))
        gone(shade, "the menu")
        app.buttons["Menu"].tap()
        see(shade, "the menu")
        row("Inbox").tap()
        gone(shade, "the menu")
        see(row("Budget, second draft"), "the inbox")
    }

    func testOneButtonHoldsThePlaces() {
        places.tap()
        see(app.buttons["place-Ask"], "the names")
        app.buttons["place-Ask"].tap()
        see(app.staticTexts["Ask"], "Ask")
        // Press, slide to a name and let go.
        let from = places.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        from.press(forDuration: 0.5, thenDragTo: at(0.5, 0.5).withOffset(CGVector(dx: 0, dy: from.screenPoint.y - at(0.5, 0.5).screenPoint.y)))
        see(row("Call with a customer"), "Meetings")
    }

    func testARowSlidesAsideForFavoriteAndTrash() {
        app.buttons["Menu"].tap()
        see(shade, "the menu")
        row("All pages").tap()
        gone(shade, "the menu")
        let weekly = row("Weekly review")
        see(weekly, "All pages")
        weekly.swipeLeft()
        see(app.buttons["Trash"], "the row's buttons")
        XCTAssertTrue(app.buttons["Favorite"].exists)
        app.buttons["Trash"].tap()
        see(app.staticTexts["Moved to the trash"], "what happened")
        gone(weekly, "the row")
        app.buttons["Undo"].tap()
        see(weekly, "the row")
    }

    func testANoteBecomesAPage() {
        app.buttons["Write anything"].tap()
        see(app.textViews["note"], "the note")
        app.typeText("Call the printer\nAsk about paper")
        app.buttons["Save"].tap()
        see(app.buttons["Open"], "what happened")
        app.buttons["Open"].tap()
        let first = app.textViews["first"]
        see(first, "the page")
        XCTAssertEqual(first.value as? String, "Ask about paper")
        // While writing, the foot is out of the way.
        first.tap()
        gone(places, "the foot")
        app.buttons["Done"].tap()
        see(places, "the foot")
    }

    func testSearchFindsAPage() {
        app.buttons["Menu"].tap()
        see(shade, "the menu")
        app.buttons["Search"].tap()
        see(app.textFields["Search"], "search")
        app.typeText("trip")
        // The screen under the search still has its own rows.
        let found = app.collectionViews["found"].buttons
        gone(found.matching(NSPredicate(format: "label BEGINSWITH %@", "Weekly review")).firstMatch, "the other pages")
        found.matching(NSPredicate(format: "label BEGINSWITH %@", "Trip ideas")).firstMatch.tap()
        see(app.textViews["first"], "the page")
    }
}
