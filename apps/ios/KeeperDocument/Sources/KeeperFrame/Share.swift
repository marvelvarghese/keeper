import Foundation

// Who can open a page (keeper-phones KZ-15), without a screen. The rules are
// the website's (lib/sharing.ts, lib/public-page.ts); Android's are in Share.kt.

public enum Role: String, CaseIterable, Decodable, Sendable {
    case full, edit, comment, view

    public var label: String {
        switch self {
        case .full: "Full access"
        case .edit: "Can edit"
        case .comment: "Can comment"
        case .view: "Can view"
        }
    }
}

public enum Who: Equatable, Sendable {
    case everyone, member(String), mail(String)
    /// A group or an API key: named here, changed on the website.
    case other(group: Bool)
}

public struct Grant: Equatable, Sendable {
    public var id: String, who: Who, role: Role
    /// The page above that it comes from.
    public var from: String?
    public init(_ id: String, _ who: Who, _ role: Role, from: String? = nil) { (self.id, self.who, self.role, self.from) = (id, who, role, from) }
}

/// What can be chosen for a line: a role, nothing, or as each person's own role in the workspace says.
public enum Choice: Hashable, Sendable {
    case role(Role), nothing, byRole, remove

    public var label: String {
        switch self {
        case let .role(role): role.label
        case .nothing: "No access"
        case .byRole: "By role"
        case .remove: "Remove"
        }
    }
}

public struct AccessLine: Identifiable, Equatable, Sendable {
    public let id: String, who: Who, label: String, detail: String?, value: Choice, choices: [Choice], grant: String?
}

public enum Change: Equatable, Sendable {
    case close, open, give(Who, Role), take(String)
}

public struct Access: Equatable, Sendable {
    public var canShare: Bool
    /// Only who is listed gets in.
    public var closed: Bool
    /// The page above that closes it.
    public var above: String?
    public var grants: [Grant]
    public var mayPublish: Bool

    public init(canShare: Bool, closed: Bool, above: String? = nil, grants: [Grant] = [], mayPublish: Bool = true) {
        (self.canShare, self.closed, self.above, self.grants, self.mayPublish) = (canShare, closed, above, grants, mayPublish)
    }

    public func lines(_ workspace: String, _ people: [Person]) -> [AccessLine] {
        let roles = Role.allCases.map(Choice.role)
        let everyone = grants.filter { $0.who == .everyone }
        let own = everyone.first { $0.from == nil }
        func first(_ detail: String?, _ value: Choice, _ choices: [Choice], _ grant: String?) -> AccessLine {
            AccessLine(id: "everyone", who: .everyone, label: "Everyone at \(workspace)", detail: detail, value: value, choices: canShare ? choices : [], grant: grant)
        }
        let top = if let above {
            first("from \(above)", (own ?? everyone.first).map { .role($0.role) } ?? .nothing, [], own?.id)
        } else if closed {
            first(nil, own.map { .role($0.role) } ?? .nothing, roles + [.nothing, .byRole], own?.id)
        } else {
            first(nil, .byRole, [.byRole, .nothing], nil)
        }
        let listed = grants.filter { $0.who != .everyone }
        return [top] + (listed.filter { $0.from == nil } + listed.filter { $0.from != nil }).map { one in
            var (label, address, ours) = ("A former member", String?.none, true)
            switch one.who {
            case let .mail(mail): label = mail
            case let .other(group): (label, ours) = (group ? "A group" : "An API key", false)
            case let .member(id):
                if let member = people.first(where: { $0.id == id }) { (label, address) = (member.name, member.email == member.name ? nil : member.email) }
            case .everyone: break
            }
            let detail = [address, one.from.map { "from \($0)" }].compactMap { $0 }.joined(separator: " · ")
            return AccessLine(id: one.id, who: one.who, label: label, detail: detail.isEmpty ? nil : detail, value: .role(one.role),
                              choices: canShare && one.from == nil && ours ? roles + [.remove] : [], grant: one.id)
        }
    }

    /// What choosing `next` on a line does; nil: nothing.
    public func change(_ line: AccessLine, _ next: Choice) -> Change? {
        guard next != line.value else { return nil }
        if line.who != .everyone {
            switch next {
            case let .role(role): return .give(line.who, role)
            case .remove: return line.grant.map(Change.take)
            default: return nil
            }
        }
        guard closed else { return next == .nothing ? .close : nil }
        switch next {
        case .byRole: return .open
        case let .role(role): return .give(.everyone, role)
        default: return line.grant.map(Change.take)
        }
    }

    /// The members whose name or address has what was typed in it, without those the page lists already.
    public func suggest(_ typed: String, _ people: [Person]) -> [Person] {
        let words = typed.trimmingCharacters(in: .whitespaces).lowercased()
        guard !words.isEmpty else { return [] }
        return Array(people.filter { one in
            !grants.contains { $0.from == nil && $0.who == .member(one.id) } && (one.name.lowercased().contains(words) || one.email?.lowercased().contains(words) == true)
        }.prefix(5))
    }
}

/// Who was typed: a member by their address, or a guest by theirs; nil when it is no address.
public func invitee(_ typed: String, _ people: [Person]) -> Who? {
    let address = typed.trimmingCharacters(in: .whitespaces).lowercased()
    guard address.wholeMatch(of: #/[^\s@]+@[^\s@]+\.[^\s@]+/#) != nil else { return nil }
    return people.first { $0.email?.lowercased() == address }.map { .member($0.id) } ?? .mail(address)
}

/// Why the server did not change who can open it.
public func notShared(_ status: Int, _ code: String) -> String {
    if code == "turned_off_by_workspace" { return "This workspace doesn't allow sharing with people outside it." }
    switch status {
    case 409: return "A restricted page keeps someone with full access."
    case 403: return "Only a member can restrict a page."
    case 404: return "You can't change who has access to this page."
    default: return status == 422 || code == "validation_failed" ? "That isn't someone this page can be shared with." : "Couldn't change who has access."
    }
}

public func notPublished(_ status: Int, _ code: String) -> String {
    if code == "turned_off_by_workspace" { return "This workspace doesn't allow publishing to the web." }
    switch status {
    case 403: return "Only members of the workspace can publish a page."
    case 404: return "You need full access to publish this page."
    case 409: return "This page is in the trash."
    case 422: return "Only pages can be published, not databases or rows."
    default: return "Couldn't change publishing. Try again."
    }
}
