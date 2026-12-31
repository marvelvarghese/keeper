import Foundation

// Databases (keeper-phones KZ-16), without a screen: what a row's values say,
// what was typed for one, and the columns and days of a view. The website's
// rules are in lib/database-values.ts, -board.ts and -calendar.ts; Android's
// in Data.kt.

public struct Option: Identifiable, Equatable, Sendable {
    public let id: String, name: String, colour: String
    public init(_ id: String, _ name: String, _ colour: String) { (self.id, self.name, self.colour) = (id, name, colour) }
}

public enum Value: Equatable, Sendable {
    case words(String), number(Double), flag(Bool), day(String, until: String?)
    /// Options, people or rows, by their ids.
    case many([String])
}

public struct DataRow: Identifiable, Equatable, Sendable {
    public let id: String
    public var title: String
    public let icon: String?
    public var values: [String: Value]
    public init(id: String, title: String, icon: String? = nil, values: [String: Value] = [:]) { (self.id, self.title, self.icon, self.values) = (id, title, icon, values) }
}

private let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/// "2026-12-22" as "Dec 22, 2026"; a time keeps its hours and minutes.
public func dayWords(_ value: String) -> String {
    guard let found = value.prefixMatch(of: #/(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/#), let month = Int(found.output.2), (1 ... 12).contains(month), let day = Int(found.output.3) else { return value }
    return "\(months[month - 1]) \(day), \(found.output.1)" + (found.output.4.map { " \($0)" } ?? "")
}

public func plain(_ number: Double) -> String {
    number == number.rounded() && abs(number) < 1e15 ? String(Int64(number)) : NSDecimalNumber(string: "\(number)").stringValue
}

public struct Property: Identifiable, Equatable, Sendable {
    /// `kind` is the server's word for its type: "text", "status"…
    public let id: String, name: String, kind: String
    public let options: [Option]
    public let format: String?

    public init(_ id: String, _ name: String, _ kind: String, options: [Option] = [], format: String? = nil) {
        (self.id, self.name, self.kind, self.options, self.format) = (id, name, kind, options, format)
    }

    /// Written in the app; the rest is shown, and changed on the website.
    public var writable: Bool { typed || ["select", "multi_select", "status", "date", "checkbox"].contains(kind) }
    public var typed: Bool { ["text", "number", "url", "email", "phone"].contains(kind) }

    /// One line for a value; empty when there is nothing to say. `names`: people and linked rows, by id.
    public func says(_ value: Value?, _ names: [String: String] = [:]) -> String {
        switch value {
        case nil: return ""
        case let .flag(on): return on ? "Yes" : kind == "checkbox" ? "" : "No"
        case let .number(number):
            switch format {
            case "percent": return plain((number * 10000).rounded() / 100) + "%"
            case "currency": return number.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
            default: return plain(number)
            }
        case let .day(start, until): return dayWords(start) + (until.map { " → " + dayWords($0) } ?? "")
        case let .many(ids):
            switch kind {
            case "multi_select": return ids.compactMap { id in options.first { $0.id == id }?.name }.joined(separator: ", ")
            case "files": return ids.isEmpty ? "" : ids.count == 1 ? "1 file" : "\(ids.count) files"
            case "person": return ids.map { names[$0] ?? "Someone" }.joined(separator: ", ")
            case "relation": return ids.map { names[$0] ?? "A row" }.joined(separator: ", ")
            default: return ids.joined(separator: ", ")
            }
        case let .words(text):
            switch kind {
            case "select", "status": return options.first { $0.id == text }?.name ?? ""
            case "created_by": return names[text] ?? "Someone"
            case "created_time", "last_edited_time": return dayWords(String(text.prefix(16)))
            default: return text
            }
        }
    }

    public struct Wrong: Error, Equatable { public let why: String }

    /// What was typed, as a value. Nothing typed takes the value away.
    public func read(_ typed: String) -> Result<Value?, Wrong> {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .success(nil) }
        switch kind {
        case "number":
            var bare = text.filter { !"$,".contains($0) && !$0.isWhitespace }
            if bare.hasSuffix("%") { bare.removeLast() }
            guard let number = Double(bare), number.isFinite else { return .failure(Wrong(why: "Must be a number")) }
            return .success(.number(format == "percent" && text.hasSuffix("%") ? number / 100 : number))
        case "email": return text.wholeMatch(of: #/[^\s@]+@[^\s@]+\.[^\s@]+/#) != nil ? .success(.words(text)) : .failure(Wrong(why: "Must be an email address"))
        case "phone": return text.wholeMatch(of: #/[+()\d\s.\-]{3,}/#) != nil ? .success(.words(text)) : .failure(Wrong(why: "Must be a phone number"))
        case "url":
            let whole = text.prefixMatch(of: #/[a-zA-Z][a-zA-Z0-9+.\-]*:/#) != nil ? text : "https://" + text
            guard let url = URL(string: whole), ["http", "https"].contains(url.scheme?.lowercased()), url.host()?.isEmpty == false else { return .failure(Wrong(why: "Must be a web address")) }
            return .success(.words(whole))
        default: return .success(.words(text))
        }
    }

    /// What a typed value's field starts with.
    public func typedAs(_ value: Value?) -> String {
        switch value {
        case let .number(number): plain(number)
        case let .words(text): text
        default: ""
        }
    }
}

public struct DataView: Identifiable, Equatable, Sendable {
    public let id: String, name: String, kind: String
    /// The properties to show, in order; nil for all of them.
    public var shown: [String]?
    public var groupBy: String?
    public var hideEmpty: Bool
    public var dateBy: String?

    public init(_ id: String, _ name: String, _ kind: String, shown: [String]? = nil, groupBy: String? = nil, hideEmpty: Bool = false, dateBy: String? = nil) {
        (self.id, self.name, self.kind, self.shown, self.groupBy, self.hideEmpty, self.dateBy) = (id, name, kind, shown, groupBy, hideEmpty, dateBy)
    }

    /// Drawn here; the others are opened on the website.
    public var drawn: Bool { ["table", "board", "list", "calendar"].contains(kind) }
}

public struct Database: Identifiable, Equatable, Sendable {
    public let id: String, title: String
    public let properties: [Property]
    public let views: [DataView]
    public init(id: String, title: String, properties: [Property], views: [DataView]) { (self.id, self.title, self.properties, self.views) = (id, title, properties, views) }

    public func shown(in view: DataView) -> [Property] { view.shown.map { $0.compactMap { id in properties.first { $0.id == id } } } ?? properties }

    /// The property a board has its columns from: the view's, else the first status, else the first select.
    public func group(of view: DataView) -> Property? {
        let fit = properties.filter { $0.kind == "select" || $0.kind == "status" }
        return fit.first { $0.id == view.groupBy } ?? fit.first { $0.kind == "status" } ?? fit.first
    }

    public func date(of view: DataView) -> Property? {
        let dates = properties.filter { $0.kind == "date" }
        return dates.first { $0.id == view.dateBy } ?? dates.first
    }

    /// Up to three properties under a row's name: what the view shows, without its group and what is empty.
    public func card(of row: DataRow, _ view: DataView, _ names: [String: String], group: Property? = nil) -> [(property: Property, words: String)] {
        Array(shown(in: view).filter { $0.id != group?.id }.map { ($0, $0.says(row.values[$0.id], names)) }.filter { !$0.1.isEmpty }.prefix(3))
    }
}

public struct Column: Identifiable, Equatable, Sendable {
    /// Nil: the rows without a value.
    public let option: Option?
    public let rows: [DataRow]
    public var id: String { option?.id ?? "" }
}

public func columns(_ by: Property, _ rows: [DataRow], hideEmpty: Bool) -> [Column] {
    let under = Dictionary(grouping: rows) { row -> String? in
        if case let .words(id)? = row.values[by.id], by.options.contains(where: { $0.id == id }) { return id }
        return nil
    }
    return (by.options.map { Column(option: $0, rows: under[$0.id] ?? []) } + [Column(option: nil, rows: under[nil] ?? [])]).filter { !hideEmpty || !$0.rows.isEmpty }
}

/// "2027-01-05", in the calendar's own time.
public func isoDay(_ date: Date, _ calendar: Calendar = .current) -> String {
    let at = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", at.year!, at.month!, at.day!)
}

/// The weeks of a month, from the Monday on or before the 1st.
public func monthDays(_ month: Date, _ calendar: Calendar = .current) -> [Date] {
    let first = calendar.date(from: calendar.dateComponents([.year, .month], from: month))!
    let before = (calendar.component(.weekday, from: first) + 5) % 7
    let length = calendar.range(of: .day, in: .month, for: first)!.count
    let weeks = (before + length + 6) / 7
    return (0 ..< weeks * 7).map { calendar.date(byAdding: .day, value: $0 - before, to: first)! }
}

/// The rows that a day has, one that lasts longer on each of its days.
public func onDay(_ rows: [DataRow], _ by: Property, _ day: String) -> [DataRow] {
    rows.filter { row in
        guard case let .day(start, until)? = row.values[by.id] else { return false }
        return start.prefix(10) <= day && day <= (until ?? start).prefix(10)
    }
}
