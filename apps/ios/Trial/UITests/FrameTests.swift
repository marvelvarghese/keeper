import XCTest

/// The frame around the pages, on an iPhone, with the sample's pages (keeper-phones KZ-10). Android's are in FrameTest.kt.
final class FrameTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = false
        app.launchArguments = ["-messagesStay", "YES"]
        app.launch()
        app.buttons["Try it with sample pages"].tap()
        XCTAssertTrue(app.staticTexts["Recent pages"].waitForExistence(timeout: 90))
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

    func testTheNextMeetingBringsBackWhatWasLeftOpen() {
        func line(_ words: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        see(row("Catch-up with Grace"), "the next meeting")
        see(line("Yours to do, 1 of 2"), "what was promised")
        XCTAssertTrue(line("Who writes the welcome letter?").exists)
        row("Catch-up with Grace").tap()
        // Its page has all of it, above an empty line to write in.
        see(line("Book a room for the first day"), "the rest of it")
        see(app.textViews["first"], "the page")
        line("Book a room for the first day").tap()
        gone(line("Book a room for the first day"), "the meeting's page")
        see(app.staticTexts["Onboarding plan"], "the page it was on")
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

    func testAQuestionIsAnsweredWithItsSources() {
        places.tap()
        app.buttons["place-Ask"].tap()
        ask("Ask your notes", "Where is the reading list?")
        let source = app.buttons["source-1"]
        XCTAssertTrue(source.waitForExistence(timeout: 30), "not there: what it was found in")
        XCTAssertTrue(app.staticTexts["Where is the reading list?"].exists)
        source.tap()
        see(app.textViews["first"], "the page")
        // Ask has the answer still.
        places.tap()
        app.buttons["place-Ask"].tap()
        see(source, "the answer")
        app.buttons["New chat"].tap()
        see(app.staticTexts["Earlier"], "the chats before")
        row("Where is the reading list?").tap()
        see(source, "the answer")
    }

    func testAPageIsAskedAbout() {
        row("Onboarding plan").tap()
        ask("Ask about this page", "What is open?")
        see(app.staticTexts["About Onboarding plan"], "what it is about")
        XCTAssertTrue(app.buttons["source-1"].waitForExistence(timeout: 30), "not there: what it was found in")
        XCTAssertFalse(app.buttons["source-2"].exists)
    }

    func testSettingsAreChangedAndTheTrashGivesBack() {
        app.buttons["Menu"].tap()
        see(shade, "the menu")
        row("All pages").tap()
        see(row("Weekly review"), "a page")
        row("Weekly review").swipeLeft(velocity: .slow)
        see(app.buttons["Trash"], "the way to the trash")
        app.buttons["Trash"].tap()
        app.buttons["Menu"].tap()
        see(app.buttons["Settings"], "the way to settings")
        app.buttons["Settings"].tap()
        see(app.staticTexts["Your meetings"], "the settings")
        row("Name").tap()
        let name = app.alerts.textFields.firstMatch
        see(name, "where to write the name")
        name.tap()
        name.typeText(" L.")
        app.alerts.buttons["Save"].tap()
        see(row("Name, Ada Example L."), "the new name")
        let itself = app.switches.matching(NSPredicate(format: "label BEGINSWITH 'Write the notes by itself'")).firstMatch
        see(itself, "a switch")
        // The whole row is the switch to a test; to a finger, only the switch itself is.
        itself.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        let on = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == '1'"), object: itself)
        XCTAssertEqual(XCTWaiter.wait(for: [on], timeout: 10), .completed)
        app.swipeUp()
        let back = app.buttons["Put back Weekly review"]
        see(back, "the page in the trash")
        back.tap()
        gone(back, "the page in the trash")
        app.swipeUp()
        app.buttons["Sign out"].tap()
        app.alerts.buttons["Sign out"].tap()
        see(app.buttons["Try it with sample pages"], "the way in")
    }

    func testADatabaseIsReadAndWrittenIn() {
        app.buttons["Menu"].tap()
        see(shade, "the menu")
        row("All pages").tap()
        see(row("Launch tasks"), "the database")
        row("Launch tasks").tap()
        see(app.buttons["Print the poster"], "its first row")
        app.buttons["Board"].tap()
        see(app.staticTexts["Doing"], "a column")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Print the poster'")).firstMatch.tap()
        see(app.buttons["Stage: Doing"], "its stage")
        app.buttons["Stage: Doing"].tap()
        app.buttons["To do"].tap()
        see(app.buttons["Stage: To do"], "its new stage")
        app.buttons["Paid: Empty"].tap()
        see(app.buttons["Paid: Yes"], "that it is paid")
        app.buttons["Price: $240.00"].tap()
        let price = app.alerts.textFields.firstMatch
        see(price, "where to type the price")
        price.tap()
        price.typeText("5")
        app.alerts.buttons["Save"].tap()
        see(app.buttons["Price: $2,405.00"], "the new price")
        app.buttons["Open page"].tap()
        see(app.textViews["first"], "the row's page")
        app.buttons["Back"].tap()
        see(app.buttons["Board"], "the database")
        app.buttons["Month"].tap()
        see(app.buttons["Month after"], "the calendar")
        see(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Print the poster'")).firstMatch, "what is on today")
        app.buttons["New row"].tap()
        see(app.textViews["note"], "where to name it")
        app.typeText("Send the letters")
        app.buttons["Add"].tap()
        see(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Send the letters'")).firstMatch, "the new row, on that day")
    }

    func testAPageIsSharedAndPublished() {
        row("Onboarding plan").tap()
        see(app.buttons["Share"], "the way to share")
        app.buttons["Share"].tap()
        see(app.staticTexts["Everyone at Example workspace"], "who can open it")
        app.textFields["invite"].tap()
        app.typeText("grace")
        see(app.buttons["name-Grace Example"], "the name")
        app.buttons["name-Grace Example"].tap()
        app.buttons["Role: Can edit"].tap()
        app.buttons["Can comment"].tap()
        app.buttons["Invite"].tap()
        let grace = app.buttons["Grace Example: Can comment"]
        see(grace, "what they may do")
        app.swipeUp()
        grace.tap()
        app.buttons["Remove"].tap()
        gone(grace, "who was taken off")
        app.swipeUp()
        app.buttons["Publish to web"].tap()
        see(app.staticTexts["https://example.com/s/sample"], "its address")
        app.buttons["Unpublish"].tap()
        see(app.buttons["Publish to web"], "the way to publish")
        app.buttons["Done"].tap()
        gone(app.staticTexts["Everyone at Example workspace"], "the sheet")
    }

    func testACommentIsAnsweredAndResolved() {
        app.buttons["Menu"].tap()
        see(shade, "the menu")
        row("Inbox").tap()
        row("Onboarding plan").tap()
        // The names in it are read.
        see(app.staticTexts["@Ada Example can you look at the second step?"], "the comment")
        app.buttons["Reply"].tap()
        see(app.staticTexts["Answering Grace Example"], "whom it answers")
        let box = app.descendants(matching: .any)["comment"]
        box.tap()
        app.typeText("Done, @gra")
        see(app.buttons["name-Grace Example"], "the name")
        app.buttons["name-Grace Example"].tap()
        app.typeText("thank you")
        app.buttons["Send"].tap()
        see(app.staticTexts["Done, @Grace Example thank you"], "the answer")
        app.buttons["Resolve"].tap()
        see(app.staticTexts["No comments yet."], "that none is open")
        app.buttons["Show resolved"].tap()
        see(app.buttons["Open again"], "the resolved one")
    }

    func testAMeetingIsRecordedAndItsNotesWritten() {
        places.tap()
        app.buttons["place-Meetings"].tap()
        see(app.buttons["Record now"], "the way to record")
        app.buttons["Record now"].tap()
        let recording = app.staticTexts["recording"]
        see(recording, "that it is recording")
        see(app.textViews["first"], "the meeting's page")
        // The clock goes, on every screen.
        let later = XCTNSPredicateExpectation(predicate: NSPredicate(format: "NOT label ENDSWITH '0:00'"), object: recording)
        XCTAssertEqual(XCTWaiter.wait(for: [later], timeout: 20), .completed)
        places.tap()
        app.buttons["place-Meetings"].tap()
        see(row("New meeting"), "its row")
        XCTAssertTrue(recording.exists)
        XCTAssertFalse(app.buttons["Record now"].exists)
        app.buttons["Stop"].tap()
        gone(recording, "that it is recording")
        see(app.buttons["Record now"], "the way to record")
        row("New meeting").tap()
        see(app.buttons["Write the notes"], "the way to its notes")
        app.buttons["Write the notes"].tap()
        gone(app.buttons["Write the notes"], "the way to its notes")
        XCTAssertEqual((app.textViews["first"].value as? String)?.hasPrefix("These are sample notes"), true)
    }

    private func ask(_ box: String, _ words: String) {
        see(app.buttons[box], "the box")
        app.buttons[box].tap()
        see(app.textViews["note"], "where to write")
        app.typeText(words)
        app.buttons["Ask"].tap()
    }
}
