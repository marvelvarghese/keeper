import CryptoKit
import Foundation
import KeeperDocument

// What stays on the phone, to read and write without a connection
// (keeper-phones KZ-18, by the rules of keeper-offline). No UIKit in it.
// Android's is `Kept.kt`: keep the two alike.

public enum Act: String { case create = "Create", trash = "Trash", restore = "Restore", star = "Star", unstar = "Unstar", set = "Set" }

/// A change that is not writing in a page. It waits here until the server has answered it.
public struct Op: Equatable {
    public let key: String, act: Act, page: String, title: String, method: String, path: String
    public let body: String?
    public let at: Int

    public init(key: String = UUID().uuidString, _ act: Act, page: String, title: String, _ method: String, _ path: String, body: String? = nil, at: Int = milliseconds()) {
        (self.key, self.act, self.page, self.title, self.method, self.path, self.body, self.at) = (key, act, page, title, method, path, body, at)
    }
}

public func milliseconds() -> Int { Int(Date().timeIntervalSince1970 * 1000) }

/// What to do after the server's answer to a change, or none (`nil`).
public enum Answer { case done, later, signIn, refused }

public func answer(of status: Int?) -> Answer {
    guard let status, status != 408, status != 429, status < 500 else { return .later }
    return status == 401 ? .signIn : status >= 400 ? .refused : .done
}

/// What goes with `op` when the server refuses it: all that is about a page that was not made, or is gone.
public func fallen(with op: Op, _ status: Int, _ waiting: [Op]) -> [Op] {
    op.act == .create || status == 404 ? waiting.filter { $0.page == op.page } : [op]
}

/// A page as this phone has it.
public struct KeptPage {
    public let id: String, title: String
    public var state: Data
    /// How much of it the server is known to have.
    public var sent: Data
    public let version: Int
    /// When the server last changed it, in its own words.
    public let seen: String
    public let opened: Int
    public var unsent: Bool

    public init(id: String, title: String, state: Data, sent: Data, version: Int, seen: String, opened: Int, unsent: Bool) {
        (self.id, self.title, self.state, self.sent, self.version, self.seen, self.opened, self.unsent) = (id, title, state, sent, version, seen, opened, unsent)
    }
}

/// Something written here that the server did not take.
public struct Refused: Identifiable, Equatable {
    public let id: String, title: String, words: String
}

/// One person's workspace, in the folder `home`. For one thread at a time.
public final class Kept {
    private let answers: URL, waiting: URL, pages: URL, refusals: URL, sound: URL
    private var written: [(number: Int, op: Op)] = []
    private var over = false
    private let files = FileManager.default

    public init(_ home: URL) {
        answers = home.appending(path: "answers")
        waiting = home.appending(path: "waiting")
        pages = home.appending(path: "pages")
        refusals = home.appending(path: "refused")
        sound = home.appending(path: "sound")
        written = names(waiting).compactMap { Int($0) }.sorted().compactMap { number in
            read(waiting.appending(path: "\(number)")).flatMap(op).map { (number, $0) }
        }
    }

    /// What the server last said to `question`.
    public func answer(to question: String) -> Data? { try? Data(contentsOf: answers.appending(path: name(question))) }
    public func keep(_ answer: Data, to question: String) { put(answers.appending(path: name(question)), answer) }

    /// Oldest first: the order they are sent in.
    public var ops: [Op] { written.map(\.op) }

    public func add(_ op: Op) {
        let number = (written.last?.number ?? 0) + 1
        let lines = [op.key, op.act.rawValue, op.page, "\(op.at)", op.method, op.path, flat(op.title), op.body ?? ""]
        put(waiting.appending(path: "\(number)"), Data(lines.joined(separator: "\n").utf8))
        written.append((number, op))
    }

    public func remove(_ gone: [Op]) {
        let keys = Set(gone.map(\.key))
        for (number, op) in written where keys.contains(op.key) { try? files.removeItem(at: waiting.appending(path: "\(number)")) }
        written.removeAll { keys.contains($0.op.key) }
    }

    private func op(_ text: String) -> Op? {
        let parts = text.split(separator: "\n", maxSplits: 7, omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 8, let act = Act(rawValue: parts[1]) else { return nil }
        return Op(key: parts[0], act, page: parts[2], title: parts[6], parts[4], parts[5], body: parts[7].isEmpty ? nil : parts[7], at: Int(parts[3]) ?? 0)
    }

    public func page(_ id: String) -> KeptPage? { page(in: pages.appending(path: name(id))) }

    private func page(in folder: URL) -> KeptPage? {
        guard let state = try? Data(contentsOf: folder.appending(path: "state")),
              let about = read(folder.appending(path: "about"))?.split(separator: "\n", maxSplits: 4, omittingEmptySubsequences: false).map(String.init), about.count == 5 else { return nil }
        let sent = (try? Data(contentsOf: folder.appending(path: "sent"))) ?? Data()
        return KeptPage(id: about[0], title: about[4], state: state, sent: sent, version: Int(about[1]) ?? 0, seen: about[2], opened: Int(about[3]) ?? 0, unsent: files.fileExists(atPath: folder.appending(path: "unsent").path))
    }

    /// The mark that something is unsent is there before the writing, and goes
    /// after the server's part is noted: whenever the app stops, at worst the
    /// same change is sent twice, which the server takes as once.
    public func keep(_ page: KeptPage) {
        let folder = pages.appending(path: name(page.id))
        if page.unsent { put(folder.appending(path: "unsent"), Data()) }
        put(folder.appending(path: "about"), Data([page.id, "\(page.version)", page.seen, "\(page.opened)", flat(page.title)].joined(separator: "\n").utf8))
        put(folder.appending(path: "state"), page.state)
        put(folder.appending(path: "sent"), page.sent)
        if !page.unsent { try? files.removeItem(at: folder.appending(path: "unsent")) }
    }

    public func drop(_ page: String) { try? files.removeItem(at: pages.appending(path: name(page))) }

    public func all() -> [KeptPage] { names(pages).compactMap { page(in: pages.appending(path: $0)) } }

    /// Pages with writing that the server has not got.
    public func unsent() -> [String] {
        names(pages).map { pages.appending(path: $0) }.filter { files.fileExists(atPath: $0.appending(path: "unsent").path) }
            .compactMap { read($0.appending(path: "about"))?.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) }
    }

    /// The words of a page that the server did not take, for the person to pass on or put away: never lost without a word.
    public func refuse(_ key: String, _ title: String, _ words: String) { put(refusals.appending(path: name(key)), Data("\(milliseconds())\n\(flat(title))\n\(words)".utf8)) }

    public func refused() -> [Refused] {
        names(refusals).compactMap { one -> (String, Refused)? in
            guard let parts = read(refusals.appending(path: one))?.split(separator: "\n", maxSplits: 2, omittingEmptySubsequences: false).map(String.init), parts.count == 3 else { return nil }
            return (parts[0], Refused(id: one, title: parts[1], words: parts[2]))
        }
        .sorted { $0.0 < $1.0 }.map(\.1)
    }

    public func forget(_ one: Refused) { try? files.removeItem(at: refusals.appending(path: one.id)) }

    // Sound that is not with the server yet, by meeting: its folder is there
    // from the first moment until the server knows that the recording is over.

    public func listen(to meeting: String) { put(sound.appending(path: name(meeting)).appending(path: "about"), Data(meeting.utf8)) }

    /// Its length is in its name, so that neither is there without the other.
    public func keep(_ chunk: Chunk, of meeting: String) { put(sound.appending(path: name(meeting)).appending(path: "\(chunk.seq)-\(chunk.durationMs)"), chunk.bytes) }

    public func meetings() -> [String] { names(sound).compactMap { read(sound.appending(path: $0).appending(path: "about")) } }

    /// What is left of a meeting, in the order it was said.
    public func chunks(of meeting: String) -> [UInt32] { parts(meeting).map(\.seq).sorted() }

    public func chunk(_ seq: UInt32, of meeting: String) -> Chunk? {
        parts(meeting).first { $0.seq == seq }.flatMap { one in (try? Data(contentsOf: one.file)).map { Chunk(seq: seq, durationMs: one.length, bytes: $0) } }
    }

    public func drop(_ seq: UInt32, of meeting: String) { for one in parts(meeting) where one.seq == seq { try? files.removeItem(at: one.file) } }
    public func silence(_ meeting: String) { try? files.removeItem(at: sound.appending(path: name(meeting))) }

    private func parts(_ meeting: String) -> [(seq: UInt32, length: UInt32, file: URL)] {
        let folder = sound.appending(path: name(meeting))
        return names(folder).compactMap { one in
            let numbers = one.split(separator: "-").compactMap { UInt32($0) }
            return numbers.count == 2 ? (numbers[0], numbers[1], folder.appending(path: one)) : nil
        }
    }

    /// The person signed out: nothing is written here any more, by whoever is still busy.
    public func end() { over = true }

    private func names(_ folder: URL) -> [String] { ((try? files.contentsOfDirectory(atPath: folder.path)) ?? []).filter { !$0.hasPrefix(".") } }
    private func read(_ file: URL) -> String? { (try? Data(contentsOf: file)).map { String(decoding: $0, as: UTF8.self) } }
    private func flat(_ words: String) -> String { words.replacingOccurrences(of: "\n", with: " ") }
    private func name(_ words: String) -> String { SHA256.hash(data: Data(words.utf8)).map { String(format: "%02x", $0) }.joined() }

    /// All of it or none of it, also when the phone stops halfway. Readable once the phone has been unlocked after a start.
    private func put(_ file: URL, _ bytes: Data) {
        if over { return }
        try? files.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? bytes.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

public extension Array {
    /// A list as it is once what waits has been sent: `make` a row for a page it does not have.
    func with(_ ops: [Op], adds: Set<Act>, takes: Set<Act>, id: (Element) -> String, make: (Op) -> Element) -> [Element] {
        var now = self
        for op in ops {
            if adds.contains(op.act), !now.contains(where: { id($0) == op.page }) {
                now.insert(first { id($0) == op.page } ?? make(op), at: 0)
            } else if takes.contains(op.act) {
                now.removeAll { id($0) == op.page }
            }
        }
        return now
    }
}

/// A page the phone could have: `changed` is when, in the server's words.
public struct Candidate {
    public let id: String, changed: String, starred: Bool

    public init(_ id: String, changed: String, starred: Bool) { (self.id, self.changed, self.starred) = (id, changed, starred) }
}

/// Which pages to have here (keeper-offline section 4): those opened in the
/// last 14 days and every favourite, at most 200. Answers the ones to fetch,
/// and the ones to let go of: never one with writing that is not sent, nor one
/// opened lately that the list does not have (it is not all the pages).
public func worthKeeping(_ pages: [Candidate], _ kept: [KeptPage], now: Int) -> (fetch: [String], drop: [String]) {
    let here = Dictionary(kept.map { ($0.id, $0) }) { first, _ in first }
    func opened(_ id: String) -> Int { here[id]?.opened ?? 0 }
    let lately = now - 14 * 24 * 3_600_000
    let wanted = pages.filter { $0.starred || opened($0.id) > lately }.sorted { opened($0.id) > opened($1.id) }.prefix(200)
    let ids = Set(wanted.map(\.id))
    let fetch = wanted.filter { one in here[one.id].map { !$0.unsent && $0.seen != one.changed } ?? true }
    return (fetch.map(\.id), kept.filter { !ids.contains($0.id) && !$0.unsent && $0.opened <= lately }.map(\.id))
}
