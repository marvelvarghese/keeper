package keeper.frame

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.abs
import kotlin.math.min

/*
 * The rules of the phone's frame (keeper-phones KZ-9), without a screen: the
 * same numbers as the website's lib/phone, so both feel alike. Lengths are in
 * dp, speeds in dp a second.
 */

enum class Place(val label: String) { Home("Home"), Meetings("Meetings"), Ask("Ask") }

/** How far the page moves aside for the side menu. */
fun menuWidth(screen: Float): Float = min(screen * 0.825f, 360f)

/** Where the page is under the finger: never past the left edge, and past the menu only with resistance. */
fun pulledTo(x: Float, width: Float): Float = when {
    x <= 0 -> 0f
    x > width -> width + (x - width) * 0.25f
    else -> x
}

/** Let go at `x` with `speed`, to the right: does the menu open? */
fun opensAt(x: Float, speed: Float, width: Float): Boolean = if (abs(speed) > 350) speed > 0 else x > width / 2

/** The name under a thumb at `x`, along a row `width` wide. The ends reach past the row. */
fun placeUnder(x: Float, width: Float): Place {
    val at = (x / width.coerceAtLeast(1f) * Place.entries.size).toInt()
    return Place.entries[at.coerceIn(0, Place.entries.size - 1)]
}

/** The two buttons under a row that is slid aside. */
const val ROW_ACTIONS = 148f

fun rowAt(from: Float, dx: Float): Float {
    val x = min(0f, from + dx)
    return if (x < -ROW_ACTIONS) -ROW_ACTIONS + (x + ROW_ACTIONS) * 0.25f else x
}

fun rowStaysOpen(x: Float, speed: Float): Boolean = if (abs(speed) > 300) speed < 0 else x < -ROW_ACTIONS / 2

/** Rows, put newest first, under the day they are from, in the reader's own time. */
fun <T> byDay(rows: List<T>, today: LocalDate, zone: ZoneId, at: (T) -> Instant): List<Pair<String, List<T>>> {
    val groups = mutableListOf<Pair<String, MutableList<T>>>()
    for (row in rows.sortedByDescending(at)) {
        val day = at(row).atZone(zone).toLocalDate()
        val label = when {
            day >= today -> "Today"
            day == today.minusDays(1) -> "Yesterday"
            day >= today.minusDays(6) -> "The last 7 days"
            else -> "Earlier"
        }
        if (groups.lastOrNull()?.first == label) groups.last().second += row else groups += label to mutableListOf(row)
    }
    return groups
}

/** "Good morning, Ada", by the reader's own clock. */
fun greeting(hour: Int, displayName: String?, email: String?): String {
    val words = if (hour in 5..11) "Good morning" else if (hour in 12..17) "Good afternoon" else "Good evening"
    val name = displayName?.trim()?.takeIf { it.isNotEmpty() }?.split(Regex("\\s+"))?.first()
        ?: email.orEmpty().substringBefore('@').substringBefore('+').trim()
    return if (name.isEmpty()) words else "$words, $name"
}

/** "5 min ago", "3 h ago", "2 days ago", then the date. */
fun ago(then: Instant, now: Instant, zone: ZoneId): String {
    val minutes = (now.epochSecond - then.epochSecond) / 60
    return when {
        minutes < 1 -> "Just now"
        minutes < 60 -> "$minutes min ago"
        minutes < 24 * 60 -> "${minutes / 60} h ago"
        minutes < 48 * 60 -> "Yesterday"
        minutes < 7 * 24 * 60 -> "${minutes / (24 * 60)} days ago"
        else -> then.atZone(zone).toLocalDate().let { "${it.month.name.take(3).lowercase().replaceFirstChar(Char::uppercase)} ${it.dayOfMonth}, ${it.year}" }
    }
}

/** What is written in the box becomes a page: its first line the title, the rest its words. */
fun noteOf(text: String): Pair<String, String> {
    val all = text.trim()
    val first = all.lineSequence().first().trim()
    if (first.length <= 80) return first to all.substringAfter('\n', "").trim()
    val cut = first.take(80).substringBeforeLast(' ').ifEmpty { first.take(80) }
    return cut to all
}
