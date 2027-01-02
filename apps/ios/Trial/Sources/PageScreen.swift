import KeeperDocument
import KeeperEditor
import KeeperFrame
import SwiftUI

private let kinds: [(name: String, kind: String, level: Int)] = [
    ("Text", "paragraph", 0), ("Heading 1", "heading", 1), ("Heading 2", "heading", 2), ("Heading 3", "heading", 3),
    ("List", "bulletListItem", 0), ("Numbered list", "numberedListItem", 0), ("To-do", "checkListItem", 0),
    ("Quote", "quote", 0), ("Callout", "callout", 0), ("Code", "codeBlock", 0),
]

struct PageScreen: View {
    let model: EditorModel
    let title: String
    let comments: Comments
    /// What was left open for the meeting this page is of.
    var before: [BriefGroup] = []
    var onBefore: (BriefRow) -> Void = { _ in }
    /// From a row, back to its database.
    var onBack: (() -> Void)?
    let onShare: () -> Void
    let onMenu: () -> Void
    /// How far down the reader is.
    let onScroll: (Double) -> Void

    var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if !before.isEmpty {
                        BriefGroups(groups: before, act: onBefore).padding(.horizontal, 20)
                        Divider().padding(.horizontal, 20).padding(.vertical, 12)
                    }
                    ForEach(model.rows) { row in
                        BlockRow(model: model, id: row.id, block: row.block, number: number(of: row.block))
                    }
                }
                .padding(.top, 12)
                .padding(.bottom, model.writing == nil ? 110 : 24)
                .background(GeometryReader { inside in
                    Color.clear.preference(key: Down.self, value: -inside.frame(in: .named("page")).minY)
                })
            }
            .coordinateSpace(.named("page"))
            .onPreferenceChange(Down.self) { down in MainActor.assumeIsolated { onScroll(down) } }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: model.caret?.block ?? model.writing?.block) { _, block in
                // A new line made below the last one on the screen is brought into view.
                if let row = model.rows.first(where: { $0.block.id == block }) { scroll.scrollTo(row.id) }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            HStack(spacing: 4) {
                if let onBack { IconButton(symbol: "chevron.left", name: "Back", act: onBack) } else { IconButton(symbol: "line.3.horizontal", name: "Menu", act: onMenu) }
                Text(title).font(.headline).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                Text(model.saved.rawValue).font(.footnote).foregroundStyle(Ink.quiet)
                IconButton(symbol: "person.badge.plus", name: "Share") {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    onShare()
                }
                IconButton(symbol: "text.bubble", name: comments.open == 0 ? "Comments" : "Comments, \(comments.open) open") { say(on: nil) }
                    .overlay(alignment: .topTrailing) { if comments.open > 0 { Circle().fill(Ink.mark).frame(width: 9, height: 9).padding(9).allowsHitTesting(false).accessibilityHidden(true) } }
            }
            .padding(.horizontal, 6).frame(height: 52).background(Ink.paper)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let writing = model.writing, model.saved != .readOnly { Tools(model: model, at: writing) { say(on: writing.block) } }
        }
        .background(Ink.paper)
    }

    private func say(on block: String?) {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        comments.show(on: block)
    }

    private struct Down: PreferenceKey {
        static let defaultValue = 0.0
        static func reduce(value: inout Double, nextValue: () -> Double) { value = nextValue() }
    }

    /// "3." is counted, never stored: the lines of its list before it, as deep as it.
    private func number(of block: Block) -> Int {
        guard block.kind == "numberedListItem", let index = model.blocks.firstIndex(where: { $0.id == block.id }) else { return 0 }
        var count = 1
        for before in model.blocks[..<index].reversed() {
            if before.depth > block.depth { continue }
            if before.depth < block.depth || before.kind != block.kind { break }
            count += 1
        }
        return count
    }
}

private struct BlockRow: View {
    let model: EditorModel
    let id: String
    let block: Block
    let number: Int

    var body: some View {
        let props = properties(block.props)
        Group {
            if block.editable { row(props) } else { Other(block: block, props: props) }
        }
        .padding(.leading, 20 + 22 * CGFloat(block.depth))
        .padding(.trailing, 20)
    }

    private func row(_ props: [String: Any]) -> some View {
        let level = props["level"] as? Int ?? 1
        let font = fontOf(level)
        let boxed = block.kind == "codeBlock" || block.kind == "callout"
        return HStack(alignment: .top, spacing: 0) {
            switch block.kind {
            case "bulletListItem": Text("•").font(Font(font)).frame(width: 22, alignment: .leading).accessibilityHidden(true)
            case "numberedListItem": Text("\(number).").font(Font(font)).foregroundStyle(Ink.quiet).frame(minWidth: 26, alignment: .leading)
            case "toggleListItem": Text("▾").font(Font(font)).foregroundStyle(Ink.quiet).frame(width: 22, alignment: .leading).accessibilityHidden(true)
            case "quote": Ink.ink.frame(width: 3).padding(.trailing, 14)
            case "checkListItem": box(props["checked"] as? Bool ?? false)
            default: EmptyView()
            }
            HStack(alignment: .top, spacing: 8) {
                if block.kind == "callout", let emoji = props["emoji"] as? String { Text(emoji) }
                BlockText(model: model, id: id, block: block, font: font, name: nameOf(level))
            }
            .padding(boxed ? 12 : 0)
            .background(boxed ? Ink.shade : .clear, in: RoundedRectangle(cornerRadius: 10))
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, block.kind == "heading" ? 18 : 4)
        .padding(.bottom, 4)
    }

    private func box(_ checked: Bool) -> some View {
        Button { model.editor.check(block.id, !checked) } label: {
            Image(systemName: checked ? "checkmark.square.fill" : "square").font(.title3).frame(width: 30, height: 26, alignment: .leading)
                .contentShape(Rectangle().inset(by: -8))
        }
        .disabled(model.saved == .readOnly)
        .accessibilityLabel("Done: \(block.words)")
        .accessibilityAddTraits(checked ? .isSelected : [])
    }

    /// Grows with the text size the person chose on the phone.
    private func fontOf(_ level: Int) -> UIFont {
        func sized(_ size: CGFloat, _ weight: UIFont.Weight) -> UIFont { UIFontMetrics.default.scaledFont(for: .systemFont(ofSize: size, weight: weight)) }
        switch block.kind {
        case "heading": return Titles.font(level == 1 ? 34 : level == 2 ? 24 : 20)
        case "codeBlock": return UIFontMetrics.default.scaledFont(for: .monospacedSystemFont(ofSize: 15, weight: .regular))
        default: return sized(17, .regular)
        }
    }

    private func nameOf(_ level: Int) -> String {
        if block.kind == "heading" { return "Heading \(level)" }
        return kinds.first { $0.kind == block.kind }?.name ?? "Text"
    }
}

/// What is not written in here: shown, or named, and left as it is.
private struct Other: View {
    let block: Block
    let props: [String: Any]

    var body: some View {
        switch block.kind {
        // The columns' blocks follow as their own rows.
        case "column", "columnList": EmptyView()
        case "divider": Divider().padding(.vertical, 14)
        default:
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.subheadline.weight(.semibold))
                Text(more ?? (block.known ? "Open it on the web to change it" : "This app does not know this yet. It is kept as it is.")).font(.footnote).foregroundStyle(Ink.quiet)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(Ink.shade, in: RoundedRectangle(cornerRadius: 12))
            .padding(.vertical, 6)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(block.id)
        }
    }

    private var name: String {
        switch block.kind {
        case "image": "Picture"
        case "tableOfContents": "Contents"
        case "syncedBlock": "Synced block"
        default: block.kind.prefix(1).uppercased() + block.kind.dropFirst()
        }
    }

    private var more: String? {
        ["caption", "title", "name", "label", "url"].lazy.compactMap { props[$0] as? String }.first { !$0.isEmpty }
    }
}

private struct Tools: View {
    let model: EditorModel
    let at: Writing
    let onComment: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 2) {
                    Menu {
                        ForEach(kinds, id: \.name) { one in
                            Button(one.name) { model.editor.turnInto(at.block, one.kind, level: one.level, at: at.until) }
                        }
                    } label: { Image(systemName: "textformat").frame(width: 46, height: 46) }
                    .accessibilityLabel("Kind of block")
                    tool("text.bubble", "Comment on this", onComment)
                    style("bold", "Bold", "bold")
                    style("italic", "Italic", "italic")
                    style("underline", "Underline", "underline")
                    style("strikethrough", "Strikethrough", "strike")
                    style("chevron.left.forwardslash.chevron.right", "Code", "code")
                    tool("plus", "New line below") { model.editor.insertAfter(at.block) }
                    tool("arrow.uturn.backward", "Undo", enabled: model.canUndo) { model.editor.undo() }
                    tool("arrow.uturn.forward", "Redo", enabled: model.canRedo) { model.editor.redo() }
                }
                .padding(.horizontal, 6)
            }
            Button("Done") { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
                .fontWeight(.semibold).padding(.horizontal, 14).frame(height: 46)
        }
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
    }

    private func style(_ symbol: String, _ name: String, _ style: String) -> some View {
        let some = at.from < at.until
        let on = some && model.editor.hasAll(at.block, from: at.from, until: at.until, style)
        return tool(symbol, name, enabled: some, on: on) { model.editor.toggle(at.block, from: at.from, until: at.until, style) }
    }

    private func tool(_ symbol: String, _ name: String, enabled: Bool = true, on: Bool = false, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            Image(systemName: symbol).frame(width: 46, height: 46).background(on ? Ink.shade : .clear, in: RoundedRectangle(cornerRadius: 10))
        }
        .disabled(!enabled)
        .accessibilityLabel(name)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
