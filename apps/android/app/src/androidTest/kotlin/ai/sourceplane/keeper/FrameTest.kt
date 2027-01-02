package ai.sourceplane.keeper

import androidx.activity.ComponentActivity
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.filterToOne
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import keeper.editor.words
import keeper.frame.Going
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/** The frame around the pages, on an Android phone, with the sample's pages (keeper-phones KZ-9). */
@OptIn(ExperimentalTestApi::class)
class FrameTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()
    private lateinit var app: AppModel
    private var left = false

    @Before
    fun open() {
        rule.runOnUiThread { app = AppModel(Sample(rule.activity)) { left = true } }
        rule.setContent { Ink { App(app) } }
        shown("Recent pages")
    }

    /** On an emulator that has just started, the first screen can take a moment to be there at all: that is waited for too. */
    private fun shown(words: String) = rule.waitUntil(10_000) { rule.onAllNodesWithText(words).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }

    /** From a tenth to nine tenths of the screen, or back. */
    private fun pull(right: Boolean, at: Float = 0.4f) = rule.onRoot().performTouchInput {
        val y = height * at
        down(Offset(width * if (right) 0.15f else 0.9f, y))
        for (step in 1..12) moveTo(Offset(width * (if (right) 0.15f + step * 0.06f else 0.9f - step * 0.06f), y), 16)
        up()
    }

    private val menuIsOpen get() = rule.onAllNodesWithContentDescription("Close the menu").fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()

    @Test
    fun theSideMenuFollowsAPull() {
        assertEquals(false, menuIsOpen)
        pull(right = true)
        rule.waitUntil(5_000) { menuIsOpen }
        rule.onNodeWithText("Example workspace").assertIsDisplayed()
        pull(right = false)
        rule.waitUntil(5_000) { !menuIsOpen }
        rule.onNodeWithContentDescription("Menu").performClick()
        rule.waitUntil(5_000) { menuIsOpen }
        rule.waitForIdle()
        rule.onNodeWithText("Inbox").performClick()
        shown("Budget, second draft")
        assertEquals(Screen.Inbox, app.screen)
        rule.waitUntil(5_000) { !menuIsOpen }
    }

    @Test
    fun oneButtonHoldsThePlaces() {
        rule.onNodeWithContentDescription("Home, Meetings or Ask. A recording waits for notes").performClick()
        shown("Ask")
        rule.onNodeWithText("Ask").performClick()
        rule.waitUntil(5_000) { app.screen == Screen.Ask }
        rule.waitForIdle()
        // Press, slide to a name and let go.
        val from = rule.onNodeWithContentDescription("Home, Meetings or Ask. A recording waits for notes").fetchSemanticsNode().boundsInRoot.center
        val screen = rule.onRoot()
        screen.performTouchInput { down(from) }
        rule.mainClock.advanceTimeBy(400)
        screen.performTouchInput { moveTo(Offset(width * 0.4f, from.y), 60) }
        screen.performTouchInput { moveTo(Offset(width * 0.5f, from.y), 60) }
        screen.performTouchInput { up() }
        rule.waitUntil(5_000) { app.screen == Screen.Meetings }
        shown("Call with a customer")
    }

    @Test
    fun aRowSlidesAsideForFavoriteAndTrash() {
        rule.runOnUiThread { app.go(Screen.Pages) }
        shown("Weekly review")
        fun slide() = rule.onNodeWithText("Weekly review").performTouchInput {
            down(Offset(centerX, centerY))
            repeat(10) { moveBy(Offset(-40f, 0f), 16) }
            up()
        }
        slide()
        rule.onNodeWithText("Favorite").performClick()
        rule.waitUntil(5_000) { app.favorites.rows.orEmpty().any { it.title == "Weekly review" } }
        rule.waitForIdle()
        slide()
        rule.onNodeWithText("Trash").performClick()
        shown("Moved to the trash")
        assertNull(app.library.rows!!.firstOrNull { it.title == "Weekly review" })
        rule.onNodeWithText("Undo").performClick()
        shown("Weekly review")
        // To the right the finger is the side menu's.
        assertEquals(false, menuIsOpen)
        pull(right = true, at = 0.35f)
        rule.waitUntil(5_000) { menuIsOpen }
    }

    @Test
    fun aNoteBecomesAPageAndIsWrittenIn() {
        rule.onNodeWithText("Write anything").performClick()
        rule.onNodeWithContentDescription("Write anything").performTextInput("Call the printer\nAsk about paper")
        rule.onNodeWithText("Save").performClick()
        shown("Saved as a new page")
        rule.onNodeWithText("Open").performClick()
        rule.waitUntil(5_000) { app.page != null }
        rule.waitForIdle()
        val first = rule.onNodeWithContentDescription("first")
        first.performClick()
        first.assertIsFocused()
        // While writing, the foot is out of the way.
        rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription("New note").fetchSemanticsNodes().isEmpty() }
        rule.onNodeWithText("Done").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription("New note").fetchSemanticsNodes().isNotEmpty() }
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitUntil(5_000) { app.page == null }
        shown("Call the printer")
    }

    @Test
    fun theNextMeetingBringsBackWhatWasLeftOpen() {
        shown("Catch-up with Grace")
        shown("Yours to do, 1 of 2")
        rule.onNodeWithText("Who writes the welcome letter?").assertIsDisplayed()
        rule.onNodeWithText("Catch-up with Grace").performClick()
        rule.waitUntil(5_000) { app.page?.row?.title == "Catch-up with Grace" }
        // Its page has all of it, above an empty line to write in.
        shown("Book a room for the first day")
        rule.onNodeWithText("The first week has no meetings").assertIsDisplayed()
        rule.onNodeWithText("Book a room for the first day").performClick()
        rule.waitUntil(5_000) { app.page?.row?.title == "Onboarding plan" }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("Book a room for the first day").fetchSemanticsNodes().isEmpty() }
        // The same page again, not another.
        rule.runOnUiThread { app.go(Screen.Home) }
        shown("Yours to do, 1 of 2")
        rule.runOnUiThread { app.open(app.ahead.rows!!.single()) }
        rule.waitUntil(5_000) { app.page?.row?.title == "Catch-up with Grace" }
        assertEquals(1, app.meetings.rows!!.count { it.coming })
    }

    @Test
    fun searchFindsAPage() {
        rule.onNodeWithContentDescription("Menu").performClick()
        rule.waitUntil(5_000) { menuIsOpen }
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Search").performClick()
        rule.onNode(hasSetTextAction()).performTextInput("trip")
        rule.waitUntil(5_000) { rule.onAllNodesWithText("Every kind of block").fetchSemanticsNodes().isEmpty() }
        rule.onNodeWithText("Trip ideas").performClick()
        rule.waitUntil(5_000) { app.page?.row?.title == "Trip ideas" }
    }

    @Test
    fun aQuestionIsAnsweredWithItsSources() {
        rule.runOnUiThread { app.go(Screen.Ask) }
        shown("Ask your notes")
        rule.onNodeWithText("Ask your notes").performClick()
        rule.onNodeWithContentDescription("Ask your notes").performTextInput("Where is the reading list?")
        rule.onNode(hasText("Ask") and hasClickAction()).performClick()
        shown("Where is the reading list?")
        rule.waitUntil(20_000) { app.asking.talks.lastOrNull()?.going == Going.Done }
        rule.waitUntil(5_000) { rule.onAllNodesWithTag("source-1").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag("source-1").performClick()
        rule.waitUntil(5_000) { app.page?.row?.title == "Reading list" }
        shown("Ask about this page")
        // Back returns to the answer.
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        shown("Where is the reading list?")
        rule.onNodeWithContentDescription("New chat").performClick()
        shown("Earlier")
        rule.onNodeWithText("Where is the reading list?").performClick()
        rule.waitUntil(5_000) { app.asking.talks.size == 2 }
    }

    @Test
    fun settingsAreChangedAndTheTrashGivesBack() {
        rule.runOnUiThread { app.trash(app.library.rows!!.first { it.id == "trip" }) }
        rule.waitUntil(5_000) { app.library.rows!!.none { it.id == "trip" } }
        rule.onNodeWithContentDescription("Menu").performClick()
        rule.waitUntil(5_000) { menuIsOpen }
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Settings").performClick()
        shown("Your meetings")
        rule.onNodeWithText("Name").performClick()
        rule.onNodeWithContentDescription("New words").performTextReplacement("Ada L. Example")
        rule.onNodeWithText("Save").performClick()
        rule.waitUntil(5_000) { app.source.account.displayName == "Ada L. Example" }
        rule.onNodeWithText("Write the notes by itself").performClick()
        rule.waitUntil(5_000) { app.habits.rows?.single()?.writeNotes == true }
        rule.onNodeWithTag("list").performScrollToNode(hasContentDescription("Put back Trip ideas"))
        rule.onNodeWithContentDescription("Put back Trip ideas").performClick()
        rule.waitUntil(5_000) { app.library.rows!!.any { it.id == "trip" } && app.trashed.rows!!.isEmpty() }
        rule.onNodeWithTag("list").performScrollToNode(hasText("Sign out"))
        rule.onNodeWithText("Sign out").performClick()
        shown("Your notes stay in your workspace.")
        rule.onAllNodesWithText("Sign out").filterToOne(hasAnyAncestor(isDialog())).performClick()
        rule.waitUntil(5_000) { left }
    }

    @Test
    fun aDatabaseIsReadAndWrittenIn() {
        rule.runOnUiThread { app.go(Screen.Pages) }
        shown("Launch tasks")
        rule.runOnUiThread { app.openById("tasks", "Launch tasks") }
        shown("Print the poster")
        shown("Due")
        rule.onNodeWithText("Board").performClick()
        rule.waitUntil(5_000) { app.base?.view?.kind == "board" && app.base?.rows != null }
        shown("To do")
        rule.runOnUiThread { app.base!!.picked = "r1" }
        fun line(words: String) = rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription(words).fetchSemanticsNodes().isNotEmpty() }
        line("Stage: Doing")
        rule.onNodeWithContentDescription("Stage: Doing").performClick()
        rule.onAllNodesWithText("Done").filterToOne(hasAnyAncestor(isPopup())).performClick()
        line("Stage: Done")
        rule.onNodeWithContentDescription("Paid: Empty").performClick()
        line("Paid: Yes")
        rule.onNodeWithContentDescription("Price: $240.00").performClick()
        rule.onNodeWithContentDescription("New Price").performTextReplacement("a lot")
        rule.onNodeWithText("Save").performClick()
        shown("Must be a number")
        rule.onNodeWithContentDescription("New Price").performTextReplacement("1,250")
        rule.onNodeWithText("Save").performClick()
        line("Price: $1,250.00")
        rule.onNodeWithText("Open page").performClick()
        rule.waitUntil(5_000) { app.page?.row?.title == "Print the poster" }
        shown("Ask about this page")
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitUntil(5_000) { app.page == null }
        rule.runOnUiThread { app.base!!.picked = null }
        rule.runOnUiThread { app.base!!.show(app.base!!.about!!.views.first { it.kind == "calendar" }) }
        line("Month after")
        shown("Print the poster")
        rule.onNodeWithText("New row").performClick()
        rule.onNodeWithContentDescription("Name the new row").performTextInput("Send the letters")
        rule.onNodeWithText("Add").performClick()
        shown("Send the letters")
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitUntil(5_000) { app.base == null }
    }

    @Test
    fun aPageIsSharedAndPublished() {
        rule.onNodeWithText("Onboarding plan").performClick()
        shown("Ask about this page")
        rule.onNodeWithContentDescription("Share").performClick()
        shown("Everyone at Example workspace")
        rule.onNodeWithContentDescription("Email or name").performTextInput("grace")
        shown("Grace Example · grace@example.com")
        rule.onNodeWithText("Grace Example · grace@example.com").performClick()
        rule.onNodeWithContentDescription("Role: Can edit").performClick()
        rule.onNodeWithText("Can comment").performClick()
        rule.onNodeWithText("Invite").performClick()
        shown("grace@example.com")
        rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription("Grace Example: Can comment").fetchSemanticsNodes().isNotEmpty() && !app.sharing.busy }
        rule.onNodeWithContentDescription("Everyone at Example workspace: By role").performClick()
        rule.onNodeWithText("No access").performClick()
        rule.waitUntil(5_000) { app.sharing.access?.closed == true && !app.sharing.busy }
        rule.onNodeWithContentDescription("Grace Example: Can comment").performClick()
        rule.onNodeWithText("Remove").performClick()
        rule.waitUntil(5_000) { app.sharing.access?.grants?.size == 1 && !app.sharing.busy }
        rule.onNodeWithText("Publish to web").performScrollTo().performClick()
        shown("https://example.com/s/sample")
        rule.onNodeWithText("Unpublish").performScrollTo().performClick()
        shown("Publish to web")
        rule.onNodeWithText("Done").performClick()
        rule.waitUntil(5_000) { app.sharing.page == null }
    }

    @Test
    fun aCommentIsAnsweredAndResolved() {
        rule.runOnUiThread { app.go(Screen.Inbox) }
        shown("Onboarding plan")
        rule.onNodeWithText("Onboarding plan").performClick()
        // The names in it are read.
        shown("@Ada Example can you look at the second step?")
        rule.waitUntil(5_000) { app.inbox.rows!!.none { it.unread } }
        rule.onNodeWithText("Reply").performClick()
        shown("Answering Grace Example")
        val box = rule.onNodeWithContentDescription("Write a comment")
        box.performTextInput("Done, @gra")
        rule.onNode(hasText("Grace Example") and hasClickAction()).performClick()
        box.performTextInput("thank you")
        rule.onNode(hasText("Send") and hasClickAction()).performClick()
        shown("Done, @Grace Example thank you")
        assertEquals(1, app.comments.all.single().comments.count { it.body.startsWith("Done, @[usr_") })
        rule.onNodeWithText("Resolve").performClick()
        shown("No comments yet.")
        rule.onNodeWithText("Show resolved").performClick()
        shown("Open again")
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        shown("Ask about this page")
        // One of its own, on the line the caret is in.
        rule.onNodeWithContentDescription("first").performClick()
        rule.waitUntil(5_000) { rule.onAllNodesWithContentDescription("Comment on this").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithContentDescription("Comment on this").performScrollTo().performClick()
        shown("On: an empty line")
        rule.onNodeWithContentDescription("Write a comment").performTextInput("What goes here?")
        rule.onNode(hasText("Send") and hasClickAction()).performClick()
        rule.waitUntil(5_000) { app.comments.all.size == 2 }
        assertEquals("first", app.comments.all.last().block)
    }

    @Test
    fun aMeetingIsRecordedAndItsNotesWritten() {
        rule.runOnUiThread { app.go(Screen.Meetings) }
        shown("Record now")
        rule.onNodeWithText("Record now").performClick()
        rule.waitUntil(10_000) { app.recording.phase == Recording.Phase.On && app.page?.row?.title == "New meeting" }
        shown("Stop")
        rule.waitUntil(20_000) { app.recording.seconds > 0 }
        // It is said on every screen.
        rule.runOnUiThread { app.go(Screen.Meetings) }
        shown("New meeting")
        rule.onNodeWithText("Tell others").assertIsDisplayed()
        rule.onAllNodesWithText("Record now").fetchSemanticsNodes().let { assertEquals(0, it.size) }
        rule.onNodeWithText("Stop").performClick()
        rule.waitUntil(10_000) { app.recording.phase == Recording.Phase.Idle }
        val made = app.meetings.rows!!.first()
        assertEquals(true, (app.source as Sample).heard[made.id]!! >= 1_000)
        shown("Record now")
        rule.waitUntil(10_000) { app.meetings.rows!!.first().state == "ready" }
        rule.onNodeWithText("New meeting").performClick()
        shown("Write the notes")
        rule.onNodeWithText("Write the notes").performClick()
        shown("Ask about this page")
        assertEquals(true, app.page!!.model.blocks.first().words.startsWith("These are sample notes"))
    }

    @Test
    fun aPageIsAskedAbout() {
        rule.onNodeWithText("Onboarding plan").performClick()
        shown("Ask about this page")
        rule.onNodeWithText("Ask about this page").performClick()
        rule.onNodeWithContentDescription("Ask about this page").performTextInput("What is open?")
        rule.onNode(hasText("Ask") and hasClickAction()).performClick()
        shown("About Onboarding plan")
        rule.waitUntil(20_000) { app.asking.talks.lastOrNull()?.going == Going.Done }
        assertEquals(listOf("onboarding"), app.asking.talks.last().found.map { it.pageId })
    }
}
