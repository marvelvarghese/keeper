import Foundation
import KeeperDocument
import KeeperEditor
import XCTest

/// Android's are `KeptTest.kt`.
final class KeptTests: XCTestCase {
    private let home = FileManager.default.temporaryDirectory.appending(path: "kept-\(UUID().uuidString)")
    private let page = "pg_0123456789ab4def8123456789abcdef"

    override func tearDown() { try? FileManager.default.removeItem(at: home) }

    private func op(_ key: String, _ act: Act, _ page: String = "a", title: String = "A", body: String? = nil) -> Op {
        Op(key: key, act, page: page, title: title, "POST", "/pages/\(page)", body: body, at: 5)
    }

    func testWhatWaitsIsThereAfterARestartInItsOrder() {
        let first = Kept(home)
        for number in 1 ... 11 { first.add(op("k\(number)", .star, title: "Two\nlines", body: "{\"a\":\n1}")) }
        first.remove([op("k3", .star)])
        let again = Kept(home)
        XCTAssertEqual(again.ops.map(\.key), ["k1", "k2", "k4", "k5", "k6", "k7", "k8", "k9", "k10", "k11"])
        XCTAssertEqual(again.ops.first, op("k1", .star, title: "Two lines", body: "{\"a\":\n1}"))
        again.add(op("k12", .trash))
        XCTAssertEqual(Kept(home).ops.last?.key, "k12")
    }

    func testTheLastAnswerIsKept() {
        let kept = Kept(home)
        XCTAssertNil(kept.answer(to: "/pages?all=1"))
        kept.keep(Data("one".utf8), to: "/pages?all=1")
        kept.keep(Data("two".utf8), to: "/pages?all=1")
        XCTAssertEqual(Kept(home).answer(to: "/pages?all=1"), Data("two".utf8))
    }

    func testAPageWrittenOnATrainReachesTheServerWithWhatOthersWrote() throws {
        // Made and written here, without a connection.
        func new() throws -> PageDoc { try PageDoc.open(state: seed(page: page)!, schemaVersion: 9) }
        let here = try new()
        let nothing = here.stateVector()
        Editor(here).write("Bring the tickets\n\n- Water\n- Bread")
        Kept(home).keep(KeptPage(id: page, title: "Trip", state: here.state(), sent: nothing, version: 9, seen: "", opened: 1, unsent: true))
        // The app is started again: the server made the page meanwhile, and someone wrote in it.
        let server = try new()
        Editor(server).write("From the others")
        let kept = Kept(home)
        XCTAssertEqual(kept.unsent(), [page])
        let mine = try XCTUnwrap(kept.page(page))
        let again = try PageDoc.open(state: mine.state, schemaVersion: 9)
        try server.apply(update: try again.changesSince(stateVector: mine.sent))
        try again.apply(update: try server.changesSince(stateVector: again.stateVector()))
        let words = server.blocks().map(\.words)
        XCTAssertEqual(words, again.blocks().map(\.words))
        XCTAssertEqual(words.count, 3)
        XCTAssertTrue(words[0].contains("Bring the tickets") && words[0].contains("From the others"))
        XCTAssertEqual(Array(words.dropFirst()), ["Water", "Bread"])
        XCTAssertEqual(server.blocks()[1].kind, "bulletListItem")
        kept.keep(KeptPage(id: page, title: "Trip", state: again.state(), sent: again.stateVector(), version: 9, seen: "now", opened: 1, unsent: false))
        XCTAssertEqual(Kept(home).unsent(), [])
        XCTAssertEqual(Kept(home).page(page)?.seen, "now")
    }

    func testTheServerSaysWhatBecomesOfAChange() {
        XCTAssertEqual([nil, 200, 401, 404, 422, 429, 503].map { answer(of: $0) }, [.later, .done, .signIn, .refused, .refused, .later, .later])
        let made = op("1", .create), starred = op("2", .star), other = op("3", .star, "b"), binned = op("4", .trash)
        XCTAssertEqual(fallen(with: made, 403, [made, starred, other]), [made, starred])
        XCTAssertEqual(fallen(with: starred, 409, [starred, binned, other]), [starred])
        XCTAssertEqual(fallen(with: starred, 404, [starred, binned, other]), [starred, binned])
    }

    func testAListIsShownAsItWillBe() {
        let ops = [op("1", .create, "c"), op("2", .trash, "a"), op("3", .trash, "b"), op("4", .restore, "b")]
        XCTAssertEqual(["a", "b"].with(ops, adds: [.create, .restore], takes: [.trash], id: { $0 }, make: { $0.page }), ["b", "c"])
    }

    func testFavouritesAndWhatWasOpenedLatelyAreHere() {
        let day = 24 * 3_600_000
        func kept(_ id: String, _ days: Int, seen: String = "1", unsent: Bool = false) -> KeptPage {
            KeptPage(id: id, title: id, state: Data(), sent: Data(), version: 9, seen: seen, opened: (100 - days) * day, unsent: unsent)
        }
        let (fetch, drop) = worthKeeping(
            [Candidate("star", changed: "1", starred: true)] + [("lately", "2"), ("same", "1"), ("never", "1"), ("old", "1")].map { Candidate($0.0, changed: $0.1, starred: false) },
            [kept("lately", 3), kept("same", 3), kept("old", 20), kept("unlisted", 1), kept("gone", 40), kept("mine", 30, unsent: true)], now: 100 * day
        )
        XCTAssertEqual(Set(fetch), ["star", "lately"])
        XCTAssertEqual(Set(drop), ["old", "gone"])
    }

    func testSoundIsThereUntilTheServerHasIt() {
        let kept = Kept(home)
        kept.listen(to: "mtg_1")
        for seq: UInt32 in [10, 2, 1] { kept.keep(Chunk(seq: seq, durationMs: 30_000 + seq, bytes: Data([UInt8(seq), 7])), of: "mtg_1") }
        let again = Kept(home)
        XCTAssertEqual(again.meetings(), ["mtg_1"])
        XCTAssertEqual(again.chunks(of: "mtg_1"), [1, 2, 10])
        let two = again.chunk(2, of: "mtg_1")
        XCTAssertEqual(two?.durationMs, 30_002)
        XCTAssertEqual(two?.bytes, Data([2, 7]))
        again.drop(1, of: "mtg_1")
        XCTAssertEqual(again.chunks(of: "mtg_1"), [2, 10])
        again.silence("mtg_1")
        XCTAssertEqual(Kept(home).meetings(), [])
    }

    func testWhatWasNotTakenIsShownUntilItIsPutAway() {
        let kept = Kept(home)
        kept.refuse("\(page) 1", "Trip", "Bring the tickets\nWater")
        let one = Kept(home).refused()
        XCTAssertEqual(one.map(\.title), ["Trip"])
        XCTAssertEqual(one.map(\.words), ["Bring the tickets\nWater"])
        kept.forget(one[0])
        XCTAssertEqual(Kept(home).refused(), [])
    }
}
