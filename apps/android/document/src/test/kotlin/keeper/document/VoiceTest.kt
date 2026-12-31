package keeper.document

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

/** The crate has the real tests (native/keeper-doc/tests/voice.rs): this is that Kotlin reaches it. */
class VoiceTest {
    @Test
    fun `sound becomes chunks the server takes`() {
        val voice = Voice()
        val second = ByteArray(32_000) { if (it % 2 == 0) 0 else ((it / 40) % 2 * 40 - 20).toByte() }
        val chunks = (1..31).flatMap { voice.push(second, 16_000u) }
        val last = voice.finish()!!
        assertEquals(listOf(0u to 30_000u, 1u to 1_000u), (chunks + last).map { it.seq to it.durationMs })
        assertContentEquals(byteArrayOf(0x1A, 0x45, 0xDF.toByte(), 0xA3.toByte()), last.bytes.copyOf(4))
        assertFailsWith<VoiceException.Over> { voice.push(second, 16_000u) }
        assertNull(Voice().finish())
    }
}
