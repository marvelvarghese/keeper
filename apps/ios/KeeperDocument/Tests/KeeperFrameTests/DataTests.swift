import KeeperFrame
import XCTest

/// The same as DataTest.kt.
final class DataTests: XCTestCase {
    private let stage = Property("p1", "Stage", "status", options: [Option("o1", "To do", "gray"), Option("o2", "Doing", "blue"), Option("o3", "Done", "green")])
    private let tags = Property("p2", "Tags", "multi_select", options: [Option("t1", "Paper", "red"), Option("t2", "Web", "blue")])
    private let due = Property("p3", "Due", "date")
    private let price = Property("p4", "Price", "number", format: "currency")
    private let part = Property("p5", "Part", "number", format: "percent")
    private let table = DataView("v1", "All", "table")
    private var base: Database { Database(id: "d", title: "Tasks", properties: [tags, stage, due, price, part], views: [table]) }

    private func row(_ id: String, _ values: [(Property, Value)] = []) -> DataRow {
        DataRow(id: id, title: id, values: Dictionary(uniqueKeysWithValues: values.map { ($0.0.id, $0.1) }))
    }

    private func one(_ kind: String) -> Property { Property("p", "P", kind) }

    func testAValueIsOneLine() {
        XCTAssertEqual(stage.says(.words("o2")), "Doing")
        XCTAssertEqual(stage.says(.words("gone")), "")
        XCTAssertEqual(tags.says(.many(["t1", "t2", "gone"])), "Paper, Web")
        XCTAssertEqual(due.says(.day("2026-12-22", until: nil)), "Dec 22, 2026")
        XCTAssertEqual(due.says(.day("2026-12-22T09:30:00Z", until: "2027-01-02")), "Dec 22, 2026 09:30 → Jan 2, 2027")
        XCTAssertEqual(price.says(.number(1234.5)), "$1,234.50")
        XCTAssertEqual(part.says(.number(0.125)), "12.5%")
        XCTAssertEqual([3, 2.75].map { one("number").says(.number($0)) }, ["3", "2.75"])
        XCTAssertEqual([one("checkbox").says(.flag(true)), one("checkbox").says(.flag(false)), one("formula").says(.flag(false))], ["Yes", "", "No"])
        XCTAssertEqual(one("person").says(.many(["u1", "u2"]), ["u1": "Ada"]), "Ada, Someone")
        XCTAssertEqual(one("files").says(.many(["f"])), "1 file")
    }

    func testWhatIsTypedIsRead() {
        XCTAssertEqual(price.read(" $1,234.50 "), .success(.number(1234.5)))
        XCTAssertEqual(part.read("12.5%"), .success(.number(0.125)))
        XCTAssertEqual(price.read("  "), .success(nil))
        XCTAssertEqual(one("url").read("example.com/a"), .success(.words("https://example.com/a")))
        XCTAssertEqual(one("phone").read("+91 98 (1)"), .success(.words("+91 98 (1)")))
        for (property, typed, why) in [(price, "a lot", "Must be a number"), (one("url"), "javascript:alert(1)", "Must be a web address"), (one("email"), "ada", "Must be an email address")] {
            guard case let .failure(wrong) = property.read(typed) else { return XCTFail("\(typed) was taken") }
            XCTAssertEqual(wrong.why, why)
        }
        XCTAssertEqual(price.typedAs(.number(1234.5)), "1234.5")
    }

    func testABoardHasAColumnForEachOption() {
        XCTAssertEqual(base.group(of: DataView("v", "", "board", groupBy: "p2"))?.id, "p1")
        let rows = [row("a", [(stage, .words("o2"))]), row("b"), row("c", [(stage, .words("gone"))]), row("d", [(stage, .words("o2"))])]
        XCTAssertEqual(columns(stage, rows, hideEmpty: false).map { "\($0.option?.name ?? "none"): \($0.rows.map(\.id).joined(separator: " "))" }, ["To do: ", "Doing: a d", "Done: ", "none: b c"])
        XCTAssertEqual(columns(stage, rows, hideEmpty: true).map { $0.option?.name }, ["Doing", nil])
    }

    func testACardSaysWhatTheViewShows() {
        let full = row("a", [(tags, .many(["t1"])), (stage, .words("o1")), (due, .day("2026-12-22", until: nil)), (price, .number(2)), (part, .number(1))])
        XCTAssertEqual(base.card(of: full, table, [:], group: stage).map(\.words), ["Paper", "Dec 22, 2026", "$2.00"])
        XCTAssertEqual(base.card(of: full, DataView("v", "", "list", shown: ["p1", "gone"]), [:]).map(\.words), ["To do"])
        XCTAssertTrue(base.card(of: row("b"), table, [:]).isEmpty)
    }

    func testAMonthIsWholeWeeks() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Kolkata")!
        func weeks(_ year: Int, _ month: Int) -> String {
            let days = monthDays(calendar.date(from: DateComponents(year: year, month: month, day: 20))!, calendar).map { isoDay($0, calendar) }
            return "\(days.first!) \(days.last!) \(days.count)"
        }
        XCTAssertEqual(weeks(2027, 1), "2026-12-28 2027-01-31 35")
        XCTAssertEqual(weeks(2027, 2), "2027-02-01 2027-02-28 28")
        XCTAssertEqual(base.date(of: table)?.id, "p3")
        let rows = [row("a", [(due, .day("2027-01-05", until: "2027-01-07"))]), row("b", [(due, .day("2027-01-07T10:00:00Z", until: nil))]), row("c")]
        XCTAssertEqual(onDay(rows, due, "2027-01-07").map(\.id), ["a", "b"])
        XCTAssertEqual(onDay(rows, due, "2027-01-06").count, 1)
        XCTAssertFalse(DataView("v", "", "chart").drawn)
    }
}
