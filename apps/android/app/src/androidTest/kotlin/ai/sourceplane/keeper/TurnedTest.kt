package ai.sourceplane.keeper

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Rule
import org.junit.Test

/** The app itself, as the phone starts it: turned in the hand, and started again by the phone. */
class TurnedTest {
    @get:Rule
    val rule = createAndroidComposeRule<MainActivity>()

    private fun shown(words: String) = rule.waitUntil(15_000) { rule.onAllNodesWithText(words).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }

    private val typed get() = rule.onAllNodes(hasText("Bring the tickets")).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()

    @Test
    fun aNoteBeingWrittenStaysWhenThePhoneIsTurned() {
        shown("Try it with sample pages")
        rule.onNodeWithText("Try it with sample pages").performClick()
        shown("Recent pages")
        rule.onNodeWithText("Write anything").performClick()
        rule.onNodeWithContentDescription("Write anything").performTextInput("Bring the tickets")
        rule.waitUntil(5_000) { typed }

        // Turned: the same screen, drawn the other way.
        val before = rule.activity
        rule.runOnUiThread { before.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
        rule.waitUntil(15_000) { rule.activity.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE }
        assertSame(before, rule.activity)
        rule.waitUntil(5_000) { typed }

        rule.runOnUiThread { before.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT }
        rule.waitUntil(15_000) { rule.activity.resources.configuration.orientation == Configuration.ORIENTATION_PORTRAIT }

        // And when the phone does start the screen again, as for another language.
        rule.activityRule.scenario.recreate()
        rule.waitUntil(15_000) { typed }
        assertNotSame(before, rule.activity)
        rule.onNodeWithText("Save").performClick()
        shown("Saved as a new page")
    }
}
