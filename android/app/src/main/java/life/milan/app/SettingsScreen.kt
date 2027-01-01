package life.milan.app

import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.json.JSONObject
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import org.json.JSONArray
import kotlinx.coroutines.delay
import androidx.compose.foundation.horizontalScroll

private val Ok = MT.c(0xFF34D399)
private val Bad = MT.c(0xFFF87171)

private fun JSONObject.pick(vararg keys: String): String {
    for (k in keys) if (has(k) && !isNull(k)) { val v = optString(k); if (v.isNotEmpty()) return v }
    return ""
}

@Composable
fun SettingsScreen(onAuthFail: () -> Unit, onLogout: () -> Unit, onBack: () -> Unit) {
    var page by remember { mutableStateOf("") }
    fun goBack() { if (page.isEmpty()) onBack() else page = "" }
    BackHandler { goBack() }
    val title = when (page) {
        "account" -> "Account"; "password" -> "Password"; "blocked" -> "Blocked accounts"
        "data" -> "Your data"; "delete" -> "Delete account"; "about" -> "About MILAN"; "privacy" -> "Privacy"; "notif" -> "Notifications"; else -> spTitle(page)
    }
    Column(Modifier.fillMaxSize().milanBg()) {
        Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { goBack() }) { MIcon(Icons.Rounded.ArrowBack, contentDescription = "Back", tint = MT.fg) }
            Text(title, color = MT.fg, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        }
        when (page) {
            "account" -> AccountSettings(onAuthFail)
            "password" -> PasswordSettings(onAuthFail)
            "blocked" -> BlockedSettings(onAuthFail)
            "privacy" -> PrivacySettings(onAuthFail)
            "notif" -> NotifSettings(onAuthFail)
            "data", "delete", "about" -> InfoSettings(page)
            else -> if (page.startsWith("plus:")) SpPage(page.removePrefix("plus:"), onAuthFail) else SpHome(onLogout, onAuthFail) { page = it }
        }
    }
}

@Composable
private fun SettingRow(icon: ImageVector, label: String, danger: Boolean = false, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable { onClick() }.padding(horizontal = 18.dp, vertical = 15.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        MIcon(icon, contentDescription = null, tint = if (danger) Bad else MT.c(0xFFC4B5FD), modifier = Modifier.size(22.dp))
        Text(label, color = if (danger) Bad else Color.White, fontSize = 16.sp, modifier = Modifier.padding(start = 16.dp).weight(1f))
        if (!danger) MIcon(Icons.Rounded.ChevronRight, contentDescription = null, tint = Muted)
    }
}

@Composable
private fun SettingsHome(onLogout: () -> Unit, open: (String) -> Unit) {
    var confirm by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        SettingRow(Icons.Outlined.Person, "Account") { open("account") }
        SettingRow(Icons.Outlined.Lock, "Password") { open("password") }
        SettingRow(Icons.Outlined.Shield, "Privacy") { open("privacy") }
        SettingRow(Icons.Outlined.Notifications, "Notifications") { open("notif") }
        SettingRow(Icons.Outlined.Block, "Blocked accounts") { open("blocked") }
        SettingRow(Icons.Outlined.VisibilityOff, "Mute, restrict and hidden words") { PrivNav.open.value = true }
        if (PrivNav.open.value) PrivacyControlsDialog { PrivNav.open.value = false }
        SettingRow(Icons.Outlined.Download, "Your data") { open("data") }
        SettingRow(Icons.Outlined.DeleteForever, "Delete account") { open("delete") }
        SettingRow(Icons.Outlined.Info, "About MILAN") { open("about") }
        HorizontalDivider(color = MT.c(0x22FFFFFF), modifier = Modifier.padding(vertical = 8.dp))
        SettingRow(Icons.Outlined.Logout, "Log out", danger = true) { confirm = true }
    }
    if (confirm) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text("Log out of MILAN?") },
        confirmButton = { TextButton(onClick = { confirm = false; onLogout() }) { Text("Log out", color = Bad) } },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel") } }
    )
}

@Composable
private fun Busy() { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Purple) } }

@Composable
private fun MainButton(text: String, enabled: Boolean = true, onClick: () -> Unit) {
    Button(
        onClick = onClick, enabled = enabled, colors = ButtonDefaults.buttonColors(containerColor = Purple),
        modifier = Modifier.fillMaxWidth().height(48.dp)
    ) { Text(text, fontWeight = FontWeight.SemiBold) }
}

@Composable
private fun AccountSettings(onAuthFail: () -> Unit) {
    val scope = rememberCoroutineScope()
    var loaded by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var user by remember { mutableStateOf("") }
    var bio by remember { mutableStateOf("") }
    var web by remember { mutableStateOf("") }
    var lang by remember { mutableStateOf("en-US") }
    var found by remember { mutableStateOf(setOf<String>()) }
    var msg by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        try {
            val s = Api.settingsRaw()
            val a = s.optJSONObject("account") ?: JSONObject()
            val pr = s.optJSONObject("profile") ?: JSONObject()
            name = pr.pick("display_name", "displayName", "name").ifEmpty { try { Api.me().name } catch (e: Exception) { "" } }
            user = a.pick("username"); bio = pr.pick("bio"); web = pr.pick("website", "url")
            lang = a.pick("language").ifEmpty { "en-US" }
            found = setOf("username", "bio", "website")
        } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = niceErr(e, "Could not load your settings.") }
        loaded = true
    }
    if (!loaded) { Busy(); return }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedTextField(name, { name = it.take(80) }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(user, { user = it.take(30).lowercase() }, label = { Text("Username") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(bio, { bio = it.take(300) }, label = { Text("Bio") }, minLines = 2, maxLines = 4, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(web, { web = it.take(200) }, label = { Text("Website") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        if (msg.isNotEmpty()) Text(msg, color = if (msg == "Saved.") Ok else Bad)
        MainButton(if (saving) "Saving..." else "Save", enabled = !saving && name.isNotBlank()) {
            scope.launch {
                saving = true; msg = ""
                try {
                    val o = JSONObject().put("display_name", name.trim()).put("language", lang)
                    if (user.isNotBlank() || "username" in found) o.put("username", user.trim())
                    if (bio.isNotBlank() || "bio" in found) o.put("bio", bio.trim())
                    if (web.isNotBlank() || "website" in found) o.put("website", web.trim())
                    Api.saveAccount(o); msg = "Saved."
                } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = niceErr(e, "Could not save.") }
                saving = false
            }
        }
    }
}

@Composable
private fun PasswordSettings(onAuthFail: () -> Unit) {
    val scope = rememberCoroutineScope()
    var cur by remember { mutableStateOf("") }
    var nw by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedTextField(cur, { cur = it }, label = { Text("Current password") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
        OutlinedTextField(nw, { nw = it }, label = { Text("New password") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
        OutlinedTextField(again, { again = it }, label = { Text("Confirm new password") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
        if (msg.isNotEmpty()) Text(msg, color = if (msg == "Password changed.") Ok else Bad)
        MainButton(if (busy) "Changing..." else "Change password", enabled = !busy && cur.isNotEmpty() && nw.isNotEmpty()) {
            if (nw != again) { msg = "New passwords do not match."; return@MainButton }
            scope.launch {
                busy = true; msg = ""
                try { Api.changePassword(cur, nw); msg = "Password changed."; cur = ""; nw = ""; again = "" }
                catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = niceErr(e, "Could not change password.") }
                busy = false
            }
        }
    }
}

@Composable
private fun BlockedSettings(onAuthFail: () -> Unit) {
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<Pair<String, String>>?>(null) }
    var input by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf("") }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(reload) {
        items = try {
            val a = Api.blocked()
            (0 until a.length()).mapNotNull { a.optJSONObject(it) }.map { it.pick("id") to it.pick("name", "display_name", "email", "did", "value") }
        } catch (e: AuthException) { onAuthFail(); emptyList() } catch (e: Exception) { msg = niceErr(e, "Could not load blocked accounts."); emptyList() }
    }
    val list = items
    if (list == null) { Busy(); return }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedTextField(input, { input = it }, label = { Text("Email or DID to block") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        MainButton("Block", enabled = input.isNotBlank()) {
            scope.launch {
                msg = ""
                try { Api.block(input); input = ""; reload++ }
                catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = niceErr(e, "Could not block.") }
            }
        }
        if (msg.isNotEmpty()) Text(msg, color = Bad)
        if (list.isEmpty()) Text("You have not blocked anyone.", color = Muted)
        list.forEach { (id, label) ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(label.ifEmpty { id }, color = MT.fg, modifier = Modifier.weight(1f))
                TextButton(onClick = {
                    scope.launch { try { Api.unblock(id); reload++ } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = niceErr(e, "Could not unblock.") } }
                }) { Text("Unblock", color = MT.c(0xFFC4B5FD)) }
            }
        }
    }
}

@Composable
private fun InfoSettings(page: String) {
    val ctx = LocalContext.current
    Column(Modifier.fillMaxSize().padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        when (page) {
            "data" -> {
                Text("You can download a copy of your MILAN data from Settings on the MILAN website.", color = MT.fg, fontSize = 15.sp)
                MainButton("Open milanlife.in") { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://milanlife.in"))) }
            }
            "delete" -> {
                Text("To delete your account, email MILAN support from your registered email address. Our team will delete your account and your data.", color = MT.fg, fontSize = 15.sp)
                MainButton("Email support@milanlife.in") {
                    ctx.startActivity(Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:support@milanlife.in?subject=" + Uri.encode("Delete my MILAN account"))))
                }
            }
            else -> {
                Text("MILAN", color = MT.fg, fontSize = 26.sp, fontWeight = FontWeight.Bold)
                Text("Version " + BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")", color = Muted)
                Text("milanlife.in", color = MT.c(0xFFC4B5FD))
            }
        }
    }
}

@Composable
private fun ToggleRow(label: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = MT.fg, fontSize = 15.sp, modifier = Modifier.weight(1f))
        Switch(checked = on, onCheckedChange = onChange, colors = SwitchDefaults.colors(checkedTrackColor = Purple))
    }
}

private fun niceKey(k: String): String = k.replace(Regex("([a-z])([A-Z])"), "$1 $2").replace('_', ' ').lowercase().replaceFirstChar { it.uppercase() }

@Composable
private fun PrivacySettings(onAuthFail: () -> Unit) {
    val scope = rememberCoroutineScope()
    val keys = listOf("showInPeopleDiscovery" to "Show me in People", "showActivityStatus" to "Show when I am active", "searchableByEmail" to "Let people find me by email", "showPostsOnGoogle" to "Show my public posts on Google")
    var vals by remember { mutableStateOf<Map<String, Boolean>?>(null) }
    var msg by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        vals = try {
            val p = Api.settingsRaw().optJSONObject("privacy") ?: JSONObject()
            keys.associate { (k, _) -> k to p.optBoolean(k, k != "searchableByEmail" && k != "showPostsOnGoogle") } + ("profileLocked" to p.optBoolean("profileLocked", false))
        } catch (e: AuthException) { onAuthFail(); emptyMap() } catch (e: Exception) { msg = niceErr(e, "Could not load privacy settings."); emptyMap() }
    }
    val v = vals
    if (v == null) { Busy(); return }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
        /* MILAN-LOCK-PROFILE: lock or unlock the profile with one switch */
        val lk = v["profileLocked"] == true
        Row(Modifier.fillMaxWidth().padding(bottom = 14.dp).clip(RoundedCornerShape(16.dp)).background(if (lk) MT.c(0x2622C55E) else MT.c(0x14FFFFFF)).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(if (lk) "\uD83D\uDD12" else "\uD83D\uDD13", fontSize = 24.sp)
            Column(Modifier.weight(1f).padding(start = 12.dp, end = 8.dp)) {
                Text(if (lk) "Profile locked" else "Lock profile", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                Text(if (lk) "Only your friends can see your posts, reels, highlights, bio and links." else "Turn on so only your friends can see your posts, reels, highlights, bio and links.", color = MT.c(0x99FFFFFF), fontSize = 12.sp, modifier = Modifier.padding(top = 2.dp))
            }
            Switch(checked = lk, colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = Ok), onCheckedChange = { nv ->
                val before = vals ?: emptyMap()
                vals = before + ("profileLocked" to nv)
                scope.launch {
                    try { Api.savePrivacy(JSONObject().put("profileLocked", nv)); msg = if (nv) "Your profile is locked." else "Your profile is unlocked." }
                    catch (e: AuthException) { onAuthFail() } catch (e: Exception) { vals = before; msg = niceErr(e, "Could not save.") }
                }
            })
        }
        keys.forEach { (k, label) ->
            ProtectIpRow()
            FediRow()
            ToggleRow(label, v[k] == true) { nv ->
                val before = vals ?: emptyMap()
                vals = before + (k to nv)
                scope.launch {
                    try { Api.savePrivacy(JSONObject().put(k, nv)); msg = "Saved." }
                    catch (e: AuthException) { onAuthFail() } catch (e: Exception) { vals = before; msg = niceErr(e, "Could not save.") }
                }
            }
        }
        if (msg.isNotEmpty()) Text(msg, color = if (msg == "Saved." || msg.startsWith("Your profile is")) Ok else Bad, modifier = Modifier.padding(top = 10.dp))
    }
}

@Composable
private fun NotifSettings(onAuthFail: () -> Unit) {
    val scope = rememberCoroutineScope()
    var vals by remember { mutableStateOf<Map<String, Boolean>?>(null) }
    var msg by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        vals = try {
            val n = Api.settingsRaw().optJSONObject("notifications") ?: JSONObject()
            n.keys().asSequence().toList().sorted().associateWith { n.optBoolean(it) }
        } catch (e: AuthException) { onAuthFail(); emptyMap() } catch (e: Exception) { msg = niceErr(e, "Could not load notification settings."); emptyMap() }
    }
    val v = vals
    if (v == null) { Busy(); return }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
        if (v.isEmpty()) Text("Notification options appear here after you set them once in Settings on milanlife.in.", color = Muted)
        v.forEach { (k, on) ->
            ToggleRow(niceKey(k), on) { nv ->
                val before = vals ?: emptyMap()
                val next = before + (k to nv)
                vals = next
                scope.launch {
                    try { val o = JSONObject(); next.forEach { (kk, vv) -> o.put(kk, vv) }; Api.saveNotifs(o); msg = "Saved." }
                    catch (e: AuthException) { onAuthFail() } catch (e: Exception) { vals = before; msg = niceErr(e, "Could not save.") }
                }
            }
        }
        if (msg.isNotEmpty()) Text(msg, color = if (msg == "Saved.") Ok else Bad, modifier = Modifier.padding(top = 10.dp))
    }
}

/* MILAN-PROTECT-IP: Settings > Privacy toggle; calls are relayed through MILAN's TURN server so the other person never sees this phone's IP */
@Composable
private fun ProtectIpRow() {
    val ctx = LocalContext.current
    val p = remember { ctx.getSharedPreferences("milan_calls", Context.MODE_PRIVATE) }
    var on by remember { mutableStateOf(p.getBoolean("protect_ip", false)) }
    ToggleRow("Protect IP address in calls", on) { on = it; p.edit().putBoolean("protect_ip", it).apply() }
    Text("Calls are relayed through MILAN's server, so the other person cannot see your IP address or location. Calls stay end-to-end encrypted. Call quality may be slightly lower.",
        color = Muted, fontSize = 12.sp, modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp))
}

/* MILAN-FEDI: Settings > Privacy switch for the opt-in Fediverse bridge; off by default, only public text posts made after turning it on */
@Composable
private fun FediRow() {
    val scope = rememberCoroutineScope()
    var loaded by remember { mutableStateOf(false) }
    var on by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var address by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var followers by remember { mutableStateOf(0) }
    LaunchedEffect(Unit) {
        try {
            val j = Api.fediStatus()
            on = j.optBoolean("on"); address = j.optString("address"); followers = j.optInt("followers"); note = j.optString("blocked")
        } catch (e: Exception) { note = e.message ?: "Please sign in again." }
        loaded = true
    }
    ToggleRow("Share public posts to the Fediverse", on) { want ->
        if (busy || !loaded) return@ToggleRow
        busy = true
        scope.launch {
            try {
                val j = Api.fediSet(want)
                on = j.optBoolean("on"); if (j.has("address")) address = j.optString("address"); if (!on) followers = 0; note = ""
            } catch (e: Exception) { note = e.message ?: "Please sign in again." }
            busy = false
        }
    }
    val info = if (on) "People on Mastodon and other Fediverse apps can follow you at " + address + ". Only public text posts you share from now on go out. Photos, videos, private, friends and close friends posts never leave MILAN. Turning this off asks those servers to delete what was shared." + (if (followers > 0) " Fediverse followers: " + followers + "." else "")
        else "Let people on Mastodon and other Fediverse apps follow you" + (if (address.isNotEmpty()) " at " + address else "") + ". Only public text posts you share after turning this on. Off by default."
    Text(info, color = Muted, fontSize = 12.sp, modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = if (note.isEmpty()) 10.dp else 2.dp))
    if (note.isNotEmpty()) Text(note, color = MT.c(0xFFF87171), fontSize = 12.sp, modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp))
}

/* MILAN-SETTINGS-PLUS: Instagram-style settings home with search, and pages for the plus sections, saved live to /api/settings/plus */
private class SpItem(val key: String, val label: String, val icon: ImageVector, val value: String = "")
private class SpOpt(val key: String, val label: String, val sub: String, val choices: List<Pair<String, String>> = emptyList())
private val SP_WHO = listOf("everyone" to "Everyone", "following" to "People you follow", "noone" to "No one")
private val SP_UI = mapOf(
    "story" to listOf(
        SpOpt("replies", "Story replies", "Who can reply to your stories", listOf("everyone" to "Everyone", "following" to "People you follow", "off" to "Off")),
        SpOpt("allowResharing", "Allow resharing", "Let people share your posts and stories"),
        SpOpt("allowLocation", "Location on stories", "Add your location when you share a story")),
    "interactions" to listOf(
        SpOpt("tags", "Tags", "Who can tag you in posts", SP_WHO),
        SpOpt("mentions", "Mentions", "Who can mention you", SP_WHO),
        SpOpt("comments", "Comments", "Who can comment on your posts", listOf("everyone" to "Everyone", "following" to "People you follow", "off" to "Off")),
        SpOpt("allowDownloads", "Allow downloads", "Let people download your public posts")),
    "content" to listOf(
        SpOpt("hideLikeCounts", "Hide like and share counts", "Counts on posts in your feed stay hidden"),
        SpOpt("sensitive", "Sensitive content", "How much sensitive content you see", listOf("standard" to "Standard", "less" to "Less"))),
    "time" to listOf(
        SpOpt("dailyLimitMin", "Daily limit", "Remind you after this much time each day", listOf("0" to "Off", "15" to "15 minutes", "30" to "30 minutes", "45" to "45 minutes", "60" to "1 hour", "90" to "1.5 hours", "120" to "2 hours")),
        SpOpt("quietMode", "Quiet mode", "Mute notifications during quiet hours"),
        SpOpt("quietFrom", "Quiet from", "", listOf("20:00" to "8 PM", "21:00" to "9 PM", "22:00" to "10 PM", "23:00" to "11 PM", "00:00" to "12 AM")),
        SpOpt("quietTo", "Quiet until", "", listOf("05:00" to "5 AM", "06:00" to "6 AM", "07:00" to "7 AM", "08:00" to "8 AM", "09:00" to "9 AM"))),
    "media" to listOf(
        SpOpt("dataSaver", "Data saver", "Load lighter images and videos on mobile data"),
        SpOpt("highQualityUploads", "Upload at highest quality", "Uses more data when you post"),
        SpOpt("autoplay", "Autoplay videos", "", listOf("always" to "Always", "wifi" to "On Wi-Fi only", "never" to "Never")),
        SpOpt("captions", "Captions", "Show captions on videos when available"),
        SpOpt("reduceMotion", "Reduce motion", "Fewer animations across the app"),
        SpOpt("textSize", "Text size", "", listOf("default" to "Default", "small" to "Small", "large" to "Large"))))

private fun spTitle(page: String): String = when (page) {
    "plus:status" -> "Account status"; "plus:tv" -> "MILAN for TV"; "plus:acct" -> "Account type and tools"; "plus:dash" -> "Professional dashboard"; "plus:one" -> "MILAN One"; "plus:delete" -> "Delete account"; "plus:super" -> "Supervision"; "plus:time" -> "Time management"; "plus:story" -> "Story, sharing and location"
    "plus:interactions" -> "Tags, mentions and comments"; "plus:content" -> "Content preferences"; "plus:media" -> "App and media"
    "plus:hiddenWords", "plus:words" -> "Hidden words"; "plus:close" -> "Close Friends"; "plus:dwn:muted" -> "Muted"; "plus:dwn:restricted" -> "Restricted"; "plus:list:restricted" -> "Restricted"; "plus:list:muted" -> "Muted"; "plus:list:favorites" -> "Favorites"
    else -> "Settings"
}

@Composable
private fun SpRow(icon: ImageVector?, label: String, value: String = "", sub: String = "", onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onClick() }.padding(horizontal = 18.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) { MIcon(icon, contentDescription = null, tint = MT.c(0xFFC4B5FD), modifier = Modifier.size(22.dp)); Spacer(Modifier.width(16.dp)) }
        Column(Modifier.weight(1f)) {
            Text(label, color = Color.White, fontSize = 16.sp)
            if (sub.isNotEmpty()) Text(sub, color = MT.c(0x99FFFFFF), fontSize = 12.sp)
        }
        if (value.isNotEmpty()) Text(value, color = MT.c(0x99FFFFFF), fontSize = 14.sp, modifier = Modifier.padding(start = 8.dp))
        MIcon(Icons.Rounded.ChevronRight, contentDescription = null, tint = MT.c(0x66FFFFFF), modifier = Modifier.size(20.dp))
    }
}

@Composable
private fun SpSwitch(label: String, sub: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onChange(!on) }.padding(horizontal = 18.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(label, color = Color.White, fontSize = 16.sp)
            if (sub.isNotEmpty()) Text(sub, color = MT.c(0x99FFFFFF), fontSize = 12.sp)
        }
        Switch(checked = on, onCheckedChange = onChange, colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = Ok))
    }
}

@Composable
private fun SpHome(onLogout: () -> Unit, onAuthFail: () -> Unit, open: (String) -> Unit) {
    val ctx = LocalContext.current
    var q by remember { mutableStateOf("") }
    var info by remember { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(Unit) { try { info = Api.settingsPlus() } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { } }
    var priv by remember { mutableStateOf<JSONObject?>(null) }
    var closeN by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        try { priv = Api.spPriv() } catch (e: Exception) { }
        try { closeN = (Api.spClose().optJSONArray("dids")?.length() ?: 0).takeIf { it > 0 }?.toString() ?: "" } catch (e: Exception) { }
    }
    fun dcnt(n: String): String = spDids(priv?.optJSONArray(n)).size.takeIf { it > 0 }?.toString() ?: ""
    val pr = info?.optJSONObject("privacy"); val lists = info?.optJSONObject("plus")?.optJSONObject("lists")
    fun cnt(n: String): String = lists?.optJSONArray(n)?.length()?.takeIf { it > 0 }?.toString() ?: ""
    val vis = when (pr?.optString("profileVisibility")) { "private" -> "Private"; "connections" -> "Connections"; "public" -> "Public"; else -> "" }
    val blocked = info?.optInt("blockedCount", 0)?.takeIf { it > 0 }?.toString() ?: ""
    val groups = listOf(
        "Your account" to listOf(SpItem("account", "Account", Icons.Rounded.AccountCircle), SpItem("password", "Password and security", Icons.Rounded.Key), SpItem("plus:status", "Account status", Icons.Rounded.VerifiedUser)),
        "How you use MILAN" to listOf(SpItem("notif", "Notifications", Icons.Rounded.Notifications), SpItem("plus:time", "Time management", Icons.Rounded.Timer), SpItem("plus:tv", "MILAN for TV", Icons.Rounded.Tv), SpItem("plus:acct", "Account type and tools", Icons.Rounded.Work), SpItem("plus:dash", "Professional dashboard", Icons.Rounded.Insights), SpItem("plus:one", "MILAN One", Icons.Rounded.Devices), SpItem("plus:super", "Supervision", Icons.Rounded.FamilyRestroom), SpItem("plus:delete", "Delete account", Icons.Rounded.DeleteForever)),
        "Who can see your content" to listOf(SpItem("privacy", "Profile privacy and activity status", Icons.Rounded.Lock, vis), SpItem("plus:close", "Close Friends", Icons.Rounded.Stars, closeN), SpItem("plus:story", "Story, sharing and location", Icons.Rounded.AutoStories), SpItem("blocked", "Blocked", Icons.Rounded.Block, blocked)),
        "How others can interact with you" to listOf(SpItem("privacy", "Messages and friend requests", Icons.Rounded.Chat), SpItem("plus:interactions", "Tags, mentions and comments", Icons.Rounded.AlternateEmail), SpItem("plus:dwn:restricted", "Restricted", Icons.Rounded.PersonOff, dcnt("restricted")), SpItem("plus:words", "Hidden words", Icons.Rounded.TextFields)),
        "What you see" to listOf(SpItem("plus:list:favorites", "Favorites", Icons.Rounded.Star, cnt("favorites")), SpItem("plus:dwn:muted", "Muted", Icons.Rounded.NotificationsOff, dcnt("muted")), SpItem("plus:content", "Content preferences and like counts", Icons.Rounded.Tune)),
        "Your app and media" to listOf(SpItem("sys:perm", "Device permissions", Icons.Rounded.Smartphone), SpItem("data", "Download your data", Icons.Rounded.Download), SpItem("plus:media", "Accessibility, data usage and media quality", Icons.Rounded.DataUsage), SpItem("account", "Language", Icons.Rounded.Language)),
        "More info and support" to listOf(SpItem("sys:help", "Help", Icons.Rounded.HelpOutline), SpItem("sys:privacy", "Privacy Center", Icons.Rounded.Shield), SpItem("about", "About MILAN", Icons.Rounded.Info), SpItem("delete", "Delete account", Icons.Rounded.DeleteForever)))
    fun go(k: String) {
        when (k) {
            "sys:perm" -> { runCatching { ctx.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
            "sys:help" -> { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://milanlife.in/contact")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
            "sys:privacy" -> { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://milanlife.in/privacy")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
            else -> { open(k) }
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 28.dp)) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 6.dp).fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(MT.c(0x14FFFFFF)).padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            MIcon(Icons.Rounded.Search, contentDescription = null, tint = MT.c(0x99FFFFFF), modifier = Modifier.size(20.dp))
            TextField(value = q, onValueChange = { q = it }, placeholder = { Text("Search", color = MT.c(0x66FFFFFF)) }, singleLine = true, modifier = Modifier.weight(1f),
                colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent, focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, focusedTextColor = Color.White, unfocusedTextColor = Color.White, cursorColor = Ok))
        }
        val qq = q.trim()
        var any = false
        groups.forEach { (g, items) ->
            val shown = items.filter { qq.isEmpty() || it.label.contains(qq, true) || g.contains(qq, true) }
            if (shown.isNotEmpty()) {
                any = true
                Text(g, color = MT.c(0x99FFFFFF), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 20.dp, top = 18.dp, bottom = 2.dp))
                shown.forEach { item -> SpRow(item.icon, item.label, item.value) { go(item.key) } }
            }
        }
        if (!any) Text("No settings match \"" + qq + "\".", color = MT.c(0x99FFFFFF), fontSize = 14.sp, modifier = Modifier.padding(20.dp))
        if (qq.isEmpty()) {
            Spacer(Modifier.height(10.dp))
            ProtectIpRow()
            FediRow()
            SettingRow(Icons.Rounded.Logout, "Log out", danger = true) { onLogout() }
        }
    }
}

@Composable
private fun SpPage(page: String, onAuthFail: () -> Unit) {
    when {
        page == "status" -> SpStatus(onAuthFail)
        page == "tv" -> SpTv(onAuthFail)
        page == "acct" -> SpAcct(onAuthFail)
        page == "dash" -> SpDash(onAuthFail)
        page == "one" -> SpOne(onAuthFail)
        page == "delete" -> SpDelete(onAuthFail)
        page == "super" -> SpSuper(onAuthFail)
        page.startsWith("list:") -> SpList(page.removePrefix("list:"), onAuthFail)
        page == "hiddenWords" || page == "words" -> SpWords(onAuthFail)
        page == "close" -> SpClose(onAuthFail)
        page.startsWith("dwn:") -> SpDwnList(page.removePrefix("dwn:"), onAuthFail)
        else -> SpSection(page, onAuthFail)
    }
}

@Composable
private fun SpSection(sec: String, onAuthFail: () -> Unit) {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var pick by remember { mutableStateOf<SpOpt?>(null) }
    LaunchedEffect(sec) { try { data = Api.settingsPlus().optJSONObject("plus")?.optJSONObject(sec) ?: JSONObject() } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { data = JSONObject() } }
    val d = data ?: run { Busy(); return }
    fun put(k: String, v: Any) {
        val before = d
        data = JSONObject(d.toString()).put(k, v)
        scope.launch {
            try { data = Api.savePlus(sec, JSONObject().put(k, v)).optJSONObject(sec) ?: data; if (sec == "content" && k == "hideLikeCounts" && v is Boolean) SpView.hideCounts = v; if (sec == "time" && k == "dailyLimitMin") SpView.dailyLimit = v.toString().toIntOrNull() ?: SpView.dailyLimit; if (sec == "media" && k == "textSize") SpView.textScale = SpView.scaleOf(v.toString()); if (sec == "media" && k == "autoplay") SpView.autoplay = v.toString(); if (sec == "media" && k == "dataSaver" && v is Boolean) SpView.dataSaver = v; if (sec == "media" && k == "reduceMotion" && v is Boolean) SpView.reduceMotion = v }
            catch (e: AuthException) { onAuthFail() }
            catch (e: Exception) { data = before; android.widget.Toast.makeText(ctx, e.message ?: "Could not save.", android.widget.Toast.LENGTH_SHORT).show() }
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
        (SP_UI[sec] ?: emptyList()).forEach { o ->
            if (o.choices.isEmpty()) SpSwitch(o.label, o.sub, d.optBoolean(o.key)) { v -> put(o.key, v) }
            else SpRow(null, o.label, o.choices.firstOrNull { it.first == d.optString(o.key) }?.second ?: "", o.sub) { pick = o }
        }
        Text("Changes are saved to your MILAN account right away.", color = MT.c(0x66FFFFFF), fontSize = 12.sp, modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp))
    }
    val o = pick
    if (o != null) AlertDialog(onDismissRequest = { pick = null }, title = { Text(o.label) },
        text = { Column { o.choices.forEach { (v, l) ->
            Row(Modifier.fillMaxWidth().clickable { pick = null; put(o.key, v) }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = d.optString(o.key) == v, onClick = { pick = null; put(o.key, v) })
                Text(l, modifier = Modifier.padding(start = 6.dp))
            } } } },
        confirmButton = { TextButton(onClick = { pick = null }) { Text("Close") } })
}

@Composable
private fun SpHidden(onAuthFail: () -> Unit) {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var word by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { try { data = Api.settingsPlus().optJSONObject("plus")?.optJSONObject("hiddenWords") ?: JSONObject() } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { data = JSONObject() } }
    val d = data ?: run { Busy(); return }
    fun put(k: String, v: Any) {
        val before = d
        data = JSONObject(d.toString()).put(k, v)
        scope.launch {
            try { data = Api.savePlus("hiddenWords", JSONObject().put(k, v)).optJSONObject("hiddenWords") ?: data }
            catch (e: AuthException) { onAuthFail() }
            catch (e: Exception) { data = before; android.widget.Toast.makeText(ctx, e.message ?: "Could not save.", android.widget.Toast.LENGTH_SHORT).show() }
        }
    }
    val arr = d.optJSONArray("words") ?: org.json.JSONArray()
    val words = (0 until arr.length()).map { arr.optString(it) }.filter { it.isNotEmpty() }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
        SpSwitch("Hide offensive comments", "Comments that look offensive are hidden from your posts", d.optBoolean("filterOffensive", true)) { v -> put("filterOffensive", v) }
        SpSwitch("Apply to message requests", "Message requests with these words are moved out of your inbox", d.optBoolean("applyToMessages", true)) { v -> put("applyToMessages", v) }
        Text("Custom words and phrases", color = MT.c(0x99FFFFFF), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 18.dp, top = 18.dp, bottom = 6.dp))
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(value = word, onValueChange = { word = it.take(40) }, singleLine = true, label = { Text("Add a word or phrase") }, modifier = Modifier.weight(1f),
                colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Ok, unfocusedBorderColor = MT.c(0x33FFFFFF), focusedLabelColor = Ok, unfocusedLabelColor = MT.c(0x99FFFFFF), cursorColor = Ok))
            TextButton(onClick = { val w = word.trim().lowercase(); if (w.isNotEmpty() && w !in words) { put("words", org.json.JSONArray(words + w)); word = "" } }) { Text("Add", color = Ok, fontWeight = FontWeight.Bold) }
        }
        if (words.isEmpty()) Text("No custom words yet.", color = MT.c(0x66FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(18.dp))
        words.forEach { w ->
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(w, color = Color.White, fontSize = 15.sp, modifier = Modifier.weight(1f))
                IconButton(onClick = { put("words", org.json.JSONArray(words - w)) }) { MIcon(Icons.Rounded.Close, contentDescription = "Remove", tint = MT.c(0x99FFFFFF), modifier = Modifier.size(20.dp)) }
            }
        }
    }
}

@Composable
private fun SpList(name: String, onAuthFail: () -> Unit) {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf<org.json.JSONArray?>(null) }
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(name) { try { list = Api.settingsPlus().optJSONObject("plus")?.optJSONObject("lists")?.optJSONArray(name) ?: org.json.JSONArray() } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { list = org.json.JSONArray() } }
    val l = list ?: run { Busy(); return }
    val about = when (name) {
        "restricted" -> "Restricted people can still see your posts, but their new comments are visible only to them, and their messages stay out of your main inbox. They are not told."
        "muted" -> "You will not see posts or stories from muted accounts. They are not told, and you can unmute them any time."
        else -> "Posts from your favorites appear higher in your feed. Nobody is told when you add them."
    }
    fun act(block: suspend () -> org.json.JSONArray) {
        busy = true
        scope.launch {
            try { list = block() } catch (e: AuthException) { onAuthFail() }
            catch (e: Exception) { android.widget.Toast.makeText(ctx, e.message ?: "Something went wrong.", android.widget.Toast.LENGTH_SHORT).show() }
            busy = false
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
        Text(about, color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp))
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(value = input, onValueChange = { input = it }, singleLine = true, label = { Text("DID or email") }, modifier = Modifier.weight(1f),
                colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Ok, unfocusedBorderColor = MT.c(0x33FFFFFF), focusedLabelColor = Ok, unfocusedLabelColor = MT.c(0x99FFFFFF), cursorColor = Ok))
            TextButton(enabled = !busy && input.isNotBlank(), onClick = { val v = input; act { val r = Api.plusAdd(name, v); input = ""; r } }) { Text("Add", color = Ok, fontWeight = FontWeight.Bold) }
        }
        if (l.length() == 0) Text("Nobody here yet.", color = MT.c(0x66FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(18.dp))
        for (i in 0 until l.length()) {
            val it = l.optJSONObject(i) ?: continue
            val key = it.optString("did").ifEmpty { it.optString("email") }
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(36.dp).clip(RoundedCornerShape(18.dp)).background(MT.c(0x2634D399)), contentAlignment = Alignment.Center) { Text(key.removePrefix("did:milan:").take(1).uppercase(), color = Color.White, fontWeight = FontWeight.Bold) }
                Text(key, color = Color.White, fontSize = 14.sp, maxLines = 1, modifier = Modifier.weight(1f).padding(start = 12.dp))
                IconButton(enabled = !busy, onClick = { act { Api.plusRemove(name, key) } }) { MIcon(Icons.Rounded.Close, contentDescription = "Remove", tint = MT.c(0x99FFFFFF), modifier = Modifier.size(20.dp)) }
            }
        }
    }
}

@Composable
private fun SpStatus(onAuthFail: () -> Unit) {
    var st by remember { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(Unit) { try { st = Api.settingsPlus().optJSONObject("accountStatus") ?: JSONObject() } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { st = JSONObject() } }
    val s = st ?: run { Busy(); return }
    val good = s.optString("standing", "good") == "good"
    Column(Modifier.fillMaxSize().padding(18.dp)) {
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(if (good) MT.c(0x1A34D399) else MT.c(0x1AF87171)).border(1.dp, if (good) MT.c(0x4434D399) else MT.c(0x44F87171), RoundedCornerShape(18.dp)).padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            MIcon(Icons.Rounded.VerifiedUser, contentDescription = null, tint = if (good) Ok else Bad, modifier = Modifier.size(28.dp))
            Column(Modifier.padding(start = 14.dp)) {
                Text(if (good) "Your account is in good standing" else "Your account has restrictions", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                Text(s.optString("message", "There are no restrictions on your account."), color = MT.c(0x99FFFFFF), fontSize = 13.sp)
            }
        }
    }
}

/* MILAN-SETTINGS-STEP4: Close Friends, and Muted / Restricted / Hidden words on the DWN privacy controls (/api/privacy-controls) */
private val SP_DID = Regex("^did:milan:[0-9a-f]{32}$")
private fun spDids(a: org.json.JSONArray?): List<Pair<String, String>> {
    if (a == null) return emptyList()
    return (0 until a.length()).mapNotNull { i ->
        val o = a.optJSONObject(i)
        if (o != null) { val d = o.optString("did"); if (d.isEmpty()) null else d to o.optString("name") }
        else { val s = a.optString(i); if (s.startsWith("did:")) s to "" else null }
    }
}
private fun spWordsOf(o: JSONObject): List<String> {
    val a = o.optJSONArray("words") ?: return emptyList()
    return (0 until a.length()).mapNotNull { i -> val j = a.optJSONObject(i); val s = if (j != null) j.optString("word").ifEmpty { j.optString("text") } else a.optString(i); s.trim().ifEmpty { null } }
}

@Composable
private fun SpPerson(did: String, name: String, trailing: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(38.dp).clip(RoundedCornerShape(19.dp)).background(MT.c(0x2634D399)), contentAlignment = Alignment.Center) {
            Text(name.ifBlank { "M" }.take(1).uppercase(), color = Color.White, fontWeight = FontWeight.Bold)
        }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(name.ifBlank { "MILAN user" }, color = Color.White, fontSize = 15.sp, maxLines = 1)
            Text(did, color = MT.c(0x80FFFFFF), fontSize = 11.sp, maxLines = 1)
        }
        trailing()
    }
}

@Composable
private fun SpClose(onAuthFail: () -> Unit) {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { try { data = Api.spClose() } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { data = JSONObject() } }
    val d = data ?: run { Busy(); return }
    val fr = d.optJSONArray("friends") ?: org.json.JSONArray()
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
        Text("Stories you share to Close Friends are seen only by people on this list. Only your friends can be added, and nobody is told.", color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp))
        if (fr.length() == 0) Text("You have no friends on MILAN yet. Connect with people to build your Close Friends list.", color = MT.c(0x66FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(18.dp))
        for (i in 0 until fr.length()) {
            val f = fr.optJSONObject(i) ?: continue
            val did = f.optString("did"); val on = f.optBoolean("close")
            SpPerson(did, f.optString("name")) {
                Switch(checked = on, enabled = !busy, onCheckedChange = { v ->
                    busy = true
                    scope.launch {
                        try { Api.spCloseSet(did, v); data = Api.spClose() }
                        catch (e: AuthException) { onAuthFail() }
                        catch (e: Exception) { android.widget.Toast.makeText(ctx, e.message ?: "Could not update Close Friends.", android.widget.Toast.LENGTH_SHORT).show() }
                        busy = false
                    }
                }, colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = Ok))
            }
        }
    }
}

@Composable
private fun SpDwnList(kind: String, onAuthFail: () -> Unit) {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<Pair<String, String>>?>(null) }
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(kind) { try { items = spDids(Api.spPriv().optJSONArray(kind)) } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { items = emptyList() } }
    val l = items ?: run { Busy(); return }
    val on = if (kind == "muted") "mute" else "restrict"
    val off = if (kind == "muted") "unmute" else "unrestrict"
    fun act(action: String, did: String) {
        busy = true
        scope.launch {
            try { Api.spPrivAct(action, did); items = spDids(Api.spPriv().optJSONArray(kind)); if (action == on) input = "" }
            catch (e: AuthException) { onAuthFail() }
            catch (e: Exception) { android.widget.Toast.makeText(ctx, e.message ?: "Something went wrong.", android.widget.Toast.LENGTH_SHORT).show() }
            busy = false
        }
    }
    val about = if (kind == "muted") "Posts from muted accounts are left out of your feed. Saved in your own DWN space, and they are not told."
        else "Restricted people are limited in how they can interact with you. Saved in your own DWN space, and they are not told."
    val valid = SP_DID.matches(input.trim())
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
        Text(about, color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp))
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(value = input, onValueChange = { input = it }, singleLine = true, label = { Text("MILAN DID (did:milan:...)") }, modifier = Modifier.weight(1f),
                colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Ok, unfocusedBorderColor = MT.c(0x33FFFFFF), focusedLabelColor = Ok, unfocusedLabelColor = MT.c(0x99FFFFFF), cursorColor = Ok))
            TextButton(enabled = !busy && valid, onClick = { act(on, input.trim()) }) { Text("Add", color = if (valid) Ok else MT.c(0x55FFFFFF), fontWeight = FontWeight.Bold) }
        }
        if (l.isEmpty()) Text("Nobody here yet.", color = MT.c(0x66FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(18.dp))
        l.forEach { (did, name) ->
            SpPerson(did, name) { IconButton(enabled = !busy, onClick = { act(off, did) }) { MIcon(Icons.Rounded.Close, contentDescription = "Remove", tint = MT.c(0x99FFFFFF), modifier = Modifier.size(20.dp)) } }
        }
    }
}

@Composable
private fun SpWords(onAuthFail: () -> Unit) {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    var sw by remember { mutableStateOf<JSONObject?>(null) }
    var words by remember { mutableStateOf<List<String>?>(null) }
    var word by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        try { sw = Api.settingsPlus().optJSONObject("plus")?.optJSONObject("hiddenWords") ?: JSONObject(); words = spWordsOf(Api.spPriv()) }
        catch (e: AuthException) { onAuthFail() }
        catch (e: Exception) { if (sw == null) sw = JSONObject(); if (words == null) words = emptyList() }
    }
    val s = sw; val w = words
    if (s == null || w == null) { Busy(); return }
    fun toast(e: Exception) { android.widget.Toast.makeText(ctx, e.message ?: "Could not save.", android.widget.Toast.LENGTH_SHORT).show() }
    fun putSw(k: String, v: Boolean) {
        val before = s; sw = JSONObject(s.toString()).put(k, v)
        scope.launch { try { Api.savePlus("hiddenWords", JSONObject().put(k, v)) } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { sw = before; toast(e) } }
    }
    fun putWords(n: List<String>) {
        val before = w; words = n
        scope.launch { try { Api.spPrivWords(n) } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { words = before; toast(e) } }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
        SpSwitch("Hide offensive comments", "Comments that look offensive are hidden from your posts", s.optBoolean("filterOffensive", true)) { v -> putSw("filterOffensive", v) }
        SpSwitch("Apply to message requests", "Message requests with your hidden words are moved out of your inbox", s.optBoolean("applyToMessages", true)) { v -> putSw("applyToMessages", v) }
        Text("Custom words and phrases", color = MT.c(0x99FFFFFF), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 18.dp, top = 18.dp))
        Text("Saved in your own DWN space, up to 100 words.", color = MT.c(0x66FFFFFF), fontSize = 12.sp, modifier = Modifier.padding(start = 18.dp, bottom = 6.dp))
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(value = word, onValueChange = { word = it.take(30) }, singleLine = true, label = { Text("Add a word or phrase") }, modifier = Modifier.weight(1f),
                colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Ok, unfocusedBorderColor = MT.c(0x33FFFFFF), focusedLabelColor = Ok, unfocusedLabelColor = MT.c(0x99FFFFFF), cursorColor = Ok))
            TextButton(onClick = { val x = word.trim().lowercase(); if (x.isNotEmpty() && x !in w && w.size < 100) { putWords(w + x); word = "" } }) { Text("Add", color = Ok, fontWeight = FontWeight.Bold) }
        }
        if (w.isEmpty()) Text("No custom words yet.", color = MT.c(0x66FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(18.dp))
        w.forEach { x ->
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(x, color = Color.White, fontSize = 15.sp, modifier = Modifier.weight(1f))
                IconButton(onClick = { putWords(w - x) }) { MIcon(Icons.Rounded.Close, contentDescription = "Remove", tint = MT.c(0x99FFFFFF), modifier = Modifier.size(20.dp)) }
            }
        }
    }
}

/* MILAN-SETTINGS-VIEW: "what you see" settings that the whole app reads */
object SpView {
    var hideCounts by mutableStateOf(false)
    var dailyLimit by mutableIntStateOf(0)
    var textScale by mutableFloatStateOf(1f)
    var autoplay by mutableStateOf("always")
    var dataSaver by mutableStateOf(false)
    var reduceMotion by mutableStateOf(false)
    fun autoOk(ctx: Context): Boolean {
        if (autoplay == "never") return false
        val metered = runCatching { (ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager).isActiveNetworkMetered }.getOrDefault(true)
        if (autoplay == "wifi" && metered) return false
        if (dataSaver && metered) return false
        return true
    }
    fun scaleOf(v: String): Float = when (v) { "small" -> 0.9f; "large" -> 1.15f; else -> 1f }
    suspend fun load() {
        val p = Api.settingsPlus().optJSONObject("plus")
        hideCounts = p?.optJSONObject("content")?.optBoolean("hideLikeCounts") == true
        val t = p?.optJSONObject("time")
        dailyLimit = t?.optInt("dailyLimitMin") ?: 0
        textScale = scaleOf(p?.optJSONObject("media")?.optString("textSize") ?: "default")
        val md = p?.optJSONObject("media")
        autoplay = md?.optString("autoplay")?.ifEmpty { "always" } ?: "always"
        dataSaver = md?.optBoolean("dataSaver") == true
        reduceMotion = md?.optBoolean("reduceMotion") == true
        val tz = java.util.TimeZone.getDefault().id
        if (t != null && t.optString("tz") != tz) runCatching { Api.savePlus("time", JSONObject().put("tz", tz)) }
    }
}

/* MILAN-TIME-GUARD: counts minutes while MILAN is on screen and reminds once a day when the daily limit is reached */
@Composable
fun SpTimeGuard() {
    val ctx = LocalContext.current
    val owner = androidx.compose.ui.platform.LocalLifecycleOwner.current
    var show by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        val prefs = ctx.getSharedPreferences("milan_time", Context.MODE_PRIVATE)
        while (true) {
            kotlinx.coroutines.delay(60_000)
            if (!owner.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) continue
            val day = java.text.SimpleDateFormat("yyyyMMdd", java.util.Locale.US).format(java.util.Date())
            val used = prefs.getInt("m_" + day, 0) + 1
            prefs.edit().putInt("m_" + day, used).apply()
            val lim = SpView.dailyLimit
            if (lim > 0 && used >= lim && prefs.getString("shown", "") != day) { prefs.edit().putString("shown", day).apply(); show = true }
        }
    }
    if (show) AlertDialog(onDismissRequest = { show = false },
        title = { Text("Daily limit reached") },
        text = { Text("You have used MILAN for " + SpView.dailyLimit + " minutes today, the limit you set. You can change it in Settings, Time management.") },
        confirmButton = { TextButton(onClick = { show = false }) { Text("OK") } })
}

/* MILAN-TV-LOGIN: approve the code shown on your TV */
@Composable
private fun SpTv(onAuthFail: () -> Unit) {
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf("") }
    var ok by remember { mutableStateOf(false) }
    val ready = code.count { it.isLetterOrDigit() } == 6
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 8.dp)) {
        Text("Watch MILAN on your TV", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text("MILAN runs on any TV with a web browser: smart TVs, Android TV, Google TV and Fire TV. Nothing to install. Videos, reels and photos from your feed appear in big rows that you move through with the remote.", color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp, bottom = 16.dp))
        Text("Set it up", color = MT.c(0xFFC4B5FD), fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        Text("1. On your TV, open the web browser and go to milanlife.in/tv\n2. MILAN TV shows a 6-character code on the screen.\n3. Enter that code here and tap Approve. MILAN opens on your TV in a few seconds.\n\nHave the MILAN Android TV app? Open it and you will see the same code.", color = Color.White, fontSize = 14.sp, lineHeight = 21.sp, modifier = Modifier.padding(top = 6.dp, bottom = 18.dp))
        OutlinedTextField(value = code, onValueChange = { v -> code = v.uppercase().filter { it.isLetterOrDigit() || it == '-' }.take(7); msg = "" }, singleLine = true, label = { Text("Code on your TV") }, modifier = Modifier.fillMaxWidth(),
            colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Ok, unfocusedBorderColor = MT.c(0x33FFFFFF), focusedLabelColor = Ok, unfocusedLabelColor = MT.c(0x99FFFFFF), cursorColor = Ok))
        Spacer(Modifier.height(12.dp))
        Button(enabled = !busy && ready, modifier = Modifier.fillMaxWidth(), onClick = {
            busy = true; msg = ""
            scope.launch {
                try { msg = Api.tvApprove(code).ifEmpty { "Your TV is now signed in." }; ok = true; code = "" }
                catch (e: AuthException) { onAuthFail() }
                catch (e: Exception) { msg = e.message ?: "Could not approve the TV."; ok = false }
                busy = false
            }
        }) { Text(if (busy) "Approving..." else "Approve") }
        if (msg.isNotEmpty()) Text(msg, color = if (ok) Ok else Bad, fontSize = 14.sp, modifier = Modifier.padding(top = 10.dp))
        Text("Only approve a code that is showing on your own TV. The TV gets its own sign-in.", color = MT.c(0x66FFFFFF), fontSize = 12.sp, modifier = Modifier.padding(top = 18.dp))
    }
}

/* MILAN-PRO-DASH: Account type and tools */
@Composable
private fun SpAcct(onAuthFail: () -> Unit) {
    val scope = rememberCoroutineScope()
    var loaded by remember { mutableStateOf(false) }
    var t by remember { mutableStateOf("") }
    var c by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf("") }
    var ok by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        try { val x = ProfileExt.load(null); t = x.proType; c = x.proCategory; loaded = true }
        catch (e: AuthException) { onAuthFail() }
        catch (e: Exception) { msg = "Could not load your account. Check the internet and open this page again."; ok = false }
    }
    val types = listOf(
        Triple("", "Personal", "For friends and family. Your profile shows no category."),
        Triple("creator", "Creator", "For artists, public figures and makers. A category shows on your profile."),
        Triple("business", "Business", "For shops, brands and services. A category shows on your profile.")
    )
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 8.dp)) {
        Text("Account type", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text("Choose how your profile works. You can switch back at any time, and nothing you posted changes.", color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp, bottom = 16.dp))
        types.forEach { (k, name, info) ->
            val on = t == k
            Row(Modifier.fillMaxWidth().padding(bottom = 10.dp).clip(RoundedCornerShape(16.dp)).background(if (on) MT.c(0x2622C55E) else MT.c(0x14FFFFFF)).clickable(enabled = loaded && !busy) { t = k; msg = "" }.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(name, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                    Text(info, color = MT.c(0x99FFFFFF), fontSize = 12.sp, modifier = Modifier.padding(top = 2.dp))
                }
                Box(Modifier.padding(start = 12.dp).size(20.dp).clip(CircleShape).background(if (on) Ok else MT.c(0x33FFFFFF)))
            }
        }
        if (t.isNotEmpty()) {
            OutlinedTextField(value = c, onValueChange = { v -> c = v.take(40); msg = "" }, singleLine = true, label = { Text("Category, for example Artist or Shop") }, modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Ok, unfocusedBorderColor = MT.c(0x33FFFFFF), focusedLabelColor = Ok, unfocusedLabelColor = MT.c(0x99FFFFFF), cursorColor = Ok))
        }
        Spacer(Modifier.height(14.dp))
        Button(enabled = loaded && !busy, modifier = Modifier.fillMaxWidth(), onClick = {
            busy = true; msg = ""
            scope.launch {
                try {
                    val fresh = ProfileExt.load(null)
                    Api.saveProfileExt(fresh.copy(proType = t, proCategory = if (t.isEmpty()) "" else c.trim()).toJson())
                    msg = if (t.isEmpty()) "You are back on a personal account." else "Saved. Your profile is now a " + t + " account."
                    ok = true
                } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = e.message ?: "Could not save."; ok = false }
                busy = false
            }
        }) { Text(if (busy) "Saving..." else "Save") }
        if (msg.isNotEmpty()) Text(msg, color = if (ok) Ok else Bad, fontSize = 14.sp, modifier = Modifier.padding(top = 10.dp))
        Text("Tools", color = MT.c(0xFFC4B5FD), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 22.dp))
        Text("Professional dashboard: views, viewers and follower growth, in Settings.\nBest time to post and Audience: inside the dashboard.\nCategory: shows under your name on your profile.", color = Color.White, fontSize = 14.sp, lineHeight = 21.sp, modifier = Modifier.padding(top = 6.dp))
    }
}

private fun dashFmt(n: Int): String = when { n >= 1_000_000 -> "%.1fM".format(n / 1_000_000.0); n >= 1000 -> "%.1fK".format(n / 1000.0); else -> n.toString() }

@Composable
private fun DashCard(title: String, value: Int, sub: String, m: Modifier) {
    Column(m.clip(RoundedCornerShape(16.dp)).background(MT.c(0x14FFFFFF)).padding(14.dp)) {
        Text(title, color = MT.c(0x99FFFFFF), fontSize = 12.sp)
        Text(dashFmt(value), color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 4.dp))
        if (sub.isNotEmpty()) Text(sub, color = MT.c(0x80FFFFFF), fontSize = 11.sp, modifier = Modifier.padding(top = 2.dp))
    }
}

/* MILAN-PRO-DASH: Professional dashboard */
@Composable
private fun SpDash(onAuthFail: () -> Unit) {
    var d by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf("") }
    var sheet by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        try { d = Api.proDash() } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { err = e.message ?: "Could not load your dashboard." }
    }
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 8.dp)) {
            val o = d
            if (o == null) {
                Text(if (err.isNotEmpty()) err else "Loading your dashboard...", color = if (err.isNotEmpty()) Bad else MT.c(0x99FFFFFF), fontSize = 14.sp)
            } else {
                val pt = o.optString("proType"); val pc = o.optString("proCategory")
                val v = o.optJSONObject("views") ?: JSONObject()
                val f = o.optJSONObject("followers") ?: JSONObject()
                val v30 = v.optInt("d30"); val p30 = v.optInt("prev30")
                val ch = if (p30 > 0) (v30 - p30) * 100 / p30 else 0
                Text((if (pt.isEmpty()) "Personal account" else pt.replaceFirstChar { it.uppercase() } + " account") + (if (pc.isEmpty()) "" else "  \u00b7  " + pc), color = MT.c(0xFFC4B5FD), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                Text("Last 30 days", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 4.dp, bottom = 12.dp))
                if (pt.isEmpty()) Text("Switch to a creator or business account in Account type and tools to show a category on your profile.", color = MT.c(0x99FFFFFF), fontSize = 12.sp, modifier = Modifier.padding(bottom = 12.dp))
                Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    DashCard("Views", v30, if (p30 > 0) (if (ch >= 0) "+$ch%" else "$ch%") + " vs the 30 days before" else "Views of your posts", Modifier.weight(1f))
                    DashCard("Viewers", v.optInt("viewers30"), "Different people", Modifier.weight(1f))
                }
                Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    DashCard("Views today", v.optInt("today"), "", Modifier.weight(1f))
                    DashCard("Views, 7 days", v.optInt("d7"), "All time: " + dashFmt(v.optInt("total")), Modifier.weight(1f))
                }
                Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    DashCard("Followers", f.optInt("total"), "Following " + dashFmt(f.optInt("following")), Modifier.weight(1f))
                    DashCard("New followers", f.optInt("new30"), dashFmt(f.optInt("new7")) + " in the last 7 days", Modifier.weight(1f))
                }
                val days = o.optJSONArray("daily") ?: JSONArray()
                var mx = 1
                for (i in 0 until days.length()) mx = maxOf(mx, days.optJSONObject(i)?.optInt("n") ?: 0)
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(MT.c(0x14FFFFFF)).padding(14.dp)) {
                    Text("Views, last 14 days", color = MT.c(0x99FFFFFF), fontSize = 12.sp)
                    Row(Modifier.fillMaxWidth().height(110.dp).padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.Bottom) {
                        for (i in 0 until days.length()) {
                            val n = days.optJSONObject(i)?.optInt("n") ?: 0
                            Box(Modifier.weight(1f).fillMaxHeight(0.06f + 0.94f * n / mx).clip(RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp)).background(if (n > 0) Ok else MT.c(0x22FFFFFF)))
                        }
                    }
                    Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
                        Text(if (days.length() > 0) days.optJSONObject(0)?.optString("d").orEmpty() else "", color = MT.c(0x66FFFFFF), fontSize = 11.sp, modifier = Modifier.weight(1f))
                        Text("Today", color = MT.c(0x66FFFFFF), fontSize = 11.sp)
                    }
                }
                Row(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(onClick = { sheet = "Best Time" }, modifier = Modifier.weight(1f)) { Text("Best time to post") }
                    Button(onClick = { sheet = "Audience" }, modifier = Modifier.weight(1f)) { Text("Audience") }
                }
                Text("Views are counted each time someone opens one of your posts. Your own views are included in the totals.", color = MT.c(0x66FFFFFF), fontSize = 12.sp, modifier = Modifier.padding(top = 16.dp, bottom = 24.dp))
            }
        }
        if (sheet.isNotEmpty()) InsightSheet(sheet) { sheet = "" }
    }
}

/* MILAN-ONE-SESSIONS: MILAN One, one account and the devices signed in to it */
private fun oneWhen(ms: Long): String = if (ms <= 0L) "" else java.text.SimpleDateFormat("d MMM, h:mm a", java.util.Locale.getDefault()).format(java.util.Date(ms))

@Composable
private fun SpOne(onAuthFail: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var d by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf("") }
    var msgOk by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var round by remember { mutableIntStateOf(0) }
    LaunchedEffect(round) {
        try { d = Api.sessions(); err = "" } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { err = e.message ?: "Could not load your devices." }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 8.dp)) {
        Text("MILAN One", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text("One MILAN account for everything. The same account and the same data on every screen where you sign in.", color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp, bottom = 16.dp))
        val o = d
        if (o == null) {
            Text(if (err.isNotEmpty()) err else "Loading...", color = if (err.isNotEmpty()) Bad else MT.c(0x99FFFFFF), fontSize = 14.sp)
        } else {
            val me = o.optJSONObject("me") ?: JSONObject()
            val did = me.optString("did")
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(MT.c(0x14FFFFFF)).padding(14.dp)) {
                Text(me.optString("name").ifEmpty { "Your MILAN account" }, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                Text(me.optString("email"), color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(top = 2.dp))
                Text(if (did.length > 34) did.take(20) + "..." + did.takeLast(10) else did, color = MT.c(0xFFC4B5FD), fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
            }
            Text("Used across", color = MT.c(0xFFC4B5FD), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 18.dp))
            Text("MILAN app  \u00b7  Chameleon browser  \u00b7  MILAN Shopping  \u00b7  MILAN AI  \u00b7  MILAN for TV", color = Color.White, fontSize = 14.sp, lineHeight = 21.sp, modifier = Modifier.padding(top = 6.dp))
            Text("Where you're signed in", color = MT.c(0xFFC4B5FD), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 22.dp))
            val arr = o.optJSONArray("sessions") ?: JSONArray()
            if (arr.length() == 0) Text("Devices appear here after they sign in again. Older sign-ins are not listed, but the button below still signs them out.", color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp))
            for (i in 0 until arr.length()) {
                val sx = arr.optJSONObject(i) ?: continue
                val cur = sx.optBoolean("current")
                val id = sx.optString("id")
                Row(Modifier.fillMaxWidth().padding(top = 10.dp).clip(RoundedCornerShape(14.dp)).background(MT.c(0x14FFFFFF)).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(sx.optString("label").ifEmpty { "Device" }, color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                        Text(if (cur) "This device" else "Last active " + oneWhen(sx.optLong("lastSeen")), color = if (cur) Ok else MT.c(0x80FFFFFF), fontSize = 12.sp, modifier = Modifier.padding(top = 2.dp))
                    }
                    if (!cur) Text("Sign out", color = Bad, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.clickable(enabled = !busy) {
                        busy = true; msg = ""
                        scope.launch {
                            try { Api.sessionEnd(id); msg = "That device is signed out."; msgOk = true; round++ }
                            catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = e.message ?: "Could not sign out that device."; msgOk = false }
                            busy = false
                        }
                    }.padding(8.dp))
                }
            }
            Spacer(Modifier.height(18.dp))
            Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = {
                busy = true; msg = ""
                scope.launch {
                    try { val t = Api.logoutOthers(); if (t.isNotEmpty()) Api.save(ctx, t); msg = "All other devices are signed out. This device stays signed in."; msgOk = true; round++ }
                    catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = e.message ?: "Could not sign out the other devices."; msgOk = false }
                    busy = false
                }
            }) { Text(if (busy) "Please wait..." else "Log out of all other devices") }
            if (msg.isNotEmpty()) Text(msg, color = if (msgOk) Ok else Bad, fontSize = 14.sp, modifier = Modifier.padding(top = 10.dp))
            Spacer(Modifier.height(24.dp))
        }
    }
}

/* MILAN-ACCOUNT-DELETE: delete my account */
@Composable
private fun SpDelete(onAuthFail: () -> Unit) {
    val scope = rememberCoroutineScope()
    var pw by remember { mutableStateOf("") }
    var cf by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var done by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf("") }
    val fc = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Bad, unfocusedBorderColor = MT.c(0x33FFFFFF), focusedLabelColor = Bad, unfocusedLabelColor = MT.c(0x99FFFFFF), cursorColor = Bad)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 8.dp)) {
        Text("Delete account", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text("What happens when you delete your account", color = MT.c(0xFFC4B5FD), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 14.dp))
        Text("1. You are signed out on every device straight away.\n2. After 30 days, your profile, posts, followers, settings, chats and your DWN space are deleted for good. This cannot be undone.\n3. Payment records are kept, because accounting rules require them.\n4. Changed your mind? Sign in again within 30 days and the deletion is cancelled.", color = Color.White, fontSize = 14.sp, lineHeight = 21.sp, modifier = Modifier.padding(top = 6.dp, bottom = 18.dp))
        OutlinedTextField(value = pw, onValueChange = { pw = it; msg = "" }, singleLine = true, enabled = !done, label = { Text("Your password") }, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth(), colors = fc)
        Spacer(Modifier.height(10.dp))
        OutlinedTextField(value = cf, onValueChange = { cf = it.take(10); msg = "" }, singleLine = true, enabled = !done, label = { Text("Type DELETE to confirm") }, modifier = Modifier.fillMaxWidth(), colors = fc)
        Spacer(Modifier.height(14.dp))
        Button(enabled = !busy && !done && pw.isNotEmpty() && cf.trim() == "DELETE", modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(containerColor = Bad, contentColor = Color.White), onClick = {
            busy = true; msg = ""
            scope.launch {
                try {
                    val on = Api.deleteAccount(pw, cf.trim())
                    done = true; pw = ""
                    msg = "Your account will be deleted for good" + (if (on.isNotEmpty()) " on $on" else " in 30 days") + ". Signing you out now. Sign in again before then to cancel."
                    busy = false
                    delay(5000); onAuthFail()
                } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = e.message ?: "Could not delete the account."; busy = false }
            }
        }) { Text(if (busy) "Please wait..." else "Delete my account") }
        if (msg.isNotEmpty()) Text(msg, color = if (done) MT.c(0xFFFBBF24) else Bad, fontSize = 14.sp, modifier = Modifier.padding(top = 12.dp))
        Spacer(Modifier.height(24.dp))
    }
}

/* MILAN-SUPERVISION: teen supervision */
@Composable
private fun SpSuper(onAuthFail: () -> Unit) {
    val scope = rememberCoroutineScope()
    var d by remember { mutableStateOf<JSONObject?>(null) }
    var err by remember { mutableStateOf("") }
    var round by remember { mutableIntStateOf(0) }
    var code by remember { mutableStateOf("") }
    var inCode by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf("") }
    var msgOk by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(round) {
        try { d = Api.supervision(); err = "" } catch (e: AuthException) { onAuthFail() } catch (e: Exception) { err = e.message ?: "Could not load supervision." }
    }
    fun act(block: suspend () -> String) {
        busy = true; msg = ""
        scope.launch {
            try { msg = block(); msgOk = true; round++ }
            catch (e: AuthException) { onAuthFail() } catch (e: Exception) { msg = e.message ?: "Something went wrong."; msgOk = false }
            busy = false
        }
    }
    val sec = MT.c(0xFFC4B5FD)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 8.dp)) {
        Text("Supervision", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text("A parent or guardian can support a teen on MILAN. While supervision is on, the teen's account stays private and the parent sets the daily time limit.", color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp, bottom = 12.dp))
        val o = d
        if (o == null) {
            Text(if (err.isNotEmpty()) err else "Loading...", color = if (err.isNotEmpty()) Bad else MT.c(0x99FFFFFF), fontSize = 14.sp)
        } else {
            val me = o.optJSONObject("me") ?: JSONObject()
            val asTeen = o.optJSONObject("asTeen")
            val kids = o.optJSONArray("asParent") ?: JSONArray()
            Text("For teens", color = sec, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 10.dp))
            if (asTeen != null) {
                Text("You are supervised by " + asTeen.optString("name").ifEmpty { "a parent" } + ". Your account stays private and your parent sets your daily limit.", color = Color.White, fontSize = 14.sp, lineHeight = 21.sp, modifier = Modifier.padding(top = 6.dp))
                Text("Stop supervision", color = Bad, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 8.dp).clickable(enabled = !busy) { act { Api.superEnd(me.optString("did")); "Supervision has ended." } }.padding(vertical = 6.dp))
            } else if (me.optBoolean("isTeen")) {
                Text("Create a code and give it to your parent. They enter it in MILAN, Settings, Supervision. Your account is set to private.", color = Color.White, fontSize = 14.sp, lineHeight = 21.sp, modifier = Modifier.padding(top = 6.dp, bottom = 10.dp))
                Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = { act { val r = Api.superCode(); code = r.optString("code"); "Give this code to your parent. It works for 10 minutes." } }) { Text("Create a code for my parent") }
                if (code.isNotEmpty()) Text(code, color = Color.White, fontSize = 36.sp, fontWeight = FontWeight.Bold, letterSpacing = 6.sp, modifier = Modifier.padding(top = 12.dp))
            } else {
                Text("Supervision is for accounts under 18. If you are a teen, add your birthday in Edit profile first.", color = MT.c(0x99FFFFFF), fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
            }
            Text("For parents", color = sec, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 24.dp, bottom = 6.dp))
            OutlinedTextField(value = inCode, onValueChange = { v -> inCode = v.uppercase().filter { it.isLetterOrDigit() || it == '-' }.take(7); msg = "" }, singleLine = true, label = { Text("Code from your teen's phone") }, modifier = Modifier.fillMaxWidth(),
                colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Color.White, unfocusedTextColor = Color.White, focusedBorderColor = Ok, unfocusedBorderColor = MT.c(0x33FFFFFF), focusedLabelColor = Ok, unfocusedLabelColor = MT.c(0x99FFFFFF), cursorColor = Ok))
            Spacer(Modifier.height(10.dp))
            Button(enabled = !busy && inCode.count { it.isLetterOrDigit() } == 6, modifier = Modifier.fillMaxWidth(), onClick = { act { val m = Api.superAccept(inCode); inCode = ""; m.ifEmpty { "You now supervise this account." } } }) { Text("Supervise") }
            for (i in 0 until kids.length()) {
                val k = kids.optJSONObject(i) ?: continue
                val kd = k.optString("did"); val lim = k.optInt("dailyLimitMin")
                Column(Modifier.fillMaxWidth().padding(top = 14.dp).clip(RoundedCornerShape(16.dp)).background(MT.c(0x14FFFFFF)).padding(14.dp)) {
                    Text(k.optString("name").ifEmpty { "Teen account" }, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                    Text(k.optInt("followers").toString() + " followers  \u00b7  " + k.optInt("following") + " following  \u00b7  " + (if (k.optString("visibility") == "public") "Public account" else "Private account"), color = MT.c(0x99FFFFFF), fontSize = 12.sp, modifier = Modifier.padding(top = 2.dp))
                    Text("Daily limit", color = Color.White, fontSize = 13.sp, modifier = Modifier.padding(top = 12.dp))
                    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(0 to "Off", 15 to "15 min", 30 to "30 min", 60 to "1 hour", 90 to "1.5 hours", 120 to "2 hours", 180 to "3 hours").forEach { (m, lbl) ->
                            val on = m == lim
                            Text(lbl, color = if (on) Color.Black else Color.White, fontSize = 13.sp, modifier = Modifier.clip(RoundedCornerShape(20.dp)).background(if (on) Ok else MT.c(0x22FFFFFF)).clickable(enabled = !busy) { act { Api.superLimit(kd, m); "Daily limit updated." } }.padding(horizontal = 12.dp, vertical = 7.dp))
                        }
                    }
                    Text("Stop supervising", color = Bad, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 12.dp).clickable(enabled = !busy) { act { Api.superEnd(kd); "Supervision has ended." } }.padding(vertical = 4.dp))
                }
            }
            if (msg.isNotEmpty()) Text(msg, color = if (msgOk) Ok else Bad, fontSize = 14.sp, modifier = Modifier.padding(top = 12.dp))
            Spacer(Modifier.height(24.dp))
        }
    }
}
