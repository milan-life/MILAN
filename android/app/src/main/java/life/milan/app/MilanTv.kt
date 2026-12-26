package life.milan.app

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.PlayCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import kotlinx.coroutines.delay

/* MILAN-TV: the 10-foot home for Android TV. Rows of videos and photos, moved with the remote (D-pad),
   a focus scale and glow on the selected card, full-screen video playback and full-screen photos. */
private val TvBg1 = Color(0xFF0B0D1A)
private val TvBg2 = Color(0xFF151A33)
private val TvAccent = Color(0xFF34D399)

@Composable
fun MilanTvHome(onAuthFail: () -> Unit) {
    var posts by remember { mutableStateOf<List<Post>?>(null) }
    var err by remember { mutableStateOf("") }
    var playing by remember { mutableStateOf<Post?>(null) }
    var viewing by remember { mutableStateOf<Post?>(null) }
    LaunchedEffect(Unit) {
        try {
            val home = try { Api.posts("home", 30) } catch (e: AuthException) { throw e } catch (e: Exception) { emptyList() }
            val pub = try { Api.posts("public", 30) } catch (e: AuthException) { throw e } catch (e: Exception) { emptyList() }
            posts = (home + pub).distinctBy { it.id }.filter { !it.story && !it.id.startsWith("cv_") && (it.isVideo || it.isImage) }
        } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { err = "Could not load posts."; posts = emptyList() }
    }
    val pl = playing; val vw = viewing
    if (pl != null) { TvPlayer(pl) { playing = null }; return }
    if (vw != null) { TvPhoto(vw) { viewing = null }; return }
    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(TvBg1, TvBg2)))) {
        Column(Modifier.fillMaxSize().padding(horizontal = 48.dp, vertical = 32.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("MILAN", color = Color.White, fontSize = 34.sp, fontWeight = FontWeight.Black, letterSpacing = 6.sp)
                Spacer(Modifier.width(14.dp))
                Text("TV", color = TvAccent, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(20.dp))
            val list = posts
            when {
                list == null -> Text("Loading...", color = Color(0x99FFFFFF), fontSize = 20.sp)
                list.isEmpty() -> Text(err.ifEmpty { "No videos or photos yet. Follow people on MILAN to fill your TV." }, color = Color(0x99FFFFFF), fontSize = 20.sp)
                else -> {
                    val vids = list.filter { it.isVideo }
                    val pics = list.filter { it.isImage }
                    if (vids.isNotEmpty()) TvRow("Videos and reels", vids, true) { playing = it }
                    if (pics.isNotEmpty()) TvRow("Photos", pics, vids.isEmpty()) { viewing = it }
                }
            }
        }
    }
}

@Composable
private fun TvRow(title: String, items: List<Post>, focusFirst: Boolean, onOpen: (Post) -> Unit) {
    Text(title, color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 10.dp, bottom = 4.dp))
    LazyRow(horizontalArrangement = Arrangement.spacedBy(18.dp), contentPadding = PaddingValues(vertical = 14.dp, horizontal = 6.dp)) {
        itemsIndexed(items, key = { _, p -> p.id }) { i, p -> TvCard(p, focusFirst && i == 0) { onOpen(p) } }
    }
}

@Composable
private fun TvCard(p: Post, autoFocus: Boolean, onClick: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    val fr = remember { FocusRequester() }
    if (autoFocus) LaunchedEffect(Unit) { delay(250); runCatching { fr.requestFocus() } }
    val sc by animateFloatAsState(if (focused) 1.08f else 1f, label = "tvCard")
    val shape = RoundedCornerShape(16.dp)
    Box(Modifier.size(width = 300.dp, height = 170.dp).graphicsLayer { scaleX = sc; scaleY = sc }
        .clip(shape).background(Color(0xFF1E2238))
        .border(if (focused) 3.dp else 1.dp, if (focused) TvAccent else Color(0x22FFFFFF), shape)
        .focusRequester(fr).onFocusChanged { focused = it.isFocused }
        .clickable { onClick() }) {
        if (p.isImage) AsyncImage(model = Api.mediaUrl(p), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        else Box(Modifier.fillMaxSize().background(Brush.linearGradient(listOf(Color(0xFF4C1D95), Color(0xFF0E7490)))), contentAlignment = Alignment.Center) {
            Icon(Icons.Rounded.PlayCircle, contentDescription = null, tint = Color.White, modifier = Modifier.size(56.dp))
        }
        Box(Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xCC000000)))).padding(12.dp)) {
            Column {
                Text(p.name, color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (p.text.isNotBlank()) Text(p.text, color = Color(0xCCFFFFFF), fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@Composable
private fun TvPlayer(p: Post, onBack: () -> Unit) {
    val ctx = LocalContext.current
    BackHandler { onBack() }
    val player = remember(p.id) { ExoPlayer.Builder(ctx).build().apply { setMediaItem(MediaItem.fromUri(Api.mediaUrl(p))); prepare(); playWhenReady = true } }
    DisposableEffect(p.id) { onDispose { player.release() } }
    LaunchedEffect(p.id) { delay(2000); try { Api.view(p.id) } catch (e: Exception) { } }
    AndroidView(factory = { c -> PlayerView(c).apply { this.player = player; useController = true; keepScreenOn = true; isFocusable = true; requestFocus() } },
        modifier = Modifier.fillMaxSize().background(Color.Black))
}

@Composable
private fun TvPhoto(p: Post, onBack: () -> Unit) {
    BackHandler { onBack() }
    Box(Modifier.fillMaxSize().background(Color.Black).focusable()) {
        AsyncImage(model = Api.mediaUrl(p), contentDescription = p.text, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
        Text(p.name, color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.align(Alignment.BottomStart).padding(28.dp))
    }
}

/* MILAN-TV-LOGIN: the TV shows a code; the phone approves it in Settings, MILAN for TV; the TV polls and signs in */
@Composable
fun MilanTvLogin(onToken: (String) -> Unit) {
    var code by remember { mutableStateOf("") }
    var err by remember { mutableStateOf("") }
    var round by remember { mutableIntStateOf(0) }
    LaunchedEffect(round) {
        err = ""; code = ""
        val o = try { Api.tvCode() } catch (e: Exception) { null }
        if (o == null) { err = "Could not reach MILAN. Check the internet on this TV."; delay(5000); round++; return@LaunchedEffect }
        code = o.optString("code")
        val poll = o.optString("poll")
        val until = System.currentTimeMillis() + o.optInt("expiresIn", 600) * 1000L
        while (System.currentTimeMillis() < until) {
            delay(3000)
            val r = try { Api.tvPoll(poll) } catch (e: Exception) { null } ?: continue
            val st = r.optString("status")
            if (st == "approved") { val t = r.optString("token"); if (t.isNotEmpty()) { onToken(t); return@LaunchedEffect } }
            if (st == "expired") break
        }
        round++
    }
    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(TvBg1, TvBg2))), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("MILAN", color = Color.White, fontSize = 40.sp, fontWeight = FontWeight.Black, letterSpacing = 8.sp)
                Spacer(Modifier.width(14.dp))
                Text("TV", color = TvAccent, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(28.dp))
            Text("Sign in with your phone", color = Color.White, fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(10.dp))
            Text("1. Open MILAN on your phone     2. Go to Settings, then MILAN for TV     3. Enter this code", color = Color(0xB3FFFFFF), fontSize = 17.sp)
            Spacer(Modifier.height(30.dp))
            Box(Modifier.clip(RoundedCornerShape(20.dp)).background(Color(0xFF1E2238)).border(2.dp, TvAccent, RoundedCornerShape(20.dp)).padding(horizontal = 44.dp, vertical = 22.dp)) {
                Text(code.ifEmpty { "......" }, color = Color.White, fontSize = 56.sp, fontWeight = FontWeight.Bold, letterSpacing = 10.sp)
            }
            Spacer(Modifier.height(18.dp))
            Text(if (err.isNotEmpty()) err else "The code changes every 10 minutes. This TV signs in as soon as you approve it.", color = if (err.isNotEmpty()) Color(0xFFF87171) else Color(0x80FFFFFF), fontSize = 15.sp)
        }
    }
}
