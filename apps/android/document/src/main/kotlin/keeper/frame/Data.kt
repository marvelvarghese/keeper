package keeper.frame

import java.net.URI
import java.text.NumberFormat
import java.time.LocalDate
import java.util.Currency
import java.util.Locale

/*
 * Databases (keeper-phones KZ-16), without a screen: what a row's values say,
 * what was typed for one, and the columns and days of a view. The website's
 * rules are in lib/database-values.ts, -board.ts and -calendar.ts; the
 * iPhone's in Data.swift.
 */

data class Option(val id: String, val name: String, val colour: String)

/** `kind` is the server's word for its type: "text", "status"… */
data class Property(val id: String, val name: String, val kind: String, val options: List<Option> = emptyList(), val format: String? = null)

/** `shown`: the properties to show, in order; null for all of them. */
data class DataView(val id: String, val name: String, val kind: String, val shown: List<String>? = null, val groupBy: String? = null, val hideEmpty: Boolean = false, val dateBy: String? = null)

data class Database(val id: String, val title: String, val properties: List<Property>, val views: List<DataView>)

sealed interface Value {
    data class Words(val text: String) : Value
    data class Number(val number: Double) : Value
    data class Flag(val on: Boolean) : Value
    /** Options, people or rows, by their ids. */
    data class Many(val ids: List<String>) : Value
    data class Day(val start: String, val end: String? = null) : Value
}

data class DataRow(val id: String, val title: String, val icon: String?, val values: Map<String, Value>)

/** What a view of this kind is drawn as here; null: it is opened on the website. */
val DataView.drawn get() = kind.takeIf { it in setOf("table", "board", "list", "calendar") }

/** Written in the app; the rest is shown, and changed on the website. */
val Property.writable get() = kind in setOf("text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone")
val Property.typed get() = kind in setOf("text", "number", "url", "email", "phone")

fun Database.shownIn(view: DataView): List<Property> = view.shown?.mapNotNull { id -> properties.firstOrNull { it.id == id } } ?: properties

private val MONTHS = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

/** "2026-12-22" as "Dec 22, 2026"; a time keeps its hours and minutes. */
fun dayWords(value: String): String {
    val found = Regex("""^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?""").find(value) ?: return value
    val (year, month, day, time) = found.destructured
    val name = MONTHS.getOrNull(month.toInt() - 1) ?: return value
    return "$name ${day.toInt()}, $year" + if (time.isEmpty()) "" else " $time"
}

fun plain(number: Double): String = if (number == Math.rint(number) && Math.abs(number) < 1e15) number.toLong().toString() else number.toBigDecimal().stripTrailingZeros().toPlainString()

/** One line for a value; empty when there is nothing to say. `names`: people and linked rows, by id. */
fun Property.says(value: Value?, names: Map<String, String> = emptyMap()): String = when (value) {
    null -> ""
    is Value.Flag -> if (value.on) "Yes" else if (kind == "checkbox") "" else "No"
    is Value.Number -> when (format) {
        "percent" -> plain(Math.round(value.number * 10_000) / 100.0) + "%"
        "currency" -> NumberFormat.getCurrencyInstance(Locale.US).apply { currency = Currency.getInstance("USD") }.format(value.number)
        else -> plain(value.number)
    }
    is Value.Day -> if (value.end == null) dayWords(value.start) else "${dayWords(value.start)} → ${dayWords(value.end)}"
    is Value.Many -> when (kind) {
        "multi_select" -> value.ids.mapNotNull { id -> options.firstOrNull { it.id == id }?.name }.joinToString(", ")
        "files" -> if (value.ids.size == 1) "1 file" else if (value.ids.isEmpty()) "" else "${value.ids.size} files"
        "person" -> value.ids.joinToString(", ") { names[it] ?: "Someone" }
        "relation" -> value.ids.joinToString(", ") { names[it] ?: "A row" }
        else -> value.ids.joinToString(", ")
    }
    is Value.Words -> when (kind) {
        "select", "status" -> options.firstOrNull { it.id == value.text }?.name.orEmpty()
        "created_by" -> names[value.text] ?: "Someone"
        "created_time", "last_edited_time" -> dayWords(value.text.take(16))
        else -> value.text
    }
}

/** What was typed, as a value or as what is wrong with it. Nothing typed takes the value away. */
fun Property.read(typed: String): Pair<Value?, String?> {
    val text = typed.trim()
    if (text.isEmpty()) return null to null
    return when (kind) {
        "number" -> {
            val number = text.replace(Regex("""[,\s$]"""), "").removeSuffix("%").toDoubleOrNull()?.takeIf { it.isFinite() } ?: return null to "Must be a number"
            Value.Number(if (format == "percent" && text.endsWith("%")) number / 100 else number) to null
        }
        "email" -> if (Regex("""[^\s@]+@[^\s@]+\.[^\s@]+""").matches(text)) Value.Words(text) to null else null to "Must be an email address"
        "phone" -> if (Regex("""[+()\d\s.-]{3,}""").matches(text)) Value.Words(text) to null else null to "Must be a phone number"
        "url" -> {
            val whole = if (Regex("""^[a-zA-Z][a-zA-Z0-9+.-]*:.*""").matches(text)) text else "https://$text"
            val address = runCatching { URI(whole) }.getOrNull()
            if (address?.scheme?.lowercase() in setOf("http", "https") && !address?.host.isNullOrEmpty()) Value.Words(whole) to null else null to "Must be a web address"
        }
        else -> Value.Words(text) to null
    }
}

/** What a typed value's field starts with. */
fun Property.typedAs(value: Value?): String = when (value) {
    is Value.Number -> plain(value.number)
    is Value.Words -> value.text
    else -> ""
}

/** The property a board has its columns from: the view's, else the first status, else the first select. */
fun Database.groupOf(view: DataView): Property? {
    val fit = properties.filter { it.kind == "select" || it.kind == "status" }
    return fit.firstOrNull { it.id == view.groupBy } ?: fit.firstOrNull { it.kind == "status" } ?: fit.firstOrNull()
}

/** `option` null: the rows without a value. */
data class Column(val option: Option?, val rows: List<DataRow>)

fun columns(by: Property, rows: List<DataRow>, hideEmpty: Boolean): List<Column> {
    fun of(row: DataRow) = (row.values[by.id] as? Value.Words)?.text?.takeIf { id -> by.options.any { it.id == id } }
    val under = rows.groupBy(::of)
    return (by.options.map { Column(it, under[it.id].orEmpty()) } + Column(null, under[null].orEmpty())).filter { !hideEmpty || it.rows.isNotEmpty() }
}

/** Up to three properties under a row's name: what the view shows, without its group and what is empty. */
fun Database.cardOf(row: DataRow, view: DataView, names: Map<String, String>, group: Property? = null): List<Pair<Property, String>> =
    shownIn(view).filter { it.id != group?.id }.map { it to it.says(row.values[it.id], names) }.filter { it.second.isNotEmpty() }.take(3)

fun Database.dateOf(view: DataView): Property? = properties.filter { it.kind == "date" }.let { dates -> dates.firstOrNull { it.id == view.dateBy } ?: dates.firstOrNull() }

/** The weeks of a month, from the Monday on or before the 1st. */
fun monthDays(month: LocalDate): List<LocalDate> {
    val first = month.withDayOfMonth(1)
    val start = first.minusDays((first.dayOfWeek.value - 1).toLong())
    val last = first.plusMonths(1).minusDays(1)
    val days = generateSequence(start) { it.plusDays(1) }.takeWhile { it <= last }.toList()
    return days + (1..(7 - days.size % 7) % 7).map { last.plusDays(it.toLong()) }
}

/** The rows that a day has, one that lasts longer on each of its days. */
fun onDay(rows: List<DataRow>, by: Property, day: LocalDate): List<DataRow> {
    val at = day.toString()
    return rows.filter { row -> (row.values[by.id] as? Value.Day)?.let { it.start.take(10) <= at && at <= (it.end ?: it.start).take(10) } == true }
}
