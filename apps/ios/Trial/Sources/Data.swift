import KeeperFrame
import SwiftUI

/// A part of a view's rows. `names`: the linked rows' titles, by id.
struct Rows {
    let rows: [DataRow]
    let next: String?
    var names: [String: String] = [:]
}

/// Only the rows whose date property has one of these days.
struct Within {
    let property: String
    let first: String
    let last: String
}

/// The database that is open, in one of its views. Android's is `Data.kt`.
@MainActor @Observable
final class Base {
    let row: PageRow
    private(set) var about: Database?
    private(set) var view: DataView?
    private(set) var rows: [DataRow]?
    private(set) var names: [String: String] = [:]
    private(set) var problem: String?
    /// There are more rows than were asked for.
    private(set) var next: String?
    /// The calendar's month and day.
    private(set) var day = Date()
    /// The row whose sheet is there.
    var picked: String?
    var naming = false
    @ObservationIgnored private let source: Source
    @ObservationIgnored private var loading: Task<Void, Never>?

    init(_ source: Source, _ row: PageRow) {
        (self.source, self.row) = (source, row)
        Task {
            await guarded {
                let now = try await self.source.database(row.id)
                self.about = now
                for one in try await self.source.people() { self.names[one.id] = one.name }
                self.view = now.views.first(where: \.drawn) ?? now.views.first
                self.load()
            }
        }
    }

    private func guarded(_ work: () async throws -> Void) async {
        do {
            try await work()
            problem = nil
        } catch is CancellationError {} catch { if (error as? URLError)?.code != .cancelled { problem = said(error) } }
    }

    func show(_ other: DataView) {
        guard other != view else { return }
        (view, rows) = (other, nil)
        load()
    }

    func go(_ to: Date) {
        let moved = !Calendar.current.isDate(to, equalTo: day, toGranularity: .month)
        day = to
        if moved { load() }
    }

    func load(more: Bool = false) {
        guard let view, let about, view.drawn, !more || next != nil else { return }
        var days: Within?
        if view.kind == "calendar" {
            // A calendar asks for the days it shows.
            guard let by = about.date(of: view) else { return rows = [] }
            let shown = monthDays(day)
            days = Within(property: by.id, first: isoDay(shown.first!), last: isoDay(shown.last!))
        }
        let from = more ? next : nil
        loading?.cancel()
        loading = Task {
            await guarded {
                let got = try await self.source.rows(self.row.id, view, from: from, days)
                try Task.checkCancellation()
                self.rows = (more ? self.rows ?? [] : []) + got.rows
                self.names.merge(got.names) { $1 }
                self.next = got.next
            }
        }
    }

    /// Shown at once; when the server says no, what it has comes back.
    func set(_ id: String, _ property: Property, _ value: Value?) {
        if let i = rows?.firstIndex(where: { $0.id == id }) { rows?[i].values[property.id] = value }
        Task {
            do { try await source.setValue(id, property, value) } catch {
                load()
                await loading?.value
                problem = said(error)
            }
        }
    }

    func add(_ title: String) {
        naming = false
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        var values: [String: Value] = [:]
        if let view, view.kind == "calendar", let by = about?.date(of: view) { values[by.id] = .day(isoDay(day), until: nil) }
        Task {
            await guarded {
                try await self.source.addRow(self.row.id, name, values)
                self.load()
            }
        }
    }
}

private func colour(_ name: String?) -> Color {
    let known: [String: Int] = ["gray": 0x9B9A97, "brown": 0x8D5B4C, "red": 0xD1383D, "orange": 0xC9651B, "yellow": 0xB98E00, "green": 0x3F7F57, "blue": 0x2E6FA8, "purple": 0x7446A8, "pink": 0xB0417F]
    return Color(uiColor: Ink.colour(known[name ?? ""] ?? 0x9B9A97))
}

private func name(of row: DataRow) -> String { [row.icon, row.title.isEmpty ? "Untitled" : row.title].compactMap { $0 }.joined(separator: " ") }

struct BaseScreen: View {
    @Bindable var base: Base
    let onMenu: () -> Void
    let onOpen: (DataRow) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                IconButton(symbol: "line.3.horizontal", name: "Menu", act: onMenu)
                Text(base.row.title).font(Titles.small).lineLimit(1).accessibilityAddTraits(.isHeader)
                Spacer()
            }
            .padding(.leading, 6).frame(height: 52)
            if let about = base.about {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(about.views) { one in
                            let on = one.id == base.view?.id
                            Button(one.name) { base.show(one) }.buttonStyle(.plain).font(.subheadline.weight(.semibold))
                                .foregroundStyle(on ? Ink.paper : Ink.ink).padding(.horizontal, 16).frame(minHeight: 42).background(on ? Ink.ink : Ink.shade, in: Capsule())
                                .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal, 16)
                }
                .frame(height: 48)
            }
            if let problem = base.problem { Text(problem).foregroundStyle(.red).padding(.horizontal, 22).padding(.vertical, 6) }
            content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding(.top, 6)
        }
        .background(Ink.paper)
        .sheet(isPresented: Binding { base.picked != nil } set: { if !$0 { base.picked = nil } }) { RowSheet(base: base, onOpen: onOpen).foregroundStyle(Ink.ink).tint(Ink.ink) }
        .sheet(isPresented: $base.naming) { NoteSheet(words: "Name the new row", button: "Add") { base.add($0) } }
    }

    @ViewBuilder private var content: some View {
        if let about = base.about, let view = base.view {
            if !view.drawn { quiet("This view is on the website for now.") } else if let rows = base.rows {
                switch view.kind {
                case "board": if let by = about.group(of: view) { board(about, view, by, rows) } else { quiet("A board needs a status or a select property.") }
                case "calendar": if let by = about.date(of: view) { days(about, view, by, rows) } else { quiet("A calendar needs a date property.") }
                case _ where rows.isEmpty: quiet("No rows yet.")
                case "table": table(about, view, rows)
                default: ScrollView { LazyVStack(spacing: 0) { ForEach(rows) { line(about, view, $0) }; more }.padding(.bottom, 130) }
                }
            } else if base.problem == nil { quiet("Opening") }
        } else if base.problem == nil { quiet("Opening") }
    }

    private func quiet(_ words: String) -> some View { Text(words).foregroundStyle(Ink.quiet).padding(22) }

    @ViewBuilder private var more: some View {
        if base.next != nil { Button("Show more") { base.load(more: true) }.frame(minHeight: 44).padding(.horizontal, 22) }
    }

    private func line(_ about: Database, _ view: DataView, _ row: DataRow) -> some View {
        let words = about.card(of: row, view, base.names).map(\.words).joined(separator: " · ")
        return Button { base.picked = row.id } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(name(of: row)).fontWeight(.medium)
                if !words.isEmpty { Text(words).font(.subheadline).foregroundStyle(Ink.quiet).lineLimit(1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 22).padding(.vertical, 11).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// The names stay, and every line's cells move sideways together.
    private func table(_ about: Database, _ view: DataView, _ rows: [DataRow]) -> some View {
        let shown = about.shown(in: view)
        return ScrollView {
            HStack(alignment: .top, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    cell("Name", 160, head: true).padding(.leading, 14)
                    ForEach(rows) { row in
                        Button { base.picked = row.id } label: { cell(name(of: row), 160).fontWeight(.medium).padding(.leading, 14).contentShape(Rectangle()) }.buttonStyle(.plain)
                    }
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 0) { ForEach(shown) { cell($0.name, 140, head: true) } }
                        ForEach(rows) { row in
                            HStack(spacing: 0) { ForEach(shown) { cell($0.says(row.values[$0.id], base.names), 140) } }.contentShape(Rectangle()).onTapGesture { base.picked = row.id }
                        }
                    }
                }
            }
            more.frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 130)
        }
    }

    private func cell(_ words: String, _ width: Double, head: Bool = false) -> some View {
        Text(words).font(head ? .footnote.weight(.semibold) : .subheadline).foregroundStyle(head ? Ink.quiet : Ink.ink).lineLimit(1)
            .padding(.horizontal, 8).frame(width: width, height: head ? 36 : 48, alignment: .leading)
            .overlay(alignment: .bottom) { Divider() }
    }

    private func board(_ about: Database, _ view: DataView, _ by: Property, _ rows: [DataRow]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            LazyHStack(alignment: .top, spacing: 12) {
                ForEach(columns(by, rows, hideEmpty: view.hideEmpty)) { column in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 8) {
                                Circle().fill(colour(column.option?.colour)).frame(width: 10, height: 10).accessibilityHidden(true)
                                Text(column.option?.name ?? "No \(by.name.lowercased())").fontWeight(.semibold).accessibilityAddTraits(.isHeader)
                                Text("\(column.rows.count)").foregroundStyle(Ink.quiet)
                            }
                            .frame(minHeight: 34)
                            ForEach(column.rows) { row in
                                Button { base.picked = row.id } label: {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(name(of: row)).fontWeight(.medium)
                                        ForEach(about.card(of: row, view, base.names, group: by), id: \.property.id) { Text($0.words).font(.subheadline).foregroundStyle(Ink.quiet).lineLimit(1) }
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading).padding(14).background(Ink.shade, in: RoundedRectangle(cornerRadius: 14)).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                            if column.option == nil { more }
                        }
                        .padding(.bottom, 130)
                    }
                    .frame(width: 280)
                }
            }
            .padding(.horizontal, 18)
        }
    }

    private func days(_ about: Database, _ view: DataView, _ by: Property, _ rows: [DataRow]) -> some View {
        let calendar = Calendar.current
        let month = calendar.dateComponents([.year, .month], from: base.day)
        let here = onDay(rows, by, isoDay(base.day))
        func turn(_ months: Int) { base.go(calendar.date(byAdding: .month, value: months, to: calendar.date(from: month)!)!) }
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                HStack {
                    IconButton(symbol: "chevron.left", name: "Month before") { turn(-1) }
                    Text(base.day.formatted(.dateTime.month(.wide).year())).fontWeight(.semibold).frame(maxWidth: .infinity)
                    IconButton(symbol: "chevron.right", name: "Month after") { turn(1) }
                }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 0) {
                    ForEach(Array(["M", "T", "W", "T", "F", "S", "S"].enumerated()), id: \.offset) { Text($0.element).font(.footnote).foregroundStyle(Ink.quiet).accessibilityHidden(true) }
                    ForEach(monthDays(base.day), id: \.self) { day in
                        let at = isoDay(day)
                        let some = onDay(rows, by, at).count
                        let on = at == isoDay(base.day)
                        Button { base.go(day) } label: {
                            VStack(spacing: 3) {
                                Text("\(calendar.component(.day, from: day))").fontWeight(calendar.isDateInToday(day) ? .bold : .regular)
                                Circle().fill(some > 0 ? Ink.mark : .clear).frame(width: 6, height: 6)
                            }
                            .foregroundStyle(on ? Ink.paper : calendar.component(.month, from: day) == month.month ? Ink.ink : Ink.quiet.opacity(0.6))
                            .frame(maxWidth: .infinity, minHeight: 46).background(on ? Ink.ink : .clear, in: RoundedRectangle(cornerRadius: 12)).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(dayWords(at)), \(some == 1 ? "1 row" : "\(some) rows")").accessibilityAddTraits(on ? .isSelected : [])
                    }
                }
                Divider().padding(.top, 8)
                if here.isEmpty { quiet("Nothing on \(dayWords(isoDay(base.day))).") }
                ForEach(here) { line(about, view, $0) }
                more
            }
            .padding(.horizontal, 10).padding(.bottom, 130)
        }
    }
}

/// One row, over its view: every property, and the way to its page.
private struct RowSheet: View {
    @Bindable var base: Base
    let onOpen: (DataRow) -> Void

    var body: some View {
        if let about = base.about, let row = base.rows?.first(where: { $0.id == base.picked }) {
            VStack(spacing: 0) {
                HStack {
                    Text(name(of: row)).font(Titles.small).lineLimit(2).accessibilityAddTraits(.isHeader)
                    Spacer()
                    Button("Open page") {
                        base.picked = nil
                        onOpen(row)
                    }
                    Button("Done") { base.picked = nil }.bold().padding(.leading, 8)
                }
                .frame(minHeight: 44).padding(.horizontal, 22).padding(.top, 12)
                if let problem = base.problem { Text(problem).foregroundStyle(.red).padding(.horizontal, 22) }
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(about.properties) { property in PropertyLine(property: property, value: row.values[property.id], names: base.names) { base.set(row.id, property, $0) } }
                    }
                    .padding(.vertical, 8)
                }
            }
            .background(Ink.paper).presentationDetents([.medium, .large])
        }
    }
}

private struct PropertyLine: View {
    let property: Property
    let value: Value?
    let names: [String: String]
    let onSet: (Value?) -> Void
    @State private var typing = false
    @State private var text = ""
    @State private var wrong: String?
    @State private var choosing = false
    @State private var day = Date()

    private var words: String { property.says(value, names) }
    private var checked: Bool { value == .flag(true) }

    var body: some View {
        Group {
            if !property.writable { line } else if property.kind == "checkbox" { Button { onSet(.flag(!checked)) } label: { line } } else if property.typed {
                Button { (text, wrong, typing) = (property.typedAs(value), nil, true) } label: { line }
            } else if property.kind == "date" {
                Button { (day, choosing) = (start, true) } label: { line }
            } else {
                Menu {
                    ForEach(property.options) { option in Button { pick(option.id) } label: { if has(option.id) { Label(option.name, systemImage: "checkmark") } else { Text(option.name) } } }
                    if value != nil { Button("Clear", role: .destructive) { onSet(nil) } }
                } label: { line }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(property.name): \(words.isEmpty ? "Empty" : words)")
        .alert(property.name, isPresented: $typing) {
            TextField(property.name, text: $text)
            Button("Cancel", role: .cancel) {}
            Button("Save") { save() }
        } message: { if let wrong { Text(wrong) } }
        .sheet(isPresented: $choosing) {
            VStack {
                HStack {
                    if value != nil { Button("Clear") {
                        choosing = false
                        onSet(nil)
                    } }
                    Spacer()
                    Button("Set") {
                        choosing = false
                        onSet(.day(isoDay(day), until: nil))
                    }.bold()
                }
                .frame(minHeight: 44)
                DatePicker(property.name, selection: $day, displayedComponents: .date).datePickerStyle(.graphical)
            }
            .padding(18).foregroundStyle(Ink.ink).tint(Ink.ink).background(Ink.paper).presentationDetents([.medium, .large])
        }
    }

    private var line: some View {
        HStack {
            Text(property.name).foregroundStyle(Ink.quiet).lineLimit(1).frame(width: 120, alignment: .leading)
            if property.kind == "checkbox" { Image(systemName: checked ? "checkmark.square.fill" : "square").font(.title3) } else {
                Text(words.isEmpty ? "Empty" : words).foregroundStyle(words.isEmpty ? Ink.quiet : Ink.ink).multilineTextAlignment(.leading)
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 50).padding(.horizontal, 22).contentShape(Rectangle())
    }

    private var start: Date {
        guard case let .day(start, _)? = value else { return Date() }
        let parts = start.prefix(10).split(separator: "-").compactMap { Int($0) }
        return parts.count == 3 ? Calendar.current.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12)) ?? Date() : Date()
    }

    private func has(_ id: String) -> Bool {
        if case let .many(ids)? = value { return ids.contains(id) }
        return value == .words(id)
    }

    private func pick(_ id: String) {
        guard property.kind == "multi_select" else { return onSet(.words(id)) }
        var ids: [String] = []
        if case let .many(now)? = value { ids = now }
        if let i = ids.firstIndex(of: id) { ids.remove(at: i) } else { ids.append(id) }
        onSet(ids.isEmpty ? nil : .many(ids))
    }

    private func save() {
        switch property.read(text) {
        case let .success(next): if next != value { onSet(next) }
        case let .failure(why):
            wrong = why.why
            // An alert closes with its button: it comes back with what is wrong.
            Task { typing = true }
        }
    }
}
