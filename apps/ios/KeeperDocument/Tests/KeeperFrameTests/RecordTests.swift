import KeeperFrame
import XCTest

/// The same as RecordTest.kt.
final class RecordTests: XCTestCase {
    private func rule(_ action: String, _ message: String? = nil) -> Verdict { Verdict(ruleId: "r", action: action, message: message, version: "1") }

    func testTheClockCountsPastAnHour() {
        XCTAssertEqual([0, 9, 247, 3599, 3600, 3723].map(clock), ["0:00", "0:09", "4:07", "59:59", "1:00:00", "1:02:03"])
    }

    func testARuleStopsAsksOrWarns() {
        XCTAssertNil(rule("block").words.go)
        XCTAssertEqual(rule("block", "Not with clients.").words.text, "Not with clients.")
        XCTAssertEqual(rule("confirm").words.go, "Confirm and record")
        XCTAssertEqual(rule("warn").words.go, "Record")
        // One from a newer server is taken as the strictest.
        XCTAssertNil(rule("later").words.go)
    }

    func testWhatTheServerRefusesEndsIt() {
        XCTAssertEqual(recordingEnded("recording_stopped", message: nil)?.hasPrefix("Someone in the meeting"), true)
        XCTAssertEqual(recordingEnded("recording_blocked", message: "Not with clients."), "Not with clients. What hadn't been sent wasn't kept.")
        XCTAssertNil(recordingEnded("conflict", message: nil))
    }

    func testTheOthersAreToldWithAWayToStopIt() {
        let link = "https://example.com/r/1"
        XCTAssertTrue(noticeText(workspace: nil, own: " ", link: link).hasSuffix("See or stop it: \(link)"))
        XCTAssertTrue(noticeText(workspace: nil, own: nil, link: nil).hasSuffix("then deleted."))
        XCTAssertEqual(noticeText(workspace: "We record.", own: "Mine", link: link), "We record. \(link)")
        XCTAssertEqual(noticeText(workspace: nil, own: "Look at {link} please", link: link), "Look at \(link) please")
        XCTAssertEqual(noticeText(workspace: nil, own: "Look at {link} please", link: nil), "Look at  please")
    }
}
