package keeper.frame

/*
 * Asking the notes (keeper-phones KZ-11), without a screen: an answer put
 * together as it arrives, and its marks read. The iPhone's is Ask.swift. What
 * is written in an answer may have been told to it by a page, so nothing here
 * leads anywhere: a link is its words, a picture its description.
 */

enum class Going { Running, Done, Stopped, Failed }

/** Where an answer has something from: a page, or a moment of a meeting on it. */
data class Found(val n: Int, val pageId: String, val title: String, val meeting: Boolean = false, val ms: Long? = null)

/** A question, or an answer as far as it has come. */
data class Talk(
    val id: String,
    val mine: Boolean,
    val words: String,
    val going: Going,
    /** What it is looking at now, in the server's words. */
    val looking: String? = null,
    val found: List<Found> = emptyList(),
    /** It proposes a change, which only the website can show and apply for now. */
    val proposes: Boolean = false,
    val error: String? = null,
    /** The last thing in it is words, which more words go on from. */
    val open: Boolean = words.isNotEmpty(),
)

sealed interface Live {
    /** The answer as it stands. */
    data class Whole(val talk: Talk) : Live
    data class More(val id: String, val words: String) : Live
    /** Nothing is being answered: what was kept is read instead. */
    data object Idle : Live
}

fun List<Talk>.after(event: Live): List<Talk> = when (event) {
    Live.Idle -> this
    is Live.Whole -> if (none { it.id == event.talk.id }) this + event.talk else map { if (it.id == event.talk.id) event.talk else it }
    is Live.More -> map {
        if (it.id != event.id || it.going != Going.Running) it
        else it.copy(words = if (it.open || it.words.isEmpty()) it.words + event.words else "${it.words}\n\n${event.words}", looking = null, open = true)
    }
}

/** Why a question was not taken, by the server's code. Null: what it said will do. */
fun notTaken(code: String): String? = when (code) {
    "llm_not_configured" -> "Asking isn't set up for this workspace yet."
    "turned_off_by_workspace" -> "Your workspace has turned AI questions off."
    "rate_limited" -> "That's a lot of questions at once. Try again in a moment."
    "chat_busy" -> "The last question is still being answered."
    "not_found" -> "This chat is no longer here. Start a new one."
    "forbidden" -> "You can't ask in this workspace."
    else -> null
}

/** Why an answer ended early. */
fun endedEarly(error: String?): String = when (error) {
    "refusal" -> "Keeper can't answer that one."
    "output_too_long" -> "The answer got too long and stops here."
    "rate_limited" -> "Too many questions are being answered right now. Ask again in a moment."
    "auth_failed" -> "Asking isn't set up right for this workspace."
    else -> "Something went wrong with this answer. Ask again."
}

fun Found.label(): String {
    val name = title.ifBlank { if (meeting) "Untitled meeting" else "Untitled" }
    val seconds = (ms ?: return name) / 1000
    return "$name, ${"%02d".format(seconds / 60)}:${"%02d".format(seconds % 60)}"
}

enum class Shape { Text, Heading, Bullet, Number, Quote, Code }

/** Words of one look. `source`: they are the number of something found. */
data class Piece(val text: String, val bold: Boolean = false, val italic: Boolean = false, val code: Boolean = false, val source: Boolean = false)

data class Para(val shape: Shape, val pieces: List<Piece>, val depth: Int = 0, val number: String = "")

private val HEADING = Regex("""^ {0,3}#{1,6}\s+(.*?)\s*#*$""")
private val BULLET = Regex("""^(\s*)[-*+]\s+(.*)$""")
private val NUMBER = Regex("""^(\s*)(\d{1,4})[.)]\s+(.*)$""")
private val QUOTE = Regex("""^\s*>\s?(.*)$""")
private val ROW = Regex("""^\s*\|(.*)\|\s*$""")
private val RULE = Regex("""^\s*([-*_])\s*(\1\s*){2,}$""")
private val CITES = Regex("""^\[(\d{1,5}(?:@[\d:]{1,10})?(?:\s{0,3},\s{0,3}\d{1,5}(?:@[\d:]{1,10})?){0,20})]""")
private val LINK = Regex("""^!?\[([^\[\]]{0,300})]\([^()\s]{0,2000}[^()]{0,300}\)""")

/** An answer's Markdown as paragraphs to show. What it does not know is shown as it was written. */
fun paragraphs(words: String): List<Para> {
    val out = mutableListOf<Para>()
    var code: MutableList<String>? = null
    var held = ""
    var like: Para? = null
    fun end() {
        like?.let { if (held.isNotBlank()) out += it.copy(pieces = pieces(held)) }
        like = null
        held = ""
    }
    fun start(shape: Shape, text: String, space: String = "", number: String = "") {
        end()
        like = Para(shape, emptyList(), (space.replace("\t", "    ").length / 2).coerceAtMost(4), number)
        held = text
    }
    for (line in words.replace("\r\n", "\n").split("\n")) {
        val fence = line.trimStart().startsWith("```")
        val inside = code
        if (inside != null) {
            if (fence) {
                out += Para(Shape.Code, listOf(Piece(inside.joinToString("\n"), code = true)))
                code = null
            } else inside += line
            continue
        }
        if (fence) {
            end()
            code = mutableListOf()
            continue
        }
        if (line.isBlank() || RULE.matches(line)) {
            end()
            continue
        }
        val row = ROW.find(line)
        if (row != null) {
            // A table is its rows, one under the other: a phone has no room for more.
            end()
            val cells = row.groupValues[1].split("|").map { it.trim() }
            if (!cells.all { cell -> cell.isNotEmpty() && cell.all { it in "-: " } }) {
                start(Shape.Text, cells.filter { it.isNotEmpty() }.joinToString(" · "))
                end()
            }
            continue
        }
        val heading = HEADING.find(line)
        val bullet = BULLET.find(line)
        val number = NUMBER.find(line)
        val quote = QUOTE.find(line)
        when {
            heading != null -> {
                start(Shape.Heading, heading.groupValues[1])
                end()
            }
            bullet != null -> start(Shape.Bullet, bullet.groupValues[2], bullet.groupValues[1])
            number != null -> start(Shape.Number, number.groupValues[3], number.groupValues[1], number.groupValues[2])
            quote != null && like?.shape == Shape.Quote -> held += " " + quote.groupValues[1]
            quote != null -> start(Shape.Quote, quote.groupValues[1])
            like != null -> held += " " + line.trim()
            else -> start(Shape.Text, line.trim())
        }
    }
    // Still being written: the code so far.
    code?.let { if (it.isNotEmpty()) out += Para(Shape.Code, listOf(Piece(it.joinToString("\n"), code = true))) }
    end()
    return out
}

/** One paragraph's words by their look. A mark that is never closed is only a letter. */
fun pieces(words: String): List<Piece> {
    val out = mutableListOf<Piece>()
    val held = StringBuilder()
    var bold = false
    var italic = false
    var at = 0
    fun flush() {
        if (held.isNotEmpty()) out += Piece(held.toString(), bold, italic)
        held.clear()
    }
    while (at < words.length) {
        val letter = words[at]
        val rest = words.substring(at)
        if (letter == '\\' && at + 1 < words.length && words[at + 1] in "\\`*_{}[]()#+-.!>~|") {
            held.append(words[at + 1])
            at += 2
            continue
        }
        if (letter == '`') {
            val close = words.indexOf('`', at + 1)
            if (close > at + 1) {
                flush()
                out += Piece(words.substring(at + 1, close), code = true)
                at = close + 1
                continue
            }
        }
        if (rest.startsWith("**") && (bold || words.indexOf("**", at + 2) > at + 2)) {
            flush()
            bold = !bold
            at += 2
            continue
        }
        if ((letter == '*' || letter == '_') && !rest.startsWith("**") && !rest.startsWith("__") && (if (italic) closes(words, at) else opens(words, at))) {
            flush()
            italic = !italic
            at += 1
            continue
        }
        if (letter == '[') {
            val cites = CITES.find(rest)
            if (cites != null) {
                flush()
                for (one in cites.groupValues[1].split(",")) out += Piece(one.trim().substringBefore("@"), source = true)
                at += cites.value.length
                continue
            }
        }
        if (letter == '[' || letter == '!') {
            val link = LINK.find(rest)
            if (link != null) {
                held.append(link.groupValues[1])
                at += link.value.length
                continue
            }
        }
        held.append(letter)
        at += 1
    }
    flush()
    return out
}

private fun opens(words: String, at: Int): Boolean {
    val before = words.getOrNull(at - 1)
    val next = words.getOrNull(at + 1) ?: return false
    if (next.isWhitespace() || before != null && before.isLetterOrDigit()) return false
    return (at + 2 until words.length).any { words[it] == words[at] && closes(words, it) }
}

private fun closes(words: String, at: Int): Boolean = words.getOrNull(at - 1)?.isWhitespace() == false && words.getOrNull(at + 1)?.isLetterOrDigit() != true
