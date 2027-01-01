package ai.sourceplane.keeper

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.text.TextRange
import keeper.editor.words
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/** The editor on an Android phone, with the document's crate built for it. */
@OptIn(ExperimentalTestApi::class)
class WritingTest {
    @get:Rule
    val rule = createAndroidComposeRule<androidx.activity.ComponentActivity>()
    private lateinit var model: EditorModel

    @Before
    fun openTheSample() {
        rule.runOnUiThread { model = Sample(rule.activity).run { runBlocking { open(library().first()) } } }
        rule.setContent { Ink { PageScreen(model, "Every kind of block", Comments(Sample(rule.activity), MainScope()), {}) {} } }
    }

    private fun field(id: String) = rule.onNodeWithContentDescription(id)
    private fun words(id: String) = model.blocks.first { it.id == id }.words
    private fun kind(id: String) = model.blocks.first { it.id == id }.kind
    private fun scrollTo(id: String) {
        rule.onNode(hasScrollToIndexAction()).performScrollToNode(hasContentDescription(id))
    }

    /** `at` in the block's own words: the field has one mark before them. */
    private fun write(id: String, at: Int, text: String) {
        field(id).performClick()
        field(id).performTextInputSelection(TextRange(at + 1))
        field(id).performTextInput(text)
        rule.waitForIdle()
    }

    @Test
    fun everyBlockIsThere() {
        for (block in model.blocks) {
            if (block.kind in setOf("column", "columnList", "divider")) continue
            scrollTo(block.id)
            field(block.id).assertIsDisplayed()
        }
    }

    @Test
    fun wordsGoIntoTheDocument() {
        write("title", 25, ", at last")
        assertEquals("Onboarding, third version, at last", words("title"))
        write("styled", 9, "ooo")
        assertEquals("bold", model.blocks.first { it.id == "styled" }.spans.first { "ooo" in it.text }.marks.single().name)
    }

    @Test
    fun returnMakesALineAndTheCaretGoesThere() {
        write("title", 25, "\n")
        val made = model.blocks[1]
        assertEquals("paragraph", made.kind)
        field(made.id).assertIsFocused()
        field(made.id).performTextInput("Who it is for")
        rule.waitForIdle()
        assertEquals("Who it is for", words(made.id))
    }

    @Test
    fun backspaceAtTheStart() {
        scrollTo("h2")
        field("h2").performClick()
        field("h2").performTextInputSelection(TextRange(1))
        field("h2").performKeyInput { pressKey(Key.Backspace) }
        rule.waitForIdle()
        assertEquals("paragraph", kind("h2"))
        assertEquals("What they do first", words("h2"))
    }

    @Test
    fun boldAndUndoFromTheTools() {
        field("title").performClick()
        field("title").performTextInputSelection(TextRange(1, 11))
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Bold").performClick()
        rule.waitForIdle()
        assertTrue(model.editor.hasAll("title", 0, 10, "bold"))
        rule.onNodeWithContentDescription("Undo").performClick()
        rule.waitForIdle()
        assertTrue(!model.editor.hasAll("title", 0, 10, "bold"))
        rule.onNodeWithContentDescription("Kind of block").performClick()
        rule.onNodeWithText("Quote").performClick()
        rule.waitForIdle()
        assertEquals("quote", kind("title"))
    }

    @Test
    fun aToDoIsTicked() {
        scrollTo("todo")
        rule.onNodeWithContentDescription("Done: Send the export").performClick()
        rule.waitForIdle()
        assertTrue("\"checked\":true" in model.blocks.first { it.id == "todo" }.props)
    }
}
