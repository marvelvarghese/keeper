import Foundation

// The rules of the phone's frame (keeper-phones KZ-10), without a screen: the
// same numbers as the website's lib/phone and Android's Frame.kt. Lengths are
// in points, speeds in points a second.

public enum Place: String, CaseIterable, Sendable {
    case home = "Home", meetings = "Meetings", ask = "Ask"
}

/// How far the page moves aside for the side menu.
public func menuWidth(_ screen: Double) -> Double { min(screen * 0.825, 360) }

/// Where the page is under the finger: never past the left edge, and past the menu only with resistance.
public func pulledTo(_ x: Double, _ width: Double) -> Double {
    x <= 0 ? 0 : x > width ? width + (x - width) * 0.25 : x
}

/// Let go at `x` with `speed`, to the right: does the menu open?
public func opensAt(_ x: Double, speed: Double, _ width: Double) -> Bool { abs(speed) > 350 ? speed > 0 : x > width / 2 }

/// The name under a thumb at `x`, along a row `width` wide. The ends reach past the row.
public func placeUnder(_ x: Double, _ width: Double) -> Place {
    let all = Place.allCases
    return all[max(0, min(all.count - 1, Int((x / max(1, width) * Double(all.count)).rounded(.down))))]
}

/// Reading down puts the foot away, reading up brings it back, and near the top it is always there.
public func awayAfter(_ away: Bool, from: Double, to: Double) -> Bool {
    if to < 30 { return false }
    return abs(to - from) <= 5 ? away : to > from
}

public struct Day<Row> {
    public let day: String
    public var rows: [Row]
}

/// Rows, put newest first, under the day they are from, in the reader's own time.
public func byDay<T>(_ rows: [T], now: Date, calendar: Calendar = .current, at: (T) -> Date) -> [Day<T>] {
    var groups: [Day<T>] = []
    let today = calendar.startOfDay(for: now)
    func back(_ days: Int) -> Date { calendar.date(byAdding: .day, value: -days, to: today)! }
    for row in rows.sorted(by: { at($0) > at($1) }) {
        let when = at(row)
        let day = when >= today ? "Today" : when >= back(1) ? "Yesterday" : when >= back(6) ? "The last 7 days" : "Earlier"
        if groups.last?.day == day { groups[groups.count - 1].rows.append(row) } else { groups.append(Day(day: day, rows: [row])) }
    }
    return groups
}

/// "Good morning, Ada", by the reader's own clock.
public func greeting(hour: Int, displayName: String?, email: String?) -> String {
    let words = (5 ... 11).contains(hour) ? "Good morning" : (12 ... 17).contains(hour) ? "Good afternoon" : "Good evening"
    let first = displayName?.split(whereSeparator: \.isWhitespace).first.map(String.init)
    let name = first ?? String((email ?? "").prefix { $0 != "@" && $0 != "+" }).trimmingCharacters(in: .whitespaces)
    return name.isEmpty ? words : "\(words), \(name)"
}

/// "5 min ago", "3 h ago", "2 days ago", then the date.
public func ago(_ then: Date, now: Date, calendar: Calendar = .current) -> String {
    let minutes = Int(now.timeIntervalSince(then) / 60)
    switch minutes {
    case ..<1: return "Just now"
    case ..<60: return "\(minutes) min ago"
    case ..<(24 * 60): return "\(minutes / 60) h ago"
    case ..<(48 * 60): return "Yesterday"
    case ..<(7 * 24 * 60): return "\(minutes / (24 * 60)) days ago"
    default:
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US")
        format.calendar = calendar
        format.timeZone = calendar.timeZone
        format.dateFormat = "MMM d, yyyy"
        return format.string(from: then)
    }
}

/// What is written in the box becomes a page: its first line the title, the rest its words.
public func note(of text: String) -> (title: String, words: String) {
    let all = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = all.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
    let first = (parts.first ?? "").trimmingCharacters(in: .whitespaces)
    if first.count <= 80 { return (first, parts.count > 1 ? parts[1].trimmingCharacters(in: .whitespacesAndNewlines) : "") }
    let cut = String(first.prefix(80))
    let title = cut.lastIndex(of: " ").map { String(cut[..<$0]) } ?? cut
    return (title, all)
}
