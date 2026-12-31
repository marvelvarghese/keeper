import Foundation
import KeeperFrame
import XCTest

/// The same as FrameTest.kt.
final class FrameTests: XCTestCase {
    private func date(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }

    private func calendar(_ zone: String) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: zone)!
        return calendar
    }

    func testThePageFollowsTheFingerAndGoesOnWhenItIsFlung() {
        XCTAssertEqual(menuWidth(390), 321.75)
        XCTAssertEqual(menuWidth(800), 360)
        XCTAssertEqual([-20, 100, 360].map { pulledTo($0, 320) }, [0, 100, 330])
        XCTAssertTrue(opensAt(20, speed: 900, 320))
        XCTAssertFalse(opensAt(300, speed: -900, 320))
        XCTAssertTrue(opensAt(170, speed: 10, 320))
        XCTAssertFalse(opensAt(150, speed: 10, 320))
    }

    func testTheThumbFindsANamePastTheEndsToo() {
        XCTAssertEqual([-10, 150, 299, 500].map { placeUnder($0, 300) }, [.home, .meetings, .ask, .ask])
    }

    func testTheFootIsAwayWhileReadingDown() {
        XCTAssertTrue(awayAfter(false, from: 100, to: 120))
        XCTAssertTrue(awayAfter(true, from: 120, to: 117))
        XCTAssertFalse(awayAfter(true, from: 120, to: 100))
        XCTAssertFalse(awayAfter(true, from: 10, to: 20))
    }

    func testRowsGoUnderTheirDayInTheReadersOwnTime() {
        let rows = ["2026-12-30T19:00:00Z", "2026-12-30T18:00:00Z", "2026-12-26T10:00:00Z", "2026-11-02T10:00:00Z"].map(date)
        let groups = byDay(rows, now: date("2026-12-31T08:00:00Z"), calendar: calendar("Asia/Kolkata")) { $0 }
        XCTAssertEqual(groups.map(\.day), ["Today", "Yesterday", "The last 7 days", "Earlier"])
    }

    func testGreetsByTheFirstNameOrByTheEmail() {
        XCTAssertEqual(greeting(hour: 9, displayName: "Ada Example", email: "a@example.com"), "Good morning, Ada")
        XCTAssertEqual(greeting(hour: 2, displayName: " ", email: "ada+notes@example.com"), "Good evening, ada")
        XCTAssertEqual(greeting(hour: 13, displayName: nil, email: nil), "Good afternoon")
    }

    func testANoteBecomesAPage() {
        XCTAssertTrue(note(of: "Call the printer\nAsk about paper\n") == ("Call the printer", "Ask about paper"))
        XCTAssertTrue(note(of: "  Milk ") == ("Milk", ""))
        let long = Array(repeating: "word", count: 40).joined(separator: " ")
        let made = note(of: long)
        XCTAssertTrue(made.title.count <= 80 && made.title.hasSuffix("word"))
        XCTAssertEqual(made.words, long)
    }

    func testSaysHowLongAgo() {
        let now = date("2026-12-31T12:00:00Z")
        let said = [20, 300, 3 * 3600, 30 * 3600, 4 * 86400 + 10].map { ago(now.addingTimeInterval(-Double($0)), now: now, calendar: calendar("UTC")) }
        XCTAssertEqual(said, ["Just now", "5 min ago", "3 h ago", "Yesterday", "4 days ago"])
        XCTAssertEqual(ago(date("2026-10-02T12:00:00Z"), now: now, calendar: calendar("UTC")), "Oct 2, 2026")
    }
}
