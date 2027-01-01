package ai.sourceplane.keeper

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventTimeoutCancellationException
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import keeper.frame.Place
import keeper.frame.menuWidth
import keeper.frame.opensAt
import keeper.frame.placeUnder
import keeper.frame.pulledTo
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** A spring as the design writes it: how long it takes in seconds, and 1 for no bounce. */
fun springOf(response: Double, damping: Double) = spring<Float>(damping.toFloat(), (2 * PI / response).let { it * it }.toFloat())

/** Where the page is beside the menu, in dp. */
@Stable
class SideMenu(private val scope: CoroutineScope, private val haptics: HapticFeedback) {
    var width by mutableStateOf(320f)
    private val at = Animatable(0f)
    private var pulled = 0f
    val x: Float get() = at.value
    val part: Float get() = (at.value / width).coerceIn(0f, 1f)
    val open by derivedStateOf { at.targetValue > width / 2 }

    fun take() {
        pulled = at.value
    }

    fun pull(by: Float) {
        val before = pulled > width / 2
        pulled += by
        if (before != pulled > width / 2) haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
        scope.launch { at.snapTo(pulledTo(pulled, width)) }
    }

    fun letGo(speed: Float) = move(opensAt(at.value, speed, width), speed)

    fun move(open: Boolean, speed: Float = 0f) {
        scope.launch { at.animateTo(if (open) width else 0f, springOf(0.42, 0.88), speed) }
    }
}

/** The page over the side menu: a pull to the right moves it aside with the finger. */
@Composable
fun Frame(app: AppModel, pull: Boolean, onSearch: () -> Unit, content: @Composable (menu: SideMenu) -> Unit) {
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val menu = remember { SideMenu(scope, haptics) }
    BoxWithConstraints(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface)) {
        val density = LocalDensity.current.density
        menu.width = menuWidth(maxWidth.value)
        // Gone when it is closed, from a screen reader too.
        if (menu.x > 0f) {
            Menu(app, Modifier.width(menu.width.dp).fillMaxHeight().graphicsLayer {
                translationX = -44.dp.toPx() * (1 - menu.part)
                alpha = 0.25f + 0.75f * menu.part
            }, onSearch) { menu.move(false) }
        }
        val corner = RoundedCornerShape((30 * (menu.part / 0.6f).coerceAtMost(1f)).dp)
        Box(
            Modifier.fillMaxSize().offset { IntOffset((menu.x * density).roundToInt(), 0) }
                .shadow(if (menu.x > 0) 18.dp else 0.dp, corner).clip(corner)
                .draggable(
                    rememberDraggableState { menu.pull(it / density) }, Orientation.Horizontal, pull || menu.open,
                    onDragStarted = { menu.take() }, onDragStopped = { menu.letGo(it / density) },
                ),
        ) {
            content(menu)
            if (menu.x > 0f) {
                Box(
                    Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.07f * menu.part))
                        .clickable(onClickLabel = "Close the menu") { menu.move(false) }
                        .semantics { contentDescription = "Close the menu" },
                )
            }
        }
    }
    BackHandler(menu.open) { menu.move(false) }
}

@Composable
private fun Menu(app: AppModel, modifier: Modifier, onSearch: () -> Unit, close: () -> Unit) {
    val colours = MaterialTheme.colorScheme
    fun go(screen: Screen) {
        app.go(screen)
        close()
    }
    Column(modifier.statusBarsPadding().navigationBarsPadding()) {
        Row(Modifier.fillMaxWidth().height(64.dp).padding(start = 22.dp, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(app.source.account.workspace, Modifier.weight(1f), style = Titles.small, maxLines = 1, overflow = TextOverflow.Ellipsis)
            IconButton(R.drawable.ic_search, "Search") {
                close()
                onSearch()
            }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 10.dp)) {
            val unread = app.inbox.rows.orEmpty().count { it.unread }
            MenuRow("Inbox", R.drawable.ic_inbox, app.page == null && app.screen == Screen.Inbox, if (unread > 0) "$unread" else null) { go(Screen.Inbox) }
            MenuRow("All pages", R.drawable.ic_pages, app.page == null && app.screen == Screen.Pages) { go(Screen.Pages) }
            val favorites = app.favorites.rows.orEmpty()
            if (favorites.isNotEmpty()) MenuTitle("Favorites")
            for (row in favorites) PageInMenu(app, row, close)
            val recent = app.library.rows.orEmpty().filter { one -> favorites.none { it.id == one.id } }.take(12)
            if (recent.isNotEmpty()) MenuTitle("Edited last")
            for (row in recent) PageInMenu(app, row, close)
        }
        Row(Modifier.fillMaxWidth().padding(start = 22.dp, end = 14.dp, top = 8.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(app.source.account.run { displayName ?: email }.orEmpty(), Modifier.weight(1f), color = colours.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            IconButton(R.drawable.ic_settings, "Settings") { go(Screen.Settings) }
            WideButton("New page", R.drawable.ic_plus) {
                app.newPage()
                close()
            }
        }
    }
}

@Composable
private fun MenuTitle(words: String) =
    Text(words, Modifier.padding(start = 12.dp, top = 18.dp, bottom = 4.dp), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun PageInMenu(app: AppModel, row: PageRow, close: () -> Unit) = MenuRow(row.title, null, app.page?.row?.id == row.id, icon = row.icon) {
    app.open(row)
    close()
}

@Composable
private fun MenuRow(name: String, picture: Int?, here: Boolean, count: String? = null, icon: String? = null, onClick: () -> Unit) {
    val colours = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background(if (here) colours.surfaceVariant else Color.Transparent)
            .clickable(onClick = onClick).semantics { selected = here }.padding(horizontal = 12.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        if (icon != null) Text(icon, Modifier.width(24.dp).clearAndSetSemantics {}, fontSize = 18.sp)
        else Icon(painterResource(picture ?: R.drawable.ic_page), null, Modifier.size(22.dp), if (here) colours.onBackground else colours.onSurfaceVariant)
        Text(name, Modifier.weight(1f), fontSize = 17.sp, fontWeight = if (here) FontWeight.SemiBold else FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (count != null) Text(count, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = colours.onSurfaceVariant)
    }
}

/**
 * The foot of the screen: Home, Meetings and Ask behind one button, and what
 * the screen offers beside it. A tap opens the button over the row; or press,
 * slide to a name and let go. `away` while the person reads down.
 */
@Composable
fun Foot(here: Place?, waiting: Boolean, away: Boolean, onPlace: (Place) -> Unit, modifier: Modifier = Modifier, beside: @Composable () -> Unit) {
    var open by remember { mutableStateOf(false) }
    val part by animateFloatAsState(if (open) 1f else 0f, springOf(0.44, 0.8), label = "places")
    val gone by animateFloatAsState(if (away && !open) 1f else 0f, springOf(0.4, 0.92), label = "away")
    BackHandler(open) { open = false }
    Box(modifier.fillMaxSize()) {
        if (open) Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { open = false } })
        BoxWithConstraints(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().graphicsLayer {
                translationY = gone * 120.dp.toPx()
                alpha = 1 - gone
            }.navigationBarsPadding().padding(start = 14.dp, end = 14.dp, bottom = 12.dp),
        ) {
            val width = 54.dp + (maxWidth - 54.dp) * part.coerceIn(0f, 1.02f)
            if (part < 0.6f) Row(Modifier.padding(start = 64.dp).fillMaxWidth().height(54.dp).alpha((1 - part * 2).coerceAtLeast(0f)), Arrangement.spacedBy(10.dp, Alignment.End), Alignment.CenterVertically) { beside() }
            Places(here, waiting, open, part, onOpen = { open = it }, onPlace = {
                open = false
                onPlace(it)
            }, Modifier.width(width).height(54.dp))
        }
    }
}

private val Place.picture get() = when (this) {
    Place.Home -> R.drawable.ic_home
    Place.Meetings -> R.drawable.ic_meetings
    Place.Ask -> R.drawable.ic_ask
}

@Composable
private fun Places(here: Place?, waiting: Boolean, open: Boolean, part: Float, onOpen: (Boolean) -> Unit, onPlace: (Place) -> Unit, modifier: Modifier) {
    val colours = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    var under by remember { mutableStateOf<Place?>(null) }
    var across by remember { mutableStateOf(0f) }
    val opened by rememberUpdatedState(open)
    val choose by rememberUpdatedState(onPlace)
    LaunchedEffect(open) { if (open) haptics.performHapticFeedback(HapticFeedbackType.ContextClick) else under = null }
    Box(
        modifier.shadow(8.dp, CircleShape).clip(CircleShape).background(colours.background)
            .pointerInput(Unit) {
                // Closed: a tap opens it, and so does holding it or sliding on from it, under the thumb.
                awaitEachGesture {
                    val down = awaitFirstDown()
                    if (opened) return@awaitEachGesture
                    val full = across
                    fun point(x: Float) {
                        val next = placeUnder(x, full)
                        if (next != under) haptics.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
                        under = next
                    }
                    var slid = false
                    try {
                        withTimeout(260) {
                            while (true) {
                                val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: return@withTimeout
                                if (change.changedToUp()) {
                                    change.consume()
                                    return@withTimeout
                                }
                                if ((change.position - down.position).getDistance() > viewConfiguration.touchSlop) {
                                    change.consume()
                                    slid = true
                                    return@withTimeout
                                }
                            }
                        }
                    } catch (_: PointerEventTimeoutCancellationException) {
                        slid = true
                    }
                    onOpen(true)
                    if (!slid) return@awaitEachGesture
                    var moved = false
                    while (true) {
                        val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                        change.consume()
                        if (!change.pressed) break
                        if (moved || (change.position - down.position).getDistance() > viewConfiguration.touchSlop) {
                            moved = true
                            point(change.position.x)
                        }
                    }
                    val chosen = under
                    under = null
                    if (moved && chosen != null) choose(chosen)
                }
            }
            .then(
                if (open) Modifier else Modifier.semantics {
                    role = Role.Button
                    contentDescription = if (waiting) "Home, Meetings or Ask. A recording waits for notes" else "Home, Meetings or Ask"
                    onClick {
                        onOpen(true)
                        true
                    }
                },
            ),
    ) {
        if (part < 0.5f) {
            Icon(painterResource((here ?: Place.Home).picture), null, Modifier.align(Alignment.CenterStart).padding(start = 15.dp).size(24.dp).alpha(1 - part * 2), colours.onBackground)
            if (waiting) Box(Modifier.align(Alignment.TopStart).offset(35.dp, 11.dp).size(9.dp).clip(CircleShape).background(Mark))
        }
    }
    // As wide as the row will be, so a thumb finds a name before it is all open.
    BoxWithConstraints(Modifier.fillMaxWidth().height(54.dp).onSizeChanged { across = it.width.toFloat() }) {
        if (open) Row(Modifier.fillMaxSize().alpha((part * 2 - 1).coerceIn(0f, 1f)).padding(5.dp)) {
            for (place in Place.entries) {
                val ink = under == place
                Row(
                    Modifier.weight(1f).fillMaxHeight().clip(CircleShape).background(if (ink) colours.primary else if (place == here) colours.surfaceVariant else Color.Transparent)
                        .clickable(role = Role.Tab) { onPlace(place) }.semantics { selected = place == here },
                    Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
                ) {
                    val shade = if (ink) colours.onPrimary else colours.onBackground
                    Icon(painterResource(place.picture), null, Modifier.size(20.dp), shade)
                    Text(place.label, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = shade, maxLines = 1)
                    if (place == Place.Meetings && waiting) Box(Modifier.size(8.dp).clip(CircleShape).background(Mark).semantics { contentDescription = "A recording waits for notes" })
                }
            }
        }
    }
}

/** A field to look at, a button to press: what is typed is typed where it can be seen whole. */
@Composable
fun FootBox(words: String, modifier: Modifier, onClick: () -> Unit) {
    Box(
        modifier.height(54.dp).shadow(8.dp, CircleShape).clip(CircleShape).background(MaterialTheme.colorScheme.background).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 20.dp),
        Alignment.CenterStart,
    ) { Text(words, fontSize = 17.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1) }
}

@Composable
fun RoundButton(picture: Int, name: String, onClick: () -> Unit) {
    Box(
        Modifier.size(54.dp).shadow(8.dp, CircleShape).clip(CircleShape).background(MaterialTheme.colorScheme.background).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = name },
        Alignment.Center,
    ) { Icon(painterResource(picture), null, Modifier.size(22.dp), MaterialTheme.colorScheme.onBackground) }
}

@Composable
fun WideButton(words: String, picture: Int, onClick: () -> Unit) {
    val colours = MaterialTheme.colorScheme
    Row(
        Modifier.height(50.dp).clip(CircleShape).background(colours.primary).clickable(role = Role.Button, onClick = onClick).padding(start = 16.dp, end = 20.dp),
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
    ) {
        Icon(painterResource(picture), null, Modifier.size(20.dp), colours.onPrimary)
        Text(words, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = colours.onPrimary)
    }
}

@Composable
fun IconButton(picture: Int, name: String, onClick: () -> Unit) {
    Box(Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = name }, Alignment.Center) {
        Icon(painterResource(picture), null, Modifier.size(22.dp), MaterialTheme.colorScheme.onBackground)
    }
}
