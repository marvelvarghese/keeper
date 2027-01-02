package keeper.frame

import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

/*
 * Before a meeting (keeper-knowledge KE-9, on the phones KZ-22), without a
 * screen: which meeting is next, and what the person's own notes left open for
 * it, in the order of the website's brief. The iPhone's are in Before.swift.
 */

/** A meeting in the person's calendar. `others`: who else is invited, by name or address. `aside`: all day, or declined. */
data class Coming(val key: String, val title: String, val from: Instant, val until: Instant, val others: List<String>, val aside: Boolean = false)

/** How many days after today are looked at, so that Friday sees Monday. */
const val COMING_DAYS = 3L

/** From the start of `now`'s day until the end of the last one looked at. */
fun comingWindow(now: Instant, zone: ZoneId): Pair<Instant, Instant> {
    val today = now.atZone(zone).toLocalDate()
    return today.atStartOfDay(zone).toInstant() to today.plusDays(COMING_DAYS + 1).atStartOfDay(zone).toInstant()
}

/** The first of these that is not over and has someone else in it. */
fun nextMeeting(all: List<Coming>, now: Instant): Coming? = all.filter { !it.aside && it.others.isNotEmpty() && it.until > now }.minByOrNull { it.from }

/** "Today, 10:30", "Tomorrow, 10:30", "Monday, 10:30": a time within the next week. */
fun comingWhen(at: Instant, now: Instant, zone: ZoneId): String {
    val there = at.atZone(zone)
    val away = ChronoUnit.DAYS.between(now.atZone(zone).toLocalDate(), there.toLocalDate())
    val day = if (away <= 0) "Today" else if (away == 1L) "Tomorrow" else there.format(DateTimeFormatter.ofPattern("EEEE", Locale.ENGLISH))
    return "$day, ${there.format(DateTimeFormatter.ofPattern("HH:mm", Locale.ENGLISH))}"
}

/** By first name: "Asha, Tomás and 2 more". */
fun othersWords(others: List<String>): String {
    val names = others.map { it.substringBefore('@').trim().split(Regex("\\s+")).first() }.filter { it.isNotEmpty() }
    val shown = if (names.size > 3) names.take(2) + "${names.size - 2} more" else names
    return if (shown.size < 2) shown.firstOrNull().orEmpty() else shown.dropLast(1).joinToString(", ") + " and " + shown.last()
}

/** May a meeting without a recording still be to come? Until a day after its invite ends, or three after it was made by hand. */
fun mayStillBe(ends: Instant?, made: Instant, now: Instant): Boolean = now < (ends?.plus(Duration.ofDays(1)) ?: made.plus(Duration.ofDays(3)))

private val UNNAMED = Regex("^(untitled|new)?\\s*(meeting|note|page)?$", RegexOption.IGNORE_CASE)

/** Does a meeting made by hand have a title to know it by? */
fun namedByHand(title: String): Boolean = title.isNotBlank() && !UNNAMED.matches(title.trim())

/** What the server answers, by its names. */
data class Brief(
    val people: List<Invited> = emptyList(),
    val promised: List<Said> = emptyList(),
    val waiting: List<Said> = emptyList(),
    val questions: List<Said> = emptyList(),
    val unfinished: List<Draft> = emptyList(),
    val lastTime: Last? = null,
    val tasks: List<Owed> = emptyList(),
    val points: List<Point> = emptyList(),
    /** More is being written: ask again in a moment. */
    val writing: Boolean = false,
) {
    data class Invited(val name: String?, val email: String, val pageId: String?, val company: String?)
    data class Said(val text: String, val pageId: String, val title: String, val at: String)
    data class Draft(val pageId: String, val title: String, val why: String)
    data class Last(val pageId: String, val title: String, val at: String, val decisions: List<String>)
    data class Owed(val pageId: String, val title: String, val due: String?)
    data class Point(val text: String, val pageId: String, val title: String)
}

/** One thing of a brief, and the page it is on. */
data class BriefRow(val text: String, val more: String?, val page: String?, val title: String)

data class BriefGroup(val label: String, val rows: List<BriefRow>)

private fun named(title: String) = title.ifBlank { "Untitled" }

/** "22 Dec", with the year when it is another: a day, or a moment, as the server writes them. */
private fun shortDay(text: String, now: Instant, zone: ZoneId): String? {
    // A day alone is that day wherever the reader is.
    val day = runCatching { Instant.parse(text).atZone(zone).toLocalDate() }.recoverCatching { LocalDate.parse(text) }.getOrNull() ?: return null
    return day.format(DateTimeFormatter.ofPattern(if (day.year == now.atZone(zone).year) "d MMM" else "d MMM yyyy", Locale.ENGLISH))
}

/** What was left open, each kind under its name. */
fun Brief.open(now: Instant, zone: ZoneId): List<BriefGroup> {
    // Older than last time: when it was said.
    fun said(all: List<Brief.Said>) = all.map { BriefRow(it.text, if (it.pageId == lastTime?.pageId) null else shortDay(it.at, now, zone), it.pageId, named(it.title)) }
    return listOf(
        BriefGroup("Yours to do", said(promised)),
        BriefGroup("Theirs to do", said(waiting)),
        BriefGroup("Left open", said(questions)),
        BriefGroup("Unfinished", unfinished.map { BriefRow(named(it.title), it.why, it.pageId, named(it.title)) }),
        BriefGroup("Tasks", tasks.map { one -> BriefRow(named(one.title), one.due?.let { shortDay(it, now, zone) }?.let { "Due $it" }, one.pageId, named(one.title)) }),
        BriefGroup("In your notes", points.map { BriefRow(it.text, named(it.title), it.pageId, named(it.title)) }),
    ).filter { it.rows.isNotEmpty() }
}

/** All of it, for the meeting's own page. */
fun Brief.whole(now: Instant, zone: ZoneId): List<BriefGroup> {
    val with = people.map { BriefRow(it.name ?: it.email, it.company, it.pageId, it.name ?: it.email) }
    val last = lastTime?.let { last ->
        listOf(BriefRow(named(last.title), shortDay(last.at, now, zone), last.pageId, named(last.title))) + last.decisions.map { BriefRow(it, null, last.pageId, named(last.title)) }
    }.orEmpty()
    val (after, before) = open(now, zone).partition { it.label == "Tasks" || it.label == "In your notes" }
    return (listOf(BriefGroup("With", with)) + before + BriefGroup("Last time", last) + after).filter { it.rows.isNotEmpty() }
}

/** For Home: the first of each kind, four at most, and how many more there are of it. The rest is on the meeting's page. */
fun firstOfEach(groups: List<BriefGroup>): List<BriefGroup> =
    groups.take(4).map { BriefGroup(if (it.rows.size == 1) it.label else "${it.label}, 1 of ${it.rows.size}", it.rows.take(1)) }
