import KeeperEditor
import KeeperFrame
import SwiftUI

struct Member: Identifiable {
    let id: String
    let name: String
    let email: String?
    let role: String
}

/// How the person's recordings are kept. `notice`: their own words for the others, or nil for ours.
struct Habits {
    var writeNotes = false
    var hideNumbers = false
    var notice: String?
}

/// You, how your meetings are kept, the workspace, and the trash. The rest is on the website. Android's is `Settings.kt`.
struct SettingsRows: View {
    let app: AppModel
    @State private var naming = false
    @State private var noticing = false
    @State private var leaving = false
    @State private var text = ""
    @State private var reading: Refused?

    var body: some View {
        let who = app.source.account
        Group {
            entry("Name", who.displayName ?? "Not set") { (text, naming) = (who.displayName ?? "", true) }
            entry("Email", who.email ?? "Not signed in")
        }
        .alert("Your name", isPresented: $naming) {
            TextField("Your name", text: $text)
            Button("Cancel", role: .cancel) {}
            Button("Save") { app.call(text) }
        }
        // A page that is gone, or closed to this person: what was written in it is only here.
        if !app.refused.isEmpty {
            part("Not taken by the server")
                .confirmationDialog(reading?.title ?? "", isPresented: Binding { reading != nil } set: { if !$0 { reading = nil } }, titleVisibility: .visible, presenting: reading) { one in
                    Button("Send it somewhere") { app.passing = ShareSheet.Words(text: "\(one.title)\n\n\(one.words)") }
                    Button("Delete it", role: .destructive) { app.forget(one) }
                } message: { Text($0.words.prefix(600)) }
            ForEach(app.refused) { one in entry(one.title, "Send it somewhere or put it away") { reading = one } }
        }
        part("Your meetings")
        if let problem = app.habits.problem { quiet(problem) }
        if let habits = app.habits.rows?.first {
            toggle("Write the notes by itself", "When a recording of yours has been written out", habits.writeNotes) { app.keep(Habits(writeNotes: $0, hideNumbers: habits.hideNumbers, notice: habits.notice)) }
            toggle("Hide numbers", "Cards, bank accounts, IDs, phones and addresses are taken out of what was said", habits.hideNumbers) { app.keep(Habits(writeNotes: habits.writeNotes, hideNumbers: $0, notice: habits.notice)) }
            entry("What the others are told", habits.notice ?? "Keeper's own words") { (text, noticing) = (habits.notice ?? "", true) }
                .alert("What the others are told", isPresented: $noticing) {
                    TextField("Keeper's own words", text: $text)
                    Button("Cancel", role: .cancel) {}
                    Button("Save") {
                        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        app.keep(Habits(writeNotes: habits.writeNotes, hideNumbers: habits.hideNumbers, notice: words.isEmpty ? nil : String(words.prefix(1000))))
                    }
                } message: { Text("{link} is where the link to see and stop the recording goes. Leave it empty for Keeper's own words.") }
        }
        part(who.workspace)
        if let problem = app.members.problem { quiet(problem) }
        ForEach(app.members.rows ?? []) { one in entry(one.name, [one.role, one.email == one.name ? nil : one.email].compactMap { $0 }.joined(separator: " · ")) }
        part("Trash")
        if let problem = app.trashed.problem { quiet(problem) }
        if app.trashed.rows?.isEmpty == true { quiet("Nothing in the trash.") }
        ForEach(app.trashed.rows ?? []) { row in
            HStack {
                Text([row.icon, row.title].compactMap { $0 }.joined(separator: " ")).lineLimit(1)
                Spacer()
                Button("Put back") { app.restore(row) }.bold().buttonStyle(.borderless).accessibilityLabel("Put back \(row.title)")
            }
            .frame(minHeight: 50).padding(.horizontal, 24).plain()
        }
        quiet("Everything else, like templates, integrations and security, is on the website.")
        Button("Sign out", role: .destructive) { leaving = true }.fontWeight(.semibold).foregroundStyle(.red).frame(minHeight: 50).padding(.horizontal, 24).plain()
            .alert("Sign out of Keeper?", isPresented: $leaving) {
                Button("Cancel", role: .cancel) {}
                Button("Sign out", role: .destructive) { app.leave() }
            } message: { Text(app.unsaved ? "Something you did here has not reached the server yet. It is lost if you sign out now." : "Your notes stay in your workspace.") }
    }

    private func part(_ words: String) -> some View {
        Text(words).font(.footnote.weight(.semibold)).foregroundStyle(Ink.quiet).accessibilityAddTraits(.isHeader).padding(EdgeInsets(top: 22, leading: 24, bottom: 4, trailing: 24)).plain()
    }

    private func quiet(_ words: String) -> some View { Text(words).foregroundStyle(Ink.quiet).padding(.horizontal, 24).padding(.vertical, 10).plain() }

    private func entry(_ name: String, _ words: String, _ act: (() -> Void)? = nil) -> some View {
        Button { act?() } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(name).lineLimit(1)
                Text(words).font(.subheadline).foregroundStyle(Ink.quiet).lineLimit(2)
            }
            .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading).padding(.horizontal, 24).contentShape(Rectangle())
        }
        .buttonStyle(.plain).allowsHitTesting(act != nil).accessibilityRemoveTraits(act == nil ? .isButton : []).plain()
    }

    private func toggle(_ name: String, _ words: String, _ on: Bool, _ change: @escaping (Bool) -> Void) -> some View {
        Toggle(isOn: Binding { on } set: { change($0) }) {
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                Text(words).font(.subheadline).foregroundStyle(Ink.quiet)
            }
        }
        .padding(.horizontal, 24).padding(.vertical, 6).plain()
    }
}
