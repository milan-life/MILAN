package life.milan.app

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Send
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

object AiNav { val open = mutableStateOf(false) }

private object AiSeq { val n = java.util.concurrent.atomic.AtomicLong(System.currentTimeMillis() * 1000) }
private data class AiMsg(val me: Boolean, val text: String, val id: Long = AiSeq.n.incrementAndGet())

/* MILAN-AI-CHATS: many chats, saved only on this phone (app-private file), newest first */
private data class AiChat(val id: String, val title: String, val at: Long, val msgs: List<AiMsg>)
private object AiStore {
    private fun f(ctx: android.content.Context) = java.io.File(ctx.filesDir, "milan_ai_chats.json")
    fun load(ctx: android.content.Context): List<AiChat> = try {
        val a = org.json.JSONArray(f(ctx).readText())
        (0 until a.length()).map { i ->
            val o = a.getJSONObject(i); val m = o.optJSONArray("m") ?: org.json.JSONArray()
            AiChat(o.getString("id"), o.optString("t"), o.optLong("at"), (0 until m.length()).map { j -> val x = m.getJSONObject(j); AiMsg(x.optBoolean("me"), x.optString("x")) })
        }.sortedByDescending { it.at }
    } catch (e: Exception) { emptyList() }
    fun save(ctx: android.content.Context, chats: List<AiChat>) {
        try {
            val a = org.json.JSONArray()
            chats.take(100).forEach { c ->
                val m = org.json.JSONArray(); c.msgs.takeLast(200).forEach { m.put(org.json.JSONObject().put("me", it.me).put("x", it.text)) }
                a.put(org.json.JSONObject().put("id", c.id).put("t", c.title).put("at", c.at).put("m", m))
            }
            f(ctx).writeText(a.toString())
        } catch (e: Exception) { }
    }
}

private val AI_IDEAS = listOf("Ideas for my next reel", "Write a caption for my sunset photo", "Translate Good morning into Hindi", "How does my DWN storage work?")

@Composable
private fun AiOrb(d: Dp) {
    val inf = rememberInfiniteTransition(label = "orb")
    val rot by inf.animateFloat(0f, 360f, infiniteRepeatable(tween(6000, easing = LinearEasing)), label = "r")
    val pulse by inf.animateFloat(0.85f, 1.1f, infiniteRepeatable(tween(1600, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "p")
    Canvas(Modifier.size(d)) {
        val r = size.minDimension / 2f
        drawCircle(Brush.radialGradient(listOf(Purple.copy(alpha = 0.55f), Color.Transparent), center = center, radius = r * pulse), radius = r * pulse)
        rotate(rot) { drawCircle(Brush.sweepGradient(listOf(Purple, Cyan, MT.c(0xFFF472B6), Purple)), radius = r * 0.62f) }
        val hl = Offset(center.x - r * 0.18f, center.y - r * 0.2f)
        drawCircle(Brush.radialGradient(listOf(MT.fg.copy(alpha = 0.55f), Color.Transparent), center = hl, radius = r * 0.4f), radius = r * 0.4f, center = hl)
    }
}

@Composable
private fun Bubble(m: AiMsg) {
    val a = remember(m.id) { Animatable(0f) }
    LaunchedEffect(m.id) { a.animateTo(1f, spring(dampingRatio = 0.62f, stiffness = 300f)) }
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = if (m.me) Arrangement.End else Arrangement.Start) {
        Text(
            m.text, color = MT.fg, fontSize = 15.sp, lineHeight = 21.sp,
            modifier = Modifier.widthIn(max = 300.dp)
                .graphicsLayer { val v = a.value; alpha = v.coerceIn(0f, 1f); val s = 0.85f + 0.15f * v; scaleX = s; scaleY = s; translationY = (1f - v) * 16.dp.toPx(); transformOrigin = TransformOrigin(if (m.me) 1f else 0f, 1f) }
                .clip(RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = if (m.me) 18.dp else 4.dp, bottomEnd = if (m.me) 4.dp else 18.dp))
                .background(if (m.me) Brush.linearGradient(listOf(Purple, MT.c(0xFF6366F1))) else Brush.linearGradient(listOf(MT.c(0x24FFFFFF), MT.c(0x14FFFFFF))))
                .padding(horizontal = 14.dp, vertical = 10.dp)
        )
    }
}

@Composable
private fun Typing() {
    val inf = rememberInfiniteTransition(label = "ty")
    val t by inf.animateFloat(0f, 1f, infiniteRepeatable(tween(900, easing = LinearEasing)), label = "t")
    Row(Modifier.padding(vertical = 6.dp).clip(RoundedCornerShape(18.dp)).background(MT.c(0x1AFFFFFF)).padding(horizontal = 16.dp, vertical = 14.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (k in 0..2) {
            val ph = (t + k * 0.2f) % 1f
            Box(Modifier.size(8.dp).graphicsLayer { translationY = -kotlin.math.sin(ph * Math.PI.toFloat()) * 6f * density }.clip(CircleShape).background(if (k == 1) Cyan else Purple))
        }
    }
}

@Composable
private fun IdeaChip(text: String, i: Int, onClick: () -> Unit) {
    val a = remember { Animatable(0f) }
    LaunchedEffect(Unit) { delay(250L + i * 90L); a.animateTo(1f, spring(dampingRatio = 0.6f, stiffness = 260f)) }
    Text(text, color = MT.fg, fontSize = 14.sp, textAlign = TextAlign.Center,
        modifier = Modifier.padding(top = 10.dp).fillMaxWidth().graphicsLayer { alpha = a.value.coerceIn(0f, 1f); translationY = (1f - a.value) * 20.dp.toPx() }
            .clip(RoundedCornerShape(16.dp)).background(Brush.horizontalGradient(listOf(MT.c(0x267C3AED), MT.c(0x1A06B6D4)))).border(1.dp, MT.c(0x33FFFFFF), RoundedCornerShape(16.dp))
            .clickable { onClick() }.padding(horizontal = 14.dp, vertical = 12.dp))
}

@Composable
fun MilanAiScreen(onAuthFail: () -> Unit, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var chats by remember { mutableStateOf(AiStore.load(ctx)) }
    var curId by remember { mutableStateOf(chats.firstOrNull()?.id ?: "") }
    val msgs = remember { mutableStateListOf<AiMsg>().apply { chats.firstOrNull()?.let { addAll(it.msgs) } } }
    var showList by remember { mutableStateOf(false) }
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val list = rememberLazyListState()
    BackHandler { if (showList) showList = false else onBack() }
    LaunchedEffect(msgs.size, busy) { val n = msgs.size + (if (busy) 1 else 0); if (n > 0) list.animateScrollToItem(n - 1) }
    fun persist() {
        if (msgs.isEmpty()) return
        val id = curId.ifEmpty { java.lang.Long.toString(System.currentTimeMillis(), 36).also { curId = it } }
        val title = (msgs.firstOrNull { it.me }?.text ?: "New chat").replace('\n', ' ').take(48)
        chats = listOf(AiChat(id, title, System.currentTimeMillis(), msgs.toList())) + chats.filter { it.id != id }
        AiStore.save(ctx, chats)
    }
    fun newChat() { curId = ""; msgs.clear(); input = "" }
    fun openChat(c: AiChat) { curId = c.id; msgs.clear(); msgs.addAll(c.msgs) }
    fun deleteChat(c: AiChat) { chats = chats.filter { it.id != c.id }; AiStore.save(ctx, chats); if (c.id == curId) newChat() }
    fun send(t: String) {
        val q = t.trim(); if (q.isEmpty() || busy) return
        val hist = msgs.takeLast(8).map { (if (it.me) "user" else "assistant") to it.text }
        msgs.add(AiMsg(true, q)); input = ""; busy = true; persist()
        scope.launch {
            val r = try { Api.aiChat(q, hist).ifBlank { "I could not find an answer right now. Please try again." } }
                catch (e: AuthException) { onAuthFail(); "" }
                catch (e: Exception) { niceErr(e, "MILAN AI is busy. Try again in a moment.") }
            if (r.isNotEmpty()) { msgs.add(AiMsg(false, r)); persist() }
            busy = false
        }
    }
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val sc by animateFloatAsState(if (pressed) 0.86f else 1f, spring(dampingRatio = 0.45f, stiffness = 500f), label = "send")
    Box(Modifier.fillMaxSize().milanBg().pointerInput(Unit) {}) {
        Column(Modifier.fillMaxSize().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onBack) { MIcon(Icons.Rounded.ArrowBack, contentDescription = "Back", tint = MT.fg) }
                AiOrb(36.dp)
                Column(Modifier.padding(start = 10.dp).weight(1f)) {
                    Text("MILAN AI", color = MT.fg, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                    Text("Powered by Fortloom", color = Muted, fontSize = 12.sp)
                }
                IconButton(onClick = { if (!busy) newChat() }) { MIcon(Icons.Rounded.Add, contentDescription = "New chat", tint = MT.fg) }
                IconButton(onClick = { showList = true }) { MIcon(Icons.Rounded.Menu, contentDescription = "Chats", tint = MT.fg) }
            }
            if (msgs.isEmpty() && !busy) {
                Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    AiOrb(120.dp)
                    Text("Ask MILAN AI anything", color = MT.fg, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 12.dp))
                    Text("Captions, ideas, translations and help with MILAN", color = Muted, fontSize = 13.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 4.dp, bottom = 8.dp))
                    AI_IDEAS.forEachIndexed { i, s -> IdeaChip(s, i) { send(s) } }
                }
            } else {
                LazyColumn(state = list, modifier = Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(14.dp)) {
                    items(msgs, key = { it.id }) { Bubble(it) }
                    if (busy) item { Typing() }
                }
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    input, { input = it.take(2000) }, placeholder = { Text("Message MILAN AI") }, maxLines = 4, shape = RoundedCornerShape(24.dp),
                    modifier = Modifier.weight(1f),
                    colors = OutlinedTextFieldDefaults.colors(focusedTextColor = MT.fg, unfocusedTextColor = MT.fg, focusedBorderColor = Purple, unfocusedBorderColor = MT.c(0x33FFFFFF), cursorColor = Cyan, focusedContainerColor = MT.c(0x14FFFFFF), unfocusedContainerColor = MT.c(0x0FFFFFFF))
                )
                val can = input.isNotBlank() && !busy
                Box(
                    Modifier.padding(start = 8.dp).size(48.dp).graphicsLayer { scaleX = sc; scaleY = sc }.clip(CircleShape)
                        .background(if (can) Brush.linearGradient(listOf(Purple, Cyan)) else Brush.linearGradient(listOf(MT.c(0x33FFFFFF), MT.c(0x33FFFFFF))))
                        .clickable(interactionSource = src, indication = null, enabled = can) { send(input) },
                    contentAlignment = Alignment.Center
                ) { MIcon(Icons.Rounded.Send, contentDescription = "Send", tint = MT.fg, modifier = Modifier.size(20.dp)) }
            }
        }
        if (showList) Box(Modifier.fillMaxSize().background(MT.c(0x99000000)).clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { showList = false }) {
            Column(Modifier.fillMaxHeight().width(300.dp).background(Bg).clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { }.statusBarsPadding().padding(12.dp)) {
                Text("Chats", color = MT.fg, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 4.dp, top = 4.dp, bottom = 12.dp))
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Brush.linearGradient(listOf(Purple, MT.c(0xFF6366F1)))).clickable(enabled = !busy) { newChat(); showList = false }.padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    MIcon(Icons.Rounded.Add, contentDescription = null, tint = Color.White, modifier = Modifier.size(20.dp))
                    Text("New chat", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 8.dp))
                }
                if (chats.isEmpty()) Text("Your chats will appear here.", color = Muted, fontSize = 13.sp, modifier = Modifier.padding(top = 16.dp, start = 4.dp))
                LazyColumn(Modifier.weight(1f).padding(top = 10.dp)) {
                    items(chats, key = { it.id }) { c ->
                        val on = c.id == curId
                        Row(Modifier.fillMaxWidth().padding(vertical = 2.dp).clip(RoundedCornerShape(12.dp)).background(if (on) MT.c(0x267C3AED) else Color.Transparent).clickable(enabled = !busy) { openChat(c); showList = false }.padding(start = 12.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(c.title.ifBlank { "New chat" }, color = MT.fg, fontSize = 14.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                                Text(java.text.SimpleDateFormat("d MMM, HH:mm", java.util.Locale.getDefault()).format(java.util.Date(c.at)), color = Muted, fontSize = 11.sp)
                            }
                            IconButton(onClick = { if (!busy) deleteChat(c) }) { MIcon(Icons.Rounded.DeleteOutline, contentDescription = "Delete chat", tint = Muted, modifier = Modifier.size(20.dp)) }
                        }
                    }
                }
            }
        }
    }
}
