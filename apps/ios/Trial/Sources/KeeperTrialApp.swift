import KeeperDocument
import SwiftUI

@main
struct KeeperTrialApp: App {
    @State private var trial = Trial()

    var body: some Scene {
        WindowGroup {
            Group {
                if let open = trial.open {
                    PageScreen(model: open.model, title: open.title) { trial.open = nil }
                } else if let pages = trial.pages {
                    Pages(trial: trial, pages: pages)
                } else {
                    SignIn(trial: trial)
                }
            }
            .tint(Ink.ink)
        }
    }
}

/// The website's ink and paper (globals.css).
enum Ink {
    static let ink = Color(uiColor: text)
    static let quiet = Color(uiColor: quietText)
    static let shade = Color(uiColor: shadeFill)
    static let text = either(0x1C1B2E, 0xE9E8F2)
    static let quietText = either(0x5C5A72, 0xA9A7BF)
    static let shadeFill = either(0xF1F0F6, 0x2A2937)
    static let paper = Color(uiColor: either(0xFFFFFF, 0x181720))

    private static func either(_ light: Int, _ dark: Int) -> UIColor {
        UIColor { colour($0.userInterfaceStyle == .dark ? dark : light) }
    }

    static func colour(_ hex: Int) -> UIColor {
        UIColor(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

/// The session is only in memory: closing the app signs out.
@MainActor @Observable
final class Trial {
    let api = KeeperApi()
    var org: String?
    var pages: [PageRow]?
    var open: (title: String, model: EditorModel)?
    var problem: String?
    var busy = false

    func attempt(_ work: @escaping () async throws -> Void) {
        busy = true
        problem = nil
        Task {
            do {
                try await work()
            } catch let error as ApiError {
                problem = error.code == "sign_in_paused" ? "Too many tries. Wait an hour and try again."
                    : error.message.isEmpty ? "The server said no (\(error.status))." : error.message
            } catch is DocError {
                problem = "This page could not be read."
            } catch {
                problem = "No connection. Check the internet and try again."
            }
            busy = false
        }
    }

    /// The page with every block, from the tests, to write in without an account. It stays on the phone.
    func openSample() {
        struct Documents: Decodable {
            struct One: Decodable { let state: Data }
            let schemaVersion: UInt32
            let documents: [One]
        }
        guard let url = Bundle.main.url(forResource: "documents", withExtension: "json"),
              let all = try? JSONDecoder().decode(Documents.self, from: Data(contentsOf: url)),
              let doc = try? PageDoc.open(state: all.documents[0].state, schemaVersion: all.schemaVersion)
        else { return problem = "The sample page is missing from this build." }
        open = ("Every kind of block", EditorModel(doc, home: nil))
    }
}

private struct SignIn: View {
    let trial: Trial
    @State private var email = ""
    @State private var code = ""
    @State private var challenge: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Writing in Keeper").font(.largeTitle.bold())
                Text("A trial of the editor. It opens pages of Keeper's test copy, not your real ones.").foregroundStyle(Ink.quiet)
                Button { trial.openSample() } label: {
                    Text("Open the sample page").frame(maxWidth: .infinity, minHeight: 36).foregroundStyle(Ink.paper)
                }
                .buttonStyle(.borderedProminent)
                if let challenge {
                    TextField("Code from the email", text: $code).textContentType(.oneTimeCode).keyboardType(.numberPad).textFieldStyle(.roundedBorder)
                    Button("Sign in") {
                        let typed = code.trimmingCharacters(in: .whitespaces)
                        trial.attempt {
                            try await trial.api.completeLogin(challenge, typed)
                            let org = try await trial.api.workspace()
                            trial.org = org
                            if let org { trial.pages = try await trial.api.pages(org) } else { trial.pages = [] }
                        }
                    }
                    .frame(minHeight: 44).disabled(trial.busy || code.count < 6)
                } else {
                    TextField("Email on the test copy", text: $email).textContentType(.emailAddress).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().textFieldStyle(.roundedBorder)
                    Button("Send me a code") {
                        let typed = email.trimmingCharacters(in: .whitespaces)
                        trial.attempt { challenge = try await trial.api.startLogin(typed) }
                    }
                    .frame(minHeight: 44).disabled(trial.busy || !email.contains("@"))
                }
                if let problem = trial.problem { Text(problem).foregroundStyle(.red) }
            }
            .padding(24)
        }
        .background(Ink.paper)
    }
}

private struct Pages: View {
    let trial: Trial
    let pages: [PageRow]

    var body: some View {
        NavigationStack {
            List {
                if let problem = trial.problem { Text(problem).foregroundStyle(.red) }
                if pages.isEmpty { Text("No pages yet. Make one on the web first.").foregroundStyle(Ink.quiet) }
                ForEach(pages) { page in
                    Button {
                        guard let org = trial.org else { return }
                        trial.attempt {
                            let doc = try await trial.api.doc(org, page.id)
                            let model = EditorModel(try PageDoc.open(state: doc.state, schemaVersion: doc.schemaVersion), home: Home(api: trial.api, org: org, page: page.id))
                            trial.open = (page.title, model)
                        }
                    } label: {
                        HStack(spacing: 12) {
                            Text(page.icon ?? "·")
                            Text(page.title).fontWeight(.semibold).lineLimit(1)
                        }
                    }
                    .disabled(trial.busy)
                }
            }
            .listStyle(.plain)
            .navigationTitle("All pages")
        }
    }
}
