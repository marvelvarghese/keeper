import Foundation

// Before a meeting (keeper-knowledge KE-9, on the phones KZ-22), without a
// screen: which meeting is next, and what the person's own notes left open for
// it, in the order of the website's brief. Android's are in Before.kt.

/// A meeting in the person's calendar.
public struct Coming: Equatable, Sendable {
    public let key: String, title: String
    public let from: Date, until: Date
    /// Who else is invited, by name or address.
    public let others: [String]
    /// All day, or declined: nobody is waiting for the person.
    public let aside: Bool

    public init(key: String, title: String, from: Date, until: Date, others: [String], aside: Bool = false) {
        (self.key, self.title, self.from, self.until, self.others, self.aside) = (key, title, from, until, others, aside)
    }
}

/// How many days after today are looked at, so that Friday sees Monday.
public let comingDays = 3

/// From the start of `now`'s day until the end of the last one looked at.
public func comingWindow(_ now: Date, _ calendar: Calendar = .current) -> (from: Date, to: Date) {
    let today = calendar.startOfDay(for: now)
    return (today, calendar.date(byAdding: .day, value: comingDays + 1, to: today)!)
}

/// The first of these that is not over and has someone else in it.
public func nextMeeting(_ all: [Coming], now: Date) -> Coming? {
    all.filter { !$0.aside && !$0.others.isEmpty && $0.until > now }.min { $0.from < $1.from }
}

/// "Today, 10:30", "Tomorrow, 10:30", "Monday, 10:30": a time within the next week.
public func comingWhen(_ at: Date, now: Date, calendar: Calendar = .current) -> String {
    let away = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: at)).day ?? 0
    let names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    let parts = calendar.dateComponents([.weekday, .hour, .minute], from: at)
    let day = away <= 0 ? "Today" : away == 1 ? "Tomorrow" : names[parts.weekday! - 1]
    return String(format: "%@, %02d:%02d", day, parts.hour!, parts.minute!)
}

/// By first name: "Asha, Tomás and 2 more".
public func othersWords(_ others: [String]) -> String {
    let names = others.compactMap { one in one.split(separator: "@").first?.split(whereSeparator: \.isWhitespace).first.map(String.init) }
    let shown = names.count > 3 ? Array(names.prefix(2)) + ["\(names.count - 2) more"] : names
    return shown.count < 2 ? shown.first ?? "" : shown.dropLast().joined(separator: ", ") + " and " + shown.last!
}

/// May a meeting without a recording still be to come? Until a day after its invite ends, or three after it was made by hand.
public func mayStillBe(ends: Date?, made: Date, now: Date) -> Bool {
    now < (ends?.addingTimeInterval(86400) ?? made.addingTimeInterval(3 * 86400))
}

/// Does a meeting made by hand have a title to know it by?
public func namedByHand(_ title: String) -> Bool {
    let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return !title.isEmpty && title.range(of: #"^(untitled|new)?\s*(meeting|note|page)?$"#, options: [.regularExpression, .caseInsensitive]) == nil
}

/// What the server answers, by its names. A list it leaves out is empty.
public struct Brief: Decodable, Equatable, Sendable {
    public struct Company: Decodable, Equatable, Sendable { public let name: String }
    public struct Person: Decodable, Equatable, Sendable {
        public let name: String?, email: String
        public let pageId: String?
        public let company: Company?
    }

    public struct Said: Decodable, Equatable, Sendable { public let text: String, pageId: String, title: String, at: String }
    public struct Draft: Decodable, Equatable, Sendable { public let pageId: String, title: String, why: String }
    public struct Last: Decodable, Equatable, Sendable { public let pageId: String, title: String, at: String, decisions: [String] }
    public struct Owed: Decodable, Equatable, Sendable { public let pageId: String, title: String, due: String? }
    public struct Point: Decodable, Equatable, Sendable { public let text: String, pageId: String, title: String }

    public let people: [Person]?
    public let promised: [Said]?, waiting: [Said]?, questions: [Said]?
    public let unfinished: [Draft]?
    public let lastTime: Last?
    public let tasks: [Owed]?
    public let points: [Point]?
    /// More is being written: ask again in a moment.
    public let writing: Bool?
}

/// One thing of a brief, and the page it is on.
public struct BriefRow: Equatable, Sendable {
    public let text: String
    public let more: String?
    public let page: String?
    public let title: String

    init(_ text: String, _ more: String?, _ page: String?, _ title: String) { (self.text, self.more, self.page, self.title) = (text, more, page, title) }
}

public struct BriefGroup: Equatable, Sendable {
    public let label: String
    public let rows: [BriefRow]
}

private func named(_ title: String) -> String { title.trimmingCharacters(in: .whitespaces).isEmpty ? "Untitled" : title }

/// "22 Dec", with the year when it is another: a day, or a moment, as the server writes them.
private func shortDay(_ text: String, _ now: Date, _ calendar: Calendar) -> String? {
    let read = ISO8601DateFormatter()
    read.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    var at = read.date(from: text)
    if at == nil {
        read.formatOptions = [.withInternetDateTime]
        at = read.date(from: text)
    }
    if at == nil {
        // A day alone is that day wherever the reader is.
        let parts = text.split(separator: "-").compactMap { Int($0) }
        if parts.count == 3 { at = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) }
    }
    guard let at else { return nil }
    let write = DateFormatter()
    write.locale = Locale(identifier: "en_US_POSIX")
    write.calendar = calendar
    write.timeZone = calendar.timeZone
    write.dateFormat = calendar.component(.year, from: at) == calendar.component(.year, from: now) ? "d MMM" : "d MMM yyyy"
    return write.string(from: at)
}

extension Brief {
    /// What was left open, each kind under its name.
    public func open(now: Date, calendar: Calendar = .current) -> [BriefGroup] {
        // Older than last time: when it was said.
        func said(_ all: [Said]?) -> [BriefRow] { (all ?? []).map { BriefRow($0.text, $0.pageId == lastTime?.pageId ? nil : shortDay($0.at, now, calendar), $0.pageId, named($0.title)) } }
        return [
            BriefGroup(label: "Yours to do", rows: said(promised)),
            BriefGroup(label: "Theirs to do", rows: said(waiting)),
            BriefGroup(label: "Left open", rows: said(questions)),
            BriefGroup(label: "Unfinished", rows: (unfinished ?? []).map { BriefRow(named($0.title), $0.why, $0.pageId, named($0.title)) }),
            BriefGroup(label: "Tasks", rows: (tasks ?? []).map { BriefRow(named($0.title), $0.due.flatMap { shortDay($0, now, calendar) }.map { "Due \($0)" }, $0.pageId, named($0.title)) }),
            BriefGroup(label: "In your notes", rows: (points ?? []).map { BriefRow($0.text, named($0.title), $0.pageId, named($0.title)) }),
        ].filter { !$0.rows.isEmpty }
    }

    /// All of it, for the meeting's own page; empty when it says nothing but who is coming by address.
    public func whole(now: Date, calendar: Calendar = .current) -> [BriefGroup] {
        let with = (people ?? []).map { BriefRow($0.name ?? $0.email, $0.company?.name, $0.pageId, $0.name ?? $0.email) }
        let last: [BriefRow] = lastTime.map { last in
            [BriefRow(named(last.title), shortDay(last.at, now, calendar), last.pageId, named(last.title))] + last.decisions.map { BriefRow($0, nil, last.pageId, named(last.title)) }
        } ?? []
        var groups = open(now: now, calendar: calendar)
        groups.insert(BriefGroup(label: "Last time", rows: last), at: groups.firstIndex { $0.label == "Tasks" || $0.label == "In your notes" } ?? groups.count)
        groups.insert(BriefGroup(label: "With", rows: with), at: 0)
        return groups.filter { !$0.rows.isEmpty }
    }
}

/// For Home: the first of each kind, four at most, and how many more there are of it. The rest is on the meeting's page.
public func firstOfEach(_ groups: [BriefGroup]) -> [BriefGroup] {
    groups.prefix(4).map { BriefGroup(label: $0.rows.count == 1 ? $0.label : "\($0.label), 1 of \($0.rows.count)", rows: [$0.rows[0]]) }
}
