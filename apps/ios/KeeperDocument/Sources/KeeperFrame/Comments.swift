import Foundation

// Comments beside a page (keeper-phones KZ-14), without a screen: which stand
// where, and people's names in them. The website's are in lib/comments.ts;
// Android's in Comments.kt.

public struct Person: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let email: String?
    public init(id: String, name: String, email: String? = nil) { (self.id, self.name, self.email) = (id, name, email) }
}

public struct Comment: Identifiable, Equatable, Sendable {
    public let id: String
    public let author: String
    public let body: String
    public let at: Date
    public let deleted: Bool
    public let byAgent: Bool

    public init(id: String, author: String, body: String, at: Date, deleted: Bool = false, byAgent: Bool = false) {
        (self.id, self.author, self.body, self.at, self.deleted, self.byAgent) = (id, author, body, at, deleted, byAgent)
    }
}

/// Comments on one block, the first and its replies.
public struct Discussion: Identifiable, Equatable, Sendable {
    public let id: String
    public let block: String
    public var resolved: Bool
    public var comments: [Comment]
    public var count: Int

    public init(id: String, block: String, resolved: Bool, comments: [Comment], count: Int? = nil) {
        (self.id, self.block, self.resolved, self.comments, self.count) = (id, block, resolved, comments, count ?? comments.count)
    }
}

/// In the order of their blocks in the page; those whose block is gone come last, as they came.
public func inOrder(_ all: [Discussion], _ blocks: [String]) -> [Discussion] {
    let at = Dictionary(blocks.enumerated().map { ($1, $0) }) { first, _ in first }
    return all.enumerated().sorted { (at[$0.element.block] ?? .max, $0.offset) < (at[$1.element.block] ?? .max, $1.offset) }.map(\.element)
}

/// A comment's words with the names in them: people and pages are kept as their ids.
public func spoken(_ body: String, people: [Person], pages: [String: String]) -> String {
    body.replacing(#/@\[(usr_[0-9a-f]{32}|pg_[0-9a-f]{32})\]/#) { found in
        let id = String(found.output.1)
        return id.hasPrefix("usr_") ? "@" + (people.first { $0.id == id }?.name ?? "someone") : pages[id] ?? "a page"
    }
}

/// An "@" being typed at the end of `text`: what follows it, or nil.
public func naming(_ text: String) -> String? {
    text.firstMatch(of: #/(?:^|\s)@([^\s@\[\]]{0,30})$/#).map { String($0.output.1) }
}

/// The people whose name, or a word of it, begins with what was typed.
public func fitting(_ people: [Person], _ typed: String) -> [Person] {
    let typed = typed.lowercased()
    return Array(people.filter { one in typed.isEmpty || (one.name.split(separator: " ").map(String.init) + [one.name]).contains { $0.lowercased().hasPrefix(typed) } }.prefix(5))
}

/// `text` with the name typed at its end made whole.
public func named(_ text: String, _ who: Person) -> String { text.dropLast(naming(text)?.count ?? 0) + who.name + " " }

/// What is sent: each name that was picked, as the id the server tells that person by.
public func addressed(_ text: String, _ picked: [Person]) -> String {
    // The longest first: "@Ada Example" before "@Ada".
    let names = picked.sorted { $0.name.count > $1.name.count }
    var (out, rest) = ("", Substring(text))
    while let letter = rest.first {
        if letter == "@", let who = names.first(where: { rest.hasPrefix("@" + $0.name) }) {
            out += "@[\(who.id)]"
            rest = rest.dropFirst(who.name.count + 1)
        } else {
            out.append(letter)
            rest = rest.dropFirst()
        }
    }
    return out.trimmingCharacters(in: .whitespacesAndNewlines)
}
