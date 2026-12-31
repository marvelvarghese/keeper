import Foundation

// Asking the notes (keeper-phones KZ-11), without a screen: an answer put
// together as it arrives, and its marks read. Android's is Ask.kt. What is
// written in an answer may have been told to it by a page, so nothing here
// leads anywhere: a link is its words, a picture its description.

public enum Going: Sendable { case running, done, stopped, failed }

/// Where an answer has something from: a page, or a moment of a meeting on it.
public struct Found: Equatable, Sendable {
    public let n: Int
    public let pageId: String
    public let title: String
    public let meeting: Bool
    public let ms: Int?

    public init(n: Int, pageId: String, title: String, meeting: Bool = false, ms: Int? = nil) {
        (self.n, self.pageId, self.title, self.meeting, self.ms) = (n, pageId, title, meeting, ms)
    }

    public var label: String {
        let name = title.trimmingCharacters(in: .whitespaces).isEmpty ? (meeting ? "Untitled meeting" : "Untitled") : title
        guard let ms else { return name }
        return name + String(format: ", %02d:%02d", ms / 60000, ms / 1000 % 60)
    }
}

/// A question, or an answer as far as it has come.
public struct Talk: Identifiable, Equatable, Sendable {
    public let id: String
    public let mine: Bool
    public var words: String
    public var going: Going
    /// What it is looking at now, in the server's words.
    public var looking: String?
    public var found: [Found]
    /// It proposes a change, which only the website can show and apply for now.
    public var proposes: Bool
    public var error: String?
    /// The last thing in it is words, which more words go on from.
    public var open: Bool

    public init(id: String, mine: Bool, words: String, going: Going, looking: String? = nil, found: [Found] = [], proposes: Bool = false, error: String? = nil, open: Bool? = nil) {
        (self.id, self.mine, self.words, self.going, self.looking) = (id, mine, words, going, looking)
        (self.found, self.proposes, self.error, self.open) = (found, proposes, error, open ?? !words.isEmpty)
    }
}

public enum Live: Sendable {
    /// The answer as it stands.
    case whole(Talk)
    case more(id: String, words: String)
    /// Nothing is being answered: what was kept is read instead.
    case idle
}

extension [Talk] {
    public func after(_ event: Live) -> [Talk] {
        switch event {
        case .idle: return self
        case let .whole(talk): return contains { $0.id == talk.id } ? map { $0.id == talk.id ? talk : $0 } : self + [talk]
        case let .more(id, words):
            return map {
                guard $0.id == id, $0.going == .running else { return $0 }
                var talk = $0
                talk.words += (talk.open || talk.words.isEmpty ? "" : "\n\n") + words
                (talk.looking, talk.open) = (nil, true)
                return talk
            }
        }
    }
}

/// Why a question was not taken, by the server's code. Nil: what it said will do.
public func notTaken(_ code: String) -> String? {
    switch code {
    case "llm_not_configured": "Asking isn't set up for this workspace yet."
    case "turned_off_by_workspace": "Your workspace has turned AI questions off."
    case "rate_limited": "That's a lot of questions at once. Try again in a moment."
    case "chat_busy": "The last question is still being answered."
    case "not_found": "This chat is no longer here. Start a new one."
    case "forbidden": "You can't ask in this workspace."
    default: nil
    }
}

/// Why an answer ended early.
public func endedEarly(_ error: String?) -> String {
    switch error {
    case "refusal": "Keeper can't answer that one."
    case "output_too_long": "The answer got too long and stops here."
    case "rate_limited": "Too many questions are being answered right now. Ask again in a moment."
    case "auth_failed": "Asking isn't set up right for this workspace."
    default: "Something went wrong with this answer. Ask again."
    }
}

public enum Shape: Sendable { case text, heading, bullet, number, quote, code }

/// Words of one look. `source`: they are the number of something found.
public struct Piece: Equatable, Sendable {
    public let text: String
    public let bold: Bool
    public let italic: Bool
    public let code: Bool
    public let source: Bool

    public init(_ text: String, bold: Bool = false, italic: Bool = false, code: Bool = false, source: Bool = false) {
        (self.text, self.bold, self.italic, self.code, self.source) = (text, bold, italic, code, source)
    }
}

public struct Para: Equatable, Sendable {
    public let shape: Shape
    public let pieces: [Piece]
    public var depth = 0
    public var number = ""
}

/// An answer's Markdown as paragraphs to show. What it does not know is shown as it was written.
public func paragraphs(_ words: String) -> [Para] {
    var out: [Para] = []
    var code: [String]?
    var held = ""
    var like: (shape: Shape, depth: Int, number: String)?
    func end() {
        if let like, !held.trimmingCharacters(in: .whitespaces).isEmpty { out.append(Para(shape: like.shape, pieces: pieces(held), depth: like.depth, number: like.number)) }
        (like, held) = (nil, "")
    }
    func start(_ shape: Shape, _ text: String, space: String = "", number: String = "") {
        end()
        like = (shape, min(4, space.replacingOccurrences(of: "\t", with: "    ").count / 2), number)
        held = text
    }
    func block(_ lines: [String]) { out.append(Para(shape: .code, pieces: [Piece(lines.joined(separator: "\n"), code: true)])) }

    for line in words.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
        let bare = line.trimmingCharacters(in: .whitespaces)
        let fence = bare.hasPrefix("```")
        if let inside = code {
            if fence { block(inside) }
            code = fence ? nil : inside + [line]
        } else if fence {
            end()
            code = []
        } else if bare.isEmpty || line.wholeMatch(of: #/\s*([-*_])\s*(\1\s*){2,}/#) != nil {
            end()
        } else if let row = line.wholeMatch(of: #/\s*\|(.*)\|\s*/#) {
            // A table is its rows, one under the other: a phone has no room for more.
            end()
            let cells = row.1.split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            if !cells.allSatisfy({ !$0.isEmpty && $0.allSatisfy { "-: ".contains($0) } }) {
                start(.text, cells.filter { !$0.isEmpty }.joined(separator: " · "))
                end()
            }
        } else if let heading = line.wholeMatch(of: #/ {0,3}#{1,6}\s+(.*?)\s*#*/#) {
            start(.heading, String(heading.1))
            end()
        } else if let bullet = line.wholeMatch(of: #/(\s*)[-*+]\s+(.*)/#) {
            start(.bullet, String(bullet.2), space: String(bullet.1))
        } else if let number = line.wholeMatch(of: #/(\s*)(\d{1,4})[.)]\s+(.*)/#) {
            start(.number, String(number.3), space: String(number.1), number: String(number.2))
        } else if let quote = line.wholeMatch(of: #/\s*>\s?(.*)/#) {
            if like?.shape == .quote { held += " " + String(quote.1) } else { start(.quote, String(quote.1)) }
        } else if like != nil {
            held += " " + bare
        } else {
            start(.text, bare)
        }
    }
    // Still being written: the code so far.
    if let code, !code.isEmpty { block(code) }
    end()
    return out
}

/// One paragraph's words by their look. A mark that is never closed is only a letter.
public func pieces(_ words: String) -> [Piece] {
    let all = Array(words)
    var out: [Piece] = []
    var held = ""
    var (bold, italic, at) = (false, false, 0)
    func flush() {
        if !held.isEmpty { out.append(Piece(held, bold: bold, italic: italic)) }
        held = ""
    }
    func double(_ i: Int) -> Bool { i + 1 < all.count && all[i] == "*" && all[i + 1] == "*" }
    func word(_ i: Int) -> Bool { all.indices.contains(i) && (all[i].isLetter || all[i].isNumber) }
    func closes(_ i: Int) -> Bool { i > 0 && !all[i - 1].isWhitespace && !word(i + 1) }
    func opens(_ i: Int) -> Bool {
        guard i + 1 < all.count, !all[i + 1].isWhitespace, !word(i - 1) else { return false }
        return all.indices.dropFirst(i + 2).contains { all[$0] == all[i] && closes($0) }
    }
    while at < all.count {
        let letter = all[at]
        if letter == "\\", at + 1 < all.count, "\\`*_{}[]()#+-.!>~|".contains(all[at + 1]) {
            held.append(all[at + 1])
            at += 2
            continue
        }
        if letter == "`", let close = all[(at + 1)...].firstIndex(of: "`"), close > at + 1 {
            flush()
            out.append(Piece(String(all[at + 1 ..< close]), code: true))
            at = close + 1
            continue
        }
        if double(at), bold || all.indices.dropFirst(at + 3).contains(where: double) {
            flush()
            bold.toggle()
            at += 2
            continue
        }
        let under = letter == "_" && at + 1 < all.count && all[at + 1] == "_"
        if letter == "*" || letter == "_", !double(at), !under, italic ? closes(at) : opens(at) {
            flush()
            italic.toggle()
            at += 1
            continue
        }
        if letter == "[" || letter == "!" {
            let rest = String(all[at...])
            if let cites = rest.prefixMatch(of: #/\[(\d{1,5}(?:@[\d:]{1,10})?(?:\s{0,3},\s{0,3}\d{1,5}(?:@[\d:]{1,10})?){0,20})\]/#) {
                flush()
                for one in cites.1.split(separator: ",") {
                    out.append(Piece(String(one.split(separator: "@")[0]).trimmingCharacters(in: .whitespaces), source: true))
                }
                at += cites.0.count
                continue
            }
            if let link = rest.prefixMatch(of: #/!?\[([^\[\]]{0,300})\]\([^()\s]{0,2000}[^()]{0,300}\)/#) {
                held += String(link.1)
                at += link.0.count
                continue
            }
        }
        held.append(letter)
        at += 1
    }
    flush()
    return out
}

/// A message as the server sends it (packages/contracts/src/chat.ts).
public struct ChatMessage: Decodable, Sendable {
    private struct Part: Decodable {
        let type: String
        let text, label, status, kind, pageId, title, state: String?
        let n: Int?
        let ms: Double?
    }

    public let talk: Talk

    private enum Key: CodingKey { case id, role, parts, status, error }

    public init(from decoder: Decoder) throws {
        let from = try decoder.container(keyedBy: Key.self)
        let parts = try from.decode([Part].self, forKey: .parts)
        let going: Going = switch try from.decode(String.self, forKey: .status) {
        case "running": .running
        case "stopped": .stopped
        case "failed": .failed
        default: .done
        }
        talk = Talk(
            id: try from.decode(String.self, forKey: .id),
            mine: try from.decode(String.self, forKey: .role) == "user",
            words: parts.filter { $0.type == "text" }.compactMap(\.text).joined(separator: "\n\n"),
            going: going,
            looking: going == .running ? parts.last { $0.type == "tool" && $0.status == "running" }?.label : nil,
            found: parts.filter { $0.type == "source" }.compactMap { part in
                guard let n = part.n, let page = part.pageId else { return nil }
                return Found(n: n, pageId: page, title: part.title ?? "", meeting: part.kind == "meeting", ms: part.ms.map { Int($0) })
            },
            proposes: parts.contains { $0.type == "proposal" && $0.state == "open" },
            error: try from.decodeIfPresent(String.self, forKey: .error),
            open: parts.last?.type == "text"
        )
    }
}

/// What the live connection says. A kind it does not know changes nothing.
public struct LiveMessage: Decodable, Sendable {
    public let event: Live?

    private enum Key: CodingKey { case type, message, messageId, text }

    public init(from decoder: Decoder) throws {
        let from = try decoder.container(keyedBy: Key.self)
        event = switch try from.decode(String.self, forKey: .type) {
        case "message": .whole(try from.decode(ChatMessage.self, forKey: .message).talk)
        case "text": .more(id: try from.decode(String.self, forKey: .messageId), words: try from.decode(String.self, forKey: .text))
        case "idle": .idle
        default: nil
        }
    }
}
