import KeeperDocument
import KeeperEditor
import SwiftUI
import UIKit

/// The words of one block, in a text view: it can hold a mention among them,
/// and tells of a Backspace before the first letter, which SwiftUI's cannot.
struct BlockText: UIViewRepresentable {
    let model: EditorModel
    let block: Block
    let font: UIFont
    let name: String

    func makeCoordinator() -> Coordinator { Coordinator(model) }

    func makeUIView(context: Context) -> Field {
        let view = Field()
        view.delegate = context.coordinator
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        // What the phone guesses comes next stands in the text before it is accepted: it must never reach the page.
        view.inlinePredictionType = .no
        if block.kind == "codeBlock" {
            view.autocorrectionType = .no
            view.autocapitalizationType = .none
            view.smartQuotesType = .no
            view.smartDashesType = .no
            view.spellCheckingType = .no
        }
        view.accessibilityIdentifier = block.id
        return view
    }

    func updateUIView(_ view: Field, context: Context) {
        let coordinator = context.coordinator
        coordinator.block = block
        coordinator.font = font
        coordinator.view = view
        model.shown(coordinator, block.id)
        view.isEditable = model.saved != .readOnly
        view.accessibilityLabel = name
        view.onBackspaceAtStart = { [model, id = block.id] in
            if !model.elsewhere(from: id, "") { model.editor.backspaceAtStart(id) }
        }
        coordinator.draw(view, font)
        if let asked = model.caret, asked.block == block.id { coordinator.place(view, asked) }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Field, context _: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width < .infinity else { return nil }
        return CGSize(width: width, height: ceil(uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height))
    }

    final class Field: UITextView {
        var onBackspaceAtStart: () -> Void = {}
        var onShown: (() -> Void)?

        // The page has its own undo: this one would know only of its own words.
        override var undoManager: UndoManager? { nil }

        override func deleteBackward() {
            if markedTextRange == nil, selectedRange == NSRange(location: 0, length: 0) { return onBackspaceAtStart() }
            super.deleteBackward()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            onShown?()
            onShown = nil
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        private let model: EditorModel
        var block: Block?
        var font = UIFont.preferredFont(forTextStyle: .body)
        weak var view: Field?
        private var drawn: (spans: [Span], font: UIFont)?
        /// The words both the view and the document had last. A view that says
        /// something else holds a letter that is still on its way here.
        private var told = ""
        /// This is changing the view, not the person.
        private var drawing = false

        init(_ model: EditorModel) { self.model = model }

        /// What the document says wins, but never while a word is being composed: that would break Malayalam or Japanese typing.
        func draw(_ view: UITextView, _ font: UIFont) {
            // A letter being put in can make SwiftUI draw before it is told here: drawing now would take the letter out.
            guard view.markedTextRange == nil, view.text == told else { return }
            // Read now: SwiftUI can draw this field again with the block it was given before the last letter.
            guard let id = block?.id, let block = model.editor.blocks.first(where: { $0.id == id }) else { return }
            let same = told == block.words
            if same, let drawn, drawn.font == font, drawn.spans == block.spans || (plain(drawn.spans) && plain(block.spans)) {
                self.drawn = (block.spans, font)
                return
            }
            drawing = true
            defer { drawing = false }
            let text = styled(block.spans, font)
            if same {
                // Only how it looks: the caret and the keyboard's suggestions stay.
                view.textStorage.beginEditing()
                text.enumerateAttributes(in: NSRange(location: 0, length: text.length)) { attributes, range, _ in
                    view.textStorage.setAttributes(attributes, range: range)
                }
                view.textStorage.endEditing()
            } else {
                let at = min(view.selectedRange.location, text.length)
                view.attributedText = text
                view.selectedRange = NSRange(location: at, length: 0)
            }
            told = block.words
            view.typingAttributes = [.font: font, .foregroundColor: Ink.text]
            drawn = (block.spans, font)
        }

        private func plain(_ spans: [Span]) -> Bool { spans.allSatisfy { $0.atom == nil && $0.marks.isEmpty } }

        func place(_ view: Field, _ asked: Caret) {
            // After this drawing: taking the caret changes what is being drawn.
            let later = { [weak self] in
                DispatchQueue.main.async {
                    guard let self, self.model.caret == asked else { return }
                    _ = self.take(asked)
                }
            }
            if view.window == nil { view.onShown = later } else { later() }
        }

        var hasCaret: Bool { view?.isFirstResponder == true }

        /// The caret comes here; false when this field is not on the screen yet.
        func take(_ asked: Caret) -> Bool {
            guard let view, view.window != nil else { return false }
            draw(view, font)
            guard view.isFirstResponder || view.becomeFirstResponder() else { return false }
            model.took(asked)
            view.selectedRange = NSRange(location: min(asked.at, view.textStorage.length), length: 0)
            return true
        }

        /// Writes at the caret, or with "" takes out what is before it, as the keyboard would.
        func put(_ words: String) {
            guard let view, let id = block?.id else { return }
            let now = view.text as NSString
            var range = view.selectedRange
            if words.isEmpty, range.length == 0 {
                guard range.location > 0 else { return model.editor.backspaceAtStart(id) }
                range = now.rangeOfComposedCharacterSequence(at: range.location - 1)
            }
            let after = range.location + words.utf16.count
            model.editor.typed(id, now.replacingCharacters(in: range, with: words), at: after)
            draw(view, font)
            // A Return or "# " asks for the caret itself.
            if model.caret == nil { view.selectedRange = NSRange(location: min(after, view.textStorage.length), length: 0) }
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            // A word the keyboard corrects takes the place of another: that is this field's own.
            if let block, text.isEmpty || range.length == 0, model.elsewhere(from: block.id, text) { return false }
            // A line ends in the document, not in this field.
            guard text.contains("\n"), let block, block.kind != "codeBlock" else { return true }
            let now = (view.text as NSString).replacingCharacters(in: range, with: text)
            model.editor.typed(block.id, now, at: range.location + text.utf16.count)
            return false
        }

        func textViewDidChange(_ view: UITextView) {
            guard !drawing, let block else { return }
            told = view.text
            model.editor.typed(block.id, view.text, at: view.selectedRange.location + view.selectedRange.length)
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            guard !drawing, view.isFirstResponder else { return }
            writing(view)
        }

        func textViewDidBeginEditing(_ view: UITextView) { writing(view) }

        func textViewDidEndEditing(_: UITextView) {
            if model.writing?.block == block?.id { model.writing = nil }
        }

        private func writing(_ view: UITextView) {
            guard let block else { return }
            let range = view.selectedRange
            let now = Writing(block: block.id, from: range.location, until: range.location + range.length)
            if model.writing != now { model.writing = now }
        }
    }
}

/// The styles of the document, and a name for each thing that is not text.
func styled(_ spans: [Span], _ font: UIFont) -> NSAttributedString {
    let out = NSMutableAttributedString()
    for span in spans {
        if let kind = span.atom {
            let attachment = NSTextAttachment()
            let label = labelOf(kind, span.props)
            let image = picture(of: label, font)
            attachment.image = image
            attachment.accessibilityLabel = label
            attachment.bounds = CGRect(x: 0, y: font.descender, width: image.size.width, height: image.size.height)
            let one = NSMutableAttributedString(attachment: attachment)
            one.addAttributes([.font: font, .foregroundColor: Ink.text], range: NSRange(location: 0, length: one.length))
            out.append(one)
            continue
        }
        out.append(NSAttributedString(string: span.text, attributes: look(of: span.marks, font)))
    }
    return out
}

private func look(of marks: [Mark], _ font: UIFont) -> [NSAttributedString.Key: Any] {
    var look: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: Ink.text]
    var traits = font.fontDescriptor.symbolicTraits
    var shape = font
    for mark in marks {
        switch mark.name {
        case "bold": traits.insert(.traitBold)
        case "italic": traits.insert(.traitItalic)
        case "code":
            shape = .monospacedSystemFont(ofSize: font.pointSize - 1, weight: .regular)
            look[.backgroundColor] = Ink.shadeFill
        case "underline", "link": look[.underlineStyle] = NSUnderlineStyle.single.rawValue
        case "strike": look[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        case "textColor": if let colour = colours[mark.value] { look[.foregroundColor] = colour }
        case "backgroundColor": if let colour = colours[mark.value] { look[.backgroundColor] = colour.withAlphaComponent(0.25) }
        default: break
        }
    }
    let wanted = traits.intersection([.traitBold, .traitItalic]).union(shape.fontDescriptor.symbolicTraits)
    if let descriptor = shape.fontDescriptor.withSymbolicTraits(wanted) { shape = UIFont(descriptor: descriptor, size: 0) }
    look[.font] = shape
    return look
}

private let colours: [String: UIColor] = [
    "gray": Ink.colour(0x9B9A97), "brown": Ink.colour(0x8D5B4C), "red": Ink.colour(0xD1383D), "orange": Ink.colour(0xC9651B), "yellow": Ink.colour(0xB98E00),
    "green": Ink.colour(0x3F7F57), "blue": Ink.colour(0x2E6FA8), "purple": Ink.colour(0x7446A8), "pink": Ink.colour(0xB0417F),
]

func properties(_ json: String) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
}

private func labelOf(_ kind: String, _ props: String) -> String {
    let all = properties(props)
    func first(_ names: String...) -> String? { names.lazy.compactMap { all[$0] as? String }.first { !$0.isEmpty } }
    switch kind {
    case "mention": return "@" + (first("label", "name") ?? "someone")
    case "pageLink": return first("title", "label") ?? "Page"
    case "dateMention": return first("date", "start", "label") ?? "Date"
    case "inlineEquation": return first("latex") ?? "Equation"
    default: return kind
    }
}

private func picture(of label: String, _ font: UIFont) -> UIImage {
    let words = NSAttributedString(string: label, attributes: [.font: font, .foregroundColor: Ink.text])
    let size = words.size()
    let box = CGSize(width: ceil(size.width) + 8, height: ceil(size.height))
    return UIGraphicsImageRenderer(size: box).image { _ in
        Ink.shadeFill.setFill()
        UIBezierPath(roundedRect: CGRect(origin: .zero, size: box), cornerRadius: 5).fill()
        words.draw(at: CGPoint(x: 4, y: 0))
    }
}
