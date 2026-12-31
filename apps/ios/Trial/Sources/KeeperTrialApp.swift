import CoreText
import SwiftUI

@main
struct KeeperTrialApp: App {
    /// Who signed in stays signed in, until they sign out or the server ends it.
    @State private var app: AppModel?
    @State private var looked = false

    init() {
        #if DEBUG
        Pretend.begin()
        #endif
        if let letters = Bundle.main.url(forResource: "FamiljenGrotesk-Bold", withExtension: "ttf") {
            CTFontManagerRegisterFontsForURL(letters as CFURL, .process, nil)
        }
    }

    var body: some Scene {
        WindowGroup {
            Group {
                // The server ended the session: what is on this phone stays for when they are back.
                let again = app?.source.reach == .out
                if let app, !again { Whole(app: app) } else if looked { SignIn(again: again, onOpen: enter) } else { Ink.paper.ignoresSafeArea() }
            }
            .task {
                guard !looked else { return }
                let api = KeeperApi()
                if api.resume() { enter(api) }
                looked = true
            }
            .foregroundStyle(Ink.ink)
            .tint(Ink.ink)
        }
    }

    private func enter(_ source: Source) {
        app?.source.end()
        app = AppModel(source) { app = nil }
    }
}

/// Titles and headings are in the website's own letters, everything else in the phone's. All grow with the phone's text size.
enum Titles {
    static func font(_ size: CGFloat) -> UIFont {
        UIFontMetrics.default.scaledFont(for: UIFont(name: "FamiljenGrotesk-Bold", size: size) ?? .systemFont(ofSize: size, weight: .bold))
    }

    static let large = Font.custom("FamiljenGrotesk-Bold", size: 34, relativeTo: .largeTitle)
    static let small = Font.custom("FamiljenGrotesk-Bold", size: 20, relativeTo: .title3)
}

/// The website's ink and paper (globals.css).
enum Ink {
    static let ink = Color(uiColor: text)
    static let quiet = Color(uiColor: quietText)
    static let shade = Color(uiColor: shadeFill)
    static let text = either(0x1C1B2E, 0xE9E8F2)
    static let quietText = either(0x5C5A72, 0xA9A7BF)
    static let shadeFill = either(0xF1F0F6, 0x2A2937)
    /// Links, mentions and what is cited.
    static let link = Color(uiColor: either(0x3F3B7D, 0xA5A0E6))
    static let side = Color(uiColor: either(0xF4F4F8, 0x1E1D28))
    /// Yellow means one thing: look here.
    static let mark = Color(uiColor: colour(0xE8C33A))
    static let paper = Color(uiColor: either(0xFFFFFF, 0x181720))

    private static func either(_ light: Int, _ dark: Int) -> UIColor {
        UIColor { colour($0.userInterfaceStyle == .dark ? dark : light) }
    }

    static func colour(_ hex: Int) -> UIColor {
        UIColor(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

private struct SignIn: View {
    let again: Bool
    let onOpen: (Source) -> Void
    @State private var api = KeeperApi()
    @State private var email = ""
    @State private var code = ""
    @State private var challenge: String?
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("All your notes").font(Titles.large)
                Text(again ? "Please sign in again. What you wrote is still on this phone." : "A trial. It opens Keeper's test copy, not your real pages.").foregroundStyle(Ink.quiet)
                Button {
                    if let sample = Sample() { onOpen(sample) } else { problem = "The sample pages are missing from this build." }
                } label: {
                    Text("Try it with sample pages").frame(maxWidth: .infinity, minHeight: 36).foregroundStyle(Ink.paper)
                }
                .buttonStyle(.borderedProminent)
                if let challenge {
                    TextField("Code from the email", text: $code).textContentType(.oneTimeCode).keyboardType(.numberPad).textFieldStyle(.roundedBorder)
                    Button("Sign in") {
                        attempt {
                            if try await api.completeLogin(challenge, code.trimmingCharacters(in: .whitespaces)) { onOpen(api) } else { problem = "There is no workspace for this email yet. Make one on the web first." }
                        }
                    }
                    .frame(minHeight: 44).disabled(busy || code.count < 6)
                } else {
                    TextField("Email on the test copy", text: $email).textContentType(.emailAddress).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().textFieldStyle(.roundedBorder)
                    Button("Send me a code") { attempt { challenge = try await api.startLogin(email.trimmingCharacters(in: .whitespaces)) } }
                        .frame(minHeight: 44).disabled(busy || !email.contains("@"))
                }
                if let problem { Text(problem).foregroundStyle(.red) }
            }
            .padding(24)
        }
        .background(Ink.paper)
    }

    private func attempt(_ work: @escaping () async throws -> Void) {
        busy = true
        problem = nil
        Task {
            do { try await work() } catch { problem = said(error) }
            busy = false
        }
    }
}
