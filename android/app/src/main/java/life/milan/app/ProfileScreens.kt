package life.milan.app

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.animateIntAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import kotlinx.coroutines.launch
import androidx.compose.ui.draw.drawBehind
import org.json.JSONObject
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.animation.animateColorAsState
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.geometry.Offset
import coil.request.ImageRequest

data class Stats(val posts: Int, val followers: Int, val following: Int, val friends: Int, val iFollow: Boolean)

fun compact(n: Int): String = when {
    n >= 1_000_000 -> String.format("%.1fM", n / 1_000_000f).replace(".0M", "M")
    n >= 10_000 -> "${n / 1000}K"
    n >= 1_000 -> String.format("%.1fK", n / 1000f).replace(".0K", "K")
    else -> "$n"
}

@Composable
fun StatBox(n: Int?, label: String, onClick: (() -> Unit)? = null) {
    val statAnim by animateIntAsState(n ?: 0, tween(900, easing = FastOutSlowInEasing), label = "stat")
    Column(Modifier.clip(RoundedCornerShape(12.dp)).then(if (onClick != null) Modifier.clickable { onClick() } else Modifier).padding(horizontal = 6.dp, vertical = 2.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(if (n == null) "-" else compact(statAnim), color = MT.fg, fontSize = 17.sp, fontWeight = FontWeight.ExtraBold)
        Text(label, color = Muted, fontSize = 11.sp)
    }
}

@Composable
fun ProfileButton(text: String, modifier: Modifier, primary: Boolean = false, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val sc by animateFloatAsState(if (pressed) 0.94f else 1f, spring(dampingRatio = 0.5f, stiffness = 600f), label = "press")
    val hap = LocalHapticFeedback.current
    Box(
        modifier.height(40.dp).graphicsLayer { scaleX = sc; scaleY = sc }.clip(RoundedCornerShape(14.dp))
            .background(if (primary) Brush.horizontalGradient(listOf(Purple, MT.c(0xFFFF5C9A))) else SolidColor(MT.c(0x1AFFFFFF)))
            .border(1.dp, if (primary) Color.Transparent else MT.c(0x22FFFFFF), RoundedCornerShape(14.dp))
            .clickable(interactionSource = src, indication = null) { hap.performHapticFeedback(HapticFeedbackType.TextHandleMove); onClick() },
        contentAlignment = Alignment.Center
    ) { Text(text, color = if (primary) Color.White else MT.fg, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1) }
}

@Composable
fun MyProfile(me: Me?, onAuthFail: () -> Unit) {
    if (me == null) { Box(Modifier.fillMaxSize().milanBg(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Purple) }; return }
    ProfileView(me.did, me.name, true, onAuthFail)
}

@Composable
fun ProfileView(did: String, name: String, isMe: Boolean, onAuthFail: () -> Unit, onBack: (() -> Unit)? = null) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val hap = androidx.compose.ui.platform.LocalHapticFeedback.current
    var stats by remember(did) { mutableStateOf<Stats?>(null) }
    var posts by remember(did) { mutableStateOf<List<Post>>(emptyList()) }
    var views by remember(did) { mutableStateOf<Map<String, Int>>(emptyMap()) }
    var displayName by remember(did) { mutableStateOf(name) }
    var ptab by remember(did) { mutableIntStateOf(0) }
    var extra by remember(did) { mutableStateOf<List<Post>>(emptyList()) }
    var savedCol by remember(did) { mutableStateOf("") }
    var extraBusy by remember { mutableStateOf(false) }
    var shown by remember { mutableStateOf<Post?>(null) }
    var reelAt by remember { mutableStateOf<String?>(null) }
    var info by remember { mutableStateOf<String?>(null) }
    /* MILAN-DP-VIEW: the profile photo, full screen */
    var dpOpen by remember(did) { mutableStateOf(false) }
    if (dpOpen) DpViewer(did, displayName) { dpOpen = false }
    var editing by remember { mutableStateOf(false) }
    var composing by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    /* MILAN-PEOPLE-LISTS: the Followers / Following / Friends sheet, and a profile opened from it */
    var peopleTab by remember(did) { mutableStateOf("") }
    var openP by remember { mutableStateOf<Pair<String, String>?>(null) }
    if (peopleTab.isNotEmpty()) PeopleSheet(did, displayName, peopleTab, stats?.followers, stats?.following, stats?.friends, onOpen = { d, n -> peopleTab = ""; openP = d to n }, onClose = { peopleTab = "" })
    openP?.let { (d, n) ->
        androidx.compose.ui.window.Dialog(onDismissRequest = { openP = null }, properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
            Box(Modifier.fillMaxSize().milanBg()) { ProfileView(d, n, false, onAuthFail, onBack = { openP = null }) }
        }
    }
    /* MILAN-LOCK-PROFILE: the server says whether this profile is locked for me */
    var locked by remember(did) { mutableStateOf(false) }
    LaunchedEffect(did, reload) { if (!isMe) locked = try { JSONObject(Api.profileExt(did)).optBoolean("locked") } catch (e: Exception) { false } }
    LaunchedEffect(did, reload) {
        try {
            val st = Api.followStats(did)
            val pc = try { Api.postCount(did) } catch (e: AuthException) { throw e } catch (e: Exception) { 0 }
            val fr = try { Api.friendsCount(did) } catch (e: AuthException) { throw e } catch (e: Exception) { 0 }
            val list = ((if (isMe) Api.posts("mine", 60).filter { !it.story } else Api.posts("public", 60).filter { it.did == did && !it.story }) + (try { Api.collabPosts(did) } catch (e: AuthException) { throw e } catch (e: Exception) { emptyList<Post>() })).distinctBy { it.id }.sortedByDescending { it.createdAt }
            posts = list
            stats = Stats(if (pc > 0) pc else list.size, st.followers, st.following, fr, st.iFollow)
            views = try { Api.viewCounts(list.map { it.id }) } catch (e: Exception) { emptyMap() }
        } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { }
    }
    LaunchedEffect(ptab, did, reload, savedCol, ColNav.refresh.intValue) {
        if (ptab >= 2) {
            extraBusy = true; extra = emptyList()
            try { extra = if (ptab == 2) Api.savedPosts(savedCol) else if (ptab == 4) Api.reposts(did) else if (ptab == 5) Api.posts("archive", 60) else Api.tagged(did) } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { }
            extraBusy = false
        }
    }
    var ext by remember(did) { mutableStateOf<ProfileExt?>(null) }
    LaunchedEffect(did, reload, editing) { if (!editing) ext = try { ProfileExt.load(if (isMe) null else did) } catch (e: Exception) { ext } }
    val list = when (ptab) { 1 -> posts.filter { it.isVideo || it.ytId.isNotEmpty() }; 2, 3, 4, 5 -> extra; else -> gridOrdered(posts, ext?.gridOrder ?: emptyList()) }
    LazyVerticalGrid(
        columns = GridCells.Fixed(3), modifier = Modifier.fillMaxSize().milanBg(),
        horizontalArrangement = Arrangement.spacedBy(2.dp), verticalArrangement = Arrangement.spacedBy(2.dp)
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column(Modifier.fillMaxWidth().profileAura(did).profileEnter()) {
                if (onBack != null) Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onBack) { MIcon(Icons.Rounded.ArrowBack, contentDescription = "Back", tint = MT.fg) }
                    Text(ext?.username?.takeIf { it.isNotEmpty() } ?: displayName, color = MT.fg, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1, modifier = Modifier.weight(1f))
                    if (!isMe) ProfileMoreButton(did, displayName)
                }
                Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    ProfileHalo(did, displayName) { if (locked) info = "This profile is locked." else dpOpen = true }
                    Column(Modifier.padding(start = 14.dp).weight(1f)) {
                        Text(displayName, color = MT.fg, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                        if (locked) Text("\uD83D\uDD12 Locked profile", color = MT.c(0xFFC4B5FD), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 2.dp))
                        Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                            StatBox(stats?.posts, "Posts"); StatBox(stats?.followers, "Followers") { peopleTab = "followers" }
                            StatBox(stats?.following, "Following") { peopleTab = "following" }; StatBox(stats?.friends, "Friends") { peopleTab = "friends" }
                        }
                    }
                }
                ProfileBioBlock(ext)
            }
        }
        item(span = { GridItemSpan(maxLineSpan) }, contentType = "profile-header") {
            Column(Modifier.fillMaxWidth()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (isMe) {
                        ProfileButton("New post", Modifier.weight(1f), primary = true) { composing = true }
                        ProfileButton("Edit profile", Modifier.weight(1f)) { editing = true }
                        ProfileButton("Share profile", Modifier.weight(1f)) {
                            ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "Join me on MILAN: https://milanlife.in"), "Share"))
                        }
                    } else {
                        val f = stats?.iFollow == true
                        ProfileButton(if (f) "Following" else "Follow", Modifier.weight(1f), primary = !f) {
                            scope.launch { try { if (f) Api.unfollow(did) else Api.follow(did); reload++ } catch (e: Exception) { info = e.message ?: "Could not update follow." } }
                        }
                        ProfileButton("Message", Modifier.weight(1f)) { ChatNav.open(did, displayName) }
                        ProfileButton("Share profile", Modifier.weight(1f)) {
                            ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "Check out $displayName on MILAN: https://milanlife.in"), "Share"))
                        }
                    }
                }
                if (isMe && !SpView.hideCounts) ProfileReachCard(views.values.sum(), posts.sumOf { it.likes }, stats?.followers ?: 0)
                if (isMe) InviteCard()
                if (true) {
                    val pro: List<Pair<String, ImageVector>> = listOf(
                        "Smart Caption" to Icons.Outlined.AutoAwesome, "Style Filter" to Icons.Outlined.Palette, "Best Time" to Icons.Outlined.Schedule,
                        "Translate" to Icons.Outlined.Translate, "Audience" to Icons.Outlined.TrackChanges, "YouTube" to Icons.Outlined.SmartDisplay
                    )
                    Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 14.dp), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.SpaceEvenly) {
                        pro.forEachIndexed { i, (label, ic) -> ProMiniTool(label, ic, i, Modifier.weight(1f)) { if (!ToolNav.launch(label)) info = "$label opens right here in the next update." } }
                    }
                } else Spacer(Modifier.height(12.dp))
            }
        }
        item(span = { GridItemSpan(maxLineSpan) }, contentType = "profile-header") {
            Column(Modifier.fillMaxWidth()) {
                if (!locked) HighlightsRow(did, isMe, onAuthFail)
            }
        }
        item(span = { GridItemSpan(maxLineSpan) }, contentType = "profile-header") {
            Column(Modifier.fillMaxWidth()) {
                Row(Modifier.fillMaxWidth()) {
                    val tabs = if (isMe) (listOf(0 to Icons.Outlined.GridOn, 1 to MilanIcons.Reels, 2 to Icons.Outlined.BookmarkBorder, 3 to Icons.Outlined.AssignmentInd, 4 to Icons.Rounded.Repeat) + (if (isMe) listOf(5 to Icons.Outlined.Inventory2) else emptyList()))
                        else (listOf(0 to Icons.Outlined.GridOn, 1 to MilanIcons.Reels, 3 to Icons.Outlined.AssignmentInd, 4 to Icons.Rounded.Repeat) + (if (isMe) listOf(5 to Icons.Outlined.Inventory2) else emptyList()))
                    tabs.forEach { (r, ic) ->
                        Box(
                            Modifier.weight(1f).height(48.dp).clickable { if (ptab != r) hap.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.TextHandleMove); ptab = r },
                            contentAlignment = Alignment.Center
                        ) {
                            ProfileTabIcon(ic, ptab == r)
                            
                        }
                    }
                }
                if (isMe) CollabInvitesBar()
                if (ptab == 2 && isMe) SavedCollectionsBar(savedCol) { savedCol = it }
            }
        }
        if (locked) item(span = { GridItemSpan(maxLineSpan) }) { LockedNotice(displayName) }
        if (list.isEmpty() && !locked) item(span = { GridItemSpan(maxLineSpan) }) {
            Text(if (ptab >= 2 && extraBusy) "Loading..." else when (ptab) { 1 -> "No reels yet."; 2 -> "Nothing saved here yet."; 4 -> "No reposts yet."; 5 -> "Archived posts show here. Only you can see them."; 3 -> if (isMe) "No photos or videos of you yet." else "No photos or videos of them yet."; else -> "No posts yet." }, color = Muted, modifier = Modifier.padding(32.dp))
        }
        items(list, key = { it.id }, contentType = { "tile" }) { p ->
                Box(Modifier.animateItem()) { ProfileTile(p, views[p.id] ?: 0) { if (p.isVideo || p.ytId.isNotEmpty()) reelAt = p.id else shown = p } }
            }
    }
    shown?.let { p ->
        PostViewer(p, canDelete = isMe && p.mine, onClose = { shown = null }, onDeleted = { posts = posts.filter { it.id != p.id }; shown = null; reload++ })
    }
    reelAt?.let { rid ->
        val rl = (if (ptab >= 2) extra else posts).filter { (it.isVideo || it.ytId.isNotEmpty()) && !it.story }
        if (rl.isNotEmpty()) ProfileReelPager(rl, rl.indexOfFirst { it.id == rid }.coerceAtLeast(0), isMe, onClose = { reelAt = null }, onDeleted = { id -> posts = posts.filter { it.id != id }; reload++ })
    }
    LaunchedEffect(ShareNav.compose.value) { if (ShareNav.compose.value) { composing = true; ShareNav.compose.value = false } }
    if (composing) Composer(onClose = { composing = false }, onPosted = { composing = false; FeedNav.refresh.intValue++; reload++ })
    info?.let { msg -> AlertDialog(onDismissRequest = { info = null }, confirmButton = { TextButton(onClick = { info = null }) { Text("OK") } }, text = { Text(msg) }) }
    if (editing) EditProfileScreen(did, displayName, onClose = { editing = false }, onSaved = { n -> displayName = n; editing = false; reload++ })
}

@Composable
fun PostViewer(p: Post, canDelete: Boolean, onClose: () -> Unit, onDeleted: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var confirm by remember { mutableStateOf(false) }
    var colFor by remember { mutableStateOf(false) }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            if (p.carousel.isNotEmpty()) SlidePager(p, Modifier.fillMaxSize()) else when {
                p.isVideo -> {
                    val player = remember(p.id) { ExoPlayer.Builder(ctx).build().apply { setMediaItem(MediaItem.fromUri(Api.mediaUrl(p))); repeatMode = Player.REPEAT_MODE_ONE; prepare(); playWhenReady = true } }
                    DisposableEffect(p.id) { onDispose { player.release() } }
                    AndroidView(
                        factory = { c -> PlayerView(c).apply { useController = true; resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT; this.player = player } },
                        modifier = Modifier.fillMaxSize()
                    )
                }
                p.isImage -> AsyncImage(model = Api.mediaUrl(p), contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
                else -> Text(p.text, color = MT.fg, fontSize = 20.sp, modifier = Modifier.align(Alignment.Center).padding(24.dp))
            }
            if (p.text.isNotEmpty() && (p.isImage || p.isVideo)) RichText(p.text, p.mentions, Color.White, 14.sp, Int.MAX_VALUE,
                Modifier.align(Alignment.BottomStart).fillMaxWidth().background(MT.c(0x99000000)).padding(16.dp))
            if (p.songId.isNotEmpty() && !p.isVideo && p.ytId.isEmpty()) Column(Modifier.align(Alignment.TopStart).padding(start = 60.dp, end = 60.dp, top = 12.dp)) {
                SongTopStrip(p.songTitle, p.songArtist, Modifier)
                SongAutoPlayer(p.id, p.songId)
            }
            Row(Modifier.align(Alignment.TopEnd).padding(top = 8.dp, end = if (canDelete) 52.dp else 8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (p.mine) ArchiveIcon(p) { onClose() }
                if (!p.mine && p.accessMode == "public") RepostButton(p, small = true)
                ReelSaveButton(p.id)
                IconButton(onClick = { colFor = true }) { MIcon(Icons.Outlined.CreateNewFolder, contentDescription = "Save to collection", tint = MT.fg) }
            }
            IconButton(onClick = onClose, modifier = Modifier.align(Alignment.TopStart).padding(8.dp)) { MIcon(Icons.Rounded.Close, contentDescription = "Close", tint = MT.fg) }
            if (!p.mine && p.name.isNotEmpty()) Text(p.name, color = MT.fg, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.align(Alignment.TopStart).padding(start = 56.dp, top = 20.dp).clickable { TagNav.user.value = p.did to p.name })
            if (canDelete) IconButton(onClick = { confirm = true }, modifier = Modifier.align(Alignment.TopEnd).padding(8.dp)) {
                MIcon(Icons.Outlined.Delete, contentDescription = "Delete", tint = MT.fg)
            }
        }
    }
    if (colFor) CollectionSheet(p.id) { colFor = false }
    if (confirm) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text("Delete this post?") },
        text = { Text("It will be removed from MILAN. This cannot be undone.") },
        confirmButton = { TextButton(onClick = { confirm = false; scope.launch { try { Api.deletePost(p.id); onDeleted() } catch (e: Exception) { } } }) { Text("Delete", color = MT.c(0xFFEF4444)) } },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel") } }
    )
}

@Composable
fun PeopleScreen2(onAuthFail: () -> Unit, onOpen: (String, String) -> Unit) {
    var all by remember { mutableStateOf<List<Person>>(emptyList()) }
    var following by remember { mutableStateOf<Set<String>>(emptySet()) }
    var q by remember { mutableStateOf("") }
    var loaded by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) {
        try { all = Api.people(); following = try { Api.followingSet() } catch (e: Exception) { emptySet() } }
        catch (e: AuthException) { onAuthFail() } catch (e: Exception) { }
        loaded = true
    }
    Column(Modifier.fillMaxSize().milanBg()) {
        OutlinedTextField(
            value = q, onValueChange = { q = it }, placeholder = { Text("Search people") },
            leadingIcon = { MIcon(Icons.Rounded.Search, contentDescription = null) }, singleLine = true,
            shape = RoundedCornerShape(28.dp), modifier = Modifier.fillMaxWidth().padding(14.dp)
        )
        val shown = all.filter { q.isBlank() || it.name.contains(q, ignoreCase = true) }
        if (!loaded) Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Purple) }
        else if (shown.isEmpty()) Text("No people found.", color = Muted, modifier = Modifier.padding(24.dp))
        else LazyColumn {
            items(shown, key = { it.did }) { p ->
                val f = p.did in following
                Row(
                    Modifier.fillMaxWidth().clickable { onOpen(p.did, p.name) }.padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Avatar(p.did, p.name, 50.dp)
                    Column(Modifier.padding(start = 12.dp).weight(1f)) {
                        Text(p.name.ifEmpty { "MILAN member" }, color = MT.fg, fontWeight = FontWeight.SemiBold)
                        Text("MILAN member", color = Muted, fontSize = 12.sp)
                    }
                    ProfileButton(if (f) "Following" else "Follow", Modifier.width(104.dp), primary = !f) {
                        scope.launch {
                            try { if (f) Api.unfollow(p.did) else Api.follow(p.did); following = if (f) following - p.did else following + p.did } catch (e: Exception) { }
                        }
                    }
                }
            }
        }
    }
}

/* MILAN-PROFILE-PREMIUM: animated halo, entrance, springy tabs. All motion runs in graphicsLayer on the render thread. */
@Composable
private fun ProfileHalo(did: String, name: String, onTap: () -> Unit = {}) {
    val inf = rememberInfiniteTransition(label = "halo")
    val spin by inf.animateFloat(0f, 360f, infiniteRepeatable(tween(6000, easing = LinearEasing)), label = "spin")
    val breathe by inf.animateFloat(0.45f, 1f, infiniteRepeatable(tween(2200, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "breathe")
    var on by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) { on = true }
    val pop by animateFloatAsState(if (on) 1f else 0.6f, spring(dampingRatio = 0.55f, stiffness = 260f), label = "pop")
    Box(Modifier.size(100.dp).graphicsLayer { scaleX = pop; scaleY = pop }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(100.dp).graphicsLayer { alpha = breathe }.clip(CircleShape).background(Brush.radialGradient(listOf(Purple.copy(alpha = 0.5f), Color.Transparent))))
        Box(Modifier.size(90.dp).graphicsLayer { rotationZ = spin }.clip(CircleShape).background(Brush.sweepGradient(listOf(Purple, Cyan, MT.c(0xFFFF5C9A), Purple))))
        Box(Modifier.size(84.dp).clip(CircleShape).clickable { onTap() }.milanBg().padding(2.dp)) { Avatar(did, name, 80.dp) }
    }
}

@Composable
private fun Modifier.profileEnter(): Modifier {
    var on by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) { on = true }
    val a by animateFloatAsState(if (on) 1f else 0f, tween(520, easing = FastOutSlowInEasing), label = "enter")
    return this.graphicsLayer { alpha = a; translationY = (1f - a) * 40f }
}

@Composable
private fun BoxScope.ProfileTabIcon(ic: ImageVector, on: Boolean) {
    val a by animateFloatAsState(if (on) 1f else 0f, spring(dampingRatio = 0.6f, stiffness = 400f), label = "tab")
    Box(Modifier.matchParentSize().graphicsLayer { alpha = a }.background(MT.c(0x10FFFFFF)))
    Box(Modifier.graphicsLayer { scaleX = 1f + 0.15f * a; scaleY = 1f + 0.15f * a }) { MIcon(ic, contentDescription = null, tint = if (on) MT.fg else Muted) }
    Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth(0.5f).height(3.dp).graphicsLayer { scaleX = a; alpha = a }.clip(RoundedCornerShape(2.dp)).background(Brush.horizontalGradient(listOf(Purple, Cyan))))
}

/* MILAN-PROFILE-RICH: a soft colour aura behind the header, its hue taken from the person's DID. Drawn once, nothing animates while scrolling. */
private fun Modifier.profileAura(did: String): Modifier = this.drawBehind {
    val h = ((did.hashCode() % 360) + 360) % 360
    val c1 = Color.hsv(h.toFloat(), 0.65f, 0.85f, 0.36f)
    val c2 = Color.hsv(((h + 60) % 360).toFloat(), 0.6f, 0.8f, 0.18f)
    drawRect(Brush.verticalGradient(listOf(c1, c2, Color.Transparent), startY = 0f, endY = size.height.coerceAtMost(260.dp.toPx())))
}

/* MILAN-PROFILE-RICH: your reach at a glance; the numbers count up when the profile opens */
@Composable
private fun ProfileReachCard(views: Int, likes: Int, followers: Int) {
    var go by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { go = true }
    val v by animateIntAsState(if (go) views else 0, tween(1100, easing = FastOutSlowInEasing), label = "rv")
    val l by animateIntAsState(if (go) likes else 0, tween(1100, easing = FastOutSlowInEasing), label = "rl")
    val f by animateIntAsState(if (go) followers else 0, tween(1100, easing = FastOutSlowInEasing), label = "rf")
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp).clip(RoundedCornerShape(18.dp))
            .background(Brush.linearGradient(listOf(MT.c(0x332A1F5C), MT.c(0x2214B8A6))))
            .border(1.dp, Brush.linearGradient(listOf(Purple.copy(alpha = 0.55f), Cyan.copy(alpha = 0.45f))), RoundedCornerShape(18.dp))
            .padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.SpaceEvenly
    ) {
        ReachCell(compact(v), "Views")
        ReachCell(compact(l), "Likes")
        ReachCell(compact(f), "Followers")
    }
}

@Composable
private fun ReachCell(value: String, label: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, color = MT.fg, fontSize = 19.sp, fontWeight = FontWeight.Bold)
        Text(label, color = Muted, fontSize = 11.sp)
    }
}

/* MILAN-LOCK-PROFILE: what people who are not friends see on a locked profile */
@Composable
private fun LockedNotice(name: String) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 36.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(64.dp).clip(CircleShape).background(Brush.linearGradient(listOf(Purple, Cyan))), contentAlignment = Alignment.Center) { Text("\uD83D\uDD12", fontSize = 28.sp) }
        Text(name.ifEmpty { "This person" } + " locked their profile", color = MT.fg, fontSize = 17.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 14.dp))
        Text("Only their friends can see their posts, reels, highlights, bio and links. Send a friend request to see more.", color = Muted, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 6.dp))
    }
}

/* MILAN-PEOPLE-LISTS: Followers, Following and Friends in one premium sheet */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PeopleSheet(did: String, name: String, start: String, followers: Int?, following: Int?, friends: Int?, onOpen: (String, String) -> Unit, onClose: () -> Unit) {
    var tab by remember { mutableStateOf(start) }
    var q by remember { mutableStateOf("") }
    var myDid by remember { mutableStateOf("") }
    val cache = remember { mutableStateMapOf<String, List<JSONObject>>() }
    val err = remember { mutableStateMapOf<String, String>() }
    LaunchedEffect(Unit) { myDid = try { Api.me().did } catch (e: Exception) { "" } }
    LaunchedEffect(tab) {
        if (cache[tab] == null && err[tab] == null) {
            try { val a = Api.peopleList(tab, did); cache[tab] = (0 until a.length()).mapNotNull { a.optJSONObject(it) } }
            catch (e: AuthException) { onClose() } catch (e: Exception) { err[tab] = e.message ?: "Could not load the list." }
        }
    }
    ModalBottomSheet(onDismissRequest = onClose, containerColor = MT.c(0xFF10131F), contentColor = MT.fg,
        dragHandle = { Box(Modifier.padding(top = 10.dp, bottom = 6.dp).size(width = 44.dp, height = 5.dp).clip(RoundedCornerShape(3.dp)).background(MT.c(0x33FFFFFF))) }) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.88f)) {
            Text(name, color = MT.fg, fontSize = 17.sp, fontWeight = FontWeight.Bold, maxLines = 1, modifier = Modifier.padding(horizontal = 18.dp))
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(Triple("followers", "Followers", followers), Triple("following", "Following", following), Triple("friends", "Friends", friends)).forEach { (k, lbl, n) ->
                    val on = tab == k
                    val bg by animateColorAsState(if (on) Purple else MT.c(0x14FFFFFF), label = "pt")
                    Column(Modifier.weight(1f).clip(RoundedCornerShape(14.dp)).background(bg).clickable { tab = k; q = "" }.padding(vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(if (n == null) "-" else compact(n), color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.ExtraBold)
                        Text(lbl, color = if (on) Color.White else Muted, fontSize = 11.sp)
                    }
                }
            }
            OutlinedTextField(value = q, onValueChange = { q = it.take(40) }, singleLine = true, placeholder = { Text("Search") }, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                colors = OutlinedTextFieldDefaults.colors(focusedTextColor = MT.fg, unfocusedTextColor = MT.fg, focusedBorderColor = Purple, unfocusedBorderColor = MT.c(0x22FFFFFF), cursorColor = Purple))
            val list = cache[tab]; val e = err[tab]
            when {
                e != null -> Text(e, color = Muted, fontSize = 14.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(28.dp))
                list == null -> Box(Modifier.fillMaxWidth().padding(28.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Purple) }
                else -> {
                    val found = if (q.isBlank()) list else list.filter { it.optString("name").contains(q.trim(), ignoreCase = true) }
                    if (found.isEmpty()) Text(if (q.isNotBlank()) "No one matches." else when (tab) { "followers" -> "No followers yet."; "following" -> "Not following anyone yet."; else -> "No friends yet." }, color = Muted, fontSize = 14.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(28.dp))
                    else LazyColumn(Modifier.fillMaxWidth().weight(1f), contentPadding = PaddingValues(vertical = 8.dp)) {
                        items(found, key = { it.optString("did") }) { p -> PeopleRow(p, myDid, onOpen) }
                    }
                }
            }
        }
    }
}

@Composable
private fun PeopleRow(p: JSONObject, myDid: String, onOpen: (String, String) -> Unit) {
    val scope = rememberCoroutineScope()
    val d = p.optString("did"); val n = p.optString("name").ifEmpty { "MILAN user" }
    var f by remember(d) { mutableStateOf(p.optBoolean("iFollow")) }
    var busy by remember(d) { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().clickable { onOpen(d, n) }.padding(horizontal = 16.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
        Avatar(d, n, 48.dp)
        Column(Modifier.weight(1f).padding(start = 12.dp, end = 8.dp)) {
            Text(n, color = MT.fg, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(if (d == myDid) "You" else if (p.optBoolean("followsYou")) "Follows you" else "MILAN member", color = if (p.optBoolean("followsYou")) MT.c(0xFFC4B5FD) else Muted, fontSize = 12.sp)
        }
        if (d.isNotEmpty() && d != myDid && myDid.isNotEmpty()) Text(if (f) "Following" else "Follow", color = if (f) MT.fg else Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
            modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(if (f) MT.c(0x22FFFFFF) else Purple).clickable(enabled = !busy) {
                busy = true
                scope.launch { try { if (f) Api.unfollow(d) else Api.follow(d); f = !f } catch (e: Exception) { }; busy = false }
            }.padding(horizontal = 14.dp, vertical = 7.dp))
    }
}

/* MILAN-DP-VIEW: tap the profile photo and it grows from a circle to full screen with a spring; pinch or double-tap to zoom;
   tap again (or press back) and it settles back. */
@Composable
private fun DpViewer(did: String, name: String, onClose: () -> Unit) {
    val ctx = LocalContext.current
    var shown by remember { mutableStateOf(false) }
    var closing by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { shown = true }
    val t by animateFloatAsState(if (shown && !closing) 1f else 0f, spring(dampingRatio = 0.78f, stiffness = 320f), label = "dp", finishedListener = { if (closing) onClose() })
    var zoom by remember { mutableFloatStateOf(1f) }
    var off by remember { mutableStateOf(Offset.Zero) }
    val close = { if (!closing) { closing = true; zoom = 1f; off = Offset.Zero } }
    androidx.compose.ui.window.Dialog(onDismissRequest = { close() }, properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(
            Modifier.fillMaxSize().graphicsLayer { alpha = t }.background(Color.Black.copy(alpha = 0.95f))
                .pointerInput(Unit) { detectTapGestures(onTap = { close() }, onDoubleTap = { if (zoom > 1.05f) { zoom = 1f; off = Offset.Zero } else zoom = 2.5f }) },
            contentAlignment = Alignment.Center
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Box(
                    Modifier.fillMaxWidth().aspectRatio(1f)
                        .graphicsLayer { val s = (0.3f + 0.7f * t) * zoom; scaleX = s; scaleY = s; translationX = off.x; translationY = off.y }
                        .clip(RoundedCornerShape(((1f - t) * 400f + 10f * t).dp))
                        .pointerInput(Unit) { detectTransformGestures { _, pan, z, _ -> zoom = (zoom * z).coerceIn(1f, 5f); off = if (zoom > 1.01f) off + pan else Offset.Zero } },
                    contentAlignment = Alignment.Center
                ) {
                    Box(Modifier.fillMaxSize().background(Brush.linearGradient(listOf(Purple, Cyan))), contentAlignment = Alignment.Center) {
                        Text(name.trim().take(1).uppercase().ifEmpty { "M" }, color = Color.White, fontSize = 96.sp, fontWeight = FontWeight.Black)
                    }
                    AsyncImage(
                        model = ImageRequest.Builder(ctx).data("https://milanlife.in/api/social/avatar/" + did).crossfade(200).build(),
                        contentDescription = name, imageLoader = AvatarImages.loader(ctx), contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize()
                    )
                }
                Text(name, color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 18.dp).graphicsLayer { alpha = t })
                Text("Tap to close", color = Color.White.copy(alpha = 0.5f), fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp).graphicsLayer { alpha = t })
            }
        }
    }
}
