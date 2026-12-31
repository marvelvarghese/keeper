package keeper.frame

import java.time.Instant

/*
 * Comments beside a page (keeper-phones KZ-14), without a screen: which stand
 * where, and people's names in them. The website's are in lib/comments.ts; the
 * iPhone's in Comments.swift.
 */

data class Person(val id: String, val name: String, val email: String? = null)

data class Comment(val id: String, val author: String, val body: String, val at: Instant, val deleted: Boolean = false, val byAgent: Boolean = false)

/** Comments on one block, the first and its replies. */
data class Discussion(val id: String, val block: String, val resolved: Boolean, val comments: List<Comment>, val count: Int = comments.size)

/** In the order of their blocks in the page; those whose block is gone come last, as they came. */
fun List<Discussion>.inOrder(blocks: List<String>): List<Discussion> {
    val at = blocks.withIndex().associate { (index, id) -> id to index }
    return sortedBy { at[it.block] ?: Int.MAX_VALUE }
}

private val TOKEN = Regex("""@\[(usr_[0-9a-f]{32}|pg_[0-9a-f]{32})]""")

/** A comment's words with the names in them: people and pages are kept as their ids. */
fun spoken(body: String, people: List<Person>, pages: Map<String, String>): String = TOKEN.replace(body) { found ->
    val id = found.groupValues[1]
    if (id.startsWith("usr_")) "@" + (people.firstOrNull { it.id == id }?.name ?: "someone") else pages[id] ?: "a page"
}

/** An "@" being typed at the end of `text`: what follows it, or null. */
fun naming(text: String): String? = Regex("""(?:^|\s)@([^\s@\[\]]{0,30})$""").find(text)?.groupValues?.get(1)

/** The people whose name, or a word of it, begins with what was typed. */
fun List<Person>.fitting(typed: String): List<Person> =
    filter { one -> typed.isEmpty() || (one.name.split(' ') + one.name).any { it.startsWith(typed, ignoreCase = true) } }.take(5)

/** `text` with the name typed at its end made whole. */
fun named(text: String, who: Person): String = text.dropLast(naming(text)?.length ?: 0) + who.name + " "

/** What is sent: each name that was picked, as the id the server tells that person by. */
fun addressed(text: String, picked: Collection<Person>): String {
    // The longest first: "@Ada Example" before "@Ada".
    val names = picked.distinct().sortedByDescending { it.name.length }
    if (names.isEmpty()) return text.trim()
    return Regex(names.joinToString("|") { Regex.escape("@" + it.name) }).replace(text) { found -> "@[" + names.first { "@" + it.name == found.value }.id + "]" }.trim()
}
