import Foundation
import KeeperDocument
import XCTest

/// The crate has the real tests (native/keeper-doc/tests/voice.rs): this is that Swift reaches it.
final class VoiceTests: XCTestCase {
    func testSoundBecomesChunksTheServerTakes() throws {
        let voice = Voice()
        let second = Data((0 ..< 32_000).map { $0 % 2 == 0 ? 0 : ($0 / 40) % 2 == 0 ? 20 : 235 })
        var chunks: [Chunk] = []
        for _ in 1 ... 31 { chunks += try voice.push(pcm: second, rate: 16_000) }
        let last = try XCTUnwrap(voice.finish())
        chunks.append(last)
        XCTAssertEqual(chunks.map(\.seq), [0, 1])
        XCTAssertEqual(chunks.map(\.durationMs), [30_000, 1_000])
        XCTAssertEqual(Array(last.bytes.prefix(4)), [0x1A, 0x45, 0xDF, 0xA3])
        XCTAssertThrowsError(try voice.push(pcm: second, rate: 16_000))
        XCTAssertNil(try Voice().finish())
    }
}
