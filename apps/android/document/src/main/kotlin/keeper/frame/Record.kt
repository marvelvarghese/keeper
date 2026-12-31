package keeper.frame

/*
 * Recording a meeting (keeper-phones KZ-13), without a screen or a microphone:
 * what is said before, while and after. The iPhone's is Record.swift; the
 * words are the website's (lib/meetings/rules.ts and notice.ts).
 */

/** "4:07", or "1:02:03" once it is an hour. */
fun clock(seconds: Long): String {
    val short = "%d:%02d".format(if (seconds < 3600) seconds / 60 else seconds / 60 % 60, seconds % 60)
    return if (seconds < 3600) short else "%d:%s".format(seconds / 3600, short.padStart(5, '0'))
}

/** What a workspace's rule says of a meeting. `version` is the wording that was read: only that is confirmed. */
data class Verdict(val ruleId: String, val action: String, val message: String?, val version: String)

/** `go`: what goes on with it, or null when nothing does. */
data class RuleWords(val title: String, val text: String, val go: String?)

fun Verdict.words(): RuleWords = when (action) {
    "warn" -> RuleWords("Before you record", message ?: "Your workspace advises against recording this meeting.", "Record")
    "confirm" -> RuleWords("Before you record", message ?: "Your workspace asks you to confirm before you record this meeting.", "Confirm and record")
    // A rule this version does not know is taken as the strictest.
    else -> RuleWords("This meeting can't be recorded", message ?: "Your workspace doesn't allow recording this meeting.", null)
}

/** The server takes no more of a recording: why, by its code. Null: the code is about something else. */
fun recordingEnded(code: String, message: String?): String? {
    val why = when (code) {
        "recording_stopped" -> "Someone in the meeting stopped the recording."
        "recording_blocked" -> message ?: "Your workspace doesn't allow recording this meeting."
        "recording_unconfirmed" -> message ?: "Your workspace asks for a confirmation before this meeting is recorded."
        else -> return null
    }
    return "$why What hadn't been sent wasn't kept."
}

private const val PLACE = "{link}"

/** What to tell the people who are recorded: the workspace's words, else the person's own, else ours. */
fun noticeText(workspace: String?, own: String?, link: String?): String {
    val written = workspace?.trim()?.ifEmpty { null } ?: own?.trim()?.ifEmpty { null }
    if (written != null) return if (PLACE in written) written.replace(PLACE, link.orEmpty()).trim() else listOfNotNull(written, link).joinToString(" ")
    val ours = "I'm using Keeper to take notes. It records audio to write a transcript, and the audio is then deleted."
    return if (link == null) ours else "$ours See or stop it: $link"
}
