import Foundation

// Recording a meeting (keeper-phones KZ-13), without a screen or a microphone:
// what is said before, while and after. Android's is Record.kt; the words are
// the website's (lib/meetings/rules.ts and notice.ts).

/// "4:07", or "1:02:03" once it is an hour.
public func clock(_ seconds: Int) -> String {
    seconds < 3600
        ? String(format: "%d:%02d", seconds / 60, seconds % 60)
        : String(format: "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
}

/// What a workspace's rule says of a meeting. `version` is the wording that was read: only that is confirmed.
public struct Verdict: Decodable, Equatable, Sendable {
    public let ruleId: String
    public let action: String
    public let message: String?
    public let version: String

    public init(ruleId: String, action: String, message: String?, version: String) {
        (self.ruleId, self.action, self.message, self.version) = (ruleId, action, message, version)
    }

    /// `go`: what goes on with it, or nil when nothing does.
    public var words: (title: String, text: String, go: String?) {
        switch action {
        case "warn": ("Before you record", message ?? "Your workspace advises against recording this meeting.", "Record")
        case "confirm": ("Before you record", message ?? "Your workspace asks you to confirm before you record this meeting.", "Confirm and record")
        // A rule this version does not know is taken as the strictest.
        default: ("This meeting can't be recorded", message ?? "Your workspace doesn't allow recording this meeting.", nil)
        }
    }
}

/// The server takes no more of a recording: why, by its code. Nil: the code is about something else.
public func recordingEnded(_ code: String, message: String?) -> String? {
    let why: String
    switch code {
    case "recording_stopped": why = "Someone in the meeting stopped the recording."
    case "recording_blocked": why = message ?? "Your workspace doesn't allow recording this meeting."
    case "recording_unconfirmed": why = message ?? "Your workspace asks for a confirmation before this meeting is recorded."
    default: return nil
    }
    return why + " What hadn't been sent wasn't kept."
}

/// What to tell the people who are recorded: the workspace's words, else the person's own, else ours.
public func noticeText(workspace: String?, own: String?, link: String?) -> String {
    let written = [workspace, own].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
    if let written {
        if written.contains("{link}") { return written.replacingOccurrences(of: "{link}", with: link ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        return [written, link].compactMap { $0 }.joined(separator: " ")
    }
    let ours = "I'm using Keeper to take notes. It records audio to write a transcript, and the audio is then deleted."
    return link.map { "\(ours) See or stop it: \($0)" } ?? ours
}
