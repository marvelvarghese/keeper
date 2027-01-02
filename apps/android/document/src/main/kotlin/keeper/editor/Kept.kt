package keeper.editor

import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.security.MessageDigest
import keeper.document.Chunk

/*
 * What stays on the phone, to read and write without a connection
 * (keeper-phones KZ-18, by the rules of keeper-offline). No Android in it, so
 * its tests run anywhere. The iPhone's is `Kept.swift`: keep the two alike.
 */

enum class Act { Create, Trash, Restore, Star, Unstar, Set }

/** A change that is not writing in a page. It waits here until the server has answered it. */
data class Op(val key: String, val act: Act, val page: String, val title: String, val method: String, val path: String, val body: String?, val at: Long)

/** What to do after the server's answer to a change, or none (`null`). */
enum class Answer { Done, Later, SignIn, Refused }

fun answerOf(status: Int?): Answer = when {
    status == null || status == 408 || status == 429 || status >= 500 -> Answer.Later
    status == 401 -> Answer.SignIn
    status >= 400 -> Answer.Refused
    else -> Answer.Done
}

/** What goes with `op` when the server refuses it: all that is about a page that was not made, or is gone. */
fun fallenWith(op: Op, status: Int, waiting: List<Op>): List<Op> =
    if (op.act == Act.Create || status == 404) waiting.filter { it.page == op.page } else listOf(op)

/** A page as this phone has it. `sent`: how much of it the server is known to have. `seen`: when the server last changed it, in its own words. */
class KeptPage(val id: String, val title: String, val state: ByteArray, val sent: ByteArray, val version: Int, val seen: String, val opened: Long, val unsent: Boolean)

/** Something written here that the server did not take. */
data class Refused(val key: String, val title: String, val words: String)

/** One person's workspace, in the folder `home`. */
class Kept(private val home: File) {
    private val answers = home.resolve("answers")
    private val waiting = home.resolve("waiting")
    private val pages = home.resolve("pages")
    private val refusals = home.resolve("refused")
    private val sound = home.resolve("sound")
    private var over = false
    private val written = waiting.list().orEmpty().filter { it.toLongOrNull() != null }.sortedBy { it.toLong() }
        .mapNotNull { name -> opOf(waiting.resolve(name).readText())?.let { name.toLong() to it } }.toMutableList()

    /** What the server last said to `question`. */
    @Synchronized fun answer(question: String): String? = answers.resolve(nameOf(question)).takeIf { it.exists() }?.readText()
    @Synchronized fun keep(question: String, answer: String) = put(answers.resolve(nameOf(question)), answer.toByteArray())

    /** Oldest first: the order they are sent in. */
    @get:Synchronized val ops: List<Op> get() = written.map { it.second }

    @Synchronized fun add(op: Op) {
        val number = (written.lastOrNull()?.first ?: 0) + 1
        put(waiting.resolve("$number"), listOf(op.key, op.act.name, op.page, "${op.at}", op.method, op.path, op.title.replace('\n', ' '), op.body.orEmpty()).joinToString("\n").toByteArray())
        written += number to op
    }

    /**
     * A page that is made here, and that it is to be made on the server, in one
     * step: what sends in the background would else find a page that waits, send
     * it to a server that does not know it, and take the no for an answer.
     */
    @Synchronized fun make(page: KeptPage, op: Op) {
        keep(page)
        add(op)
    }

    @Synchronized fun remove(gone: List<Op>) {
        val keys = gone.map { it.key }
        for ((number, op) in written.toList()) if (op.key in keys) {
            waiting.resolve("$number").delete()
            written.removeAll { it.first == number }
        }
    }

    private fun opOf(text: String): Op? {
        val parts = text.split("\n", limit = 8)
        val act = Act.entries.firstOrNull { it.name == parts.getOrNull(1) } ?: return null
        if (parts.size < 8) return null
        return Op(parts[0], act, parts[2], parts[6], parts[4], parts[5], parts[7].ifEmpty { null }, parts[3].toLongOrNull() ?: 0)
    }

    @Synchronized fun page(id: String): KeptPage? {
        val at = pages.resolve(nameOf(id))
        val state = at.resolve("state").takeIf { it.exists() }?.readBytes() ?: return null
        val about = at.resolve("about").takeIf { it.exists() }?.readText()?.split("\n", limit = 5) ?: return null
        if (about.size < 5) return null
        return KeptPage(id, about[4], state, at.resolve("sent").takeIf { it.exists() }?.readBytes() ?: ByteArray(0), about[1].toIntOrNull() ?: 0, about[2], about[3].toLongOrNull() ?: 0, at.resolve("unsent").exists())
    }

    /**
     * The mark that something is unsent is there before the writing, and goes
     * after the server's part is noted: whenever the app stops, at worst the
     * same change is sent twice, which the server takes as once.
     */
    @Synchronized fun keep(page: KeptPage) {
        val at = pages.resolve(nameOf(page.id))
        if (page.unsent) put(at.resolve("unsent"), ByteArray(0))
        put(at.resolve("about"), listOf(page.id, "${page.version}", page.seen, "${page.opened}", page.title.replace('\n', ' ')).joinToString("\n").toByteArray())
        put(at.resolve("state"), page.state)
        put(at.resolve("sent"), page.sent)
        if (!page.unsent) at.resolve("unsent").delete()
    }

    @Synchronized fun drop(page: String) {
        pages.resolve(nameOf(page)).deleteRecursively()
    }

    @Synchronized fun all(): List<KeptPage> = pages.listFiles().orEmpty().mapNotNull { at -> at.resolve("about").takeIf { it.exists() }?.readText()?.substringBefore('\n')?.let(::page) }
    /** Pages with writing that the server has not got. */
    @Synchronized fun unsent(): List<String> = pages.listFiles().orEmpty().filter { it.resolve("unsent").exists() }.mapNotNull { at -> at.resolve("about").takeIf { it.exists() }?.readText()?.substringBefore('\n') }

    /** The words of a page that the server did not take, for the person to pass on or put away: never lost without a word. */
    @Synchronized fun refuse(key: String, title: String, words: String) = put(refusals.resolve(nameOf(key)), "${System.currentTimeMillis()}\n${title.replace('\n', ' ')}\n$words".toByteArray())
    @Synchronized fun refused(): List<Refused> = refusals.listFiles().orEmpty().filter { !it.name.endsWith(PART) }.map { it.name to it.readText().split("\n", limit = 3) }
        .filter { it.second.size == 3 }.sortedBy { it.second[0] }.map { (name, parts) -> Refused(name, parts[1], parts[2]) }
    @Synchronized fun forget(one: Refused) {
        refusals.resolve(one.key).delete()
    }

    // Sound that is not with the server yet, by meeting: its folder is there
    // from the first moment until the server knows that the recording is over.

    @Synchronized fun listen(meeting: String) = put(sound.resolve(nameOf(meeting)).resolve("about"), meeting.toByteArray())
    /** Its length is in its name, so that neither is there without the other. */
    @Synchronized fun keep(meeting: String, chunk: Chunk) = put(sound.resolve(nameOf(meeting)).resolve("${chunk.seq}-${chunk.durationMs}"), chunk.bytes)
    @Synchronized fun meetings(): List<String> = sound.listFiles().orEmpty().mapNotNull { at -> at.resolve("about").takeIf { it.exists() }?.readText() }
    /** What is left of a meeting, in the order it was said. */
    @Synchronized fun chunks(meeting: String): List<UInt> = files(meeting).map { it.first }.sorted()
    @Synchronized fun chunk(meeting: String, seq: UInt): Chunk? = files(meeting).firstOrNull { it.first == seq }?.let { (_, length, file) -> Chunk(seq, length, file.readBytes()) }
    @Synchronized fun drop(meeting: String, seq: UInt) = files(meeting).filter { it.first == seq }.forEach { it.third.delete() }
    @Synchronized fun silence(meeting: String) {
        sound.resolve(nameOf(meeting)).deleteRecursively()
    }

    private fun files(meeting: String): List<Triple<UInt, UInt, File>> = sound.resolve(nameOf(meeting)).listFiles().orEmpty().mapNotNull { file ->
        val (seq, length) = file.name.split('-').map { it.toUIntOrNull() }.takeIf { it.size == 2 } ?: return@mapNotNull null
        if (seq == null || length == null) null else Triple(seq, length, file)
    }

    /** The person signed out: nothing is written here any more, by whoever is still busy. */
    @Synchronized fun end() {
        over = true
    }

    /** All of it or none of it, also when the phone stops halfway. */
    private fun put(file: File, bytes: ByteArray) {
        if (over) return
        file.parentFile!!.mkdirs()
        val part = File(file.path + PART)
        part.writeBytes(bytes)
        Files.move(part.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
    }

    private fun nameOf(words: String) = MessageDigest.getInstance("SHA-256").digest(words.toByteArray()).joinToString("") { "%02x".format(it) }

    private companion object {
        const val PART = ".part"
    }
}

/** A list as it is once what waits has been sent: `make` a row for a page it does not have. */
fun <T> List<T>.with(ops: List<Op>, adds: List<Act>, takes: List<Act>, id: (T) -> String, make: (Op) -> T): List<T> {
    var now = this
    for (op in ops) when (op.act) {
        in adds -> if (now.none { id(it) == op.page }) now = listOf(firstOrNull { id(it) == op.page } ?: make(op)) + now
        in takes -> now = now.filter { id(it) != op.page }
        else -> Unit
    }
    return now
}

/** A page the phone could have: `changed` is when, in the server's words. */
class Candidate(val id: String, val changed: String, val starred: Boolean)

/**
 * Which pages to have here (keeper-offline section 4): those opened in the
 * last 14 days and every favourite, at most 200. Answers the ones to fetch,
 * and the ones to let go of: never one with writing that is not sent, nor one
 * opened lately that the list does not have (it is not all the pages).
 */
fun worthKeeping(pages: List<Candidate>, kept: List<KeptPage>, now: Long): Pair<List<String>, List<String>> {
    val here = kept.associateBy { it.id }
    val lately = now - 14 * 24 * 3_600_000L
    val wanted = pages.filter { it.starred || (here[it.id]?.opened ?: 0) > lately }.sortedByDescending { here[it.id]?.opened ?: 0 }.take(200)
    val ids = wanted.map { it.id }.toSet()
    return wanted.filter { here[it.id].let { one -> one == null || !one.unsent && one.seen != it.changed } }.map { it.id } to kept.filter { it.id !in ids && !it.unsent && it.opened <= lately }.map { it.id }
}
