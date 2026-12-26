package life.milan.app

import android.Manifest
import android.content.Context
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.RendererCommon
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceViewRenderer
import org.webrtc.VideoTrack

/* MILAN-LIVE-BROADCAST: one host sends camera and microphone straight to each viewer over WebRTC (DTLS-SRTP, MILAN's TURN).
   Viewers only receive; the server only relays signalling, comments and hearts. Up to 10 viewers per live. */
object LiveNav {
    val open = mutableStateOf(false)
    val role = mutableStateOf("")
    var liveId = ""
    val hostName = mutableStateOf("")
    val title = mutableStateOf("")
    val viewers = mutableIntStateOf(0)
    val hearts = mutableIntStateOf(0)
    val comments = mutableStateListOf<Pair<String, String>>()
    val remote = mutableStateOf<VideoTrack?>(null)
    val status = mutableStateOf("")
}

class LPeer(val did: String) {
    var pc: PeerConnection? = null
    val pendingIce = mutableListOf<IceCandidate>()
    @Volatile var remoteSet = false
}

object LiveEngine {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var app: Context? = null
    private val peers = mutableMapOf<String, LPeer>()
    private var ice: List<PeerConnection.IceServer> = emptyList()
    private var hostDid = ""
    private var pinger: Job? = null

    private class Obs(val onCreate: (SessionDescription) -> Unit = {}, val onSet: () -> Unit = {}) : SdpObserver {
        override fun onCreateSuccess(d: SessionDescription?) { if (d != null) onCreate(d) }
        override fun onSetSuccess() { onSet() }
        override fun onCreateFailure(e: String?) {}
        override fun onSetFailure(e: String?) {}
    }

    private fun toast(m: String) { val c = app ?: return; scope.launch { Toast.makeText(c, m, Toast.LENGTH_SHORT).show() } }

    private suspend fun loadIce() {
        try { val a = withContext(Dispatchers.IO) { Api.liveIce() }; if (a != null) CallEngine.groupSetIceJson(a) } catch (e: Exception) { }
        ice = CallEngine.groupIce()
    }

    fun start(ctx: Context, title: String) {
        app = ctx.applicationContext
        if (LiveNav.role.value.isNotEmpty()) { if (LiveNav.role.value == "host") LiveNav.open.value = true; return }
        if (CallNav.state.value != "idle" || GroupNav.active.value) { toast("Finish your call first."); return }
        LiveNav.role.value = "starting"
        scope.launch {
            try {
                loadIce()
                CallEngine.groupPrepare(ctx, true)
                val r = withContext(Dispatchers.IO) { Api.liveStart(title) }
                val id = r.optString("liveId")
                if (id.isEmpty()) throw Exception(r.optString("error").ifEmpty { "Could not go live." })
                LiveNav.liveId = id; LiveNav.title.value = title; LiveNav.hostName.value = ""
                LiveNav.comments.clear(); LiveNav.viewers.intValue = 0; LiveNav.hearts.intValue = 0; LiveNav.remote.value = null; LiveNav.status.value = ""
                LiveNav.role.value = "host"; LiveNav.open.value = true
                pinger?.cancel()
                pinger = scope.launch {
                    while (isActive && LiveNav.role.value == "host") {
                        try { val st = withContext(Dispatchers.IO) { Api.livePing(id) }; LiveNav.viewers.intValue = st.optInt("viewers", LiveNav.viewers.intValue) }
                        catch (e: Exception) { if (e.message?.contains("ended") == true && LiveNav.role.value == "host") { toast("Your live has ended."); local() } }
                        delay(15000)
                    }
                }
            } catch (e: Exception) {
                LiveNav.role.value = ""
                try { CallEngine.cleanup() } catch (x: Exception) { }
                toast(e.message ?: "Could not go live.")
            }
        }
    }

    fun join(ctx: Context, id: String) {
        app = ctx.applicationContext
        if (LiveNav.role.value.isNotEmpty()) { if (LiveNav.liveId == id) LiveNav.open.value = true; return }
        if (CallNav.state.value != "idle" || GroupNav.active.value) { toast("Finish your call first."); return }
        LiveNav.liveId = id; hostDid = ""; LiveNav.role.value = "viewer"
        LiveNav.comments.clear(); LiveNav.remote.value = null; LiveNav.status.value = "Connecting..."; LiveNav.hearts.intValue = 0
        LiveNav.hostName.value = ""; LiveNav.title.value = ""; LiveNav.open.value = true
        scope.launch {
            try {
                loadIce()
                CallEngine.livePrepare(ctx)
                val r = withContext(Dispatchers.IO) { Api.liveJoin(id) }
                if (r.optString("liveId").isEmpty()) throw Exception(r.optString("error").ifEmpty { "Could not join the live." })
                if (hostDid.isEmpty()) hostDid = r.optString("host")
                LiveNav.hostName.value = r.optString("hostName"); LiveNav.title.value = r.optString("title"); LiveNav.viewers.intValue = r.optInt("viewers")
                val cs = r.optJSONArray("comments") ?: JSONArray()
                for (i in 0 until cs.length()) cs.optJSONObject(i)?.let { LiveNav.comments.add(it.optString("name") to it.optString("text")) }
            } catch (e: Exception) { toast(e.message ?: "Could not join the live."); local() }
        }
    }

    fun onEvent(ctx: Context, e: JSONObject) {
        app = ctx.applicationContext
        val role = LiveNav.role.value
        if ((role != "host" && role != "viewer") || e.optString("liveId") != LiveNav.liveId) return
        when (e.optString("kind")) {
            "live-viewer" -> if (role == "host") {
                val did = e.optString("did")
                if (did.isNotEmpty()) {
                    peers.remove(did)?.let { try { it.pc?.close() } catch (x: Exception) { } }
                    val p = LPeer(did); peers[did] = p; makePc(p, true); offer(p)
                }
                LiveNav.viewers.intValue = e.optInt("viewers", LiveNav.viewers.intValue)
            }
            "live-left" -> { peers.remove(e.optString("did"))?.let { try { it.pc?.close() } catch (x: Exception) { } }; LiveNav.viewers.intValue = e.optInt("viewers", LiveNav.viewers.intValue) }
            "live-count" -> LiveNav.viewers.intValue = e.optInt("viewers", LiveNav.viewers.intValue)
            "live-signal" -> onSignal(e.optString("from"), e.optString("sig"), e.optJSONObject("data"))
            "live-comment" -> { LiveNav.comments.add(e.optString("name") to e.optString("text")); while (LiveNav.comments.size > 60) LiveNav.comments.removeAt(0) }
            "live-heart" -> LiveNav.hearts.intValue++
            "live-end" -> { toast("The live has ended."); local() }
        }
    }

    private fun makePc(p: LPeer, send: Boolean) {
        val f = CallEngine.groupFactory() ?: return
        val cfg = PeerConnection.RTCConfiguration(ice).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        p.pc = f.createPeerConnection(cfg, object : PeerConnection.Observer {
            override fun onSignalingChange(s: PeerConnection.SignalingState?) {}
            override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) {
                if (send) return
                scope.launch {
                    when (s) {
                        PeerConnection.IceConnectionState.CONNECTED, PeerConnection.IceConnectionState.COMPLETED -> LiveNav.status.value = ""
                        PeerConnection.IceConnectionState.DISCONNECTED -> LiveNav.status.value = "Reconnecting..."
                        PeerConnection.IceConnectionState.FAILED -> LiveNav.status.value = "Could not connect to this live."
                        else -> {}
                    }
                }
            }
            override fun onIceConnectionReceivingChange(b: Boolean) {}
            override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) {}
            override fun onIceCandidate(c: IceCandidate?) { if (c != null) sig(p.did, "ice", JSONObject().put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex).put("candidate", c.sdp)) }
            override fun onIceCandidatesRemoved(c: Array<out IceCandidate>?) {}
            override fun onAddStream(s: MediaStream?) {}
            override fun onRemoveStream(s: MediaStream?) {}
            override fun onDataChannel(d: DataChannel?) {}
            override fun onRenegotiationNeeded() {}
            override fun onTrack(t: RtpTransceiver?) { if (send) return; val tr = t?.receiver?.track(); if (tr is VideoTrack) scope.launch { LiveNav.remote.value = tr; LiveNav.status.value = "" } }
        })
        if (send) {
            CallEngine.groupAudio()?.let { p.pc?.addTrack(it, listOf("milan-live")) }
            CallEngine.groupVideo()?.let { p.pc?.addTrack(it, listOf("milan-live")) }
        }
    }

    private fun sig(to: String, kind: String, data: JSONObject) {
        val id = LiveNav.liveId; if (id.isEmpty() || to.isEmpty()) return
        scope.launch(Dispatchers.IO) { try { Api.liveSignal(id, to, kind, data) } catch (e: Exception) { } }
    }

    private fun offer(p: LPeer) {
        val pc = p.pc ?: return
        pc.createOffer(Obs(onCreate = { d -> pc.setLocalDescription(Obs(), d); sig(p.did, "offer", JSONObject().put("type", d.type.canonicalForm()).put("sdp", d.description)) }), MediaConstraints())
    }

    private fun flush(p: LPeer) {
        val pc = p.pc ?: return
        val l = synchronized(p.pendingIce) { val x = p.pendingIce.toList(); p.pendingIce.clear(); x }
        l.forEach { pc.addIceCandidate(it) }
    }

    private fun onSignal(from: String, kind: String, d: JSONObject?) {
        if (d == null || from.isEmpty()) return
        val role = LiveNav.role.value
        if (role == "viewer") { if (hostDid.isEmpty()) hostDid = from; if (from != hostDid) return }
        val peer = peers[from] ?: if (role == "viewer") LPeer(from).also { peers[from] = it; makePc(it, false) } else return
        val pc = peer.pc ?: return
        when (kind) {
            "offer" -> pc.setRemoteDescription(Obs(onSet = {
                peer.remoteSet = true; flush(peer)
                pc.createAnswer(Obs(onCreate = { a -> pc.setLocalDescription(Obs(), a); sig(peer.did, "answer", JSONObject().put("type", a.type.canonicalForm()).put("sdp", a.description)) }), MediaConstraints())
            }), SessionDescription(SessionDescription.Type.OFFER, d.optString("sdp")))
            "answer" -> pc.setRemoteDescription(Obs(onSet = { peer.remoteSet = true; flush(peer) }), SessionDescription(SessionDescription.Type.ANSWER, d.optString("sdp")))
            "ice" -> {
                val c = IceCandidate(d.optString("sdpMid"), d.optInt("sdpMLineIndex"), d.optString("candidate"))
                if (peer.remoteSet) pc.addIceCandidate(c) else synchronized(peer.pendingIce) { peer.pendingIce.add(c) }
            }
        }
    }

    fun leave() {
        val id = LiveNav.liveId; val host = LiveNav.role.value == "host"
        if (id.isNotEmpty()) scope.launch(Dispatchers.IO) { try { if (host) Api.liveEnd(id) else Api.liveLeave(id) } catch (e: Exception) { } }
        local()
    }

    private fun local() {
        val host = LiveNav.role.value == "host"
        pinger?.cancel(); pinger = null
        peers.values.forEach { try { it.pc?.close() } catch (e: Exception) { } }; peers.clear()
        LiveNav.remote.value = null; LiveNav.open.value = false; LiveNav.role.value = ""; LiveNav.liveId = ""; hostDid = ""
        if (host) { try { CallEngine.cleanup() } catch (e: Exception) { } }
    }
}

@Composable
private fun LiveVideo(track: VideoTrack?, mirror: Boolean, modifier: Modifier) {
    val egl = CallEngine.egl ?: return
    if (track == null) return
    key(track) {
        AndroidView(factory = { c ->
            SurfaceViewRenderer(c).apply {
                init(egl.eglBaseContext, null)
                setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FILL)
                setEnableHardwareScaler(true)
                setMirror(mirror)
                track.addSink(this)
            }
        }, onRelease = { r -> try { track.removeSink(r) } catch (e: Exception) { }; r.release() }, modifier = modifier)
    }
}

/* MILAN-LIVE-BROADCAST: full-screen live for the host and for viewers */
@Composable
fun LiveScreen() {
    val scope = rememberCoroutineScope()
    val host = LiveNav.role.value == "host"
    var text by remember { mutableStateOf("") }
    BackHandler { LiveEngine.leave() }
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        val tr = if (host) CallEngine.localVideo else LiveNav.remote.value
        LiveVideo(tr, host, Modifier.fillMaxSize())
        if (tr == null) Text(if (host) "Starting your camera..." else LiveNav.status.value.ifEmpty { "Connecting..." }, color = Color.White, fontSize = 15.sp, modifier = Modifier.align(Alignment.Center))
        else if (!host && LiveNav.status.value.isNotEmpty()) Text(LiveNav.status.value, color = Color.White, fontSize = 15.sp, modifier = Modifier.align(Alignment.Center).clip(RoundedCornerShape(10.dp)).background(Color(0x88000000)).padding(horizontal = 12.dp, vertical = 6.dp))
        Column(Modifier.align(Alignment.TopStart).fillMaxWidth().statusBarsPadding().padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("LIVE", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold, modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(Color(0xFFE11D48)).padding(horizontal = 8.dp, vertical = 3.dp))
                Spacer(Modifier.width(8.dp))
                Text(LiveNav.viewers.intValue.toString() + " watching", color = Color.White, fontSize = 13.sp, modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(Color(0x66000000)).padding(horizontal = 8.dp, vertical = 3.dp))
                if (LiveNav.hearts.intValue > 0) { Spacer(Modifier.width(8.dp)); Text("\u2764 " + LiveNav.hearts.intValue, color = Color(0xFFFB7185), fontSize = 13.sp, fontWeight = FontWeight.Bold) }
                Spacer(Modifier.weight(1f))
                Text(if (host) "End" else "Leave", color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Bold, modifier = Modifier.clip(RoundedCornerShape(16.dp)).background(if (host) Color(0xFFE11D48) else Color(0x66000000)).clickable { LiveEngine.leave() }.padding(horizontal = 14.dp, vertical = 6.dp))
            }
            val sub = if (host) LiveNav.title.value else (LiveNav.hostName.value.ifEmpty { "MILAN user" } + (if (LiveNav.title.value.isNotEmpty()) "  \u00b7  " + LiveNav.title.value else ""))
            if (sub.isNotEmpty()) Text(sub, color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 8.dp))
            if (host && LiveNav.viewers.intValue >= 10) Text("Your live is full. Up to 10 people can watch at the same time.", color = Color(0xFFFBBF24), fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp))
        }
        Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().navigationBarsPadding().imePadding().padding(12.dp)) {
            LiveNav.comments.takeLast(6).forEach { (n, t) ->
                Text(n + "  " + t, color = Color.White, fontSize = 13.sp, modifier = Modifier.padding(bottom = 4.dp).clip(RoundedCornerShape(10.dp)).background(Color(0x55000000)).padding(horizontal = 10.dp, vertical = 5.dp))
            }
            Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(value = text, onValueChange = { text = it.take(150) }, singleLine = true, placeholder = { Text("Add a comment") }, modifier = Modifier.weight(1f),
                    colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Color.White, unfocusedBorderColor = Color(0x66FFFFFF), cursorColor = Color.White, focusedPlaceholderColor = Color(0x99FFFFFF), unfocusedPlaceholderColor = Color(0x99FFFFFF)))
                Text("Send", color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 8.dp).clickable {
                    val t = text.trim(); val id = LiveNav.liveId
                    if (t.isNotEmpty() && id.isNotEmpty()) { text = ""; scope.launch { try { withContext(Dispatchers.IO) { Api.liveComment(id, t) } } catch (e: Exception) { } } }
                }.padding(6.dp))
                Text("\u2764", color = Color(0xFFFB7185), fontSize = 26.sp, modifier = Modifier.padding(start = 4.dp).clickable {
                    val id = LiveNav.liveId
                    if (id.isNotEmpty()) scope.launch { try { withContext(Dispatchers.IO) { Api.liveHeart(id) } } catch (e: Exception) { } }
                }.padding(6.dp))
            }
        }
    }
}

/* MILAN-LIVE-BROADCAST: Go Live and Live now on Home */
@Composable
fun LiveNowRow() {
    val ctx = LocalContext.current
    var items by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var ask by remember { mutableStateOf(false) }
    var title by remember { mutableStateOf("") }
    val perm = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r ->
        if (r.values.all { it }) LiveEngine.start(ctx, title.trim()) else Toast.makeText(ctx, "MILAN needs the camera and microphone to go live.", Toast.LENGTH_SHORT).show()
    }
    LaunchedEffect(LiveNav.open.value) {
        while (true) {
            items = try { val a = Api.liveNow(); (0 until a.length()).mapNotNull { a.optJSONObject(it) } } catch (e: Exception) { items }
            delay(30000)
        }
    }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.clip(RoundedCornerShape(20.dp)).background(Color(0xFFE11D48)).clickable { if (LiveNav.role.value.isEmpty()) ask = true else LiveNav.open.value = true }.padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(Color.White))
            Spacer(Modifier.width(8.dp))
            Text("Go Live", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold)
        }
        items.filter { !it.optBoolean("mine") }.forEach { l ->
            Row(Modifier.clip(RoundedCornerShape(20.dp)).background(Color(0x22FFFFFF)).clickable { LiveEngine.join(ctx, l.optString("id")) }.padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("LIVE", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(Color(0xFFE11D48)).padding(horizontal = 5.dp, vertical = 1.dp))
                Spacer(Modifier.width(8.dp))
                Text(l.optString("name").ifEmpty { "MILAN user" } + "  \u00b7  " + l.optInt("viewers") + " watching", color = Color.White, fontSize = 13.sp)
            }
        }
    }
    if (ask) AlertDialog(onDismissRequest = { ask = false }, title = { Text("Go live") },
        text = {
            Column {
                Text("Anyone on MILAN can watch your live. Up to 10 people can watch at the same time.", fontSize = 13.sp)
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(value = title, onValueChange = { title = it.take(80) }, singleLine = true, label = { Text("Title (optional)") })
            }
        },
        confirmButton = { TextButton(onClick = { ask = false; perm.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)) }) { Text("Go live") } },
        dismissButton = { TextButton(onClick = { ask = false }) { Text("Cancel") } })
}
