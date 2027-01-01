import KeeperFrame
import XCTest

/// The same as ShareTest.kt.
final class ShareTests: XCTestCase {
    private let ada = Person(id: "usr_a", name: "Ada Example", email: "ada@example.com")
    private let grace = Person(id: "usr_b", name: "Grace Example", email: "grace@example.com")
    private var people: [Person] { [ada, grace] }
    private let open = Access(canShare: true, closed: false)
    private let shut = Access(canShare: true, closed: true, grants: [Grant("g1", .member("usr_a"), .full), Grant("g2", .everyone, .view), Grant("g3", .mail("x@example.com"), .edit, from: "Plans")])

    func testAnOpenPageCanBeClosed() {
        let line = open.lines("Example", people)[0]
        XCTAssertEqual(line.value.label, "By role")
        XCTAssertEqual(line.choices.map(\.label), ["By role", "No access"])
        XCTAssertEqual(open.change(line, .nothing), .close)
        XCTAssertNil(open.change(line, .byRole))
    }

    func testAClosedPageListsWhoGetsIn() {
        let lines = shut.lines("Example", people)
        XCTAssertEqual(lines.map(\.label), ["Everyone at Example", "Ada Example", "x@example.com"])
        XCTAssertEqual(lines.map(\.value.label), ["Can view", "Full access", "Can edit"])
        XCTAssertEqual(lines.map(\.detail), [nil, "ada@example.com", "from Plans"])
        // What comes from a page above is changed there.
        XCTAssertEqual(lines[2].choices, [])
        XCTAssertEqual(shut.change(lines[0], .byRole), .open)
        XCTAssertEqual(shut.change(lines[0], .nothing), .take("g2"))
        XCTAssertEqual(shut.change(lines[0], .role(.edit)), .give(.everyone, .edit))
        XCTAssertEqual(shut.change(lines[1], .remove), .take("g1"))
        XCTAssertEqual(shut.change(lines[1], .role(.view)), .give(.member("usr_a"), .view))
        XCTAssertNil(shut.change(lines[1], .role(.full)))
    }

    func testWhoeverMayNotShareOnlyReads() {
        var reader = shut
        reader.canShare = false
        XCTAssertTrue(reader.lines("Example", people).allSatisfy(\.choices.isEmpty))
        let under = Access(canShare: true, closed: false, above: "Plans").lines("Example", people)[0]
        XCTAssertEqual("\(under.value.label), \(under.detail ?? ""), \(under.choices.count)", "No access, from Plans, 0")
    }

    func testAGroupOrAKeyIsChangedOnTheWebsite() {
        let lines = Access(canShare: true, closed: true, grants: [Grant("g", .other(group: true), .edit), Grant("k", .other(group: false), .view)]).lines("Example", people).dropFirst()
        XCTAssertEqual(lines.map(\.label), ["A group", "An API key"])
        XCTAssertTrue(lines.allSatisfy(\.choices.isEmpty))
    }

    func testPeopleAreInvitedByNameOrAddress() {
        XCTAssertEqual(shut.suggest("exam", people), [grace])
        XCTAssertEqual(open.suggest("GRACE@", people), [grace])
        XCTAssertEqual(open.suggest(" ", people), [])
        XCTAssertEqual(invitee(" Grace@example.com ", people), .member("usr_b"))
        XCTAssertEqual(invitee("New@example.org", people), .mail("new@example.org"))
        XCTAssertNil(invitee("Grace", people))
    }
}
