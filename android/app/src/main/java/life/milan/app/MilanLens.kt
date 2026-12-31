package life.milan.app

import kotlinx.coroutines.launch
import android.Manifest
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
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
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.label.ImageLabeling
import com.google.mlkit.vision.label.defaults.ImageLabelerOptions
import com.google.mlkit.common.model.LocalModel
import com.google.mlkit.vision.label.custom.CustomImageLabelerOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors

/* MILAN-LENS: point the camera at a QR code or any object. QR codes and objects are recognised on the phone with ML Kit's bundled
   deep learning models; the photo never leaves the phone. For objects only the recognised name is sent to Wikipedia for a short summary.
   A QR link is shown first (host, full link, http warning) and opens in the Chameleon browser only when the person taps it. */
object LensNav { val open = mutableStateOf(false) }

private fun lensOwner(c: Context?): LifecycleOwner? = when (c) { is LifecycleOwner -> c; is ContextWrapper -> lensOwner(c.baseContext); else -> null }

private data class LensQr(val raw: String, val url: String?)
private fun lensName(t: String): String = t.split(",").first().trim().replaceFirstChar { it.uppercase() }

private data class LensInfo(val title: String, val text: String, val page: String?)

private suspend fun lensWiki(label: String): LensInfo? = withContext(Dispatchers.IO) {
    try {
        val t = URLEncoder.encode(label.replace(' ', '_'), "UTF-8").replace("+", "%20")
        val c = URL("https://en.wikipedia.org/api/rest_v1/page/summary/" + t).openConnection() as HttpURLConnection
        c.connectTimeout = 8000; c.readTimeout = 8000; c.setRequestProperty("User-Agent", "MILAN-Lens/1.0 (https://milanlife.in)")
        if (c.responseCode != 200) return@withContext null
        val j = JSONObject(c.inputStream.bufferedReader().readText())
        val page = j.optJSONObject("content_urls")?.optJSONObject("mobile")?.optString("page")?.takeIf { it.startsWith("https://") }
        LensInfo(j.optString("title", label), j.optString("extract", ""), page)
    } catch (e: Exception) { null }
}

@androidx.annotation.OptIn(ExperimentalGetImage::class)
private suspend fun lensWikiSearch(q: String, fallback: String): LensInfo? = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
    val key = try {
        val c = java.net.URL("https://en.wikipedia.org/w/rest.php/v1/search/page?limit=1&q=" + java.net.URLEncoder.encode(q, "UTF-8")).openConnection() as java.net.HttpURLConnection
        c.setRequestProperty("User-Agent", "MILAN-Lens/1.0 (https://milanlife.in)"); c.connectTimeout = 6000; c.readTimeout = 6000
        val t = c.inputStream.bufferedReader().use { it.readText() }
        org.json.JSONObject(t).optJSONArray("pages")?.optJSONObject(0)?.optString("title", "") ?: ""
    } catch (e: Exception) { "" }
    lensWiki(if (key.isNotBlank()) key else fallback)
}

@Composable
fun MilanLensScreen(onClose: () -> Unit) {
    BackHandler { onClose() }
    val ctx = LocalContext.current
    var granted by remember { mutableStateOf(ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
    LaunchedEffect(Unit) { if (!granted) ask.launch(Manifest.permission.CAMERA) }
    var qr by remember { mutableStateOf<LensQr?>(null) }
    var label by remember { mutableStateOf<Pair<String, Float>?>(null) }
    var stable by remember { mutableStateOf<String?>(null) }
    var info by remember { mutableStateOf<LensInfo?>(null) }
    var loading by remember { mutableStateOf(false) }
    var exact by remember { mutableStateOf<Pair<String, Float>?>(null) }
    var exactInfo by remember { mutableStateOf<LensInfo?>(null) }
    var checking by remember { mutableStateOf(false) }
    var exactErr by remember { mutableStateOf<String?>(null) }
    val pvRef = remember { arrayOfNulls<PreviewView>(1) }
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    fun identify() {
        val bmp = pvRef[0]?.bitmap
        if (bmp == null) { exactErr = "Camera is not ready yet."; return }
        checking = true; exactErr = null
        scope.launch {
            try {
                val b64 = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
                    val f = 1024f / maxOf(bmp.width, bmp.height)
                    val sm = if (f < 1f) android.graphics.Bitmap.createScaledBitmap(bmp, (bmp.width * f).toInt(), (bmp.height * f).toInt(), true) else bmp
                    val bo = java.io.ByteArrayOutputStream()
                    sm.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, bo)
                    android.util.Base64.encodeToString(bo.toByteArray(), android.util.Base64.NO_WRAP)
                }
                val j = Api.lensIdentify(b64)
                val best = j.optString("best", "")
                if (best.isBlank() || best == "null") exactErr = "Could not recognise this. Try a closer photo."
                else {
                    exact = best to (j.optDouble("confidence", 0.0) / 100.0).toFloat()
                    exactInfo = null
                    var ctxw = ""
                    val arr = j.optJSONArray("labels")
                    if (arr != null) for (i in 0 until arr.length()) { val n = arr.optJSONObject(i)?.optString("name", "") ?: ""; if (n.isNotBlank() && n != best) { ctxw = n; break } }
                    exactInfo = lensWikiSearch((best + " " + ctxw).trim(), best)
                }
            } catch (e: Exception) { exactErr = "Could not identify right now. Please try again." }
            checking = false
        }
    }
    LaunchedEffect(label?.first) {
        val l = label?.first ?: return@LaunchedEffect
        delay(1200)
        if (l != stable) { stable = l; loading = true; info = lensWiki(l); loading = false }
    }
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        if (granted) {
            val owner = lensOwner(ctx)
            val scanner = remember { BarcodeScanning.getClient() }
            val labeler = remember { ImageLabeling.getClient(ImageLabelerOptions.Builder().setConfidenceThreshold(0.6f).build()) }
            val deep = remember { ImageLabeling.getClient(CustomImageLabelerOptions.Builder(LocalModel.Builder().setAssetFilePath("lens/efficientnet_lite0_int8_2.tflite").build()).setConfidenceThreshold(0.3f).setMaxResultCount(3).build()) }
            val exec = remember { Executors.newSingleThreadExecutor() }
            DisposableEffect(Unit) {
                onDispose {
                    try { ProcessCameraProvider.getInstance(ctx).get().unbindAll() } catch (e: Exception) {}
                    try { scanner.close(); labeler.close(); deep.close() } catch (e: Exception) {}
                    exec.shutdown()
                }
            }
            AndroidView(modifier = Modifier.fillMaxSize(), factory = { c ->
                val pv = PreviewView(c).also { pvRef[0] = it }
                val fut = ProcessCameraProvider.getInstance(c)
                fut.addListener({
                    try {
                        val prov = fut.get()
                        val preview = Preview.Builder().build().also { it.setSurfaceProvider(pv.surfaceProvider) }
                        val analysis = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                        var last = 0L
                        analysis.setAnalyzer(exec) { proxy ->
                            val media = proxy.image
                            val now = System.currentTimeMillis()
                            if (media == null || now - last < 400) { proxy.close(); return@setAnalyzer }
                            last = now
                            val img = InputImage.fromMediaImage(media, proxy.imageInfo.rotationDegrees)
                            scanner.process(img).addOnSuccessListener { codes ->
                                val b = codes.firstOrNull { !it.rawValue.isNullOrBlank() }
                                if (b != null && qr == null) {
                                    val raw = b.rawValue ?: ""
                                    val u = (b.url?.url ?: raw).trim()
                                    qr = LensQr(raw, if (u.startsWith("https://") || u.startsWith("http://")) u else null)
                                }
                            }.addOnCompleteListener {
                                if (qr != null) proxy.close()
                                else {
                                    fun base() { labeler.process(img).addOnSuccessListener { ls -> val top = ls.maxByOrNull { it.confidence }; label = top?.let { it.text to it.confidence } }.addOnCompleteListener { proxy.close() } }
                                    deep.process(img).addOnSuccessListener { ds ->
                                        val dt = ds.maxByOrNull { it.confidence }
                                        if (dt != null && dt.confidence >= 0.45f) { label = lensName(dt.text) to dt.confidence; proxy.close() } else base()
                                    }.addOnFailureListener { base() }
                                }
                            }
                        }
                        prov.unbindAll()
                        if (owner != null) prov.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
                    } catch (e: Exception) {}
                }, ContextCompat.getMainExecutor(c))
                pv
            })
        } else {
            Column(Modifier.align(Alignment.Center).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text("MILAN Lens needs the camera", color = Color.White, fontSize = 16.sp)
                Button(onClick = { ask.launch(Manifest.permission.CAMERA) }, modifier = Modifier.padding(top = 12.dp)) { Text("Allow camera") }
            }
        }
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("MILAN Lens", color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            TextButton(onClick = onClose) { Text("Close", color = Color.White) }
        }
        if (granted) Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding().padding(12.dp).clip(RoundedCornerShape(20.dp)).background(Color(0xEE14121C)).padding(16.dp)) {
            val q = qr
            val l = label
            val ex = exact
            if (q != null) {
                Text("QR code", color = Color(0xFFA78BFA), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                val link = q.url
                if (link != null) {
                    val host = try { java.net.URI(link).host ?: "" } catch (e: Exception) { "" }
                    Text(host, color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 4.dp))
                    Text(link, color = Color(0xFFBBBBBB), fontSize = 13.sp, maxLines = 3)
                    if (link.startsWith("http://")) Text("Not secure (http). Open only if you trust it.", color = Color(0xFFF87171), fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp))
                    Row(Modifier.padding(top = 12.dp)) {
                        Button(onClick = { ChameleonNav.openUrl(link); onClose() }) { Text("Open in Chameleon") }
                        Spacer(Modifier.width(8.dp))
                        OutlinedButton(onClick = { qr = null }) { Text("Scan again") }
                    }
                } else {
                    Text(q.raw, color = Color.White, fontSize = 15.sp, maxLines = 6, modifier = Modifier.padding(top = 4.dp))
                    OutlinedButton(onClick = { qr = null }, modifier = Modifier.padding(top = 12.dp)) { Text("Scan again") }
                }
            } else if (ex != null) {
                Text("MILAN Lens says", color = Color(0xFF34D399), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                Text(ex.first + "  " + (ex.second * 100).toInt() + "%", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                val ei = exactInfo
                if (checking) Text("Finding information...", color = Color(0xFFBBBBBB), fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
                else if (ei != null && ei.text.isNotBlank()) Text(ei.text, color = Color(0xFFDDDDDD), fontSize = 14.sp, maxLines = 5, modifier = Modifier.padding(top = 6.dp))
                Row(Modifier.padding(top = 10.dp)) {
                    val pg = ei?.page
                    if (pg != null && !checking) { Button(onClick = { ChameleonNav.openUrl(pg); onClose() }) { Text("Read more") }; Spacer(Modifier.width(8.dp)) }
                    OutlinedButton(onClick = { exact = null; exactInfo = null; exactErr = null }) { Text("Scan again") }
                }
            } else if (l != null) {
                Text("Looks like", color = Color(0xFFA78BFA), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                Text(l.first + "  " + (l.second * 100).toInt() + "%", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                val inf = info
                if (loading) Text("Finding information...", color = Color(0xFFBBBBBB), fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
                else if (inf != null && stable == l.first && inf.text.isNotBlank()) {
                    Text(inf.text, color = Color(0xFFDDDDDD), fontSize = 14.sp, maxLines = 5, modifier = Modifier.padding(top = 6.dp))
                    val pg = inf.page
                    if (pg != null) Button(onClick = { ChameleonNav.openUrl(pg); onClose() }, modifier = Modifier.padding(top = 10.dp)) { Text("Read more in Chameleon") }
                }
            } else {
                Text("Point the camera at an object or a QR code", color = Color.White, fontSize = 15.sp)
                Text("Quick guess runs on your phone.", color = Color(0xFFBBBBBB), fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp))
            }
            if (q == null && ex == null) {
                Button(onClick = { if (!checking) identify() }, enabled = !checking, modifier = Modifier.padding(top = 12.dp).fillMaxWidth()) { Text(if (checking) "Identifying..." else "🔍 Identify exactly") }
                Text("Sends this one photo to MILAN for a precise check. It is never stored.", color = Color(0xFF9CA3AF), fontSize = 11.sp, modifier = Modifier.padding(top = 4.dp))
                val er = exactErr
                if (er != null) Text(er, color = Color(0xFFF87171), fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp))
            }
        }
    }
}
