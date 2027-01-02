import KeeperFrame
import SwiftUI

/// The next meeting in the person's calendar, and what was left open for it.
struct Ahead: Identifiable {
    let meeting: Coming
    let brief: Brief?
    var id: String { meeting.key }

    /// What Home says of it.
    var open: [BriefGroup] { firstOfEach(brief?.open(now: Date()) ?? []) }
    /// One of a later day is there only when something was left open for it.
    var shows: Bool { meeting.from < comingWindow(Date()).from.addingTimeInterval(86400) || !open.isEmpty }
}

/// What a page has above its own words, when it is that of a meeting still to come.
struct Reminder {
    let page: String
    let brief: Brief
}

/// What was left open, each kind under its name: on Home and on the meeting's page. Android's is in Before.kt.
struct BriefGroups: View {
    let groups: [BriefGroup]
    let act: (BriefRow) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(groups, id: \.label) { group in
                ForEach(Array(group.rows.enumerated()), id: \.offset) { at, row in
                    if row.page == nil {
                        words(row, under: at == 0 ? group.label : nil).accessibilityElement(children: .combine)
                    } else {
                        Button { act(row) } label: { words(row, under: at == 0 ? group.label : nil) }.buttonStyle(.plain)
                    }
                }
            }
        }
    }

    private func words(_ row: BriefRow, under label: String?) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            if let label { Text(label).font(.footnote.weight(.semibold)).foregroundStyle(Ink.quiet) }
            Text(row.text).font(.callout).multilineTextAlignment(.leading)
            if let more = row.more { Text(more).font(.footnote).foregroundStyle(Ink.quiet) }
        }
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }
}
