package keeper.frame

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The same as ShareTests.swift. */
class ShareTest {
    private val ada = Person("usr_a", "Ada Example", "ada@example.com")
    private val grace = Person("usr_b", "Grace Example", "grace@example.com")
    private val people = listOf(ada, grace)
    private val open = Access(true, false, null, emptyList())
    private val shut = Access(true, true, null, listOf(Grant("g1", Who.Member("usr_a"), Role.Full), Grant("g2", Who.Everyone, Role.View), Grant("g3", Who.Mail("x@example.com"), Role.Edit, "Plans")))

    private fun Access.everyone() = lines("Example", people).first()

    @Test
    fun anOpenPageCanBeClosed() {
        val line = open.everyone()
        assertEquals("By role", line.value.label)
        assertEquals(listOf("By role", "No access"), line.choices.map { it.label })
        assertEquals(Change.Close, open.change(line, Choice.Nothing))
        assertNull(open.change(line, Choice.ByRole))
    }

    @Test
    fun aClosedPageListsWhoGetsIn() {
        val lines = shut.lines("Example", people)
        assertEquals(listOf("Everyone at Example", "Ada Example", "x@example.com"), lines.map { it.label })
        assertEquals(listOf("Can view", "Full access", "Can edit"), lines.map { it.value.label })
        assertEquals(listOf(null, "ada@example.com", "from Plans"), lines.map { it.detail })
        // What comes from a page above is changed there.
        assertEquals(emptyList(), lines[2].choices)
        assertEquals(Change.Open, shut.change(lines[0], Choice.ByRole))
        assertEquals(Change.Take("g2"), shut.change(lines[0], Choice.Nothing))
        assertEquals(Change.Give(Who.Everyone, Role.Edit), shut.change(lines[0], Choice.As(Role.Edit)))
        assertEquals(Change.Take("g1"), shut.change(lines[1], Choice.Remove))
        assertEquals(Change.Give(Who.Member("usr_a"), Role.View), shut.change(lines[1], Choice.As(Role.View)))
        assertNull(shut.change(lines[1], Choice.As(Role.Full)))
    }

    @Test
    fun whoeverMayNotShareOnlyReads() {
        assertEquals(true, shut.copy(canShare = false).lines("Example", people).all { it.choices.isEmpty() })
        val under = Access(true, false, "Plans", emptyList()).everyone()
        assertEquals("No access, from Plans, 0", "${under.value.label}, ${under.detail}, ${under.choices.size}")
    }

    @Test
    fun aGroupOrAKeyIsChangedOnTheWebsite() {
        val lines = Access(true, true, null, listOf(Grant("g", Who.Other(true), Role.Edit), Grant("k", Who.Other(false), Role.View))).lines("Example", people)
        assertEquals(listOf("A group", "An API key"), lines.drop(1).map { it.label })
        assertEquals(true, lines.drop(1).all { it.choices.isEmpty() })
    }

    @Test
    fun peopleAreInvitedByNameOrAddress() {
        assertEquals(listOf(grace), shut.suggest("exam", people))
        assertEquals(listOf(grace), open.suggest("GRACE@", people))
        assertEquals(emptyList(), open.suggest(" ", people))
        assertEquals(Who.Member("usr_b"), invitee(" Grace@example.com ", people))
        assertEquals(Who.Mail("new@example.org"), invitee("New@example.org", people))
        assertNull(invitee("Grace", people))
    }
}
