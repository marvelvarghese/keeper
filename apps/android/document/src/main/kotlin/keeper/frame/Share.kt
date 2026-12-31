package keeper.frame

/*
 * Who can open a page (keeper-phones KZ-15), without a screen. The rules are
 * the website's (lib/sharing.ts, lib/public-page.ts); the iPhone's are in
 * Share.swift.
 */

enum class Role(val wire: String, val label: String) { Full("full", "Full access"), Edit("edit", "Can edit"), Comment("comment", "Can comment"), View("view", "Can view") }

sealed interface Who {
    data object Everyone : Who
    data class Member(val id: String) : Who
    data class Mail(val address: String) : Who
    /** A group or an API key: named here, changed on the website. */
    data class Other(val group: Boolean) : Who
}

data class Grant(val id: String, val who: Who, val role: Role, /** The page above that it comes from. */ val from: String? = null)

/** `closed`: only who is listed gets in. `above`: the page above that closes it. */
data class Access(val canShare: Boolean, val closed: Boolean, val above: String?, val grants: List<Grant>, val mayPublish: Boolean = true)

/** What can be chosen for a line: a role, nothing, or as each person's own role in the workspace says. */
sealed interface Choice {
    val label: String

    data class As(val role: Role) : Choice {
        override val label get() = role.label
    }

    data object Nothing : Choice {
        override val label = "No access"
    }

    data object ByRole : Choice {
        override val label = "By role"
    }

    data object Remove : Choice {
        override val label = "Remove"
    }
}

data class AccessLine(val id: String, val who: Who, val label: String, val detail: String?, val value: Choice, val choices: List<Choice>, val grant: String?)

private val ROLES = Role.entries.map { Choice.As(it) }

fun Access.lines(workspace: String, people: List<Person>): List<AccessLine> {
    val everyone = grants.filter { it.who is Who.Everyone }
    val own = everyone.firstOrNull { it.from == null }
    val first = when {
        above != null -> AccessLine("everyone", Who.Everyone, "Everyone at $workspace", "from $above", (own ?: everyone.firstOrNull())?.let { Choice.As(it.role) } ?: Choice.Nothing, emptyList(), own?.id)
        closed -> AccessLine("everyone", Who.Everyone, "Everyone at $workspace", null, own?.let { Choice.As(it.role) } ?: Choice.Nothing, if (canShare) ROLES + Choice.Nothing + Choice.ByRole else emptyList(), own?.id)
        else -> AccessLine("everyone", Who.Everyone, "Everyone at $workspace", null, Choice.ByRole, if (canShare) listOf(Choice.ByRole, Choice.Nothing) else emptyList(), null)
    }
    val others = grants.filter { it.who !is Who.Everyone }.sortedBy { it.from != null }.map { one ->
        val member = (one.who as? Who.Member)?.let { who -> people.firstOrNull { it.id == who.id } }
        val label = when (val who = one.who) {
            is Who.Mail -> who.address
            is Who.Other -> if (who.group) "A group" else "An API key"
            else -> member?.name ?: "A former member"
        }
        val detail = listOfNotNull(member?.email?.takeIf { it != member.name }, one.from?.let { "from $it" }).joinToString(" · ").ifEmpty { null }
        AccessLine(one.id, one.who, label, detail, Choice.As(one.role), if (canShare && one.from == null && one.who !is Who.Other) ROLES + Choice.Remove else emptyList(), one.id)
    }
    return listOf(first) + others
}

sealed interface Change {
    data object Close : Change
    data object Open : Change
    data class Give(val who: Who, val role: Role) : Change
    data class Take(val grant: String) : Change
}

/** What choosing `next` on a line does; null: nothing. */
fun Access.change(line: AccessLine, next: Choice): Change? = when {
    next == line.value -> null
    line.who !is Who.Everyone -> when (next) {
        is Choice.As -> Change.Give(line.who, next.role)
        Choice.Remove -> line.grant?.let { Change.Take(it) }
        else -> null
    }
    !closed -> if (next == Choice.Nothing) Change.Close else null
    next == Choice.ByRole -> Change.Open
    next is Choice.As -> Change.Give(Who.Everyone, next.role)
    else -> line.grant?.let { Change.Take(it) }
}

/** The members whose name or address has what was typed in it, without those the page lists already. */
fun Access.suggest(typed: String, people: List<Person>): List<Person> {
    val words = typed.trim()
    if (words.isEmpty()) return emptyList()
    val there = grants.filter { it.from == null }.mapNotNull { (it.who as? Who.Member)?.id }
    return people.filter { it.id !in there && (it.name.contains(words, true) || it.email?.contains(words, true) == true) }.take(5)
}

/** Who was typed: a member by their address, or a guest by theirs; null when it is no address. */
fun invitee(typed: String, people: List<Person>): Who? {
    val address = typed.trim().lowercase()
    if (!Regex("""[^\s@]+@[^\s@]+\.[^\s@]+""").matches(address)) return null
    return people.firstOrNull { it.email?.lowercase() == address }?.let { Who.Member(it.id) } ?: Who.Mail(address)
}

/** Why the server did not change who can open it. */
fun notShared(status: Int, code: String): String = when {
    code == "turned_off_by_workspace" -> "This workspace doesn't allow sharing with people outside it."
    status == 409 -> "A restricted page keeps someone with full access."
    status == 403 -> "Only a member can restrict a page."
    status == 404 -> "You can't change who has access to this page."
    status == 422 || code == "validation_failed" -> "That isn't someone this page can be shared with."
    else -> "Couldn't change who has access."
}

fun notPublished(status: Int, code: String): String = when {
    code == "turned_off_by_workspace" -> "This workspace doesn't allow publishing to the web."
    status == 403 -> "Only members of the workspace can publish a page."
    status == 404 -> "You need full access to publish this page."
    status == 409 -> "This page is in the trash."
    status == 422 -> "Only pages can be published, not databases or rows."
    else -> "Couldn't change publishing. Try again."
}
