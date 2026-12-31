import Foundation
import Security

/// Who is signed in on this phone, in which workspace.
struct Session: Codable {
    let user: String, org: String
    let slug: String?
    var workspace = ""
    var displayName: String?
    var email: String?
}

/// The part of the phone that is Keeper's: the session, and a folder for each
/// person and workspace (`Kept`). The phone's backups leave it out, and
/// signing out empties it. Android's is `Phone.kt`.
@MainActor
enum Phone {
    private static let root = URL.applicationSupportDirectory.appending(path: "keeper")
    private static let file = root.appending(path: "session")
    private static let entry: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "keeper-session", kSecAttrAccount: "token"]

    /// Its token is in the Keychain, on this phone alone. The Keychain outlives a deleted app, so both are needed.
    static var session: (Session, token: String)? {
        guard let bytes = try? Data(contentsOf: file), let session = try? JSONDecoder().decode(Session.self, from: bytes) else { return nil }
        var found: CFTypeRef?
        guard SecItemCopyMatching(entry.merging([kSecReturnData: true]) { $1 } as CFDictionary, &found) == errSecSuccess, let words = found as? Data else { return nil }
        return (session, String(decoding: words, as: UTF8.self))
    }

    static func keep(_ session: Session, token: String) {
        let files = FileManager.default
        // One person's pages at a time.
        for other in (try? files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] where other.lastPathComponent != folder(session.user) { try? files.removeItem(at: other) }
        try? files.createDirectory(at: root, withIntermediateDirectories: true)
        var leftOut = URLResourceValues()
        leftOut.isExcludedFromBackup = true
        var folder = root
        try? folder.setResourceValues(leftOut)
        SecItemDelete(entry as CFDictionary)
        SecItemAdd(entry.merging([kSecValueData: Data(token.utf8), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil)
        try? JSONEncoder().encode(session).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func home(_ session: Session) -> URL { root.appending(path: folder(session.user)).appending(path: folder(session.org)) }

    static func wipe() {
        SecItemDelete(entry as CFDictionary)
        try? FileManager.default.removeItem(at: root)
    }

    /// Ids come from the server: only what a folder's name may hold.
    private static func folder(_ id: String) -> String { id.filter { $0.isLetter || $0.isNumber || $0 == "_" } }
}
