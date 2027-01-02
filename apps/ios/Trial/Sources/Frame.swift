import KeeperFrame
import SwiftUI
import UIKit

/// The whole app: the page over the side menu, the foot, and what comes over them.
struct Whole: View {
    @Bindable var app: AppModel
    /// Where the page is beside the menu.
    @State private var x = 0.0
    @State private var pulledFrom = 0.0
    @State private var away = false
    @State private var down = 0.0
    @Environment(\.accessibilityReduceMotion) private var still

    private var writing: Bool { app.page?.model.writing != nil }

    var body: some View {
        let recording = app.recording
        VStack(spacing: 0) {
            if recording.shown { RecordingStrip(recording: recording) { app.tellOthers() } }
            screens
        }
        .alert(recording.rule?.words.title ?? "", isPresented: .constant(recording.rule != nil), presenting: recording.rule) { rule in
            if let go = rule.words.go {
                Button(go) { recording.accept() }
                Button("Cancel", role: .cancel) { recording.cancel() }
            } else {
                Button("OK") { recording.cancel() }
            }
        } message: { Text($0.words.text) }
        .alert("Recording", isPresented: Binding { recording.problem != nil } set: { if !$0 { recording.problem = nil } }) {
            Button("OK") {}
        } message: { Text(recording.problem ?? "") }
        .sheet(item: $app.passing) { ShareSheet(words: $0).presentationDetents([.medium, .large]) }
    }

    private var screens: some View {
        GeometryReader { screen in
            let width = menuWidth(screen.size.width)
            let part = max(0, min(1, x / width))
            ZStack(alignment: .leading) {
                Ink.side.ignoresSafeArea()
                if x > 0 {
                    Menu(app: app) { move(to: 0) }
                        .frame(width: width)
                        .opacity(0.25 + 0.75 * part)
                        .offset(x: -44 * (1 - part))
                }
                over(screen.size.width)
                    .overlay {
                        if x > 0 {
                            Color.black.opacity(0.07 * part).ignoresSafeArea()
                                .contentShape(Rectangle())
                                .onTapGesture { move(to: 0) }
                                .accessibilityElement()
                                .accessibilityLabel("Close the menu")
                                .accessibilityAddTraits(.isButton)
                                .accessibilityIdentifier("close-menu")
                        }
                    }
                    .background(Ink.paper.ignoresSafeArea())
                    .mask(RoundedRectangle(cornerRadius: 46 * min(1, part / 0.6), style: .continuous).ignoresSafeArea())
                    .shadow(color: .black.opacity(x > 0 ? 0.16 : 0), radius: 18)
                    .offset(x: x)
            }
            .background(Pull(
                begins: { right in !writing && !app.writing && !app.wondering && (right || x > 0) },
                onBegan: { pulledFrom = x },
                onMoved: { by in
                    let before = pulledFrom + by > width / 2
                    if before != (x > width / 2) { UIImpactFeedbackGenerator(style: .soft).impactOccurred() }
                    x = pulledTo(pulledFrom + by, width)
                },
                onEnded: { speed in move(to: opensAt(x, speed: speed, width) ? width : 0, speed: speed) }
            ))
            .environment(\.openMenu) { move(to: width) }
        }
        .sheet(isPresented: $app.writing) { NoteSheet(words: "Write anything", button: "Save") { app.save($0) } }
        .sheet(isPresented: $app.wondering) {
            NoteSheet(words: app.page == nil ? "Ask your notes" : "Ask about this page", button: "Ask", start: app.asking.unsent) { app.ask($0) }
        }
        .sheet(isPresented: Bindable(app.sharing).shown) { SharingSheet(app: app, sharing: app.sharing) }
        .sheet(isPresented: Bindable(app.comments).shown) { if let page = app.page { CommentsSheet(app: app, comments: app.comments, model: page.model) } }
        .fullScreenCover(isPresented: $app.searching) { SearchScreen(app: app).foregroundStyle(Ink.ink).tint(Ink.ink) }
    }

    private func move(to end: Double, speed: Double = 0) {
        guard !still else { return withAnimation(.easeOut(duration: 0.17)) { x = end } }
        let way = end - x
        let start = way == 0 ? 0 : max(-30, min(30, speed / way))
        withAnimation(.interpolatingSpring(Spring(response: 0.42, dampingRatio: 0.88), initialVelocity: start)) { x = end }
    }

    private func over(_ width: Double) -> some View {
        ZStack(alignment: .bottom) {
            if let page = app.page {
                PageScreen(model: page.model, title: page.row.title, comments: app.comments, before: app.reminder, onBefore: { app.open($0) }, onBack: app.base == nil ? nil : { app.back() }, onShare: { app.sharing.show(page.row) }, onMenu: { move(to: menuWidth(width)) }) { now in
                    let next = awayAfter(away, from: down, to: now)
                    if abs(now - down) > 5 { down = now }
                    if next != away { away = next }
                }
                .id(page.id)
            } else if let base = app.base {
                BaseScreen(base: base, onMenu: { move(to: menuWidth(width)) }) { row in
                    app.open(PageRow(id: row.id, title: row.title.isEmpty ? "Untitled" : row.title, icon: row.icon, updatedAt: Date(), under: base.row.title))
                }
                .id(ObjectIdentifier(base))
            } else {
                if app.screen == .ask { AskScreen(app: app) } else { PlaceScreen(app: app) }
            }
            if !writing {
                Foot(here: app.page == nil && app.base == nil ? app.screen.place : nil, waiting: app.meetings.rows?.contains(where: \.waits) ?? false, away: away && app.page != nil) { place in
                    app.go(Screen.allCases.first { $0.place == place }!)
                } beside: {
                    if let waits = app.unwritten {
                        WideButton(words: app.composing ? "Writing the notes" : "Write the notes", symbol: "square.and.pencil") { app.writeNotes(waits) }
                    } else if app.page != nil {
                        FootBox(words: "Ask about this page") { app.wondering = true }
                        RoundButton(symbol: "square.and.pencil", name: "New note") { app.writing = true }
                    } else if let base = app.base {
                        if base.about != nil { WideButton(words: "New row", symbol: "plus") { base.naming = true } }
                    } else if app.screen == .home {
                        FootBox(words: "Write anything") { app.writing = true }
                    } else if app.screen == .meetings, app.recording.phase == .idle {
                        WideButton(words: "Record now", symbol: "mic") { app.recording.begin() }
                    } else if app.screen == .ask {
                        FootBox(words: "Ask your notes") { app.wondering = true }
                    } else if app.screen == .pages {
                        WideButton(words: "New page", symbol: "plus") { app.newPage() }
                    }
                }
            }
            if let notice = app.notice {
                Said(notice: notice) { if app.notice?.id == notice.id { app.notice = nil } }.id(notice.id).padding(.bottom, 74)
            }
        }
        .onChange(of: app.page?.id) { _, _ in (away, down) = (false, 0) }
    }
}

private struct OpenMenuKey: EnvironmentKey {
    nonisolated(unsafe) static let defaultValue: () -> Void = {}
}

extension EnvironmentValues {
    var openMenu: () -> Void {
        get { self[OpenMenuKey.self] }
        set { self[OpenMenuKey.self] = newValue }
    }
}

/// One finger sideways, over whatever is on the screen: a press on a button ends where a pull begins.
private struct Pull: UIViewRepresentable {
    /// Is a pull that starts to the right (or else to the left) one of ours?
    let begins: (_ right: Bool) -> Bool
    let onBegan: () -> Void
    let onMoved: (Double) -> Void
    let onEnded: (Double) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> Holder {
        let view = Holder()
        view.isUserInteractionEnabled = false
        view.pan = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.pan))
        view.pan?.maximumNumberOfTouches = 1
        view.pan?.delegate = context.coordinator
        return view
    }

    func updateUIView(_: Holder, context: Context) { context.coordinator.pull = self }

    final class Holder: UIView {
        var pan: UIPanGestureRecognizer?

        override func willMove(toWindow window: UIWindow?) {
            super.willMove(toWindow: window)
            guard let pan else { return }
            pan.view?.removeGestureRecognizer(pan)
            window?.addGestureRecognizer(pan)
        }
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var pull: Pull?

        @objc func pan(_ pan: UIPanGestureRecognizer) {
            switch pan.state {
            case .began: pull?.onBegan()
            case .changed: pull?.onMoved(pan.translation(in: pan.view).x)
            case .ended: pull?.onEnded(pan.velocity(in: pan.view).x)
            case .cancelled, .failed: pull?.onEnded(0)
            default: break
            }
        }

        /// The foot's button is slid sideways itself.
        func gestureRecognizer(_ pan: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let window = pan.view else { return false }
            return touch.location(in: window).y < window.bounds.height - window.safeAreaInsets.bottom - 76
        }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer, let window = pan.view as? UIWindow else { return false }
            // Nothing of ours moves under a sheet.
            guard window.rootViewController?.presentedViewController == nil else { return false }
            let speed = pan.velocity(in: window)
            return abs(speed.x) > abs(speed.y) * 1.15 && pull?.begins(speed.x > 0) == true
        }
    }
}

private struct Menu: View {
    let app: AppModel
    let close: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(app.source.account.workspace).font(Titles.small).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                IconButton(symbol: "magnifyingglass", name: "Search") {
                    close()
                    app.searching = true
                }
            }
            .padding(.leading, 22).padding(.trailing, 10).frame(height: 60)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    let unread = app.inbox.rows?.count(where: \.unread) ?? 0
                    row("Inbox", "tray", here: app.page == nil && app.base == nil && app.screen == .inbox, count: unread) { app.go(.inbox) }
                    row("All pages", "doc.on.doc", here: app.page == nil && app.base == nil && app.screen == .pages) { app.go(.pages) }
                    let favorites = app.favorites.rows ?? []
                    if !favorites.isEmpty { title("Favorites") }
                    ForEach(favorites) { page($0) }
                    let recent = (app.library.rows ?? []).filter { one in !favorites.contains { $0.id == one.id } }.prefix(12)
                    if !recent.isEmpty { title("Edited last") }
                    ForEach(recent) { page($0) }
                }
                .padding(.horizontal, 10)
            }
            HStack {
                Text(app.source.account.displayName ?? app.source.account.email ?? "").foregroundStyle(Ink.quiet).lineLimit(1)
                Spacer()
                IconButton(symbol: "gearshape", name: "Settings") {
                    app.go(.settings)
                    close()
                }
                WideButton(words: "New page", symbol: "plus") {
                    app.newPage()
                    close()
                }
            }
            .padding(.leading, 22).padding(.trailing, 14).padding(.vertical, 8)
        }
        .accessibilityIdentifier("side-menu")
    }

    private func title(_ words: String) -> some View {
        Text(words).font(.footnote.weight(.semibold)).foregroundStyle(Ink.quiet).padding(EdgeInsets(top: 18, leading: 12, bottom: 4, trailing: 12)).accessibilityAddTraits(.isHeader)
    }

    private func page(_ one: PageRow) -> some View {
        row(one.title, "doc.text", icon: one.icon, here: (app.page?.id ?? app.base?.row.id) == one.id) { app.open(one) }
    }

    private func row(_ name: String, _ symbol: String, icon: String? = nil, here: Bool, count: Int = 0, act: @escaping () -> Void) -> some View {
        Button {
            act()
            close()
        } label: {
            HStack(spacing: 12) {
                Group { if let icon { Text(icon) } else { Image(systemName: symbol).foregroundStyle(here ? Ink.ink : Ink.quiet) } }.frame(width: 24).accessibilityHidden(true)
                Text(name).fontWeight(here ? .semibold : .regular).lineLimit(1)
                Spacer()
                if count > 0 { Text("\(count)").font(.footnote.weight(.semibold)).foregroundStyle(Ink.quiet) }
            }
            .padding(.horizontal, 12).frame(minHeight: 46)
            .background(here ? Ink.shade : .clear, in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(here ? .isSelected : [])
    }
}

/// The foot of the screen: Home, Meetings and Ask behind one button, and what
/// the screen offers beside it. A tap opens the button over the row; or press,
/// slide to a name and let go. `away` while the person reads down.
struct Foot<Beside: View>: View {
    let here: Place?
    let waiting: Bool
    let away: Bool
    let onPlace: (Place) -> Void
    @ViewBuilder let beside: Beside
    @State private var open = false
    @State private var under: Place?
    @State private var press: (began: Bool, sliding: Bool, moved: Bool) = (false, false, false)
    @State private var hold: Task<Void, Never>?

    var body: some View {
        ZStack(alignment: .bottom) {
            if open {
                Color.clear.contentShape(Rectangle()).ignoresSafeArea().onTapGesture { set(false) }.accessibilityHidden(true)
            }
            GeometryReader { row in
                ZStack(alignment: .leading) {
                    HStack(spacing: 10) {
                        Spacer(minLength: 0)
                        beside
                    }
                    .padding(.leading, 64)
                    .opacity(open ? 0 : 1)
                    .allowsHitTesting(!open)
                    .accessibilityHidden(open)
                    button(row.size.width)
                    if open { names }
                }
            }
            .frame(height: 54)
            .padding(.horizontal, 14)
            .padding(.bottom, 8)
            .offset(y: away && !open ? 130 : 0)
            .animation(.spring(response: 0.4, dampingFraction: 0.92), value: away)
        }
    }

    private func set(_ to: Bool) {
        if to { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
        withAnimation(.spring(response: 0.44, dampingFraction: 0.8)) { open = to }
        if !to { under = nil }
    }

    private func button(_ width: Double) -> some View {
        Capsule().fill(Ink.paper).shadow(color: .black.opacity(0.14), radius: 9, y: 2)
            .frame(width: open ? width : 54, height: 54)
            .overlay(alignment: .leading) {
                if !open {
                    Image(systemName: symbol(here ?? .home)).font(.system(size: 21)).frame(width: 54, height: 54)
                        .overlay(alignment: .topTrailing) { if waiting { Circle().fill(Ink.mark).frame(width: 9, height: 9).padding(10) } }
                }
            }
            .contentShape(Capsule())
            .gesture(DragGesture(minimumDistance: 0).onChanged { drag in
                if !press.began {
                    guard !open else { return }
                    press = (true, false, false)
                    hold = Task {
                        try? await Task.sleep(for: .milliseconds(260))
                        if !Task.isCancelled, press.began, !press.sliding { slide() }
                    }
                }
                guard press.began else { return }
                if !press.moved, hypot(drag.translation.width, drag.translation.height) < 9 { return }
                press.moved = true
                if !press.sliding { slide() }
                let next = placeUnder(drag.location.x, width)
                if next != under { UISelectionFeedbackGenerator().selectionChanged() }
                under = next
            }.onEnded { _ in
                hold?.cancel()
                let (began, sliding, moved) = press
                press = (false, false, false)
                guard began else { return }
                if !sliding { return set(true) }
                if moved, let under { choose(under) }
            })
            .accessibilityElement()
            .accessibilityLabel(waiting ? "Home, Meetings or Ask. A recording waits for notes" : "Home, Meetings or Ask")
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("places")
            .accessibilityAction { set(true) }
            .accessibilityHidden(open)
    }

    private func slide() {
        press.sliding = true
        set(true)
    }

    private func choose(_ place: Place) {
        set(false)
        onPlace(place)
    }

    private var names: some View {
        HStack(spacing: 0) {
            ForEach(Place.allCases, id: \.self) { place in
                let ink = under == place
                Button { choose(place) } label: {
                    HStack(spacing: 6) {
                        Image(systemName: symbol(place))
                        Text(place.rawValue).lineLimit(1).minimumScaleFactor(0.8)
                        if place == .meetings, waiting { Circle().fill(Ink.mark).frame(width: 8, height: 8) }
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(ink ? Ink.paper : Ink.ink)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(ink ? Ink.ink : place == here ? Ink.shade : .clear, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(place == .meetings && waiting ? "Meetings, a recording waits for notes" : place.rawValue)
                .accessibilityAddTraits(place == here ? .isSelected : [])
                .accessibilityIdentifier("place-\(place.rawValue)")
            }
        }
        .padding(5)
        // While a thumb slides over it, the button under it still has the finger.
        .allowsHitTesting(!press.began)
        .transition(.opacity)
    }

    private func symbol(_ place: Place) -> String {
        switch place {
        case .home: "house"
        case .meetings: "calendar"
        case .ask: "bubble.left"
        }
    }
}

/// A field to look at, a button to press: what is typed is typed where it can be seen whole.
struct FootBox: View {
    let words: String
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Text(words).foregroundStyle(Ink.quiet).padding(.horizontal, 20).frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
                .background(Capsule().fill(Ink.paper).shadow(color: .black.opacity(0.14), radius: 9, y: 2))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }
}

struct RoundButton: View {
    let symbol: String
    let name: String
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Image(systemName: symbol).font(.system(size: 20)).frame(width: 54, height: 54)
                .background(Circle().fill(Ink.paper).shadow(color: .black.opacity(0.14), radius: 9, y: 2))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
    }
}

struct WideButton: View {
    let words: String
    let symbol: String
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Label(words, systemImage: symbol).fontWeight(.semibold).foregroundStyle(Ink.paper).padding(.horizontal, 18).frame(minHeight: 48).background(Ink.ink, in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

struct IconButton: View {
    let symbol: String
    let name: String
    let act: () -> Void

    var body: some View {
        Button(action: act) { Image(systemName: symbol).font(.system(size: 19)).frame(width: 46, height: 46).contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .accessibilityLabel(name)
    }
}

private struct Said: View {
    /// The checks ask for it: a busy test machine can take longer than seven seconds to press a button.
    private static let stays = UserDefaults.standard.bool(forKey: "messagesStay")

    let notice: Notice
    let onGone: () -> Void

    var body: some View {
        HStack {
            Text(notice.words).frame(maxWidth: .infinity, alignment: .leading)
            if let button = notice.button {
                Button {
                    onGone()
                    notice.act()
                } label: { Text(button).bold().frame(minWidth: 44, minHeight: 44) }.buttonStyle(.plain)
            }
        }
        .foregroundStyle(Ink.paper)
        .padding(.horizontal, 18).frame(minHeight: 52)
        .background(Ink.ink, in: RoundedRectangle(cornerRadius: 16))
        .padding(.horizontal, 14)
        .task {
            UIAccessibility.post(notification: .announcement, argument: notice.words)
            // Whoever finds a button by ear or with a switch needs longer than seven seconds: it stays until the next one.
            if notice.button != nil, UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning || Self.stays { return }
            try? await Task.sleep(for: .seconds(notice.button == nil ? 4 : 7))
            if !Task.isCancelled { onGone() }
        }
    }
}
