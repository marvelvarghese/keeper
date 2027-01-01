package keeper.frame

import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The same as DataTests.swift. */
class DataTest {
    private val stage = Property("p1", "Stage", "status", listOf(Option("o1", "To do", "gray"), Option("o2", "Doing", "blue"), Option("o3", "Done", "green")))
    private val tags = Property("p2", "Tags", "multi_select", listOf(Option("t1", "Paper", "red"), Option("t2", "Web", "blue")))
    private val due = Property("p3", "Due", "date")
    private val price = Property("p4", "Price", "number", format = "currency")
    private val part = Property("p5", "Part", "number", format = "percent")
    private val table = DataView("v1", "All", "table")
    private val base = Database("d", "Tasks", listOf(tags, stage, due, price, part), listOf(table))

    private fun row(id: String, vararg values: Pair<Property, Value>) = DataRow(id, id, null, values.associate { it.first.id to it.second })
    private fun one(kind: String) = Property("p", "P", kind)

    @Test
    fun aValueIsOneLine() {
        assertEquals("Doing", stage.says(Value.Words("o2")))
        assertEquals("", stage.says(Value.Words("gone")))
        assertEquals("Paper, Web", tags.says(Value.Many(listOf("t1", "t2", "gone"))))
        assertEquals("Dec 22, 2026", due.says(Value.Day("2026-12-22")))
        assertEquals("Dec 22, 2026 09:30 → Jan 2, 2027", due.says(Value.Day("2026-12-22T09:30:00Z", "2027-01-02")))
        assertEquals("$1,234.50", price.says(Value.Number(1234.5)))
        assertEquals("12.5%", part.says(Value.Number(0.125)))
        assertEquals("3 2.75", listOf(3.0, 2.75).joinToString(" ") { one("number").says(Value.Number(it)) })
        assertEquals("Yes||No", listOf(one("checkbox") to true, one("checkbox") to false, one("formula") to false).joinToString("|") { it.first.says(Value.Flag(it.second)) })
        assertEquals("Ada, Someone", one("person").says(Value.Many(listOf("u1", "u2")), mapOf("u1" to "Ada")))
        assertEquals("1 file", one("files").says(Value.Many(listOf("f"))))
    }

    @Test
    fun whatIsTypedIsRead() {
        assertEquals(Value.Number(1234.5) to null, price.read(" $1,234.50 "))
        assertEquals(Value.Number(0.125) to null, part.read("12.5%"))
        assertEquals(null to "Must be a number", price.read("a lot"))
        assertEquals(null to null, price.read("  "))
        assertEquals(Value.Words("https://example.com/a") to null, one("url").read("example.com/a"))
        assertEquals(null to "Must be a web address", one("url").read("javascript:alert(1)"))
        assertEquals(null to "Must be an email address", one("email").read("ada"))
        assertEquals(Value.Words("+91 98 (1)") to null, one("phone").read("+91 98 (1)"))
        assertEquals("1234.5", price.typedAs(Value.Number(1234.5)))
    }

    @Test
    fun aBoardHasAColumnForEachOption() {
        assertEquals("p1", base.groupOf(DataView("v", "", "board", groupBy = "p2"))?.id)
        val rows = listOf(row("a", stage to Value.Words("o2")), row("b"), row("c", stage to Value.Words("gone")), row("d", stage to Value.Words("o2")))
        assertEquals("To do: | Doing: a d | Done: | none: b c", columns(stage, rows, false).joinToString(" | ") { c -> "${c.option?.name ?: "none"}: ${c.rows.joinToString(" ") { it.id }}".trim() })
        assertEquals(listOf("Doing", null), columns(stage, rows, true).map { it.option?.name })
    }

    @Test
    fun aCardSaysWhatTheViewShows() {
        val full = row("a", tags to Value.Many(listOf("t1")), stage to Value.Words("o1"), due to Value.Day("2026-12-22"), price to Value.Number(2.0), part to Value.Number(1.0))
        assertEquals(listOf("Paper", "Dec 22, 2026", "$2.00"), base.cardOf(full, table, emptyMap(), stage).map { it.second })
        assertEquals(listOf("To do"), base.cardOf(full, table.copy(shown = listOf("p1", "gone")), emptyMap()).map { it.second })
        assertEquals(emptyList(), base.cardOf(row("b"), table, emptyMap()))
    }

    @Test
    fun aMonthIsWholeWeeks() {
        val days = monthDays(LocalDate.of(2027, 1, 20))
        assertEquals("2026-12-28 2027-01-31 35", "${days.first()} ${days.last()} ${days.size}")
        assertEquals("2027-02-01 2027-02-28 28", monthDays(LocalDate.of(2027, 2, 1)).let { "${it.first()} ${it.last()} ${it.size}" })
        assertEquals("p3", base.dateOf(table)?.id)
        val rows = listOf(row("a", due to Value.Day("2027-01-05", "2027-01-07")), row("b", due to Value.Day("2027-01-07T10:00:00Z")), row("c"))
        assertEquals("a b", onDay(rows, due, LocalDate.of(2027, 1, 7)).joinToString(" ") { it.id })
        assertEquals(1, onDay(rows, due, LocalDate.of(2027, 1, 6)).size)
        assertNull(DataView("v", "", "chart").drawn)
    }
}
