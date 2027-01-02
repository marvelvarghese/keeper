import Foundation
import KeeperFrame
import XCTest

/// The same as BeforeTest.kt.
final class BeforeTests: XCTestCase {
    private func date(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }
    private lazy var now = date("2027-01-01T04:30:00Z") // Friday, 10:00 in Kochi
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Kolkata")!
        return calendar
    }()

    private func coming(_ key: String, _ from: String, others: [String] = ["Vijay Example"], aside: Bool = false) -> Coming {
        Coming(key: key, title: "With \(key)", from: date(from), until: date(from).addingTimeInterval(1800), others: others, aside: aside)
    }

    func testLooksAtTodayAndThreeDaysMoreInTheReadersOwnTime() {
        let window = comingWindow(now, calendar)
        XCTAssertEqual([window.from, window.to], [date("2026-12-31T18:30:00Z"), date("2027-01-04T18:30:00Z")])
    }

    func testTheNextMeetingHasSomeoneElseInItAndIsNotOver() {
        let all = [
            coming("monday", "2027-01-04T05:00:00Z"),
            coming("over", "2027-01-01T03:30:00Z"),
            coming("alone", "2027-01-01T05:00:00Z", others: []),
            coming("declined", "2027-01-01T06:00:00Z", aside: true),
            coming("later", "2027-01-01T09:00:00Z"),
        ]
        XCTAssertEqual(nextMeeting(all, now: now)?.key, "later")
        // One that has begun is still the one the person is in.
        XCTAssertEqual(nextMeeting(all + [coming("now", "2027-01-01T04:15:00Z")], now: now)?.key, "now")
        XCTAssertNil(nextMeeting(Array(all[1 ... 3]), now: now))
    }

    func testSaysWhenAndWithWhom() {
        XCTAssertEqual(comingWhen(date("2027-01-01T09:00:00Z"), now: now, calendar: calendar), "Today, 14:30")
        XCTAssertEqual(comingWhen(date("2027-01-01T18:45:00Z"), now: now, calendar: calendar), "Tomorrow, 00:15")
        XCTAssertEqual(comingWhen(date("2027-01-04T05:00:00Z"), now: now, calendar: calendar), "Monday, 10:30")
        XCTAssertEqual(othersWords([]), "")
        XCTAssertEqual(othersWords(["Vijay Example"]), "Vijay")
        XCTAssertEqual(othersWords(["Vijay Example", "Asha", "sam@example.com"]), "Vijay, Asha and sam")
        XCTAssertEqual(othersWords(["Vijay", "Asha", "Sam", "Tomás"]), "Vijay, Asha and 2 more")
    }

    func testAMeetingStopsBeingToComeADayAfterItsInviteOrThreeAfterItWasMade() {
        let made = date("2026-12-20T05:00:00Z")
        XCTAssertTrue(mayStillBe(ends: date("2026-12-31T06:00:00Z"), made: made, now: now))
        XCTAssertFalse(mayStillBe(ends: date("2026-12-31T04:00:00Z"), made: made, now: now))
        XCTAssertTrue(mayStillBe(ends: nil, made: date("2026-12-29T06:00:00Z"), now: now))
        XCTAssertFalse(mayStillBe(ends: nil, made: made, now: now))
    }

    func testATitleThatNamesNothingIsNoTitle() {
        for one in ["", "  ", "Untitled", "New meeting", "meeting", "New page"] { XCTAssertFalse(namedByHand(one), one) }
        for one in ["Vijay", "Meeting with Vijay", "വിജയ്"] { XCTAssertTrue(namedByHand(one), one) }
    }

    private func brief(_ json: String) throws -> Brief { try JSONDecoder().decode(Brief.self, from: Data(json.utf8)) }

    private let whole = """
    {"people":[{"name":"Vijay Example","email":"vijay@example.com","pageId":"pg_v","company":{"name":"Acme","pageId":null}},{"name":null,"email":"sam@example.com","pageId":null,"company":null}],
     "promised":[{"text":"Send the price list","pageId":"pg_last","title":"Call with Vijay","at":"2026-12-22T05:00:00.000Z"},{"text":"Ask Asha","pageId":"pg_old","title":"Kick-off","at":"2025-12-02T05:00:00Z"}],
     "waiting":[],"questions":[{"text":"Who signs?","pageId":"pg_last","title":"Call with Vijay","at":"2026-12-22T05:00:00.000Z"}],
     "unfinished":[{"pageId":"pg_offer","title":"","why":"2 boxes to tick"}],
     "lastTime":{"pageId":"pg_last","title":"Call with Vijay","at":"2026-12-22T05:00:00.000Z","decisions":["Start in March"]},
     "tasks":[{"pageId":"row_1","databaseId":"db_1","title":"Draft the contract","due":"2027-01-05"}],
     "points":[{"text":"Prefers mornings","pageId":"pg_note","title":"About Vijay"}],"writing":false}
    """

    func testItsPageSaysAllOfItInTheWebsitesOrder() throws {
        let groups = try brief(whole).whole(now: now, calendar: calendar)
        XCTAssertEqual(groups.map(\.label), ["With", "Yours to do", "Left open", "Unfinished", "Last time", "Tasks", "In your notes"])
        XCTAssertEqual(groups[0].rows.map(\.text), ["Vijay Example", "sam@example.com"])
        XCTAssertEqual(groups[0].rows.map(\.more), ["Acme", nil])
        XCTAssertEqual(groups[0].rows.map(\.page), ["pg_v", nil])
        // From last time without a day; from before that with one.
        XCTAssertEqual(groups[1].rows.map(\.more), [nil, "2 Dec 2025"])
        XCTAssertEqual(groups[3].rows.map(\.text), ["Untitled"])
        XCTAssertEqual(groups[3].rows.map(\.more), ["2 boxes to tick"])
        XCTAssertEqual(groups[4].rows.map(\.text), ["Call with Vijay", "Start in March"])
        XCTAssertEqual(groups[4].rows.map(\.more), ["22 Dec 2026", nil])
        XCTAssertEqual(groups[5].rows.map(\.more), ["Due 5 Jan"])
        XCTAssertEqual(try brief("{}").whole(now: now, calendar: calendar), [])
    }

    func testHomeHasTheFirstOfEachThatWasLeftOpenAndSaysHowManyThereAre() throws {
        let first = firstOfEach(try brief(whole).open(now: now, calendar: calendar))
        XCTAssertEqual(first.map(\.label), ["Yours to do, 1 of 2", "Left open", "Unfinished", "Tasks"])
        XCTAssertEqual(first[0].rows.map(\.text), ["Send the price list"])
        // Who is coming, and when they last met, is nothing left open.
        let met = #"{"people":[{"name":"Vijay","email":"v@example.com","pageId":null,"company":null}],"lastTime":{"pageId":"p","title":"Call","at":"2026-12-22T05:00:00Z","decisions":[]}}"#
        XCTAssertEqual(try brief(met).open(now: now, calendar: calendar), [])
    }
}
