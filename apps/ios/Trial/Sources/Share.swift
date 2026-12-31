import KeeperFrame
import SwiftUI

/// Who can open the page that is open. Android's is `Share.kt`.
@MainActor @Observable
final class Sharing {
    /// The page whose sheet is there.
    private(set) var page: PageRow?
    private(set) var access: Access?
    private(set) var people: [Person] = []
    /// Where anyone can read it, once it is published.
    private(set) var published: String?
    var problem: String?
    private(set) var busy = false
    @ObservationIgnored private let source: Source

    init(_ source: Source) { self.source = source }

    var shown: Bool {
        get { page != nil }
        set { if !newValue { page = nil } }
    }

    func show(_ of: PageRow) {
        (page, access, published, problem) = (of, nil, nil, nil)
        work(said) { _ in }
    }

    private func load(_ of: PageRow) async throws {
        let now = try await source.access(of.id)
        let address = try await source.published(of.id)
        let known = people.isEmpty ? try await source.people() : people
        if page?.id == of.id { (access, published, people) = (now, address, known) }
    }

    private func work(_ why: @escaping (Error) -> String, done: @escaping () -> Void = {}, _ act: @escaping (String) async throws -> Void) {
        guard let of = page, !busy else { return }
        (busy, problem) = (true, nil)
        Task {
            do {
                try await act(of.id)
                done()
                try await load(of)
            } catch { problem = why(error) }
            busy = false
        }
    }

    func change(_ line: AccessLine, _ next: Choice) {
        if let change = access?.change(line, next) { apply(change) }
    }

    func apply(_ change: Change, done: @escaping () -> Void = {}) {
        work({ ($0 as? ApiError).map { notShared($0.status, $0.code) } ?? said($0) }, done: done) { try await self.source.share($0, change) }
    }

    func publish(_ on: Bool) {
        work({ ($0 as? ApiError).map { notPublished($0.status, $0.code) } ?? said($0) }) { try await self.source.publish($0, on) }
    }
}

struct SharingSheet: View {
    let app: AppModel
    @Bindable var sharing: Sharing
    @State private var text = ""
    @State private var picked: Person?
    @State private var role = Role.edit

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Share").font(Titles.small).accessibilityAddTraits(.isHeader)
                Spacer()
                if let page = sharing.page, let address = app.source.address(page.id) { ShareLink("Send link", item: address) }
                Button("Done") { sharing.shown = false }.bold().padding(.leading, 8)
            }
            .frame(minHeight: 44).padding(.horizontal, 22).padding(.top, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    if let problem = sharing.problem { Text(problem).foregroundStyle(.red).padding(.vertical, 6) }
                    if let access = sharing.access {
                        if access.canShare { invite(access) }
                        ForEach(access.lines(app.source.account.workspace, sharing.people)) { line($0) }
                        if !access.canShare { Text("Only people with full access can change this.").font(.subheadline).foregroundStyle(Ink.quiet) }
                        Divider().padding(.vertical, 14)
                        publish(access)
                    } else if sharing.busy { Text("Looking who can open it").foregroundStyle(Ink.quiet) }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(22)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .foregroundStyle(Ink.ink).tint(Ink.ink).background(Ink.paper)
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private func invite(_ access: Access) -> some View {
        HStack {
            TextField("Email or name", text: $text).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.emailAddress).accessibilityIdentifier("invite")
                .onChange(of: text) { _, now in if picked?.name != now { (picked, sharing.problem) = (nil, nil) } }
            pick(role.label, "Role: \(role.label)", Role.allCases.map(Choice.role)) { if case let .role(next) = $0 { role = next } }
        }
        .padding(.horizontal, 14).frame(minHeight: 52).background(Ink.shade, in: RoundedRectangle(cornerRadius: 14))
        if picked == nil {
            ForEach(access.suggest(text, sharing.people)) { one in
                Button {
                    (picked, text) = (one, one.name)
                } label: { Text([one.name, one.email == one.name ? nil : one.email].compactMap { $0 }.joined(separator: " · ")).lineLimit(1) }
                    .frame(minHeight: 44).accessibilityIdentifier("name-\(one.name)")
            }
        }
        Button("Invite") {
            guard let who = picked.map({ Who.member($0.id) }) ?? invitee(text, sharing.people) else { return sharing.problem = "Pick a member, or type an email address." }
            sharing.apply(.give(who, role)) { (text, picked) = ("", nil) }
        }
        .bold().frame(minHeight: 44).disabled(sharing.busy || text.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    private func line(_ line: AccessLine) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(line.label).lineLimit(1)
                if let detail = line.detail { Text(detail).font(.subheadline).foregroundStyle(Ink.quiet).lineLimit(1) }
            }
            Spacer()
            if line.choices.isEmpty { Text(line.value.label).font(.subheadline).foregroundStyle(Ink.quiet) } else {
                pick(line.value.label, "\(line.label): \(line.value.label)", line.choices) { sharing.change(line, $0) }.disabled(sharing.busy)
            }
        }
        .frame(minHeight: 56)
    }

    private func pick(_ now: String, _ name: String, _ choices: [Choice], _ choose: @escaping (Choice) -> Void) -> some View {
        Menu {
            ForEach(choices, id: \.self) { one in Button(one.label, role: one == .remove ? .destructive : nil) { choose(one) } }
        } label: { HStack(spacing: 4) { Text(now); Image(systemName: "chevron.down").font(.caption) }.font(.subheadline.weight(.semibold)).frame(minHeight: 44) }
            .accessibilityLabel(name)
    }

    @ViewBuilder private func publish(_ access: Access) -> some View {
        Text("On the web").font(.headline).accessibilityAddTraits(.isHeader)
        if let address = sharing.published {
            Text(address).foregroundStyle(Ink.quiet).lineLimit(1)
            HStack(spacing: 20) {
                ShareLink("Send public link", item: address)
                if access.canShare { Button("Unpublish") { sharing.publish(false) }.disabled(sharing.busy) }
            }
            .frame(minHeight: 44)
        } else {
            Text("Anyone with the link can read this page and the pages under it, without signing in. Restricted pages stay private.").foregroundStyle(Ink.quiet)
            if !access.mayPublish { Text(notPublished(0, "turned_off_by_workspace")).foregroundStyle(Ink.quiet) } else if access.canShare {
                Button("Publish to web") { sharing.publish(true) }.bold().frame(minHeight: 44).disabled(sharing.busy)
            } else { Text("Not published. Someone with full access can publish it.").foregroundStyle(Ink.quiet) }
        }
    }
}
