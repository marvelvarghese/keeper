package keeper.editor

import java.io.File
import java.nio.file.Files
import keeper.document.Chunk
import keeper.document.PageDoc
import keeper.document.seed
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The iPhone's are `KeptTests.swift`. */
class KeptTest {
    private val home: File = Files.createTempDirectory("kept").toFile()
    private val page = "pg_0123456789ab4def8123456789abcdef"

    @AfterTest fun clean() {
        home.deleteRecursively()
    }

    private fun op(key: String, act: Act, page: String = "a", title: String = "A") = Op(key, act, page, title, "POST", "/pages/$page", null, 5)

    @Test fun whatWaitsIsThereAfterARestartInItsOrder() {
        val first = Kept(home)
        for (number in 1..11) first.add(op("k$number", Act.Star).copy(title = "Two\nlines", body = "{\"a\":\n1}"))
        first.remove(listOf(op("k3", Act.Star)))
        val again = Kept(home)
        assertEquals(listOf("k1", "k2", "k4", "k5", "k6", "k7", "k8", "k9", "k10", "k11"), again.ops.map { it.key })
        assertEquals(Op("k1", Act.Star, "a", "Two lines", "POST", "/pages/a", "{\"a\":\n1}", 5), again.ops.first())
        again.add(op("k12", Act.Trash))
        assertEquals("k12", Kept(home).ops.last().key)
    }

    @Test fun whoeverFindsANewPageFindsThatItIsToBeMade() {
        val kept = Kept(home)
        val state = PageDoc.open(seed(page)!!, 9u).state()
        val early = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val done = java.util.concurrent.atomic.AtomicBoolean()
        val sending = kotlin.concurrent.thread {
            while (!done.get()) for (id in kept.unsent()) if (kept.ops.none { it.page == id }) early += id
        }
        for (number in 1..200) kept.make(KeptPage("p$number", "P", state, state, 9, "", 1, true), op("k$number", Act.Create, "p$number"))
        done.set(true)
        sending.join()
        assertEquals(emptyList(), early.toList())
        assertEquals(200, Kept(home).run { ops.size.also { assertEquals(it, unsent().size) } })
    }

    @Test fun theLastAnswerIsKept() {
        val kept = Kept(home)
        assertNull(kept.answer("/pages?all=1"))
        kept.keep("/pages?all=1", "one")
        kept.keep("/pages?all=1", "two")
        assertEquals("two", Kept(home).answer("/pages?all=1"))
    }

    @Test fun aPageWrittenOnATrainReachesTheServerWithWhatOthersWrote() {
        // Made and written here, without a connection.
        val here = PageDoc.open(seed(page)!!, 9u)
        val nothing = PageDoc.open(seed(page)!!, 9u).stateVector()
        Editor(here).write("Bring the tickets\n\n- Water\n- Bread")
        Kept(home).keep(KeptPage(page, "Trip", here.state(), nothing, 9, "", 1, true))
        // The app is started again: the server made the page meanwhile, and someone wrote in it.
        val server = PageDoc.open(seed(page)!!, 9u)
        Editor(server).write("From the others")
        val kept = Kept(home)
        assertEquals(listOf(page), kept.unsent())
        val mine = kept.page(page)!!
        val again = PageDoc.open(mine.state, 9u)
        server.apply(again.changesSince(mine.sent))
        again.apply(server.changesSince(again.stateVector()))
        val words = server.blocks().map { it.words }
        assertEquals(words, again.blocks().map { it.words })
        assertEquals(3, words.size)
        assertTrue("Bring the tickets" in words.first() && "From the others" in words.first())
        assertEquals(listOf("Water", "Bread"), words.drop(1))
        assertEquals("bulletListItem", server.blocks()[1].kind)
        kept.keep(KeptPage(page, "Trip", again.state(), again.stateVector(), 9, "now", 1, false))
        assertEquals(emptyList(), Kept(home).unsent())
        assertEquals("now", Kept(home).page(page)!!.seen)
    }

    @Test fun theServerSaysWhatBecomesOfAChange() {
        assertEquals(listOf(Answer.Later, Answer.Done, Answer.SignIn, Answer.Refused, Answer.Refused, Answer.Later, Answer.Later), listOf(null, 200, 401, 404, 422, 429, 503).map(::answerOf))
        val made = op("1", Act.Create)
        val starred = op("2", Act.Star)
        val other = op("3", Act.Star, "b")
        assertEquals(listOf(made, starred), fallenWith(made, 403, listOf(made, starred, other)))
        assertEquals(listOf(starred), fallenWith(starred, 409, listOf(starred, op("4", Act.Trash), other)))
        assertEquals(2, fallenWith(starred, 404, listOf(starred, op("4", Act.Trash), other)).size)
    }

    @Test fun aListIsShownAsItWillBe() {
        val shown = listOf("a", "b").with(listOf(op("1", Act.Create, "c"), op("2", Act.Trash, "a"), op("3", Act.Trash, "b"), op("4", Act.Restore, "b")), listOf(Act.Create, Act.Restore), listOf(Act.Trash), { it }, { it.page })
        assertEquals(listOf("b", "c"), shown)
    }

    @Test fun favouritesAndWhatWasOpenedLatelyAreHere() {
        val day = 24 * 3_600_000L
        fun kept(id: String, days: Long, seen: String = "1", unsent: Boolean = false) = KeptPage(id, id, ByteArray(0), ByteArray(0), 9, seen, 100 * day - days * day, unsent)
        val (fetch, drop) = worthKeeping(
            listOf(Candidate("star", "1", true), Candidate("lately", "2", false), Candidate("same", "1", false), Candidate("never", "1", false), Candidate("old", "1", false)),
            listOf(kept("lately", 3), kept("same", 3), kept("old", 20), kept("unlisted", 1), kept("gone", 40), kept("mine", 30, unsent = true)), 100 * day,
        )
        assertEquals(setOf("star", "lately"), fetch.toSet())
        assertEquals(setOf("old", "gone"), drop.toSet())
    }

    @Test fun soundIsThereUntilTheServerHasIt() {
        val kept = Kept(home)
        kept.listen("mtg_1")
        for (seq in listOf(10u, 2u, 1u)) kept.keep("mtg_1", Chunk(seq, 30_000u + seq, byteArrayOf(seq.toByte(), 7)))
        val again = Kept(home)
        assertEquals(listOf("mtg_1"), again.meetings())
        assertEquals(listOf(1u, 2u, 10u), again.chunks("mtg_1"))
        val two = again.chunk("mtg_1", 2u)!!
        assertEquals(30_002u to listOf<Byte>(2, 7), two.durationMs to two.bytes.toList())
        again.drop("mtg_1", 1u)
        assertEquals(listOf(2u, 10u), again.chunks("mtg_1"))
        again.silence("mtg_1")
        assertEquals(emptyList(), Kept(home).meetings())
    }

    @Test fun whatWasNotTakenIsShownUntilItIsPutAway() {
        val kept = Kept(home)
        kept.refuse("$page 1", "Trip", "Bring the tickets\nWater")
        val one = Kept(home).refused().single()
        assertEquals("Trip" to "Bring the tickets\nWater", one.title to one.words)
        kept.forget(one)
        assertEquals(emptyList(), Kept(home).refused())
    }
}
