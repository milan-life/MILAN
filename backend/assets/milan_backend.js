var express = require("express");
var path = require("path");
var fs = require("fs");
var bcrypt = require("bcryptjs");
var jwt = require("jsonwebtoken");
var mysql = require("mysql2/promise");
var crypto = require("crypto");
var app = express();
/* MILAN-SEO-CANON: one URL per page. /about/ and /seo/about.html both 301 to /about, so search engines never see duplicates */
app.use(function (req, res, next) {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  var p = req.path, m = null;
  if (p.length > 1 && p.charAt(p.length - 1) === "/") m = p.replace(/\/+$/, "");
  else if (/^\/seo\/[a-z0-9-]+\.html$/i.test(p)) m = p.replace(/^\/seo\//i, "/").replace(/\.html$/i, "");
  if (!m && p !== p.toLowerCase()) m = p;
  if (!m) return next();
  m = m.toLowerCase();
  var slug = m.replace(/^\//, "");
  var ok = (typeof MILAN_SEO !== "undefined" && MILAN_SEO.indexOf(slug) >= 0) || slug === "crypto" || /^crypto\/[a-z0-9-]+$/.test(slug);
  if (!ok) return next();
  var q = req.originalUrl.indexOf("?");
  res.redirect(301, m + (q >= 0 ? req.originalUrl.slice(q) : ""));
});
/* MILAN-SUPERVISION: while a teen is supervised, the teen cannot change the daily limit or make the account public */
var __svTeens = new Map();
app.put(/^\/api\/settings(\/.*)?$/, express.json({ limit: "256kb" }), function (req, res, next) {
  if (!__svTeens.size) return next();
  var d = sessTok(req); if (!d || !__svTeens.has(String(d.did))) return next();
  var b = req.body || {};
  if (/\/plus\/time\/?$/.test(req.path) && Object.prototype.hasOwnProperty.call(b, "dailyLimitMin")) return res.status(403).json({ error: "Your parent manages your daily limit while supervision is on." });
  if (b.profileVisibility === "public" || (b.privacy && b.privacy.profileVisibility === "public")) return res.status(403).json({ error: "Your account stays private while supervision is on." });
  next();
});
/* MILAN-ONE-SESSIONS: every sign-in is its own session; a signed-out session, or a sign-in from before "log out of all other devices", is refused here before any route runs */
var __sessRevoked = new Set(), __sessAfter = new Map(), __sessTouch = new Map();
app.use(function (req, res, next) {
  var h = String(req.headers.authorization || "");
  if (h.indexOf("Bearer ") !== 0) return next();
  var d; try { d = jwt.verify(h.slice(7), JWT_SECRET); } catch (e) { return next(); }
  if (!d || !d.did) return next();
  var af = __sessAfter.get(String(d.did)) || 0;
  if ((d.jti && __sessRevoked.has(d.jti)) || (af && (d.iat || 0) < af)) return res.status(401).json({ error: "You were signed out of this device." });
  if (d.jti) {
    var now = Date.now(), lt = __sessTouch.get(d.jti) || 0;
    if (now - lt > 300000) { __sessTouch.set(d.jti, now); if (__sessTouch.size > 50000) __sessTouch.clear(); try { pool.execute("UPDATE milan_sessions SET last_seen = NOW() WHERE jti = ?", [d.jti]).catch(function () {}); } catch (e) {} }
  }
  next();
});
/* MILAN-ATTENTION-METER: daily counts (IST) of crawler visits by bot, Googlebot by status and page, and Google search arrivals; kept 8 days in ~/.milan-botstats.json (counts only, no personal data) */
var MILAN_BOTSTATS = (function () { try { return JSON.parse(require("fs").readFileSync(require("path").join(require("os").homedir(), ".milan-botstats.json"), "utf8")) || {}; } catch (e) { return {}; } })();
function milanIstDay(off) { return new Date(Date.now() + 5.5 * 3600e3 - (off || 0) * 864e5).toISOString().slice(0, 10); }
function milanBotStat(bot, fromGoogle, code, p) {
  var d = milanIstDay(), s = MILAN_BOTSTATS[d] || (MILAN_BOTSTATS[d] = { bots: {}, gcode: {}, gpath: {}, fromGoogle: 0 });
  if (fromGoogle) { s.fromGoogle++; return; }
  if (!bot) return;
  s.bots[bot] = (s.bots[bot] || 0) + 1;
  if (/^Google/.test(bot)) { s.gcode[code] = (s.gcode[code] || 0) + 1; p = String(p || "/").slice(0, 120); if (s.gpath[p] || Object.keys(s.gpath).length < 200) s.gpath[p] = (s.gpath[p] || 0) + 1; }
}
setInterval(function () { try { var k = Object.keys(MILAN_BOTSTATS).sort(); while (k.length > 8) delete MILAN_BOTSTATS[k.shift()]; require("fs").writeFileSync(require("path").join(require("os").homedir(), ".milan-botstats.json"), JSON.stringify(MILAN_BOTSTATS)); } catch (e) {} }, 300000).unref();
/* MILAN-BOTLOG: real-time log of search and AI crawler visits, and human visits arriving from Google search (path and country only, no IP for humans) */
var MILAN_BOTS = /(Googlebot|Google-InspectionTool|GoogleOther|Storebot-Google|AdsBot-Google|bingbot|YandexBot|Applebot|DuckDuckBot|Baiduspider|GPTBot|OAI-SearchBot|ChatGPT-User|PerplexityBot|ClaudeBot|Claude-User|Amazonbot|meta-externalagent)/i;
app.use(function (req, res, next) {
  var ua = String(req.headers["user-agent"] || ""), m = ua.match(MILAN_BOTS), ref = String(req.headers.referer || "");
  var g = !m && /^https?:\/\/(www\.)?google\.[a-z.]+\//i.test(ref);
  if (m || g) {
    var t0 = Date.now(), cc = req.headers["cf-ipcountry"] || "-";
    res.on("finish", function () {
      try { milanBotStat(m ? m[1] : "", g, res.statusCode, req.path); } catch (e) {}
      if (m) console.log("[bot]", m[1], res.statusCode, req.method, req.originalUrl.slice(0, 120), cc, req.headers["cf-connecting-ip"] || req.ip, (Date.now() - t0) + "ms");
      else console.log("[fromgoogle]", res.statusCode, req.originalUrl.slice(0, 120), cc);
    });
  }
  next();
});
/* MILAN-WATCHBOT: our own crawler. Every second it checks one MILAN page the way a search bot would (status, speed, title, noindex); problems are logged instantly, a summary every 5 minutes */
setTimeout(function milanWatchBot() {
  var https = require("https"), HOST = "milanlife.in", urls = [], i = 0, stat = { n: 0, ok: 0, bad: 0, ms: 0 }, lastSum = Date.now();
  function get(u, cb) { var t0 = Date.now(); var q = https.get(u, { timeout: 15000, headers: { "User-Agent": "MILAN-Watch/1.0 (+https://milanlife.in)" } }, function (r) { var b = ""; r.setEncoding("utf8"); r.on("data", function (c) { if (b.length < 300000) b += c; }); r.on("end", function () { cb(r.statusCode, b, Date.now() - t0, r.headers); }); }); q.on("error", function () { cb(0, "", Date.now() - t0, {}); }); q.on("timeout", function () { q.destroy(); }); }
  function load() { get("https://" + HOST + "/sitemap-pages.xml?w=" + Date.now(), function (st, xml) { if (st === 200) { var l = []; xml.replace(/<loc>([^<]+)<\/loc>/g, function (m, u) { l.push(u.trim()); return m; }); if (l.length) urls = l; } console.log("[watch] loaded", urls.length, "pages, checking one per second"); }); }
  load(); setInterval(load, 3600000).unref();
  setInterval(function () {
    if (!urls.length) return;
    var u = urls[i++ % urls.length];
    get(u, function (st, html, ms, h) {
      stat.n++; stat.ms += ms;
      var p = []; if (st !== 200) p.push("status " + st);
      if (ms > 1500) p.push("slow " + ms + "ms");
      if (st === 200) {
        if (!/<title>[^<]{5,}<\/title>/i.test(html)) p.push("no title");
        if (/<meta[^>]+name=["']robots["'][^>]+noindex/i.test(html) || /noindex/i.test(String(h["x-robots-tag"] || ""))) p.push("noindex");
      }
      /* MILAN-WATCH-RETRY: a single slow answer gets one instant retry; fast on retry = a network blip, slow twice = a real problem. Cloudflare cache status is logged */
      var path = u.replace("https://" + HOST, "") || "/", cf = String((h && h["cf-cache-status"]) || "-");
      if (p.length === 1 && st === 200 && ms > 1500) {
        get(u, function (st2, html2, ms2, h2) {
          var cf2 = String((h2 && h2["cf-cache-status"]) || "-");
          if (st2 === 200 && ms2 <= 1500) { stat.ok++; stat.blip = (stat.blip || 0) + 1; console.log("[watch] blip", path, "first " + ms + "ms (cf " + cf + "), retry " + ms2 + "ms (cf " + cf2 + ")"); }
          else { stat.bad++; console.log("[watch] PROBLEM", path, "slow " + ms + "ms then " + ms2 + "ms (cf " + cf + "/" + cf2 + ")"); }
        });
      } else if (p.length) { stat.bad++; console.log("[watch] PROBLEM", path, p.join(", ") + " (cf " + cf + ")"); } else stat.ok++;
      if (Date.now() - lastSum > 300000) { console.log("[watch] 5min: checked", stat.n, "ok", stat.ok, "problems", stat.bad, "blips", stat.blip || 0, "avg", Math.round(stat.ms / Math.max(stat.n, 1)) + "ms"); stat = { n: 0, ok: 0, bad: 0, ms: 0 }; lastSum = Date.now(); }
    });
  }, 1000).unref();
}, 90000).unref();
/* MILAN-VISIBILITY: robots.txt with sitemaps, llms.txt for AI assistants, IndexNow key */
/* MILAN-NOINDEX-AUTO: auto-generated live/city/country pages stay open but are kept out of search results */
app.use(function (req, res, next) { if (/^\/(live|city|country)(\/|$)/.test(req.path)) res.set("X-Robots-Tag", "noindex, follow"); next(); });
app.get("/robots.txt", function (req, res) { res.type("text/plain").set("Cache-Control", "public, max-age=3600").sendFile(require("path").join(__dirname, "../../frontend/robots.txt")); });
app.get("/llms.txt", function (req, res) { res.type("text/plain").set("Cache-Control", "public, max-age=3600").sendFile(require("path").join(__dirname, "../../frontend/llms.txt")); });
app.get("/427264f9f0f3467c2c35b97dd6752780.txt", function (req, res) { res.type("text/plain").send("427264f9f0f3467c2c35b97dd6752780"); });
/* MILAN-GSC-REPORT: once a day at 08:30 IST the server reads Search Console and emails the founder what to fix: totals, top searches, low-click searches,
   page-one-edge searches and new countries. The very first report is sent about 2.5 minutes after the first start. */
setTimeout(function milanGscReport() {
  var fs = require("fs"), crypto = require("crypto"), https = require("https"), pth = require("path");
  var KEYF = "/etc/milan-gsc.json", TO = "np7218468@gmail.com", STATE = pth.join(require("os").homedir(), ".milan-gsc-report.json");
  function req(m, url, body, h) { return new Promise(function (r) { var q = https.request(url, { method: m, headers: h, timeout: 30000 }, function (s) { var d = ""; s.on("data", function (c) { d += c; }); s.on("end", function () { r([s.statusCode, d]); }); }); q.on("error", function (e) { r([0, e.message]); }); q.on("timeout", function () { q.destroy(); }); if (body) q.write(body); q.end(); }); }
  async function token() {
    var k = JSON.parse(fs.readFileSync(KEYF, "utf8")), b = function (o) { return Buffer.from(JSON.stringify(o)).toString("base64url"); }, now = Math.floor(Date.now() / 1000);
    var u = b({ alg: "RS256", typ: "JWT" }) + "." + b({ iss: k.client_email, scope: "https://www.googleapis.com/auth/webmasters.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
    var jwt = u + "." + crypto.createSign("RSA-SHA256").update(u).sign(k.private_key, "base64url"), tb = "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + jwt;
    var res = await req("POST", "https://oauth2.googleapis.com/token", tb, { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(tb) });
    if (res[0] !== 200) throw new Error("token " + res[0]); return JSON.parse(res[1]).access_token;
  }
  function day(n) { return new Date(Date.now() - n * 864e5).toISOString().slice(0, 10); }
  async function q(t, dims, from, to, limit) {
    var body = JSON.stringify({ startDate: from, endDate: to, dimensions: dims, rowLimit: limit || 250 });
    var res = await req("POST", "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Amilanlife.in/searchAnalytics/query", body, { Authorization: "Bearer " + t, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
    if (res[0] !== 200) throw new Error("query " + res[0]); return JSON.parse(res[1]).rows || [];
  }
  function esc(x) { return String(x).replace(/[&<>]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]; }); }
  function table(title, note, rows) {
    if (!rows.length) return "<h3>" + title + "</h3><p style=\"color:#888\">Nothing this week.</p>";
    return "<h3>" + title + "</h3><p style=\"color:#888;margin-top:-8px\">" + note + "</p><table cellpadding=\"6\" style=\"border-collapse:collapse;font-size:14px\"><tr style=\"background:#f2f0ff\"><th align=\"left\">Search</th><th>Shown</th><th>Clicks</th><th>Position</th></tr>" +
      rows.map(function (r) { return "<tr><td>" + esc(r.keys[0]) + "</td><td align=\"center\">" + r.impressions + "</td><td align=\"center\">" + r.clicks + "</td><td align=\"center\">" + r.position.toFixed(1) + "</td></tr>"; }).join("") + "</table>";
  }
  async function build() {
    var t = await token(), a = day(8), z = day(2), pa = day(15), pz = day(9);
    var tot = (await q(t, [], a, z, 1))[0] || { clicks: 0, impressions: 0 };
    var qs = await q(t, ["query"], a, z, 250), cs = await q(t, ["country"], a, z, 100), cp = await q(t, ["country"], pa, pz, 100);
    var byImp = qs.slice().sort(function (x, y) { return y.impressions - x.impressions; });
    var low = byImp.filter(function (r) { return r.impressions >= 5 && r.ctr < 0.05 && r.position <= 10; }).slice(0, 8);
    var edge = byImp.filter(function (r) { return r.position > 8 && r.position <= 20 && r.impressions >= 3; }).slice(0, 8);
    var seen = {}; cp.forEach(function (c) { seen[c.keys[0]] = 1; });
    var newC = cs.filter(function (c) { return !seen[c.keys[0]]; }).map(function (c) { return String(c.keys[0]).toUpperCase() + " (" + c.impressions + ")"; });
    var topC = cs.slice().sort(function (x, y) { return y.impressions - x.impressions; }).slice(0, 8).map(function (c) { return String(c.keys[0]).toUpperCase() + " " + c.impressions; });
    var html = "<div style=\"font-family:system-ui,sans-serif;max-width:640px\"><h2>MILAN Search report</h2><p>" + a + " to " + z + " (Google data is about 2 days behind)</p>" +
      "<p style=\"font-size:18px\"><b>" + tot.clicks + "</b> clicks from <b>" + tot.impressions + "</b> times MILAN was shown in Google.</p>" +
      table("Top searches", "What people typed when Google showed MILAN.", byImp.slice(0, 10)) +
      table("Fix the title: seen but not clicked", "MILAN is on page one here, but people skip it. A clearer title and description can turn these into clicks.", low) +
      table("Page-one edge: positions 8 to 20", "A stronger page and more links from other MILAN pages can move these onto page one.", edge) +
      attention() + "<h3>Countries</h3><p>" + (topC.join(", ") || "None") + "</p><p><b>New this week:</b> " + (newC.join(", ") || "None") + "</p>" +
      "<p style=\"color:#888;font-size:12px\">Sent automatically by the MILAN server at 08:30 IST.</p></div>";
    var text = "MILAN Search report " + a + " to " + z + ": " + tot.clicks + " clicks, " + tot.impressions + " impressions. Low-click searches: " + low.length + ". Page-one edge: " + edge.length + ". New countries: " + (newC.join(", ") || "none") + ".";
    return { html: html, text: text };
  }
  function attention() {
    var y = MILAN_BOTSTATS[milanIstDay(1)], y2 = MILAN_BOTSTATS[milanIstDay(2)];
    if (!y) return "<h3>Google Attention Meter</h3><p style=\"color:#888\">No crawler data for yesterday yet. Counting started on 31 Dec 2026.</p>";
    function gsum(x) { var n = 0; if (x) Object.keys(x.bots).forEach(function (b) { if (/^Google/.test(b)) n += x.bots[b]; }); return n; }
    var g = gsum(y), g2 = gsum(y2);
    var trend = y2 ? (g > g2 ? " (up from " + g2 + ")" : g < g2 ? " (down from " + g2 + ")" : " (same as the day before)") : "";
    var codes = Object.keys(y.gcode).map(function (c) { return c + ": " + y.gcode[c]; }).join(", ") || "none";
    var paths = Object.entries(y.gpath).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 6).map(function (x) { return esc(x[0]) + " (" + x[1] + ")"; }).join(", ") || "none";
    var all = Object.entries(y.bots).sort(function (a, b) { return b[1] - a[1]; }).map(function (x) { return esc(x[0]) + " " + x[1]; }).join(", ") || "none";
    return "<h3>Google Attention Meter (yesterday)</h3><p style=\"font-size:16px\"><b>" + g + "</b> Googlebot visits" + trend + "</p><p>Server answers to Google: " + codes + "</p><p>Pages Google read most: " + paths + "</p><p>All crawlers: " + all + "</p><p>People who came from Google search: <b>" + (y.fromGoogle || 0) + "</b></p>";
  }
  function istDate() { return new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); }
  function lastSent() { try { return JSON.parse(fs.readFileSync(STATE, "utf8")).last || ""; } catch (e) { return ""; } }
  async function run(why) {
    try {
      var r = await build();
      await sendMail(TO, "MILAN Search report " + istDate(), { text: r.text, html: r.html });
      fs.writeFileSync(STATE, JSON.stringify({ last: istDate() }));
      console.log("[gscreport] sent (" + why + ") to founder");
    } catch (e) { console.error("[gscreport] failed:", e.message); }
  }
  if (!lastSent()) setTimeout(function () { run("first"); }, 120000).unref();
  setInterval(function () { var n = new Date(Date.now() + 5.5 * 3600e3); if (n.getUTCHours() === 8 && n.getUTCMinutes() >= 30 && lastSent() !== istDate()) run("daily"); }, 600000).unref();
}, 30000).unref();

/* MILAN-INDEXNOW-SEO: after each start, tell IndexNow (Bing, Yandex, Naver, Seznam, Yep) about new or changed SEO pages only */
setTimeout(function milanIndexNowSeo() {
  var https = require("https"), fs = require("fs"), pth = require("path");
  var KEY = "427264f9f0f3467c2c35b97dd6752780", HOST = "milanlife.in", STATE = pth.join(require("os").homedir(), ".milan-indexnow.json");
  function get(u, cb) { var q = https.get(u, { timeout: 20000 }, function (r) { var b = ""; r.setEncoding("utf8"); r.on("data", function (c) { b += c; }); r.on("end", function () { cb(r.statusCode, b); }); }); q.on("error", function () { cb(0, ""); }); q.on("timeout", function () { q.destroy(); }); }
  function run(st, xml) {
    if (st !== 200) return console.log("[indexnow] sitemap status", st);
    var locs = []; xml.replace(/<loc>([^<]+)<\/loc>/g, function (m, u) { locs.push(u.trim()); return m; });
    var seen = {}; try { seen = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch (e) {}
    var front = pth.join(__dirname, "../../frontend/seo/"), now = {}, send = [];
    locs.forEach(function (u) {
      var slug = u.replace(/^https?:\/\/[^\/]+\/?/, "").replace(/\/$/, "").split("?")[0], stamp = "1";
      try { stamp = String(fs.statSync(front + slug + ".html").mtimeMs); } catch (e) {}
      now[u] = stamp; if (seen[u] !== stamp) send.push(u);
    });
    if (!send.length) return console.log("[indexnow] nothing new, pages", locs.length);
    var body = JSON.stringify({ host: HOST, key: KEY, keyLocation: "https://" + HOST + "/" + KEY + ".txt", urlList: send.slice(0, 10000) });
    var rq = https.request("https://api.indexnow.org/indexnow", { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) }, timeout: 20000 }, function (r) {
      r.resume();
      console.log("[indexnow] sent", send.length, "of", locs.length, "status", r.statusCode);
      if (r.statusCode === 200 || r.statusCode === 202) { try { fs.writeFileSync(STATE, JSON.stringify(now)); } catch (e) {} }
    });
    rq.on("error", function (e) { console.log("[indexnow] error", e.code || e.message); }); rq.on("timeout", function () { rq.destroy(); }); rq.end(body);
  }
  get("https://" + HOST + "/sitemap-pages.xml?v=" + Date.now(), function (st, xml) { if (st === 200) return run(st, xml); get("https://" + HOST + "/sitemap-pages.xml", run); });
}, 60000).unref();
/* SEO: canonical URL redirects + security headers (runs before static files) */
var SEO_FRONT = path.join(__dirname, "../../frontend");
var SEO_CLEAN = new Set();
try {
  (fs.readFileSync(path.join(SEO_FRONT, "sitemap.xml"), "utf8").match(/<loc>[^<]+<\/loc>/g) || []).forEach(function (l) {
    var p = l.replace(/<\/?loc>/g, "").replace("https://milanlife.in", "");
    if (p && p !== "/" && !/\.html$/.test(p)) SEO_CLEAN.add(p + ".html");
  });
} catch (e) { console.error("[seo] sitemap read failed:", e.message); }
app.use(function (req, res, next) {
  res.setHeader("Strict-Transport-Security", "max-age=31536000");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  var p = req.path, q = req.url.slice(req.path.length);
  if (p.indexOf("/api/") === 0) return next();
  if (p === "/index.html") return res.redirect(301, "/" + q);
  if (SEO_CLEAN.has(p)) return res.redirect(301, p.slice(0, -5) + q);
  if (p.length > 1 && /\/$/.test(p)) {
    var t = p.replace(/\/+$/, "");
    if (fs.existsSync(path.join(SEO_FRONT, t + ".html"))) return res.redirect(301, t + q);
  }
  next();
});

require("./ai-routes")(app, express);
/* MILAN-ONDC-RAW: ONDC callbacks keep the exact bytes that arrived (often gzip), because the sender signs bytes, not parsed JSON. */
app.use(function (req, res, next) {
  if (req.method !== "POST" || req.path.indexOf("/ondc/") !== 0) return next();
  var chunks = [], size = 0, done = false;
  function fail(code, msg) { if (done) return; done = true; res.status(code).json({ message: { ack: { status: "NACK" } }, error: { type: "JSON-SCHEMA-ERROR", code: "30000", message: msg } }); }
  req.on("data", function (c) { if (done) return; size += c.length; if (size > 10485760) { fail(413, "Body too large"); req.destroy(); return; } chunks.push(c); });
  req.on("end", function () {
    if (done) return;
    var zlib = require("zlib"), wire = Buffer.concat(chunks), enc = String(req.headers["content-encoding"] || "identity").toLowerCase().trim(), body = wire, lim = { maxOutputLength: 20971520 };
    try {
      if (enc === "gzip" || enc === "x-gzip") body = zlib.gunzipSync(wire, lim);
      else if (enc === "deflate") body = zlib.inflateSync(wire, lim);
      else if (enc === "br") body = zlib.brotliDecompressSync(wire, lim);
      else if (enc !== "identity" && enc !== "") return fail(415, "Unsupported encoding");
      req.rawWire = wire; req.rawBody = body; req.body = JSON.parse(body.toString("utf8") || "{}"); req._body = true;
    } catch (e) { return fail(400, "Bad body"); }
    done = true; next();
  });
  req.on("error", function () { fail(400, "Bad body"); });
});
app.use(express.json(Object.assign({verify:function(q,s,b){q.rawBody=b}},{ limit: "10mb" })));
try { require("./milan_markets.js")(app, function () { return { spMe: spMe, pfRecord: pfRecord }; }); } catch (e) { console.error("markets module:", e.message); }
try { require("./milan_notify.js")(app, function () { return { pool: pool, jwt: jwt, secret: JWT_SECRET }; }); } catch (e) { console.error("MILAN notify disabled:", e && e.message); }
try { require("./milan_speed.js")(app); } catch (e) { console.error("MILAN speed disabled:", e && e.message); }
try { require("./milan_views.js")(app, function () { return { pool: pool, jwt: jwt, secret: JWT_SECRET }; }); } catch (e) { console.error("MILAN views disabled:", e && e.message); }
try { require("./milan_lens.js")(app, function () { return { jwt: jwt, secret: JWT_SECRET }; }); } catch (e) { console.error("MILAN lens disabled:", e && e.message); } /* MILAN-LENS */
app.use(express.urlencoded({ extended: true }));
/* MILAN-HOME-LIVE: the home page links only crypto pages whose live price is answering, so no visitor or crawler lands on a paused coin page */
var __homeCache = { m: 0, src: "", key: "", out: "" };
app.get("/", function (req, res, next) {
  try {
    var f = path.join(__dirname, "../../frontend/index.html"), st = fs.statSync(f);
    if (st.mtimeMs !== __homeCache.m) __homeCache = { m: st.mtimeMs, src: fs.readFileSync(f, "utf8"), key: "", out: "" };
    var live = req.app.locals.milanCryptoPaths ? req.app.locals.milanCryptoPaths() : [];
    if (live.length < 3) return next();
    var key = live.join(",");
    if (key !== __homeCache.key) {
      var on = {}; live.forEach(function (x) { on["/" + x] = 1; });
      __homeCache.out = __homeCache.src.replace(/<li><a href="(\/crypto\/[a-z0-9-]+)">[^<]*<\/a><\/li>/g, function (m, h) { return on[h] ? m : ""; });
      __homeCache.key = key;
    }
    res.set("Cache-Control", "public, max-age=0"); res.type("html").send(__homeCache.out);
  } catch (e) { next(); }
});
/* MILAN-OLD-URLS: retired pages that Google still requests go to their closest live page with a 301 */
app.get(["/fortloom-ai", "/fortloom-ai.html"], function (req, res) { res.redirect(301, "/hindi-ai-chatbot"); });
app.get(["/music", "/music.html"], function (req, res) { res.status(410).set("Cache-Control", "public, max-age=86400").type("text/plain").send("This page was removed. MILAN is now an Android app: https://milanlife.in/download-milan-app"); });
app.use(express.static(path.join(__dirname, "../../frontend")));
var JWT_SECRET = (function () { var s = process.env.JWT_SECRET || ""; if (s.length < 16) { console.error("FATAL: JWT_SECRET missing or too short - refusing to start"); process.exit(1); } return s; })();
var DB_PASSWORD = (function () { var s = process.env.DB_PASSWORD || ""; if (!s) { console.error("FATAL: DB_PASSWORD missing in backend/.env - refusing to start"); process.exit(1); } return s; })();
var pool = mysql.createPool({ host: "localhost", user: "milan", password: DB_PASSWORD, database: "milan", waitForConnections: true, connectionLimit: 10 });
function makeDid() { return "did:milan:" + crypto.randomBytes(16).toString("hex"); }
function makeSpaceId(did) { return "space-" + crypto.createHash("sha256").update(did).digest("hex").slice(0, 24); }
app.get("/api/health", (req, res) => res.json({ ok: true, app: "MILAN", time: new Date().toISOString() }));

/* MILAN-SOCIAL-PEOPLE */
var SP_DID = /^did:milan:[0-9a-f]{32}$/;
async function spMe(req) {
  var t = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!t) { console.error("spMe 401: no token", req.originalUrl); return null; }
  var d; try { d = jwt.verify(t, JWT_SECRET); } catch (e) { console.error("spMe 401: jwt", e.message, req.originalUrl); return null; }
  var [r] = await pool.execute("SELECT id, did FROM users WHERE id = ?", [d.id]);
  if (!r.length) console.error("spMe 401: user id not found", d.id);
  return r.length ? r[0] : null;
}
function spAvatarUrl(did, spaceId) {
  var v = pfAvatarVer[String(spaceId)];
  return v ? "/api/social/avatar/" + did + "?v=" + encodeURIComponent(v) : "";
}
/* MILAN-REEL-LINK: shared reel links open the app, or the download page when the app is not installed */
app.get(["/r/:id", "/api/reel/:id"], function (req, res) {
  var id = String(req.params.id || "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return res.status(404).type("text").send("Not found");
  var n = crypto.randomBytes(12).toString("hex"), dl = "https://milanlife.in/?get=android", url = "https://milanlife.in" + req.path;
  var intent = "intent://reel/" + id + "#Intent;scheme=milanlife;package=life.milan.app;S.browser_fallback_url=" + encodeURIComponent(dl) + ";end";
  res.set("Cache-Control", "public, max-age=300");
  res.set("Content-Security-Policy", "default-src 'none'; img-src https://milanlife.in data:; style-src 'unsafe-inline'; script-src 'nonce-" + n + "'");
  res.type("html").send('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MILAN Reel</title>'
    + '<meta property="og:site_name" content="MILAN Life"><meta property="og:type" content="video.other"><meta property="og:title" content="MILAN Reel"><meta property="og:description" content="Watch this reel on MILAN, the Web5 social app.">'
    + '<meta property="og:image" content="https://milanlife.in/assets/og-milan-life.png?v=2"><meta property="og:url" content="' + url + '"><meta name="twitter:card" content="summary_large_image"><meta name="robots" content="noindex"><link rel="icon" href="https://milanlife.in/assets/favicon-48x48.png">'
    + '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 30% 20%,#2a1460,#050E2B 60%);color:#fff;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center}main{padding:28px;max-width:380px}'
    + '.logo{width:84px;height:84px;border-radius:50%;box-shadow:0 0 0 6px rgba(124,58,237,.18),0 0 50px rgba(6,182,212,.35);animation:p 2.4s ease-in-out infinite}@keyframes p{50%{transform:scale(1.06)}}'
    + 'h1{font-size:22px;margin:18px 0 6px}p{color:#94A3B8;margin:0 0 22px;font-size:14px}a{display:block;margin:10px 0;padding:14px;border-radius:14px;font-weight:700;font-size:15px;text-decoration:none;color:#fff}'
    + '.b1{background:linear-gradient(90deg,#7C3AED,#6366F1,#06B6D4)}.b2{background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14)}</style></head><body><main>'
    + '<img class="logo" src="https://milanlife.in/assets/favicon-192x192.png" alt="MILAN"><h1>MILAN Reel</h1><p id="msg">Opening in the MILAN app...</p>'
    + '<a class="b1" id="open" href="' + intent + '">Open in MILAN app</a><a class="b2" href="' + dl + '">Download MILAN for Android</a></main>'
    + '<script nonce="' + n + '">(function(){if(/Android/i.test(navigator.userAgent)){setTimeout(function(){location.href=document.getElementById("open").href},250)}else{document.getElementById("msg").textContent="MILAN is available for Android. Download it to watch this reel.";document.getElementById("open").style.display="none"}})();</script></body></html>');
});
app.get(["/social/avatar/:did", "/api/social/avatar/:did", "/api/avatar/:did"], async function (req, res) {
  if (String(req.params.did) === "did:milan:204304d6531908fb7511f68df9072881") { res.set("Cache-Control", "public, max-age=86400"); return res.sendFile(require("path").resolve(__dirname, "../../frontend/assets/favicon-512x512.png")); }
  try {
    var did = String(req.params.did || "");
    if (!SP_DID.test(did)) return res.status(400).end();
    var bl = await pfGetBlob(did, "avatar");
    if (!bl || bl.mime.indexOf("image/") !== 0) return res.status(404).end();
    res.set("Content-Type", bl.mime);
    res.set("Cache-Control", "public, max-age=300");
    res.send(bl.data);
  } catch (e) { res.status(404).end(); }
});
/* MILAN-CONNECTIONS-ENGINE: every follow/friend link is a record in BOTH users' own DWN engines */
function cnId(a, b) { return "conn-" + crypto.createHash("sha1").update(a < b ? a + "|" + b : b + "|" + a).digest("hex").slice(0, 24); }
async function cnList(did) {
  var r = await pfRecord(did, "query", { protocol: "milan-connection", limit: 200 });
  return (r && r.status === 200 && r.body && r.body.items ? r.body.items : []).map(function (it) { return it.data; }).filter(function (c) { return c && c.fromDid && c.toDid; });
}
async function cnGet(did, id) { var r = await pfRecord(did, "read", { recordId: id }); return r && r.status === 200 && r.body ? r.body.data : null; }
async function cnPut(c) {
  await chEnsureEngine(c.fromDid); await chEnsureEngine(c.toDid);
  var body = { recordId: c.id, protocol: "milan-connection", protocolPath: "connection", createdMs: c.createdMs, data: c };
  var x = await pfRecord(c.fromDid, "write", body), y = await pfRecord(c.toDid, "write", body);
  return !!(x && x.status === 201 && y && y.status === 201);
}
async function cnDel(c) { await pfRecord(c.fromDid, "delete", { recordId: c.id }); await pfRecord(c.toDid, "delete", { recordId: c.id }); }
/* FRIENDS-COUNT (12 Dec 2026): read-only friend count for any member, used by the profile view */
app.get("/api/social/friends-count", async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var did = String(req.query.did || me.did);
    if (!/^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/i.test(did)) return res.status(400).json({ error: "Invalid DID" });
    var list = await cnList(did);
    res.set("Cache-Control", "no-store");
    res.json({ did: did, friends: (list || []).filter(function (c) { return c && c.status === "accepted"; }).length });
  } catch (e) { console.error("friends-count:", e.message); res.status(500).json({ error: "Could not load friends." }); }
});
app.get(["/social/people", "/api/social/people"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var [users] = await pool.execute("SELECT id, name, did, space_id FROM users WHERE did <> ? ORDER BY name ASC", [me.did]);
    var map = {};
    (await cnList(me.did)).forEach(function (c) {
      var other = c.fromDid === me.did ? c.toDid : c.fromDid;
      map[other] = { status: c.status === "accepted" ? "friends" : (c.fromDid === me.did ? "sent" : "received"), id: c.id };
    });
    res.set("Cache-Control", "no-store");
    res.json(users.map(function (u) {
      var m = map[u.did];
      return { did: u.did, name: u.name, avatar: spAvatarUrl(u.did, u.space_id), connectionStatus: m ? m.status : "none", connectionId: m ? m.id : null };
    }));
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load people." }); }
});
app.post(["/connections", "/api/connections"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var to = String((req.body || {}).toDid || "");
    if (!SP_DID.test(to) || to === me.did) return res.status(400).json({ error: "Invalid DID" });
    var [u] = await pool.execute("SELECT id FROM users WHERE did = ?", [to]);
    if (!u.length) return res.status(404).json({ error: "User not found" });
    var id = cnId(me.did, to), now = Date.now();
    var ex = await cnGet(me.did, id);
    if (ex) {
      if (ex.status === "accepted") return res.json({ status: "accepted", id: id });
      if (ex.fromDid === to) {
        ex.status = "accepted"; ex.updatedMs = now;
        if (!(await cnPut(ex))) return res.status(503).json({ error: "DWN not available." });
        pushNotify(to, "follow_accepted", me.did, "/app.html#people");
        return res.json({ status: "accepted", id: id });
      }
      return res.json({ status: "pending", id: id });
    }
    if (!(await cnPut({ id: id, fromDid: me.did, toDid: to, status: "pending", createdMs: now, updatedMs: now }))) return res.status(503).json({ error: "DWN not available." });
    pushNotify(to, "follow_request", me.did, "/app.html#people");
    res.status(201).json({ status: "pending", id: id });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not send request." }); }
});
app.post(["/connections/:id/approve", "/api/connections/:id/approve"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var id = String(req.params.id || "");
    var c = /^conn-[0-9a-f]{24}$/.test(id) ? await cnGet(me.did, id) : null;
    if (!c || c.toDid !== me.did || c.status !== "pending") return res.status(404).json({ error: "Request not found" });
    c.status = "accepted"; c.updatedMs = Date.now();
    if (!(await cnPut(c))) return res.status(503).json({ error: "DWN not available." });
    pushNotify(c.fromDid, "follow_accepted", me.did, "/app.html#people");
    res.json({ ok: true, status: "accepted" });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not accept." }); }
});
/* MILAN-FOLLOW-ACCEPT: a follow becomes a friend request; accepting it makes both people friends (chat and sharing open) */
app.get("/api/connections/mine", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var items = (await cnList(me.did)).map(function (c) {
      var other = c.fromDid === me.did ? c.toDid : c.fromDid;
      return { did: other, id: c.id, status: c.status === "accepted" ? "friends" : (c.fromDid === me.did ? "sent" : "received") };
    });
    res.set("Cache-Control", "no-store"); res.json({ items: items });
  } catch (e) { console.error("connections mine:", e.message); res.status(500).json({ error: "Could not load friends." }); }
});
app.post("/api/connections/accept", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var other = String((req.body || {}).did || "");
    if (!SP_DID.test(other) || other === me.did) return res.status(400).json({ error: "Invalid DID" });
    var id = cnId(me.did, other), now = Date.now(), c = await cnGet(me.did, id);
    if (c && c.status === "accepted") return res.json({ status: "friends" });
    if (!(c && c.toDid === me.did)) {
      var [f] = await pool.execute("SELECT 1 AS x FROM follows WHERE follower = ? AND followee = ? LIMIT 1", [other, me.did]);
      if (!f.length) return res.status(404).json({ error: "This person has not followed you." });
    }
    var rec = c || { id: id, fromDid: other, toDid: me.did, createdMs: now };
    rec.status = "accepted"; rec.updatedMs = now;
    if (!(await cnPut(rec))) return res.status(503).json({ error: "DWN not available." });
    pushNotify(other, "follow_accepted", me.did, "/app.html#people");
    res.json({ status: "friends" });
  } catch (e) { console.error("connections accept:", e.message); res.status(500).json({ error: "Could not accept." }); }
});
app.post(["/connections/:id/reject", "/api/connections/:id/reject"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var id = String(req.params.id || "");
    var c = /^conn-[0-9a-f]{24}$/.test(id) ? await cnGet(me.did, id) : null;
    if (!c || c.toDid !== me.did || c.status !== "pending") return res.status(404).json({ error: "Request not found" });
    await cnDel(c);
    res.json({ ok: true, status: "rejected" });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not decline." }); }
});
app.get(["/social/notifications", "/api/social/notifications"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var out = [];
    (await cnList(me.did)).forEach(function (c) {
      if (c.status === "pending" && c.toDid === me.did) out.push({ type: "follow_request", actorDid: c.fromDid, createdAt: new Date(Number(c.createdMs)).toISOString(), t: Number(c.createdMs) });
      else if (c.status === "accepted" && c.fromDid === me.did) out.push({ type: "follow_accepted", actorDid: c.toDid, createdAt: new Date(Number(c.updatedMs || c.createdMs)).toISOString(), t: Number(c.updatedMs || c.createdMs) });
    });
    out.sort(function (a, b) { return b.t - a.t; });
    res.set("Cache-Control", "no-store");
    res.json(out.map(function (x) { return { type: x.type, actorDid: x.actorDid, createdAt: x.createdAt }; }));
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load notifications" }); }
});
app.get(["/social/summary", "/api/social/summary"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var [rows] = await pool.execute("SELECT COUNT(*) AS n FROM users WHERE did <> ?", [me.did]);
    var friends = 0, requests = 0, sent = 0;
    (await cnList(me.did)).forEach(function (c) {
      if (c.status === "accepted") friends++;
      else if (c.toDid === me.did) requests++;
      else sent++;
    });
    res.set("Cache-Control", "no-store");
    res.json({ counts: { people: Number(rows[0].n) || 0, friends: friends, requests: requests, sent: sent } });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load summary." }); }
});
/* MILAN-CONNECTIONS-ENGINE-END */

/* MILAN-CHAT */
function chKey(a, b) { return a < b ? a + "|" + b : b + "|" + a; }
async function chFriends(did) {
  return (await cnList(did)).filter(function (c) { return c.status === "accepted"; }).map(function (c) { return c.fromDid === did ? c.toDid : c.fromDid; });
}
async function chIsFriend(a, b) {
  var c = await cnGet(a, cnId(a, b));
  return !!(c && c.status === "accepted");
}
async function chPersons(dids) {
  if (!dids.length) return [];
  var [r] = await pool.query("SELECT name, did, space_id FROM users WHERE did IN (?) ORDER BY name ASC", [dids]);
  return r.map(function (u) { return { did: u.did, name: u.name, avatar: spAvatarUrl(u.did, u.space_id) }; });
}
function chMsg(r) {
  return { id: String(r.id), messageId: r.message_id, conversationId: r.conv_key, senderDid: r.sender_did, recipientDid: r.recipient_did, text: r.body,
    sentAt: new Date(Number(r.sent_ms)).toISOString(), readAt: r.read_ms ? new Date(Number(r.read_ms)).toISOString() : null, status: "sent" };
}
var chClients = new Map();
function chPush(did, payload) {
  var set = chClients.get(did); if (!set) return;
  var line = "data: " + JSON.stringify(payload) + "\n\n";
  set.forEach(function (r) { try { r.write(line); } catch (e) {} });
}
app.get(["/events", "/api/events"], async function (req, res) {
  try {
    var d = jwt.verify(String(req.query.token || ""), JWT_SECRET);
    var [r] = await pool.execute("SELECT did FROM users WHERE id = ?", [d.id]);
    if (!r.length) return res.status(401).end();
    var did = r[0].did;
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
    if (res.flushHeaders) res.flushHeaders();
    res.write(": ok\n\n");
    if (!chClients.has(did)) chClients.set(did, new Set());
    chClients.get(did).add(res);
    var hb = setInterval(function () { try { res.write(": hb\n\n"); } catch (e) {} }, 25000);
    req.on("close", function () { clearInterval(hb); var s = chClients.get(did); if (s) { s.delete(res); if (!s.size) chClients.delete(did); } });
  } catch (e) { res.status(401).end(); }
});
app.get(["/chat/people", "/api/chat/people"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var q = String(req.query.q || "").trim().toLowerCase();
    var list = await chPersons(await chFriends(me.did));
    if (q) list = list.filter(function (p) { return String(p.name || "").toLowerCase().indexOf(q) > -1 || String(p.did).toLowerCase().indexOf(q) > -1; });
    res.set("Cache-Control", "no-store");
    res.json(list);
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load friends." }); }
});
/* MILAN-CHAT-DWN-START */
/* MILAN-CHAT-ENGINE v1: chat lives in each user's own DWN engine (LevelDB); delivery is engine-to-engine */
var chHttp = require("http");
var CH_REG = "/etc/milan-dwn/registry.tsv";
var CH_INST = "/etc/milan-dwn/instances";
function chEngine(did) {
  try {
    var lines = fs.readFileSync(CH_REG, "utf8").split("\n");
    for (var i = 0; i < lines.length; i++) {
      var p = lines[i].split("\t");
      if (p[0] === did && /^space-[0-9a-f]{24}$/.test(p[2] || "")) {
        var env = fs.readFileSync(path.join(CH_INST, p[2] + ".env"), "utf8");
        var m = /^DWN_RPC_TOKEN=([0-9a-f]+)$/m.exec(env);
        if (m) return { port: Number(p[1]), token: m[1] };
      }
    }
  } catch (e) {}
  return null;
}
function chCall(eng, route, body) {
  return new Promise(function (resolve, reject) {
    var data = JSON.stringify(body);
    var rq = chHttp.request({ host: "127.0.0.1", port: eng.port, path: "/internal/chat/" + route, method: "POST", timeout: 8000,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), Authorization: "Bearer " + eng.token } }, function (rs) {
      var buf = ""; rs.setEncoding("utf8");
      rs.on("data", function (c) { buf += c; });
      rs.on("end", function () { try { resolve({ status: rs.statusCode, body: JSON.parse(buf || "{}") }); } catch (e) { reject(e); } });
    });
    rq.on("timeout", function () { rq.destroy(new Error("engine timeout")); });
    rq.on("error", reject);
    rq.end(data);
  });
}
var chExec = require("child_process").execFile;
function chProvision(spaceId, did) {
  return new Promise(function (resolve) {
    if (!/^space-[0-9a-f]{24}$/.test(String(spaceId || "")) || !SP_DID.test(String(did || ""))) return resolve(false);
    var base = path.join("/var/lib/milan-dwn/requests", "r-" + Date.now() + "-" + crypto.randomBytes(6).toString("hex"));
    try { fs.writeFileSync(base + ".tmp", spaceId + " " + did + "\n"); fs.renameSync(base + ".tmp", base + ".req"); }
    catch (e) { console.error("dwn provision request:", e.message); return resolve(false); }
    var t0 = Date.now();
    (function poll() {
      try {
        if (fs.existsSync(base + ".done")) {
          var out = fs.readFileSync(base + ".done", "utf8"); try { fs.unlinkSync(base + ".done"); } catch (e) {}
          if (out.indexOf("ok ") !== 0) console.error("dwn provision failed:", spaceId, out.trim());
          return resolve(out.indexOf("ok ") === 0);
        }
      } catch (e) {}
      if (Date.now() - t0 > 20000) { console.error("dwn provision timeout:", spaceId); return resolve(false); }
      setTimeout(poll, 250);
    })();
  });
}
async function chEnsureEngine(did) {
  var eng = chEngine(did);
  if (eng) return eng;
  try {
    var [r] = await pool.execute("SELECT space_id FROM users WHERE did = ?", [did]);
    if (!r.length) return null;
    if (await chProvision(r[0].space_id, did)) { await new Promise(function (ok) { setTimeout(ok, 1500); }); return chEngine(did); }
  } catch (e) { console.error("chEnsureEngine:", e.message); }
  return null;
}
function chFromEng(m) {
  return { id: String(m.sentMs), messageId: m.messageId, conversationId: chKey(m.senderDid, m.recipientDid), senderDid: m.senderDid, recipientDid: m.recipientDid, text: m.text,
    sentAt: new Date(Number(m.sentMs)).toISOString(), readAt: m.readMs ? new Date(Number(m.readMs)).toISOString() : null, deletedForEveryone: !!m.deletedForEveryone, deletedAt: m.deletedAt ? new Date(Number(m.deletedAt)).toISOString() : null, deletedByDid: m.deletedByDid || null, status: "sent" };
}
app.delete(["/chat/with/:did/messages/:mid", "/api/chat/with/:did/messages/:mid"], async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var other = String(req.params.did || ""); if (!SP_DID.test(other) || other === me.did) return res.status(400).json({ error: "Invalid DID" });
    var mid = String(req.params.mid || ""); if (!/^[\w.\-]{1,64}$/.test(mid)) return res.status(400).json({ error: "Invalid message." });
    var mode = String((req.body || {}).mode || ""); if (mode !== "me" && mode !== "everyone") return res.status(400).json({ error: "Choose delete for me or delete for everyone." });
    var eng = await chEnsureEngine(me.did); if (!eng) return res.status(503).json({ error: "Your DWN is not available." });
    if (mode === "everyone") await chEnsureEngine(other);
    var r = await chCall(eng, "delete", { peerDid: other, messageId: mid, mode: mode });
    if (r.status === 403) return res.status(403).json({ error: "You can delete for everyone only the messages you sent." });
    if (r.status === 404) return res.status(404).json({ error: "This message was not found." });
    if (r.status !== 200) return res.status(502).json({ error: "Could not delete this message. Please try again." });
    res.json(mode === "everyone" ? { success: true, message: chFromEng(r.body.message), notified: !!r.body.notified } : { success: true, hidden: true });
  } catch (e) { console.error("chat delete:", e.message); res.status(500).json({ error: "Could not delete this message." }); }
});
app.get(["/chat/conversations", "/api/chat/conversations"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var fr = await chFriends(me.did);
    if (!fr.length) return res.json({ conversations: [] });
    var eng = await chEnsureEngine(me.did);
    if (!eng) return res.status(503).json({ error: "Your DWN is not available." });
    var pm = {}; (await chPersons(fr)).forEach(function (p) { pm[p.did] = p; });
    var rows = await Promise.all(fr.filter(function (o) { return pm[o]; }).map(async function (other) {
      try {
        var r = await chCall(eng, "history", { peerDid: other, limit: 1 });
        var ms = (r.body && r.body.messages) || [];
        if (!ms.length) return null;
        var last = ms[ms.length - 1];
        return { person: pm[other], lastMessage: String(last.text).slice(0, 120), lastMessageAt: new Date(Number(last.sentMs)).toISOString(), lastSenderDid: last.senderDid };
      } catch (e) { return null; }
    }));
    var out = rows.filter(Boolean);
    out.sort(function (a, b) { return a.lastMessageAt < b.lastMessageAt ? 1 : -1; });
    res.set("Cache-Control", "no-store");
    res.json({ conversations: out });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load conversations." }); }
});
app.get(["/chat/with/:did", "/api/chat/with/:did"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var other = String(req.params.did || "");
    if (!SP_DID.test(other)) return res.status(400).json({ error: "Invalid DID" });
    if (!(await chIsFriend(me.did, other))) return res.status(403).json({ error: "You can chat only with friends." });
    var eng = await chEnsureEngine(me.did);
    if (!eng) return res.status(503).json({ error: "Your DWN is not available." });
    var after = 0;
    if (req.query.after !== undefined) { after = Date.parse(String(req.query.after || "")); if (!isFinite(after)) after = 0; }
    var r = await chCall(eng, "history", { peerDid: other, afterMs: after, limit: 200 });
    var msgs = ((r.body && r.body.messages) || []).map(chFromEng);
    var extras = { reacts: {}, edits: {}, replies: {} };
    try { extras = await cxGet(me.did, other); } catch (e) { }
    /* MILAN-VANISH: a vanish message disappears one minute after it is seen; the sender's DWN deletes it for both */
    try {
      var vz = extras.vanish || {}, nowv = Date.now();
      msgs = msgs.filter(function (m) {
        if (!vz[m.messageId]) return true;
        if (m.deletedForEveryone) return false;
        var rd = m.readAt ? Date.parse(m.readAt) : 0;
        if (rd && nowv - rd > 60000) { if (m.senderDid === me.did) Promise.resolve(chCall(eng, "delete", { peerDid: other, messageId: m.messageId, mode: "everyone" })).catch(function () {}); return false; }
        return true;
      });
    } catch (e) { }
    res.set("Cache-Control", "no-store");
    res.json({ messages: msgs, hiddenMessageIds: [], extras: extras });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load messages." }); }
});
app.post(["/chat/with/:did/messages", "/api/chat/with/:did/messages"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var to = String(req.params.did || "");
    if (!SP_DID.test(to) || to === me.did) return res.status(400).json({ error: "Invalid DID" });
    if (!(await chIsFriend(me.did, to))) return res.status(403).json({ error: "You can message only friends. Send a follow request and wait until it is accepted." });
    /* MILAN-CHAT-RULES: the recipient's block list and who-can-message setting are checked before anything is stored; on error, nothing is sent */
    if (app.locals.milanSettingsByDid) {
      try {
        var rs = await app.locals.milanSettingsByDid(to), wm = String((rs.privacy || {}).whoCanMessage || "everyone"), myEm = String(me.email || "").toLowerCase();
        var blockedMe = rs.blocked.some(function (bl) { return bl && ((bl.did && bl.did === me.did) || (bl.email && myEm && bl.email === myEm)); });
        if (blockedMe || wm === "noone" || wm === "nobody") return res.status(403).json({ error: "This person is not accepting messages from you." });
      } catch (e) { console.error("chat rules:", e.message); return res.status(503).json({ error: "Message could not be sent right now. Please try again." }); }
    }
    var text = String((req.body || {}).text || "").trim();
    if (!text) return res.status(400).json({ error: "Message is empty." });
    if (text.length > 4000) return res.status(400).json({ error: "Message is too long." });
    var mid = String((req.body || {}).clientMessageId || "").replace(/[^\w.\-]/g, "").slice(0, 64) || crypto.randomBytes(12).toString("hex");
    var eng = await chEnsureEngine(me.did);
    if (!eng) return res.status(503).json({ error: "Your DWN is not available." });
    await chEnsureEngine(to);
    var r = await chCall(eng, "send", { recipientDid: to, messageId: mid, text: text });
    if (r.status === 409) return res.status(409).json({ error: "Message id already used." });
    if (r.status !== 201 || !r.body.message) return res.status(502).json({ error: "Your DWN could not store the message." });
    if (!r.body.delivered) console.warn("chat: stored in sender DWN but not yet delivered to", to);
    var msg = chFromEng(r.body.message);
    try { await cxLock(cxId(me.did, to), async function () { var cx = await cxGet(me.did, to); if (!cx.vanishOn) return; cx.vanish[mid] = 1; await cxPut(me.did, to, cxTrim(cx)); }); } catch (e) { console.error("chat vanish:", e.message); }
    var rto = String((req.body || {}).replyTo || "");
    if (rto && /^[\w.\-]{1,64}$/.test(rto) && rto !== mid) {
      try { await cxLock(cxId(me.did, to), async function () { var cx = await cxGet(me.did, to); cx.replies[mid] = rto; await cxPut(me.did, to, cxTrim(cx)); }); msg.replyTo = rto; }
      catch (e) { console.error("chat reply:", e.message); }
    }
    var ev = { type: "notify", notifType: "chat_message", message: msg };
    chPush(to, ev); chPush(me.did, ev);
    pushNotify(to, "chat_message", me.did, "/chat/");
    res.status(201).json({ message: msg });
  } catch (e) { console.error(e); res.status(500).json({ error: "Message could not be sent." }); }
});
app.post(["/chat/with/:did/read", "/api/chat/with/:did/read"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var other = String(req.params.did || "");
    if (!SP_DID.test(other) || !(await chIsFriend(me.did, other))) return res.status(403).json({ error: "Friends only." });
    var ids = ((req.body || {}).messageIds || []).map(String).slice(0, 200);
    var eng = await chEnsureEngine(me.did);
    if (ids.length && eng) {
      var r = await chCall(eng, "read", { senderDid: other, messageIds: ids });
      var at = new Date(Number((r.body && r.body.readMs) || Date.now())).toISOString();
      ((r.body && r.body.updated) || []).forEach(function (id) {
        chPush(other, { type: "notify", notifType: "chat_read", readerDid: me.did, messageId: id, readAt: at });
      });
    }
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Failed." }); }
});
/* MILAN-CHAT-DWN-END */
/* MILAN-CHAT-EXTRAS: reactions, replies and edits; one hidden record per conversation, kept in both people's DWNs */
var CX_EMOJI = ["\u2764\uFE0F", "\uD83D\uDE02", "\uD83D\uDE2E", "\uD83D\uDE22", "\uD83D\uDD25", "\uD83D\uDC4D"];
var cxLocks = {};
function cxLock(k, fn) { var prev = cxLocks[k] || Promise.resolve(); var run = prev.then(fn, fn); cxLocks[k] = run.catch(function () {}); return run; }
function cxId(a, b) { return "cmeta-" + crypto.createHash("sha1").update(chKey(a, b)).digest("hex").slice(0, 24); }
async function cxGet(did, other) {
  var r = await pfRecord(did, "read", { recordId: cxId(did, other) });
  var d = r && r.status === 200 && r.body && r.body.data ? r.body.data : {};
  function o(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }
  return { reacts: o(d.reacts), edits: o(d.edits), replies: o(d.replies), vanish: o(d.vanish), vanishOn: !!d.vanishOn };
}
function cxTrim(cx) { ["reacts", "edits", "replies", "vanish"].forEach(function (k) { var ks = Object.keys(cx[k]); if (ks.length > 800) ks.slice(0, ks.length - 800).forEach(function (z) { delete cx[k][z]; }); }); return cx; }
async function cxPut(a, b, cx) {
  await chEnsureEngine(a); await chEnsureEngine(b);
  var body = { recordId: cxId(a, b), protocol: "milan-chat-meta", protocolPath: "meta", createdMs: 1, data: cx };
  var p = await pfRecord(a, "write", body), q = await pfRecord(b, "write", body);
  return !!(p && (p.status === 201 || p.status === 200) && q && (q.status === 201 || q.status === 200));
}
async function cxFriend(req, res) {
  var me = await spMe(req); if (!me) { res.status(401).json({ error: "Please sign in again." }); return null; }
  var other = String(req.params.did || "");
  if (!SP_DID.test(other) || other === me.did || !(await chIsFriend(me.did, other))) { res.status(403).json({ error: "Friends only." }); return null; }
  var mid = String((req.body || {}).messageId || "");
  if (!/^[\w.\-]{1,64}$/.test(mid)) { res.status(400).json({ error: "Invalid message." }); return null; }
  return { me: me, other: other, mid: mid };
}
app.post(["/chat/with/:did/react", "/api/chat/with/:did/react"], async function (req, res) {
  try {
    var c = await cxFriend(req, res); if (!c) return;
    var emo = String((req.body || {}).emoji || "");
    if (emo && CX_EMOJI.indexOf(emo) < 0) return res.status(400).json({ error: "Choose one of the reactions." });
    var x = await cxLock(cxId(c.me.did, c.other), async function () {
      var cx = await cxGet(c.me.did, c.other), m = cx.reacts[c.mid] && typeof cx.reacts[c.mid] === "object" ? cx.reacts[c.mid] : {};
      if (emo) m[c.me.did] = emo; else delete m[c.me.did];
      if (Object.keys(m).length) cx.reacts[c.mid] = m; else delete cx.reacts[c.mid];
      if (!(await cxPut(c.me.did, c.other, cxTrim(cx)))) throw new Error("dwn write");
      return cx;
    });
    chPush(c.other, { type: "notify", notifType: "chat_extra", senderDid: c.me.did });
    res.json({ extras: x });
  } catch (e) { console.error("chat react:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not react." }); }
});
app.post(["/chat/with/:did/edit", "/api/chat/with/:did/edit"], async function (req, res) {
  try {
    var c = await cxFriend(req, res); if (!c) return;
    var text = String((req.body || {}).text || "").trim();
    if (!text) return res.status(400).json({ error: "Message is empty." });
    if (text.length > 4000) return res.status(400).json({ error: "Message is too long." });
    var eng = await chEnsureEngine(c.me.did); if (!eng) return res.status(503).json({ error: "Your DWN is not available." });
    var h = await chCall(eng, "history", { peerDid: c.other, limit: 200 });
    var orig = ((h.body && h.body.messages) || []).filter(function (m) { return m.messageId === c.mid; })[0];
    if (!orig || orig.senderDid !== c.me.did || orig.deletedForEveryone) return res.status(403).json({ error: "You can edit only your own messages." });
    if (/\[milan-voice:/.test(String(orig.text || ""))) return res.status(400).json({ error: "Voice messages cannot be edited." });
    if (Date.now() - Number(orig.sentMs) > 15 * 60000) return res.status(400).json({ error: "Messages can be edited for 15 minutes after sending." });
    var x = await cxLock(cxId(c.me.did, c.other), async function () {
      var cx = await cxGet(c.me.did, c.other); cx.edits[c.mid] = { text: text, at: Date.now() };
      if (!(await cxPut(c.me.did, c.other, cxTrim(cx)))) throw new Error("dwn write");
      return cx;
    });
    chPush(c.other, { type: "notify", notifType: "chat_extra", senderDid: c.me.did });
    res.json({ extras: x });
  } catch (e) { console.error("chat edit:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not edit." }); }
});
app.post(["/chat/with/:did/vanish", "/api/chat/with/:did/vanish"], async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var other = String(req.params.did || "");
    if (!SP_DID.test(other) || other === me.did || !(await chIsFriend(me.did, other))) return res.status(403).json({ error: "Friends only." });
    var on = (req.body || {}).on === true;
    var x = await cxLock(cxId(me.did, other), async function () { var cx = await cxGet(me.did, other); cx.vanishOn = on; if (!(await cxPut(me.did, other, cxTrim(cx)))) throw new Error("dwn write"); return cx; });
    chPush(other, { type: "notify", notifType: "chat_extra", senderDid: me.did });
    res.json({ extras: x });
  } catch (e) { console.error("chat vanish:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not change vanish mode." }); }
});
/* MILAN-CALLS: voice and video call signalling by long-poll, plus short-lived TURN credentials for WebRTC */
var callQ = new Map(), callWait = new Map(), calls = new Map();
var CALL_KINDS = ["ringing", "accept", "reject", "end", "busy", "offer", "answer", "ice"];
function callPush(did, ev) {
  var q = callQ.get(did) || []; q.push(Object.assign({ at: Date.now() }, ev)); callQ.set(did, q.slice(-60));
  var w = callWait.get(did); if (w) { callWait.delete(did); w.forEach(function (fn) { try { fn(); } catch (e) {} }); }
}
function callTake(did) { var now = Date.now(), q = (callQ.get(did) || []).filter(function (e) { return now - e.at < 60000; }); callQ.delete(did); return q; }
function callBusy(did) { var b = false; calls.forEach(function (c) { if (c.from === did || c.to === did) b = true; }); return b || !!roomOf(did); }
setInterval(function () {
  var now = Date.now();
  calls.forEach(function (c, id) {
    if (c.state === "ringing" && now - c.at > 45000) { callPush(c.from, { kind: "missed", callId: id }); callPush(c.to, { kind: "end", callId: id }); fcmSend(c.to, { type: "call_end", callId: id }); callLog(c, "missed", 0); callMissed(c); calls.delete(id); }
    else if (now - c.at > 4 * 3600 * 1000) calls.delete(id);
  });
}, 10000).unref();
function turnCreds(did) {
  var sec = "", host = process.env.TURN_HOST || "52.62.44.225";
  try { sec = fs.readFileSync("/etc/milan-turn.secret", "utf8").trim(); } catch (e) { }
  var ice = [{ urls: ["stun:" + host + ":3478", "stun:stun.l.google.com:19302"] }];
  if (sec) {
    var user = Math.floor(Date.now() / 1000 + 6 * 3600) + ":" + String(did).slice(-12);
    ice.push({ urls: ["turn:" + host + ":3478?transport=udp", "turn:" + host + ":3478?transport=tcp"], username: user, credential: crypto.createHmac("sha1", sec).update(user).digest("base64") });
  }
  return ice;
}
/* MILAN-CALL-PUSH: ring the phone through Firebase Cloud Messaging even when the app is closed */
pool.query("CREATE TABLE IF NOT EXISTS fcm_tokens (token VARCHAR(255) PRIMARY KEY, did VARCHAR(120) NOT NULL, ek CHAR(64) NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, KEY k_did (did))").catch(function (e) { console.error("fcm_tokens table:", e.message); });
var fcmSa = null, fcmTok = null, fcmTokExp = 0;
function fcmAccount() { if (fcmSa) return fcmSa; try { fcmSa = JSON.parse(fs.readFileSync("/etc/milan-fcm.json", "utf8")); } catch (e) { fcmSa = null; } return fcmSa; }
function fcmHttps(host, path, headers, body) {
  return new Promise(function (resolve) {
    var data = typeof body === "string" ? body : JSON.stringify(body);
    var rq = require("https").request({ host: host, path: path, method: "POST", timeout: 8000, headers: Object.assign({ "Content-Length": Buffer.byteLength(data) }, headers) }, function (rs) {
      var b = ""; rs.setEncoding("utf8"); rs.on("data", function (c) { b += c; });
      rs.on("end", function () { var j = null; try { j = JSON.parse(b); } catch (e) { } resolve({ status: rs.statusCode, body: j }); });
    });
    rq.on("timeout", function () { rq.destroy(); }); rq.on("error", function () { resolve(null); }); rq.end(data);
  });
}
async function fcmAccess() {
  var sa = fcmAccount(); if (!sa) return null;
  if (fcmTok && Date.now() < fcmTokExp - 60000) return fcmTok;
  var now = Math.floor(Date.now() / 1000);
  var assertion = jwt.sign({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }, sa.private_key, { algorithm: "RS256" });
  var r = await fcmHttps("oauth2.googleapis.com", "/token", { "Content-Type": "application/x-www-form-urlencoded" }, "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + encodeURIComponent(assertion));
  if (!r || r.status !== 200 || !r.body || !r.body.access_token) { console.error("fcm auth failed", r && r.status); return null; }
  fcmTok = r.body.access_token; fcmTokExp = Date.now() + (Number(r.body.expires_in) || 3600) * 1000; return fcmTok;
}
/* MILAN-PUSH-SEAL: call pushes are AES-256-GCM encrypted with a key only the phone and MILAN hold, so Google cannot read who is calling */
function fcmSeal(hex, d) {
  var iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", Buffer.from(hex, "hex"), iv);
  var ct = Buffer.concat([c.update(JSON.stringify(d), "utf8"), c.final()]);
  return { e: Buffer.concat([iv, ct, c.getAuthTag()]).toString("base64") };
}
async function fcmSend(did, data) {
  try {
    var sa = fcmAccount(); if (!sa) return;
    var [rows] = await pool.execute("SELECT token, ek FROM fcm_tokens WHERE did = ? ORDER BY updated_at DESC LIMIT 5", [did]);
    if (!rows.length) return;
    var at = await fcmAccess(); if (!at) return;
    var d = {}; Object.keys(data).forEach(function (k) { d[k] = String(data[k]); });
    await Promise.all(rows.map(async function (row) {
      var r = await fcmHttps("fcm.googleapis.com", "/v1/projects/" + sa.project_id + "/messages:send", { "Content-Type": "application/json", Authorization: "Bearer " + at }, { message: { token: row.token, data: row.ek ? fcmSeal(row.ek, d) : d, android: { priority: "HIGH", ttl: "40s" } } });
      if (r && r.status !== 200) console.error("fcm send refused", r.status, ((r.body || {}).error || {}).status || "", ((r.body || {}).error || {}).message || "");
      if (r && (r.status === 404 || (r.status === 400 && /registration token|UNREGISTERED/i.test(JSON.stringify(r.body || {}))))) await pool.execute("DELETE FROM fcm_tokens WHERE token = ?", [row.token]);
    }));
  } catch (e) { console.error("fcm send:", e.message); }
}
app.post("/api/fcm/token", async function (req, res) {
  var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
  var t = String((req.body || {}).token || "");
  if (!/^[\w:\-.]{20,255}$/.test(t)) return res.status(400).json({ error: "Invalid token." });
  var pk = String((req.body || {}).key || ""); if (!/^[0-9a-f]{64}$/.test(pk)) pk = null;
  try { await pool.execute("INSERT INTO fcm_tokens (token, did, ek) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE did = VALUES(did), ek = COALESCE(VALUES(ek), ek), updated_at = CURRENT_TIMESTAMP", [t, me.did, pk]); res.json({ ok: true }); }
  catch (e) { console.error("fcm token:", e.message); res.status(500).json({ error: "Could not save." }); }
});
/* MILAN-CALL-LOG: every call leaves an entry in the chat; a missed call also notifies the person who was called */
async function callLog(c, outcome, secs) {
  try {
    var eng = await chEnsureEngine(c.from); if (!eng) return;
    await chEnsureEngine(c.to);
    var mid = "call-" + require("crypto").randomBytes(8).toString("hex");
    var text = "[milan-call:" + outcome + ":" + (c.video ? "video" : "voice") + ":" + Math.max(0, Math.round(secs || 0)) + "]";
    var r = await chCall(eng, "send", { recipientDid: c.to, messageId: mid, text: text });
    if (r && r.status === 201 && r.body && r.body.message) { var ev = { type: "notify", notifType: "chat_message", message: chFromEng(r.body.message) }; chPush(c.to, ev); chPush(c.from, ev); }
  } catch (e) { console.error("call log:", e.message); }
}
function callMissed(c) {
  fcmSend(c.to, { type: "missed_call", name: c.name || "MILAN user", video: c.video ? "true" : "false" });
}
app.get("/api/calls/ice", async function (req, res) {
  var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
  res.set("Cache-Control", "no-store"); res.json({ iceServers: turnCreds(me.did) });
});
app.post("/api/calls/start", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var to = String((req.body || {}).to || ""), video = (req.body || {}).video === true;
    if (!SP_DID.test(to) || to === me.did || !(await chIsFriend(me.did, to))) return res.status(403).json({ error: "You can call only your friends." });
    if (callBusy(me.did)) return res.status(409).json({ error: "You are already in a call." });
    if (callBusy(to)) return res.json({ busy: true });
    var id = require("crypto").randomBytes(9).toString("hex"), p = (await chPersons([me.did]))[0] || {};
    calls.set(id, { from: me.did, to: to, video: video, state: "ringing", at: Date.now(), name: p.name || "MILAN user" });
    callPush(to, { kind: "ring", callId: id, from: me.did, name: p.name || "MILAN user", video: video });
    fcmSend(to, { type: "call", callId: id, caller: me.did, name: p.name || "MILAN user", video: video ? "true" : "false" });
    res.json({ callId: id, iceServers: turnCreds(me.did) });
  } catch (e) { console.error("call start:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not start the call." }); }
});
app.post("/api/calls/:id/signal", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var id = String(req.params.id || ""), c = calls.get(id);
    if (!c || (c.from !== me.did && c.to !== me.did)) return res.status(404).json({ error: "This call has ended." });
    var b = req.body || {}, kind = String(b.kind || "");
    if (CALL_KINDS.indexOf(kind) < 0) return res.status(400).json({ error: "Unknown call event." });
    var data = b.data && typeof b.data === "object" ? b.data : null;
    if (data && JSON.stringify(data).length > 20000) return res.status(413).json({ error: "Call data too large." });
    if ((kind === "accept" || kind === "reject" || kind === "busy" || kind === "ringing") && c.to !== me.did) return res.status(403).json({ error: "Only the person being called can answer." });
    var other = c.from === me.did ? c.to : c.from;
    if (kind === "accept") { c.state = "active"; c.at = Date.now(); }
    if (kind === "end" && c.from === me.did && c.state === "ringing") fcmSend(c.to, { type: "call_end", callId: id });
    if (kind === "reject" || kind === "end" || kind === "busy") {
      var outc = c.state === "active" ? "ended" : (kind === "reject" || (kind === "end" && me.did === c.to)) ? "declined" : "missed";
      callLog(c, outc, c.state === "active" ? (Date.now() - c.at) / 1000 : 0);
      if (outc === "missed") callMissed(c);
    }
    if (kind === "reject" || kind === "end" || kind === "busy") calls.delete(id);
    callPush(other, { kind: kind, callId: id, data: data });
    res.json(kind === "accept" ? { ok: true, iceServers: turnCreds(me.did) } : { ok: true });
  } catch (e) { console.error("call signal:", e.message); if (!res.headersSent) res.status(500).json({ error: "Call signal failed." }); }
});
/* MILAN-ROOMS: group calls of up to four people as a full mesh. The server only relays signalling between members; audio and
   video travel directly (or through TURN) between every pair of phones, end to end encrypted with DTLS-SRTP. */
var rooms = new Map(), ROOM_MAX = 4;
function roomOf(did) { var f = null; rooms.forEach(function (r, id) { if (r.members.indexOf(did) > -1) f = id; }); return f; }
function roomPush(r, except, ev) { r.members.forEach(function (d) { if (d !== except) callPush(d, Object.assign({ roomId: r.id }, ev)); }); }
function roomEnd(r) { roomPush(r, null, { kind: "room-end" }); Object.keys(r.invited).forEach(function (d) { callPush(d, { kind: "room-cancel", roomId: r.id }); }); rooms.delete(r.id); }
function roomDrop(r, did) {
  var i = r.members.indexOf(did); if (i > -1) r.members.splice(i, 1);
  roomPush(r, did, { kind: "room-left", did: did, name: r.names[did] || "" });
  if (r.members.length <= 1 && !Object.keys(r.invited).length) roomEnd(r);
  else if (r.members.length === 0) roomEnd(r);
}
async function roomName(did) { try { var p = (await chPersons([did]))[0] || {}; return p.name || "MILAN user"; } catch (e) { return "MILAN user"; } }
setInterval(function () {
  var now = Date.now();
  rooms.forEach(function (r) {
    Object.keys(r.invited).forEach(function (d) {
      if (now - r.invited[d] > 45000) { delete r.invited[d]; callPush(d, { kind: "room-cancel", roomId: r.id }); roomPush(r, null, { kind: "room-declined", did: d, name: r.names[d] || "" }); if (r.members.length <= 1 && !Object.keys(r.invited).length) roomEnd(r); }
    });
    if (now - r.at > 6 * 3600 * 1000) rooms.delete(r.id);
  });
}, 10000).unref();
app.get("/api/rooms/friends", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    res.set("Cache-Control", "no-store");
    var fr = (await chFriends(me.did)) || [];
    var dids = fr.map(function (x) { return typeof x === "string" ? x : (x && (x.did || x.friend_did || x.peer_did || x.other)) || ""; }).filter(function (d) { return SP_DID.test(d); });
    var ps = dids.length ? ((await chPersons(dids)) || []) : [];
    res.json({ items: dids.map(function (d, i) { var p = ps.find(function (x) { return x && x.did === d; }) || ps[i] || {}; return { did: d, name: p.name || "MILAN user", busy: callBusy(d) }; }) });
  } catch (e) { console.error("room friends:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not load your friends." }); }
});
app.post("/api/rooms/create", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    if (roomOf(me.did)) return res.status(409).json({ error: "You are already in a group call." });
    var b = req.body || {}, video = b.video === true, withDid = String(b.with || ""), fromCall = String(b.fromCall || "");
    var id = require("crypto").randomBytes(9).toString("hex"), r = { id: id, host: me.did, video: video, members: [me.did], invited: {}, names: {}, at: Date.now() };
    r.names[me.did] = await roomName(me.did);
    var c = fromCall ? calls.get(fromCall) : null;
    if (c && (c.from === me.did || c.to === me.did)) {
      var other = c.from === me.did ? c.to : c.from;
      if (!withDid || withDid === other) {
        calls.delete(fromCall);
        try { callLog(c, "ended", c.state === "active" ? (Date.now() - c.at) / 1000 : 0); } catch (e) { }
        r.invited[other] = Date.now(); r.names[other] = await roomName(other);
        callPush(other, { kind: "room-invite", roomId: id, from: me.did, name: r.names[me.did], video: video, upgrade: true, fromCall: fromCall });
      }
    }
    rooms.set(id, r);
    res.json({ roomId: id, iceServers: turnCreds(me.did) });
  } catch (e) { console.error("room create:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not start a group call." }); }
});
app.post("/api/rooms/:id/invite", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var r = rooms.get(String(req.params.id || "")); if (!r || r.members.indexOf(me.did) < 0) return res.status(404).json({ error: "This group call has ended." });
    var to = String((req.body || {}).to || "");
    if (!SP_DID.test(to) || to === me.did || !(await chIsFriend(me.did, to))) return res.status(403).json({ error: "You can add only your friends." });
    if (r.members.indexOf(to) > -1 || r.invited[to]) return res.json({ ok: true, already: true });
    if (r.members.length + Object.keys(r.invited).length >= ROOM_MAX) return res.status(409).json({ error: "A group call can have up to 4 people." });
    if (callBusy(to)) return res.json({ busy: true });
    r.invited[to] = Date.now(); r.names[to] = await roomName(to);
    callPush(to, { kind: "room-invite", roomId: r.id, from: me.did, name: r.names[me.did], video: r.video, count: r.members.length });
    roomPush(r, null, { kind: "room-inviting", did: to, name: r.names[to] });
    res.json({ ok: true });
  } catch (e) { console.error("room invite:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not add them." }); }
});
app.post("/api/rooms/:id/join", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var r = rooms.get(String(req.params.id || "")); if (!r) return res.status(404).json({ error: "This group call has ended." });
    if (r.members.indexOf(me.did) < 0) {
      if (!r.invited[me.did]) return res.status(403).json({ error: "You were not invited to this call." });
      if (r.members.length >= ROOM_MAX) return res.status(409).json({ error: "This group call is full." });
      delete r.invited[me.did]; r.members.push(me.did);
      if (!r.names[me.did]) r.names[me.did] = await roomName(me.did);
      roomPush(r, me.did, { kind: "room-joined", did: me.did, name: r.names[me.did] });
    }
    res.json({ roomId: r.id, video: r.video, members: r.members.filter(function (d) { return d !== me.did; }).map(function (d) { return { did: d, name: r.names[d] || "MILAN user" }; }), iceServers: turnCreds(me.did) });
  } catch (e) { console.error("room join:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not join the group call." }); }
});
app.post("/api/rooms/:id/leave", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var r = rooms.get(String(req.params.id || "")); if (r && r.members.indexOf(me.did) > -1) roomDrop(r, me.did);
    res.json({ ok: true });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Failed." }); }
});
app.post("/api/rooms/:id/decline", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var r = rooms.get(String(req.params.id || ""));
    if (r && r.invited[me.did]) { delete r.invited[me.did]; roomPush(r, null, { kind: "room-declined", did: me.did, name: r.names[me.did] || "" }); if (r.members.length <= 1 && !Object.keys(r.invited).length) roomEnd(r); }
    res.json({ ok: true });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Failed." }); }
});
app.post("/api/rooms/:id/signal", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var r = rooms.get(String(req.params.id || "")); if (!r || r.members.indexOf(me.did) < 0) return res.status(404).json({ error: "This group call has ended." });
    var b = req.body || {}, to = String(b.to || ""), kind = String(b.kind || ""), data = b.data && typeof b.data === "object" ? b.data : null;
    if (r.members.indexOf(to) < 0 || ["offer", "answer", "ice"].indexOf(kind) < 0 || !data) return res.status(400).json({ error: "Bad signal." });
    if (JSON.stringify(data).length > 20000) return res.status(413).json({ error: "Call data too large." });
    callPush(to, { kind: "room-signal", roomId: r.id, from: me.did, sig: kind, data: data });
    res.json({ ok: true });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Signal failed." }); }
});
app.get("/api/calls/poll", async function (req, res) {
  var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
  res.set("Cache-Control", "no-store");
  var q = callTake(me.did); if (q.length) return res.json({ events: q });
  var done = false, t = null;
  var fn = function () { if (done) return; done = true; clearTimeout(t); res.json({ events: callTake(me.did) }); };
  t = setTimeout(fn, 25000);
  var L = callWait.get(me.did) || []; L.push(fn); callWait.set(me.did, L);
  req.on("close", function () {
    if (!done) { done = true; clearTimeout(t); }
    var L2 = (callWait.get(me.did) || []).filter(function (f) { return f !== fn; });
    if (L2.length) callWait.set(me.did, L2); else callWait.delete(me.did);
  });
});
app.post(["/chat/with/:did/typing", "/api/chat/with/:did/typing"], async function (req, res) {
  try {
    var me = await spMe(req);
    if (!me) return res.status(401).json({ error: "Please sign in again." });
    var to = String(req.params.did || "");
    if (!SP_DID.test(to) || !(await chIsFriend(me.did, to))) return res.status(403).json({ error: "Friends only." });
    chPush(to, { type: "notify", notifType: "chat_typing", active: (req.body || {}).active === true, senderDid: me.did });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: "Failed." }); }
});


/* MILAN-SIGNUP-GUARD: basic checks + max 5 sign-ups per network per hour (app and website) */
var suHits = {};
/* MILAN-EMAIL-CHECK: format, disposable-domain and real mail domain (MX) checks, shared by the live check and register */
var MILAN_DISPOSABLE = new Set(["mailinator.com", "10minutemail.com", "guerrillamail.com", "guerrillamail.info", "temp-mail.org", "tempmail.com", "yopmail.com", "trashmail.com", "getnada.com", "sharklasers.com", "dispostable.com", "maildrop.cc", "throwawaymail.com", "fakeinbox.com", "emailondeck.com", "mintemail.com", "mohmal.com", "tempmailo.com", "burnermail.io", "moakt.com", "tempail.com", "mailnesia.com"]);
var milanMxCache = {};
async function milanEmailCheck(email) {
  var e = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return { ok: false, reason: "Please enter a valid email address." };
  var d = e.split("@")[1];
  if (MILAN_DISPOSABLE.has(d)) return { ok: false, reason: "Temporary email addresses are not allowed. Please use your real email." };
  var c = milanMxCache[d];
  if (!c || Date.now() - c.t > 6 * 3600000) {
    var has;
    try { var mx = await require("dns").promises.resolveMx(d); has = Array.isArray(mx) && mx.some(function (m) { return m && m.exchange && m.exchange !== "."; }); }
    catch (er) { has = (er && (er.code === "ENOTFOUND" || er.code === "ENODATA")) ? false : null; }
    if (has === null) return { ok: true, unverified: true };
    c = milanMxCache[d] = { t: Date.now(), has: has };
  }
  if (!c.has) return { ok: false, reason: "This email domain cannot receive mail. Please check the spelling." };
  return { ok: true };
}
app.get("/api/auth/email-check", async function (req, res) {
  res.set("Cache-Control", "no-store");
  try { res.json(await milanEmailCheck(req.query.email)); } catch (e) { res.json({ ok: true, unverified: true }); }
});
app.post(["/auth/register", "/api/auth/register"], async function (req, res, next) {
  var b = req.body || {};
  if (!b.email) return next();
  try { var r = await milanEmailCheck(b.email); if (!r.ok) return res.status(400).json({ error: r.reason }); } catch (e) {}
  next();
});
app.post(["/auth/register", "/api/auth/register"], function (req, res, next) {
  var b = req.body || {}, ip = String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim(), now = Date.now();
  if (b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(b.email).trim())) return res.status(400).json({ error: "Please enter a valid email address." });
  if (b.password && String(b.password).length < 6) return res.status(400).json({ error: "Password must be at least 6 characters." });
  if (b.name && String(b.name).trim().length > 60) return res.status(400).json({ error: "Name is too long." });
  var h = (suHits[ip] || []).filter(function (t) { return now - t < 3600000; });
  if (h.length >= 5) return res.status(429).json({ error: "Too many sign-ups from this network. Please try again in an hour." });
  h.push(now); suHits[ip] = h; milanInviteHook(req, res); next();
});
app.post(["/auth/register", "/api/auth/register"], async (req, res) => {
  try {
    var { name, email, password } = req.body || {};
    if (!name || !email || !password) return res.status(400).json({ error: "name, email, password required" });
    email = String(email).toLowerCase().trim();
    var did = makeDid();
    var spaceId = makeSpaceId(did);
    var hash = await bcrypt.hash(password, 10);
    var dwnDir = path.join(__dirname, "../../DWN", spaceId); if (!fs.existsSync(dwnDir)) fs.mkdirSync(dwnDir, { recursive: true }); fs.writeFileSync(path.join(dwnDir, "profile.json"), JSON.stringify({ did, space_id: spaceId, name, email, created: new Date().toISOString() })); var [r] = await pool.execute("INSERT INTO users (name, email, password_hashed, did, space_id) VALUES (?,?,?,?,?)", [name, email, hash, did, spaceId]);
    chProvision(spaceId, did).then(function (ok) { if (ok) return pfSaveProfile(did, { name: name, email: email, did: did, spaceId: spaceId, created: new Date().toISOString() }); }).catch(function () {});
    if (mailReady()) { sendVerifyMail({ id: r.insertId, name: name, email: email }).catch(function (me) { console.error("verify mail failed:", me.message); }); return res.status(201).json({ message: "Account created. Please check your email to verify.", email: email, emailVerificationRequired: true, did: did, space_id: spaceId, deviceToken: jwt.sign({ id: r.insertId, did: did }, JWT_SECRET + ":devreg", { expiresIn: "15m" }) }); }
    await pool.execute("UPDATE users SET email_verified = 1 WHERE id = ?", [r.insertId]);
    var token = mintToken({ id: r.insertId, email, did, space_id: spaceId }, typeof req === "undefined" ? null : req, "sign-in");
    res.status(201).json({ message: "Registered successfully", id: r.insertId, name, email, did, space_id: spaceId, token });
  } catch (e) { if (e.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "Email already registered" }); console.error(e); res.status(500).json({ error: e.message }); }
});
/* MILAN-INVITES: each user gets an invite link; a successful sign-up records who invited them */
pool.query("CREATE TABLE IF NOT EXISTS invites (invitee_id INT NOT NULL PRIMARY KEY, inviter_id INT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, KEY inviter_idx (inviter_id))").catch(function (e) { console.error("invites table:", e.message); });
function milanInviteId(c) { var m = /^m([0-9a-z]{1,10})$/.exec(String(c || "")); var n = m ? parseInt(m[1], 36) : 0; return n > 0 ? n : 0; }
function milanInviteHook(req, res) {
  var inviter = milanInviteId((req.body || {}).invite); if (!inviter) return;
  var email = String((req.body || {}).email || "").toLowerCase().trim(); if (!email) return;
  var orig = res.json.bind(res);
  res.json = function (o) {
    if (res.statusCode === 201) {
      (async function () {
        var [u] = await pool.execute("SELECT id FROM users WHERE email = ?", [email]);
        var [w] = await pool.execute("SELECT id FROM users WHERE id = ?", [inviter]);
        if (u.length && w.length && u[0].id !== inviter) await pool.execute("INSERT IGNORE INTO invites (invitee_id, inviter_id) VALUES (?, ?)", [u[0].id, inviter]);
      })().catch(function (e) { console.error("invite record:", e.message); });
    }
    return orig(o);
  };
}
app.get("/api/invite/me", async (req, res) => {
  var d = authFromReq(req, res); if (!d) return;
  try {
    var uid = Number(d.id) || 0;
    if (!uid && d.did) { var [x] = await pool.execute("SELECT id FROM users WHERE did = ?", [d.did]); uid = x.length ? x[0].id : 0; }
    if (!uid) return res.status(404).json({ error: "Account not found." });
    var code = "m" + uid.toString(36);
    var [r] = await pool.execute("SELECT COUNT(*) AS n FROM invites WHERE inviter_id = ?", [uid]);
    res.set("Cache-Control", "no-store");
    res.json({ code: code, link: "https://milanlife.in/?invite=" + code, invited: Number(r[0].n) || 0 });
  } catch (e) { console.error("invite me:", e.message); res.status(500).json({ error: "Could not load your invite link." }); }
});
app.get("/api/invite/who", async (req, res) => {
  var id = milanInviteId(req.query.c); if (!id) return res.json({ name: "" });
  try {
    var [r] = await pool.execute("SELECT name FROM users WHERE id = ?", [id]);
    var n = r.length ? String(r[0].name || "").trim().split(/\s+/)[0].slice(0, 30) : "";
    res.set("Cache-Control", "public, max-age=300"); res.json({ name: n });
  } catch (e) { res.json({ name: "" }); }
});
app.post(["/auth/login", "/api/auth/login"], async (req, res) => {
  try {
    var { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: "email, password required" });
    var [rows] = await pool.execute("SELECT * FROM users WHERE email = ?", [String(email).toLowerCase().trim()]);
    if (!rows.length) return res.status(401).json({ error: "Invalid email" });
    var u = rows[0];
    var ok = await bcrypt.compare(password, u.password_hashed);
    if (!ok) return res.status(401).json({ error: "Invalid password" });
    if (mailReady() && !u.email_verified) return res.status(403).json({ error: "Please verify your email before logging in.", emailVerificationRequired: true, email: u.email });
    var token = mintToken({ id: u.id, email: u.email, did: u.did, space_id: u.space_id }, typeof req === "undefined" ? null : req, "sign-in");
    res.json({ token, id: u.id, name: u.name, email: u.email, did: u.did, space_id: u.space_id, dwn: { spaceId: u.space_id, did: u.did } });
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});
/* MILAN-ACCOUNT-PAGES: email links open /account/verify and /account/reset (the old .html paths are on the removed list) */
app.get(["/account/verify", "/account/reset"], function (req, res) {
  /* MILAN-ACCOUNT-PANEL: the real milanlife.in home page (same intro and animations) with the verify / reset card on top */
  try {
    var P = require("path"), F = require("fs");
    var html = F.readFileSync(P.join(__dirname, "../../frontend/index.html"), "utf8");
    var panel = F.readFileSync(P.join(__dirname, "../../frontend/acc-panel.html"), "utf8");
    var inj = '<script>window.MILAN_ACCOUNT_MODE="' + (req.path === "/account/verify" ? "verify" : "reset") + '";</script>' + panel;
    var i = html.lastIndexOf("</body>");
    html = i >= 0 ? html.slice(0, i) + inj + html.slice(i) : html + inj;
    res.set("X-Robots-Tag", "noindex"); res.set("Cache-Control", "no-store");
    res.type("html").send(html);
  } catch (e) { console.error(e); res.status(500).type("text/plain").send("Please try again in a moment."); }
});
/* MILAN-SEO-PAGES: search landing pages + their sitemap */
/* MILAN-TV-LOGIN: the TV shows a short one-time code, the signed-in phone approves it, and the TV (polling with a long secret) receives its own 7-day token */
var __tvCodes = new Map(), __tvApproveHits = new Map();
var TV_ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function tvSweep() { var now = Date.now(); __tvCodes.forEach(function (v, k) { if (v.exp < now) __tvCodes.delete(k); }); }
/* MILAN-TV-WEB: any TV browser opens milanlife.in/tv and signs in with the same one-time code. No install. */
app.get(["/tv", "/tv/"], function (req, res) {
  res.set("X-Robots-Tag", "noindex, nofollow"); res.set("Cache-Control", "no-cache");
  res.sendFile(require("path").join(__dirname, "../../frontend/tv.html"));
});
app.post("/api/tv/code", function (req, res) {
  tvSweep();
  if (__tvCodes.size > 5000) return res.status(429).json({ error: "Too many sign-in codes right now. Try again in a minute." });
  var code;
  do { var rb = crypto.randomBytes(6), c6 = ""; for (var i = 0; i < 6; i++) c6 += TV_ALPHA[rb[i] % TV_ALPHA.length]; code = c6.slice(0, 3) + "-" + c6.slice(3); } while (__tvCodes.has(code));
  var poll = crypto.randomBytes(24).toString("hex");
  __tvCodes.set(code, { poll: poll, exp: Date.now() + 600000, token: "" });
  res.set("Cache-Control", "no-store"); res.json({ code: code, poll: poll, expiresIn: 600 });
});
app.get("/api/tv/poll", function (req, res) {
  res.set("Cache-Control", "no-store");
  var poll = String(req.query.poll || "");
  if (!/^[0-9a-f]{48}$/.test(poll)) return res.status(400).json({ error: "Invalid request." });
  var hit = null; __tvCodes.forEach(function (v, k) { if (v.poll === poll) hit = [k, v]; });
  if (!hit || hit[1].exp < Date.now()) { if (hit) __tvCodes.delete(hit[0]); return res.json({ status: "expired" }); }
  if (!hit[1].token) return res.json({ status: "pending" });
  __tvCodes.delete(hit[0]); res.json({ status: "approved", token: hit[1].token });
});
app.post("/api/tv/approve", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var now = Date.now(), hits = (__tvApproveHits.get(me.did) || []).filter(function (t) { return t > now - 600000; });
    if (hits.length >= 10) return res.status(429).json({ error: "Too many tries. Wait a few minutes and try again." });
    hits.push(now); __tvApproveHits.set(me.did, hits); if (__tvApproveHits.size > 20000) __tvApproveHits.clear();
    var raw = String((req.body || {}).code || "").toUpperCase().replace(/[^A-Z0-9]/g, ""), code = raw.slice(0, 3) + "-" + raw.slice(3, 6);
    var v = __tvCodes.get(code);
    if (raw.length !== 6 || !v || v.exp < now) return res.status(404).json({ error: "This code is not valid or has expired. Check the code on your TV." });
    if (v.token) return res.status(409).json({ error: "This code was already used." });
    var u = ((await pool.execute("SELECT id, email, did, space_id FROM users WHERE id = ? LIMIT 1", [me.id]))[0] || [])[0];
    if (!u || !u.id || !u.did || !u.space_id) return res.status(400).json({ error: "Please sign in again on this phone." });
    v.token = mintToken({ id: u.id, email: u.email, did: u.did, space_id: u.space_id }, req, "tv");
    res.json({ ok: true, message: "Your TV is now signed in." });
  } catch (e) { console.error("tv approve:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not approve the TV." }); }
});
/* MILAN-PRO-DASH: professional dashboard numbers for the signed-in account (views of its posts, viewers, followers, last 14 days) */
app.get("/api/pro/dashboard", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    res.set("Cache-Control", "no-store");
    var n1 = async function (q, a) { var r = (await pool.query(q, a))[0]; return Number((r[0] || {}).n || 0); };
    var px = ((await pool.query("SELECT pro_type, pro_category FROM profile_ext WHERE did = ? LIMIT 1", [me.did]))[0] || [])[0] || {};
    var sp = String(me.space_id || "").replace(/^space-/, ""), like = sp + "\\_%";
    var v = { today: 0, d7: 0, d30: 0, prev30: 0, total: 0, viewers30: 0 }, map = {}, daily = [];
    var t = (((await pool.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS t"))[0] || [])[0] || {}).t;
    if (sp) {
      v.today = await n1("SELECT COUNT(*) AS n FROM post_views WHERE post_id LIKE ? AND day = CURDATE()", [like]);
      v.d7 = await n1("SELECT COUNT(*) AS n FROM post_views WHERE post_id LIKE ? AND day >= CURDATE() - INTERVAL 6 DAY", [like]);
      v.d30 = await n1("SELECT COUNT(*) AS n FROM post_views WHERE post_id LIKE ? AND day >= CURDATE() - INTERVAL 29 DAY", [like]);
      v.prev30 = await n1("SELECT COUNT(*) AS n FROM post_views WHERE post_id LIKE ? AND day >= CURDATE() - INTERVAL 59 DAY AND day < CURDATE() - INTERVAL 29 DAY", [like]);
      v.total = await n1("SELECT COUNT(*) AS n FROM post_views WHERE post_id LIKE ?", [like]);
      v.viewers30 = await n1("SELECT COUNT(DISTINCT viewer) AS n FROM post_views WHERE post_id LIKE ? AND day >= CURDATE() - INTERVAL 29 DAY", [like]);
      var rows = (await pool.query("SELECT DATE_FORMAT(day, '%Y-%m-%d') AS d, COUNT(*) AS n FROM post_views WHERE post_id LIKE ? AND day >= CURDATE() - INTERVAL 13 DAY GROUP BY day", [like]))[0] || [];
      rows.forEach(function (r) { map[r.d] = Number(r.n) || 0; });
    }
    var base = Date.parse((t || new Date().toISOString().slice(0, 10)) + "T00:00:00Z");
    for (var i = 13; i >= 0; i--) { var ds = new Date(base - i * 86400000).toISOString().slice(0, 10); daily.push({ d: ds, n: map[ds] || 0 }); }
    var f = {
      total: await n1("SELECT COUNT(*) AS n FROM follows WHERE followee = ?", [me.did]),
      new7: await n1("SELECT COUNT(*) AS n FROM follows WHERE followee = ? AND created_at >= NOW() - INTERVAL 7 DAY", [me.did]),
      new30: await n1("SELECT COUNT(*) AS n FROM follows WHERE followee = ? AND created_at >= NOW() - INTERVAL 30 DAY", [me.did]),
      following: await n1("SELECT COUNT(*) AS n FROM follows WHERE follower = ?", [me.did])
    };
    res.json({ proType: px.pro_type || "", proCategory: px.pro_category || "", views: v, followers: f, daily: daily });
  } catch (e) { console.error("pro dashboard:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not load your dashboard." }); }
});
/* MILAN-ONE-SESSIONS: MILAN One, the signed-in devices of one account */
function sessLabel(req, kind) {
  if (kind === "tv") return "MILAN for TV";
  var h = req && req.headers ? req.headers : {};
  var dv = String(h["x-milan-device"] || "").replace(/[^\x20-\x7E]/g, "").trim().slice(0, 60);
  if (dv) return dv + " (MILAN app)";
  var ua = String(h["user-agent"] || "");
  if (/okhttp/i.test(ua)) return "Android phone (MILAN app)";
  if (/Mozilla/i.test(ua)) return "Web browser";
  return "Device";
}
function mintToken(p, req, kind) {
  var jti = crypto.randomBytes(9).toString("hex");
  var tok = jwt.sign(Object.assign({}, p, { jti: jti }), JWT_SECRET, { expiresIn: "7d" });
  try { pool.execute("INSERT INTO milan_sessions (jti, did, label, kind, last_seen) VALUES (?, ?, ?, ?, NOW())", [jti, String(p.did || ""), sessLabel(req, kind), kind || "sign-in"]).catch(function (e) { console.error("session save:", e.message); }); } catch (e) { console.error("session save:", e.message); }
  try { pool.execute("UPDATE account_deletions SET status = 'cancelled', cancelled_at = NOW() WHERE did = ? AND status = 'scheduled'", [String(p.did || "")]).catch(function () {}); } catch (e) {}
  return tok;
}
function sessTok(req) {
  var h = String(req.headers.authorization || ""); if (h.indexOf("Bearer ") !== 0) return null;
  try { var d = jwt.verify(h.slice(7), JWT_SECRET); return d && d.id && d.did ? d : null; } catch (e) { return null; }
}
pool.query("CREATE TABLE IF NOT EXISTS milan_sessions (jti CHAR(18) PRIMARY KEY, did VARCHAR(255) NOT NULL, label VARCHAR(90) NULL, kind VARCHAR(20) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen DATETIME NULL, revoked TINYINT NOT NULL DEFAULT 0, INDEX (did))")
  .then(function () { return pool.query("CREATE TABLE IF NOT EXISTS milan_logout_after (did VARCHAR(255) PRIMARY KEY, after_sec BIGINT NOT NULL)"); })
  .then(function () { return pool.query("SELECT jti FROM milan_sessions WHERE revoked = 1 AND created_at > NOW() - INTERVAL 8 DAY"); })
  .then(function (r) { (r[0] || []).forEach(function (x) { __sessRevoked.add(x.jti); }); return pool.query("SELECT did, after_sec FROM milan_logout_after"); })
  .then(function (r) { (r[0] || []).forEach(function (x) { __sessAfter.set(String(x.did), Number(x.after_sec) || 0); }); })
  .catch(function (e) { console.error("sessions init:", e.message); });
app.get("/api/sessions", async function (req, res) {
  var d = sessTok(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
  try {
    res.set("Cache-Control", "no-store");
    var u = ((await pool.execute("SELECT name, email, did FROM users WHERE id = ? LIMIT 1", [d.id]))[0] || [])[0];
    if (!u) return res.status(401).json({ error: "Please sign in again." });
    var af = __sessAfter.get(String(d.did)) || 0;
    var rows = (await pool.execute("SELECT jti, label, kind, UNIX_TIMESTAMP(created_at) AS c, UNIX_TIMESTAMP(COALESCE(last_seen, created_at)) AS l FROM milan_sessions WHERE did = ? AND revoked = 0 AND created_at > NOW() - INTERVAL 7 DAY ORDER BY COALESCE(last_seen, created_at) DESC LIMIT 50", [String(d.did)]))[0] || [];
    var list = rows.filter(function (r) { return !af || Number(r.c) >= af; }).map(function (r) { return { id: r.jti, label: r.label || "Device", kind: r.kind || "", created: Number(r.c) * 1000, lastSeen: Number(r.l) * 1000, current: r.jti === d.jti }; });
    res.json({ me: { name: u.name || "", email: u.email || "", did: u.did || "" }, current: d.jti || "", sessions: list });
  } catch (e) { console.error("sessions list:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not load your devices." }); }
});
app.delete("/api/sessions/:id", async function (req, res) {
  var d = sessTok(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
  var id = String(req.params.id || ""); if (!/^[0-9a-f]{18}$/.test(id)) return res.status(400).json({ error: "Invalid device." });
  try {
    var r = (await pool.execute("UPDATE milan_sessions SET revoked = 1 WHERE jti = ? AND did = ?", [id, String(d.did)]))[0];
    if (!r.affectedRows) return res.status(404).json({ error: "This device was not found." });
    __sessRevoked.add(id); res.json({ ok: true });
  } catch (e) { console.error("session end:", e.message); res.status(500).json({ error: "Could not sign out that device." }); }
});
app.post("/api/sessions/logout-others", async function (req, res) {
  var d = sessTok(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
  try {
    var u = ((await pool.execute("SELECT id, email, did, space_id FROM users WHERE id = ? LIMIT 1", [d.id]))[0] || [])[0];
    if (!u || !u.did || !u.space_id) return res.status(401).json({ error: "Please sign in again." });
    var kind = "sign-in";
    if (d.jti) { var cr = ((await pool.execute("SELECT kind FROM milan_sessions WHERE jti = ? LIMIT 1", [d.jti]))[0] || [])[0]; if (cr && cr.kind) kind = cr.kind; }
    var after = Math.floor(Date.now() / 1000);
    await pool.execute("INSERT INTO milan_logout_after (did, after_sec) VALUES (?, ?) ON DUPLICATE KEY UPDATE after_sec = VALUES(after_sec)", [String(u.did), after]);
    __sessAfter.set(String(u.did), after);
    await pool.execute("UPDATE milan_sessions SET revoked = 1 WHERE did = ?", [String(u.did)]);
    var tok = mintToken({ id: u.id, email: u.email, did: u.did, space_id: u.space_id }, req, kind);
    res.json({ ok: true, token: tok });
  } catch (e) { console.error("logout others:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not sign out the other devices." }); }
});
/* MILAN-ACCOUNT-DELETE: signed out everywhere at once, data removed for good after 30 days, signing in again cancels (see mintToken) */
var __delHits = new Map();
pool.query("CREATE TABLE IF NOT EXISTS account_deletions (id INT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, did VARCHAR(255) NOT NULL, space_id VARCHAR(64) NULL, requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, purge_after DATETIME NOT NULL, status VARCHAR(12) NOT NULL, cancelled_at DATETIME NULL, done_at DATETIME NULL, note VARCHAR(255) NULL, INDEX (did), INDEX (status, purge_after))").catch(function (e) { console.error("account delete init:", e.message); });
app.post("/api/account/delete", async function (req, res) {
  var d = sessTok(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
  try {
    var now = Date.now(), hits = (__delHits.get(String(d.did)) || []).filter(function (t) { return t > now - 900000; });
    if (hits.length >= 5) return res.status(429).json({ error: "Too many tries. Wait 15 minutes and try again." });
    hits.push(now); __delHits.set(String(d.did), hits); if (__delHits.size > 20000) __delHits.clear();
    var b = req.body || {};
    if (String(b.confirm || "").trim() !== "DELETE") return res.status(400).json({ error: "Type DELETE to confirm." });
    var u = ((await pool.execute("SELECT id, did, space_id, password_hashed FROM users WHERE id = ? LIMIT 1", [d.id]))[0] || [])[0];
    if (!u || !u.did || !(u.id > 0)) return res.status(401).json({ error: "Please sign in again." });
    if (u.password_hashed && !(await bcrypt.compare(String(b.password || ""), u.password_hashed))) return res.status(400).json({ error: "Password is incorrect." });
    await pool.execute("UPDATE account_deletions SET status = 'replaced' WHERE did = ? AND status = 'scheduled'", [String(u.did)]);
    await pool.execute("INSERT INTO account_deletions (user_id, did, space_id, purge_after, status) VALUES (?, ?, ?, NOW() + INTERVAL 30 DAY, 'scheduled')", [u.id, String(u.did), u.space_id || null]);
    var after = Math.floor(Date.now() / 1000) + 1;
    await pool.execute("INSERT INTO milan_logout_after (did, after_sec) VALUES (?, ?) ON DUPLICATE KEY UPDATE after_sec = VALUES(after_sec)", [String(u.did), after]);
    __sessAfter.set(String(u.did), after);
    var pa = ((await pool.query("SELECT DATE_FORMAT(NOW() + INTERVAL 30 DAY, '%d %b %Y') AS p"))[0] || [])[0];
    res.json({ ok: true, purgeOn: pa ? pa.p : "" });
  } catch (e) { console.error("account delete:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not delete the account. Try again." }); }
});
async function accPurgeOne(r) {
  var D = String(r.did || ""), U = Number(r.user_id) || 0, S = String(r.space_id || ""), bad = [];
  if (!D || !(U > 0)) { await pool.execute("UPDATE account_deletions SET status = 'error', note = 'missing did or user id' WHERE id = ?", [r.id]); return; }
  var em = ""; try { var ur = ((await pool.execute("SELECT email FROM users WHERE id = ? LIMIT 1", [U]))[0] || [])[0]; em = ur ? String(ur.email || "") : ""; } catch (e) {}
  var okSpace = /^space-[0-9a-f]{24}$/.test(S);
  var Q = [
    ["DELETE FROM connections WHERE from_did = ? OR to_did = ?", [D, D]],
    ["DELETE FROM device_keys WHERE user_id = ? OR did = ?", [U, D]],
    ["DELETE FROM email_tokens WHERE user_id = ?", [U]],
    ["DELETE FROM fcm_tokens WHERE did = ?", [D]],
    ["DELETE FROM fl_credits WHERE user_id = ?", [U]],
    ["DELETE FROM fl_devs WHERE user_id = ?", [U]],
    ["DELETE FROM fl_keys WHERE user_id = ?", [U]],
    ["DELETE FROM fl_usage WHERE user_id = ?", [U]],
    ["DELETE FROM follows WHERE follower = ? OR followee = ?", [D, D]],
    ["DELETE FROM milan_sessions WHERE did = ?", [D]],
    ["DELETE FROM notifications WHERE from_did = ? OR to_did = ?", [D, D]],
    ["DELETE FROM passkeys WHERE user_id = ?", [U]],
    ["DELETE FROM posts WHERE user_id = ? OR did = ?", [U, D]],
    ["DELETE FROM post_views WHERE viewer = ?", [D]],
    ["DELETE FROM profile_ext WHERE did = ?", [D]],
    ["DELETE FROM push_subscriptions WHERE did = ?", [D]],
    ["DELETE FROM user_plans WHERE user_id = ?", [U]],
    ["DELETE FROM user_settings WHERE user_id = ?", [U]],
    ["DELETE FROM supervision WHERE teen_did = ? OR parent_did = ?", [D, D]],
    ["DELETE FROM welcome_mails WHERE user_id = ?", [U]]
  ];
  if (okSpace) Q.push(["DELETE FROM post_views WHERE post_id LIKE ?", [S.replace(/^space-/, "") + "\\_%"]]);
  if (em) Q.push(["DELETE FROM mail_broadcasts WHERE email = ?", [em]]);
  Q.push(["DELETE FROM users WHERE id = ?", [U]]);
  Q.push(["DELETE FROM milan_logout_after WHERE did = ?", [D]]);
  for (var i = 0; i < Q.length; i++) { try { await pool.execute(Q[i][0], Q[i][1]); } catch (e) { bad.push(Q[i][0].split(" ")[2] + ": " + String(e.message).slice(0, 50)); } }
  if (okSpace) {
    var dirs = ["/var/lib/milan-dwn/users", path.join(__dirname, "../../DWN")];
    for (var j = 0; j < dirs.length; j++) { try { await require("fs").promises.rm(path.join(dirs[j], S), { recursive: true, force: true }); } catch (e) { bad.push("files: " + String(e.message).slice(0, 60)); } }
  }
  await pool.execute("UPDATE account_deletions SET status = 'done', done_at = NOW(), note = ? WHERE id = ?", [bad.join("; ").slice(0, 250) || null, r.id]);
  console.log("account purged:", D.slice(0, 24), bad.length ? "with notes" : "clean");
}
async function accPurgeRun() {
  try {
    var rows = (await pool.query("SELECT id, user_id, did, space_id FROM account_deletions WHERE status = 'scheduled' AND purge_after <= NOW() ORDER BY id LIMIT 5"))[0] || [];
    for (var i = 0; i < rows.length; i++) { try { await accPurgeOne(rows[i]); } catch (e) { console.error("account purge:", e.message); } }
  } catch (e) { console.error("account purge run:", e.message); }
}
setTimeout(accPurgeRun, 90000); setInterval(accPurgeRun, 3600000);
/* MILAN-SUPERVISION: a parent supervises a teen (under 18 by birthday); the teen account stays private and the parent sets the daily limit */
var __svCodes = new Map(), __svHits = new Map();
pool.query("CREATE TABLE IF NOT EXISTS supervision (teen_did VARCHAR(255) PRIMARY KEY, teen_user_id INT NOT NULL, parent_did VARCHAR(255) NOT NULL, parent_user_id INT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX (parent_did))")
  .then(function () { return pool.query("SELECT teen_did, parent_did FROM supervision"); })
  .then(function (r) { (r[0] || []).forEach(function (x) { __svTeens.set(String(x.teen_did), String(x.parent_did)); }); })
  .catch(function (e) { console.error("supervision init:", e.message); });
function svAge(bd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(bd || ""))) return -1;
  var b = new Date(bd + "T00:00:00Z"), n = new Date(), a = n.getUTCFullYear() - b.getUTCFullYear(), m = n.getUTCMonth() - b.getUTCMonth();
  if (m < 0 || (m === 0 && n.getUTCDate() < b.getUTCDate())) a--;
  return a;
}
async function svUser(d) {
  var u = ((await pool.execute("SELECT u.id, u.did, u.name, DATE_FORMAT(p.birthday, '%Y-%m-%d') AS bd FROM users u LEFT JOIN profile_ext p ON p.did = u.did WHERE u.id = ? LIMIT 1", [d.id]))[0] || [])[0];
  if (u) u.age = svAge(u.bd);
  return u || null;
}
function svParse(data) { try { var x = typeof data === "string" ? JSON.parse(data) : data; return x && typeof x === "object" ? x : {}; } catch (e) { return {}; } }
async function svSetting(userId, fn) {
  var r = (await pool.execute("SELECT data FROM user_settings WHERE user_id = ?", [userId]))[0] || [];
  var x = r.length ? svParse(r[0].data) : {};
  fn(x);
  await pool.execute("INSERT INTO user_settings (user_id, data) VALUES (?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data)", [userId, JSON.stringify(x)]);
}
async function svMakePrivate(userId) { await svSetting(userId, function (x) { x.privacy = Object.assign({}, x.privacy || {}, { profileVisibility: "private" }); }); }
app.get("/api/supervision", async function (req, res) {
  var d = sessTok(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
  try {
    res.set("Cache-Control", "no-store");
    var u = await svUser(d); if (!u) return res.status(401).json({ error: "Please sign in again." });
    var t = ((await pool.execute("SELECT s.parent_did, u.name FROM supervision s JOIN users u ON u.id = s.parent_user_id WHERE s.teen_did = ? LIMIT 1", [String(u.did)]))[0] || [])[0];
    var kids = (await pool.execute("SELECT s.teen_did, s.teen_user_id, u.name, st.data FROM supervision s JOIN users u ON u.id = s.teen_user_id LEFT JOIN user_settings st ON st.user_id = s.teen_user_id WHERE s.parent_did = ?", [String(u.did)]))[0] || [];
    var out = [];
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i], x = svParse(k.data);
      var fo = ((await pool.execute("SELECT (SELECT COUNT(*) FROM follows WHERE followee = ?) AS a, (SELECT COUNT(*) FROM follows WHERE follower = ?) AS b", [k.teen_did, k.teen_did]))[0] || [])[0] || {};
      out.push({ did: k.teen_did, name: k.name || "", followers: Number(fo.a) || 0, following: Number(fo.b) || 0, visibility: (x.privacy && x.privacy.profileVisibility) || "public", dailyLimitMin: Number(x.plus && x.plus.time && x.plus.time.dailyLimitMin) || 0 });
    }
    res.json({ me: { did: u.did, age: u.age, isTeen: u.age >= 0 && u.age < 18 }, asTeen: t ? { did: t.parent_did, name: t.name || "" } : null, asParent: out });
  } catch (e) { console.error("supervision get:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not load supervision." }); }
});
app.post("/api/supervision/code", async function (req, res) {
  var d = sessTok(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
  try {
    var u = await svUser(d); if (!u) return res.status(401).json({ error: "Please sign in again." });
    if (!(u.age >= 0 && u.age < 18)) return res.status(400).json({ error: "Supervision is for accounts under 18. Add your birthday in Edit profile first." });
    if (__svTeens.has(String(u.did))) return res.status(409).json({ error: "Your account is already supervised." });
    var now = Date.now();
    __svCodes.forEach(function (v, k) { if (v.exp < now || v.teenDid === String(u.did)) __svCodes.delete(k); });
    if (__svCodes.size > 5000) return res.status(429).json({ error: "Too many codes right now. Try again in a minute." });
    var code; do { var rb = crypto.randomBytes(6), c6 = ""; for (var i = 0; i < 6; i++) c6 += TV_ALPHA[rb[i] % TV_ALPHA.length]; code = c6.slice(0, 3) + "-" + c6.slice(3); } while (__svCodes.has(code));
    __svCodes.set(code, { teenDid: String(u.did), teenId: u.id, exp: now + 600000 });
    await svMakePrivate(u.id);
    res.set("Cache-Control", "no-store"); res.json({ code: code, expiresIn: 600 });
  } catch (e) { console.error("supervision code:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not create a code." }); }
});
app.post("/api/supervision/accept", async function (req, res) {
  var d = sessTok(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
  try {
    var now = Date.now(), hits = (__svHits.get(String(d.did)) || []).filter(function (t) { return t > now - 600000; });
    if (hits.length >= 10) return res.status(429).json({ error: "Too many tries. Wait a few minutes and try again." });
    hits.push(now); __svHits.set(String(d.did), hits); if (__svHits.size > 20000) __svHits.clear();
    var raw = String((req.body || {}).code || "").toUpperCase().replace(/[^A-Z0-9]/g, ""), code = raw.slice(0, 3) + "-" + raw.slice(3, 6);
    var c = __svCodes.get(code);
    if (raw.length !== 6 || !c || c.exp < now) return res.status(404).json({ error: "This code is not valid or has expired. Ask your teen to create a new one." });
    var u = await svUser(d); if (!u) return res.status(401).json({ error: "Please sign in again." });
    if (String(u.did) === c.teenDid) return res.status(400).json({ error: "You cannot supervise your own account." });
    if (u.age >= 0 && u.age < 18) return res.status(403).json({ error: "A parent account must belong to someone 18 or older." });
    if (__svTeens.has(c.teenDid)) return res.status(409).json({ error: "This account is already supervised." });
    await pool.execute("INSERT INTO supervision (teen_did, teen_user_id, parent_did, parent_user_id) VALUES (?, ?, ?, ?)", [c.teenDid, c.teenId, String(u.did), u.id]);
    __svTeens.set(c.teenDid, String(u.did)); __svCodes.delete(code);
    await svMakePrivate(c.teenId);
    res.json({ ok: true, message: "You now supervise this account. It is set to private." });
  } catch (e) { console.error("supervision accept:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not start supervision." }); }
});
app.put("/api/supervision/:did/limit", async function (req, res) {
  var d = sessTok(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
  try {
    var td = String(req.params.did || "");
    if (__svTeens.get(td) !== String(d.did)) return res.status(403).json({ error: "You do not supervise this account." });
    var m = Math.round(Number((req.body || {}).min));
    if (!(m >= 0 && m <= 600)) return res.status(400).json({ error: "Choose a limit between 0 and 600 minutes." });
    var r = ((await pool.execute("SELECT teen_user_id FROM supervision WHERE teen_did = ? AND parent_did = ? LIMIT 1", [td, String(d.did)]))[0] || [])[0];
    if (!r) return res.status(403).json({ error: "You do not supervise this account." });
    await svSetting(r.teen_user_id, function (x) { x.plus = (x.plus && typeof x.plus === "object") ? x.plus : {}; x.plus.time = Object.assign({}, x.plus.time || {}, { dailyLimitMin: m }); });
    res.json({ ok: true });
  } catch (e) { console.error("supervision limit:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not change the limit." }); }
});
app.delete("/api/supervision/:did", async function (req, res) {
  var d = sessTok(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
  try {
    var td = String(req.params.did || ""), p = __svTeens.get(td);
    if (!p || (p !== String(d.did) && td !== String(d.did))) return res.status(404).json({ error: "Supervision not found." });
    await pool.execute("DELETE FROM supervision WHERE teen_did = ?", [td]); __svTeens.delete(td);
    res.json({ ok: true });
  } catch (e) { console.error("supervision end:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not end supervision." }); }
});
/* MILAN-LIVE-BROADCAST: a host sends camera and microphone straight to up to 10 viewers (WebRTC through MILAN's TURN); the server only relays signalling, comments and hearts */
var lives = new Map(), LIVE_MAX = 10, __liveHeart = new Map();
function liveOfHost(did) { var f = null; lives.forEach(function (l) { if (l.host === did) f = l; }); return f; }
function liveMember(l, did) { return l.host === did || l.viewers.indexOf(did) > -1; }
function livePushAll(l, obj, except) { [l.host].concat(l.viewers).forEach(function (d) { if (d !== except) callPush(d, obj); }); }
function liveStop(l) { if (!lives.has(l.id)) return; lives.delete(l.id); l.viewers.forEach(function (d) { callPush(d, { kind: "live-end", liveId: l.id }); }); }
setInterval(function () { var now = Date.now(); lives.forEach(function (l) { if (now - l.ping > 60000 || now - l.at > 4 * 3600 * 1000) liveStop(l); }); }, 15000).unref();
app.post("/api/golive/start", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var old = liveOfHost(me.did); if (old) liveStop(old);
    var title = String((req.body || {}).title || "").replace(/[\u0000-\u001F]/g, "").trim().slice(0, 80);
    var id = crypto.randomBytes(9).toString("hex");
    var l = { id: id, host: me.did, hostName: await roomName(me.did), title: title, viewers: [], names: {}, comments: [], at: Date.now(), ping: Date.now() };
    l.names[me.did] = l.hostName; lives.set(id, l);
    res.json({ liveId: id });
  } catch (e) { console.error("live start:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not go live." }); }
});
app.get("/api/golive/now", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    res.set("Cache-Control", "no-store");
    var list = []; lives.forEach(function (l) { list.push({ id: l.id, host: l.host, name: l.hostName, title: l.title, viewers: l.viewers.length, at: l.at, mine: l.host === me.did }); });
    list.sort(function (x, y) { return y.at - x.at; });
    res.json({ items: list.slice(0, 30) });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Could not load lives." }); }
});
app.post("/api/golive/:id/join", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var l = lives.get(String(req.params.id || "")); if (!l) return res.status(404).json({ error: "This live has ended." });
    if (l.host === me.did) return res.status(400).json({ error: "This is your own live." });
    if (l.viewers.indexOf(me.did) < 0) {
      if (l.viewers.length >= LIVE_MAX) return res.status(409).json({ error: "This live is full right now. Try again in a little while." });
      l.viewers.push(me.did); l.names[me.did] = await roomName(me.did);
      livePushAll(l, { kind: "live-count", liveId: l.id, viewers: l.viewers.length }, l.host);
    }
    callPush(l.host, { kind: "live-viewer", liveId: l.id, did: me.did, name: l.names[me.did], viewers: l.viewers.length });
    res.json({ liveId: l.id, host: l.host, hostName: l.hostName, title: l.title, viewers: l.viewers.length, comments: l.comments.slice(-20) });
  } catch (e) { console.error("live join:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not join the live." }); }
});
app.post("/api/golive/:id/leave", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var l = lives.get(String(req.params.id || ""));
    if (l && l.viewers.indexOf(me.did) > -1) {
      l.viewers = l.viewers.filter(function (d) { return d !== me.did; });
      callPush(l.host, { kind: "live-left", liveId: l.id, did: me.did, viewers: l.viewers.length });
      livePushAll(l, { kind: "live-count", liveId: l.id, viewers: l.viewers.length }, l.host);
    }
    res.json({ ok: true });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Failed." }); }
});
app.post("/api/golive/:id/end", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var l = lives.get(String(req.params.id || "")); if (l && l.host === me.did) liveStop(l);
    res.json({ ok: true });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Failed." }); }
});
app.post("/api/golive/:id/ping", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var l = lives.get(String(req.params.id || "")); if (!l || l.host !== me.did) return res.status(404).json({ error: "This live has ended." });
    l.ping = Date.now(); res.json({ viewers: l.viewers.length });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Failed." }); }
});
app.post("/api/golive/:id/signal", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var l = lives.get(String(req.params.id || "")); if (!l || !liveMember(l, me.did)) return res.status(404).json({ error: "This live has ended." });
    var b = req.body || {}, to = String(b.to || ""), kind = String(b.kind || ""), data = b.data && typeof b.data === "object" ? b.data : null;
    var okPair = (me.did === l.host && l.viewers.indexOf(to) > -1) || (to === l.host && l.viewers.indexOf(me.did) > -1);
    if (!okPair || ["offer", "answer", "ice"].indexOf(kind) < 0 || !data) return res.status(400).json({ error: "Bad signal." });
    if (JSON.stringify(data).length > 20000) return res.status(413).json({ error: "Live data too large." });
    callPush(to, { kind: "live-signal", liveId: l.id, from: me.did, sig: kind, data: data });
    res.json({ ok: true });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Signal failed." }); }
});
app.post("/api/golive/:id/comment", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var l = lives.get(String(req.params.id || "")); if (!l || !liveMember(l, me.did)) return res.status(404).json({ error: "This live has ended." });
    var text = String((req.body || {}).text || "").replace(/[\u0000-\u001F]/g, " ").trim().slice(0, 150);
    if (!text) return res.status(400).json({ error: "Write a comment first." });
    var c = { name: l.names[me.did] || "MILAN user", text: text };
    l.comments.push(c); if (l.comments.length > 50) l.comments.shift();
    livePushAll(l, { kind: "live-comment", liveId: l.id, name: c.name, text: c.text });
    res.json({ ok: true });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Could not send the comment." }); }
});
app.post("/api/golive/:id/heart", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var l = lives.get(String(req.params.id || "")); if (!l || !liveMember(l, me.did)) return res.status(404).json({ error: "This live has ended." });
    var now = Date.now(), last = __liveHeart.get(me.did) || 0;
    if (now - last > 250) { __liveHeart.set(me.did, now); if (__liveHeart.size > 20000) __liveHeart.clear(); livePushAll(l, { kind: "live-heart", liveId: l.id }); }
    res.json({ ok: true });
  } catch (e) { if (!res.headersSent) res.status(500).json({ error: "Failed." }); }
});
/* MILAN-CS2: Chameleon Search indexes public profiles (name, username, bio, category) and the MILAN pages that are really served */
app.locals.milanPeopleIndex = async function () { return ((await pool.query("SELECT u.did, u.name, p.username, p.bio, p.pro_category AS cat FROM users u LEFT JOIN profile_ext p ON p.did = u.did LIMIT 5000"))[0]) || []; };
app.locals.milanSeoList = function () { return typeof MILAN_SEO !== "undefined" ? MILAN_SEO : null; };
/* MILAN-PEOPLE-LISTS: the friends of a profile, for the Followers / Following / Friends sheet. A locked profile keeps it for friends only. */
app.locals.milanIsFriend = function (x, y) { return chIsFriend(x, y); };
app.get("/api/social/friends", async function (req, res) {
  try {
    var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
    var did = String(req.query.did || me.did); if (!SP_DID.test(did)) return res.status(400).json({ error: "Invalid DID" });
    if (did !== me.did && app.locals.milanLockedOf && (await app.locals.milanLockedOf(did)) && !(await chIsFriend(me.did, did))) return res.status(403).json({ error: "This profile is locked. Only friends can see who they are connected with." });
    var dids = ((await chFriends(did)) || []).map(String).filter(function (x) { return SP_DID.test(x); }).slice(0, 2000);
    var ps = dids.length ? ((await chPersons(dids)) || []) : [], fol = {};
    if (dids.length) { var fr = (await pool.query("SELECT followee FROM follows WHERE follower = ? AND followee IN (?)", [me.did, dids]))[0] || []; fr.forEach(function (r) { fol[r.followee] = 1; }); }
    res.set("Cache-Control", "no-store");
    res.json(dids.map(function (d) { var p = ps.find(function (x) { return x && x.did === d; }) || {}; return { did: d, name: p.name || "MILAN user", avatar: "/api/social/avatar/" + encodeURIComponent(d), iFollow: !!fol[d], followsYou: false }; }));
  } catch (e) { console.error("friends list:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not load friends." }); }
});
var MILAN_SEO = ["private-family-social-media", "earn-money-content-writing-india", "download-milan-app", "hindi-ai-chatbot", "chameleon-private-browser", "best-social-media-apps", "milan-guides", "privacy", "terms", "refund-policy", "cookie-policy", "security-policy", "disclaimer", "contact", "about", "milan-vs-instagram", "milan-vs-sharechat", "milan-vs-moj", "hi-social-media-se-paise-kaise-kamaye", "hi-bina-ads-wala-social-media", "hi-decentralized-social-media-kya-hai", "instagram-alternative", "decentralized-social-media", "private-social-media", "indian-social-media-app", "web5", "earn-money-with-content", "earn-money-without-followers", "set-your-own-price-for-content", "web5-data-ownership", "earn-money-from-reels", "earn-money-from-pdf-notes-files", "earn-money-from-writing", "small-creators-india-earn-online", "creator-economy-without-ads", "control-your-content-before-sharing", "ja-ad-free-sns", "ja-decentralized-sns", "ja-sns-side-income", "ja-private-family-sns", "id-media-sosial-aman-data-pribadi", "dwn-engine", "pt-rede-social-sem-anuncios", "pt-rede-social-descentralizada", "pt-renda-extra-redes-sociais", "de-soziales-netzwerk-ohne-werbung", "de-dezentrales-soziales-netzwerk", "de-nebeneinkommen-social-media", "es-red-social-sin-anuncios", "es-red-social-descentralizada", "es-ingresos-extra-redes-sociales", "fr-reseau-social-sans-publicite", "fr-reseau-social-decentralise", "fr-revenu-complementaire-reseaux-sociaux", "ar-ad-free-social-network", "ar-decentralized-social-network", "ar-extra-income-social-media", "vi-mang-xa-hoi-khong-quang-cao", "vi-mang-xa-hoi-phi-tap-trung", "vi-thu-nhap-them-mang-xa-hoi", "it-social-network-senza-pubblicita", "it-social-network-decentralizzato", "it-guadagnare-extra-social", "id-media-sosial-tanpa-iklan", "id-media-sosial-terdesentralisasi", "id-penghasilan-tambahan-media-sosial", "ru-socialnaya-set-bez-reklamy", "ru-decentralizovannaya-socialnaya-set", "ru-dopolnitelnyj-dohod-v-socsetyah", "zh-ad-free-social-network", "zh-decentralized-social-network", "zh-social-media-side-income", "ko-ad-free-social-network", "ko-decentralized-social-network", "ko-social-media-side-income"];
app.get(MILAN_SEO.map(function (x) { return "/" + x; }), function (req, res) {
  res.set("Cache-Control", "public, max-age=600");
  var slug = req.path.replace(/^\/|\/$/g, ""), f = require("path").join(__dirname, "../../frontend/seo", slug + ".html");
  try {
    var live = app.locals.milanSeoLive ? app.locals.milanSeoLive(slug, require("fs").readFileSync(f, "utf8")) : null;
    if (live) { var inf = app.locals.milanSeoLiveInfo(); res.set("X-Milan-Related", "live T=" + inf.T.toFixed(4) + " H=" + inf.H.toFixed(4) + " pages=" + inf.pages + " kirchhoff=" + inf.K + (inf.KS ? " kstop=" + inf.KS : "")); return res.type("html").send(live); }
  } catch (e) { }
  res.sendFile(f);
});
app.get("/sitemap-pages.xml", function (req, res) {
  var d = new Date().toISOString().slice(0, 10);
  function milanLastmod(x) { try { var pp = require("path"), ff = x ? pp.join(__dirname, "../../frontend/seo", x + ".html") : pp.join(__dirname, "../../frontend/index.html"); return require("fs").statSync(ff).mtime.toISOString().slice(0, 10); } catch (e) { return d; } }
  var u = [""].concat(MILAN_SEO).map(function (x) { return "<url><loc>https://milanlife.in/" + x + "</loc><lastmod>" + milanLastmod(x) + "</lastmod><priority>" + (x ? "0.8" : "1.0") + "</priority></url>"; }).join("");
  res.type("application/xml").send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + u + (req.app.locals.milanCryptoPaths ? req.app.locals.milanCryptoPaths() : []).map(function (x) { return "<url><loc>https://milanlife.in/" + x + "</loc><lastmod>" + d + "</lastmod><changefreq>hourly</changefreq><priority>" + (x === "crypto" ? "0.7" : "0.6") + "</priority></url>"; }).join("") + "</urlset>");
});
/* MILAN-THUMBS: small square JPEG thumbnails of public post media (ffmpeg), cached on disk; private media never served */
var THUMB_DIR = path.join(require("os").homedir(), ".milan-thumbs"), thumbJobs = {}, thumbMiss = {}, thumbRun = 0, thumbWait = [];
function thumbSlot() { return new Promise(function (ok) { if (thumbRun < 2) { thumbRun++; ok(); } else thumbWait.push(ok); }); }
function thumbFree() { var n = thumbWait.shift(); if (n) n(); else thumbRun--; }
function ffThumb(src, out, ss) {
  return new Promise(function (ok) {
    require("child_process").execFile("/usr/local/bin/ffmpeg", ["-v", "error", "-ss", ss, "-i", src, "-frames:v", "1", "-vf", "scale=480:480:force_original_aspect_ratio=increase,crop=480:480", "-q:v", "6", "-y", out], { timeout: 25000 }, function (e) {
      try { ok(!e && fs.existsSync(out) && fs.statSync(out).size > 500); } catch (x) { ok(false); }
    });
  });
}
async function makeThumb(id) {
  fs.mkdirSync(THUMB_DIR, { recursive: true });
  var out = path.join(THUMB_DIR, id + ".jpg"), tmp = path.join(THUMB_DIR, id + ".part.jpg"), base = "http://127.0.0.1:" + (process.env.PORT || 5001);
  await thumbSlot();
  try {
    var v = base + "/api/m/" + id + ".mp4", im = base + "/api/posts/" + encodeURIComponent(id) + "/media";
    var ok = (await ffThumb(v, tmp, "1")) || (await ffThumb(v, tmp, "0")) || (await ffThumb(im, tmp, "0"));
    if (ok) fs.renameSync(tmp, out); else { try { fs.unlinkSync(tmp); } catch (e) {} }
    return ok;
  } finally { thumbFree(); }
}
app.get(/^\/api\/thumb\/([A-Za-z0-9_.-]{6,120})\.jpg$/, async function (req, res) {
  var id = req.params[0], file = path.join(THUMB_DIR, id + ".jpg");
  try {
    if (!fs.existsSync(file)) {
      if (thumbMiss[id] && Date.now() - thumbMiss[id] < 3600000) return res.status(404).set("Cache-Control", "public, max-age=600").end();
      if (!thumbJobs[id]) thumbJobs[id] = makeThumb(id).finally(function () { delete thumbJobs[id]; });
      if (!(await thumbJobs[id])) { thumbMiss[id] = Date.now(); return res.status(404).set("Cache-Control", "public, max-age=600").end(); }
    }
    res.type("image/jpeg"); res.sendFile(file, { maxAge: 31536000000, immutable: true });
  } catch (e) { res.status(404).end(); }
});
app.get(["/auth/me", "/api/auth/me"], async (req, res) => {
  try {
    var h = req.headers.authorization || "";
    var t = h.replace("Bearer ", "");
    if (!t) return res.status(401).json({ error: "No token" });
    var d = jwt.verify(t, JWT_SECRET);
    var [rows] = await pool.execute("SELECT id, name, email, did, space_id, timestamp FROM users WHERE id = ?", [d.id]);
    if (!rows.length) return res.status(404).json({ error: "User not found" });
    res.json(rows[0]);
  } catch (e) { res.status(401).json({ error: "Invalid token" }); }
});
/* MILAN-PROFILE-AVATAR */
function dwnSpaceDir(d) {
  if (!d || !/^space-[0-9a-f]{24}$/.test(String(d.space_id || ""))) return null;
  return path.join(__dirname, "../../DWN", d.space_id);
}
function authFromReq(req, res) {
  try {
    var t = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!t) { res.status(401).json({ error: "No token" }); return null; }
    var d = jwt.verify(t, JWT_SECRET);
    if (!dwnSpaceDir(d)) { res.status(400).json({ error: "Invalid space" }); return null; } ensureComponents(dwnSpaceDir(d));
    return d;
  } catch (e) { res.status(401).json({ error: "Invalid token" }); return null; }
}
/* MILAN-PROFILE-ENGINE: profile + avatar live in the user's own DWN engine */
var ENG_USERS = "/var/lib/milan-dwn/users";
function pfDir(d) { return path.join(ENG_USERS, String(d.space_id)); }
function pfRecord(did, route, body) {
  var eng = chEngine(did);
  if (!eng) return Promise.resolve(null);
  return new Promise(function (resolve) {
    var data = JSON.stringify(body);
    var rq = chHttp.request({ host: "127.0.0.1", port: eng.port, path: "/internal/records/" + route, method: "POST", timeout: 8000,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), Authorization: "Bearer " + eng.token } }, function (rs) {
      var buf = ""; rs.setEncoding("utf8");
      rs.on("data", function (c) { buf += c; });
      rs.on("end", function () { var b = null; try { b = JSON.parse(buf || "{}"); } catch (e) {} resolve({ status: rs.statusCode, body: b }); });
    });
    rq.on("timeout", function () { rq.destroy(new Error("engine timeout")); });
    rq.on("error", function (e) { console.error("profile record:", e.message); resolve(null); });
    rq.end(data);
  });
}
function pfSaveProfile(did, p) {
  return pfRecord(did, "write", { recordId: "profile", protocol: "milan-profile", protocolPath: "profile", data: p });
}
var BLOB_CHUNK = 512 * 1024;
var pfAvatarVer = {};
function pfBlobReq(eng, route, headers, body) {
  return new Promise(function (resolve) {
    var isBuf = Buffer.isBuffer(body);
    var data = isBuf ? body : Buffer.from(JSON.stringify(body || {}));
    var h = Object.assign({ "Content-Type": isBuf ? "application/octet-stream" : "application/json", "Content-Length": data.length, Authorization: "Bearer " + eng.token }, headers || {});
    var rq = chHttp.request({ host: "127.0.0.1", port: eng.port, path: "/internal/blobs/" + route, method: "POST", timeout: 15000, headers: h }, function (rs) {
      var parts = []; rs.on("data", function (c) { parts.push(c); });
      rs.on("end", function () { resolve({ status: rs.statusCode, body: Buffer.concat(parts) }); });
    });
    rq.on("timeout", function () { rq.destroy(new Error("engine timeout")); });
    rq.on("error", function () { resolve(null); });
    rq.end(data);
  });
}
async function pfPutBlob(did, blobId, buf, mime) {
  var eng = chEngine(did); if (!eng) return false;
  await pfBlobReq(eng, "delete", null, { blobId: blobId });
  var n = Math.max(1, Math.ceil(buf.length / BLOB_CHUNK));
  for (var i = 0; i < n; i++) {
    var r = await pfBlobReq(eng, "chunk", { "X-Blob-Id": blobId, "X-Blob-Index": String(i) }, buf.subarray(i * BLOB_CHUNK, (i + 1) * BLOB_CHUNK));
    if (!r || r.status !== 201) return false;
  }
  var c = await pfBlobReq(eng, "commit", null, { blobId: blobId, chunks: n, size: buf.length, mime: mime });
  return !!(c && c.status === 201);
}
async function pfGetBlob(did, blobId) {
  var eng = chEngine(did); if (!eng) return null;
  var m = await pfBlobReq(eng, "meta", null, { blobId: blobId });
  if (!m || m.status !== 200) return null;
  var meta = JSON.parse(m.body.toString("utf8")), parts = [];
  for (var i = 0; i < meta.chunks; i++) {
    var r = await pfBlobReq(eng, "get", { "X-Blob-Id": blobId, "X-Blob-Index": String(i) }, Buffer.alloc(0));
    if (!r || r.status !== 200) return null;
    parts.push(r.body);
  }
  return { mime: String(meta.mime || ""), data: Buffer.concat(parts) };
}
function pfBlobDelete(did, blobId) { var eng = chEngine(did); return eng ? pfBlobReq(eng, "delete", null, { blobId: blobId }) : Promise.resolve(null); }
async function pfReadAvatar(d) {
  var r = await pfRecord(d.did, "read", { recordId: "avatar" });
  if (!r || r.status !== 200 || !r.body || !r.body.data) return null;
  var bl = await pfGetBlob(d.did, "avatar");
  if (!bl) return null;
  return { recordId: r.body.data.recordId, avatar: "data:" + bl.mime + ";base64," + bl.data.toString("base64") };
}
setTimeout(async function () {
  try {
    var [us] = await pool.execute("SELECT did, space_id FROM users");
    var moved = 0;
    for (var i = 0; i < us.length; i++) {
      var u = us[i];
      if (!/^space-[0-9a-f]{24}$/.test(String(u.space_id || "")) || !chEngine(u.did)) continue;
      var ed = path.join(ENG_USERS, u.space_id, "dp"), bin = path.join(ed, "avatar.bin"), mf = path.join(ed, "avatar.meta.json");
      try {
        if (fs.existsSync(bin)) {
          var meta = {}; try { meta = JSON.parse(fs.readFileSync(mf, "utf8")); } catch (e) {}
          var mime = String(meta.mime || "image/jpeg");
          if (await pfPutBlob(u.did, "avatar", fs.readFileSync(bin), mime)) {
            await pfRecord(u.did, "write", { recordId: "avatar", protocol: "milan-profile", protocolPath: "avatar", data: { recordId: meta.recordId || ("avatar-" + Date.now()), mime: mime, bytes: fs.statSync(bin).size, blob: "avatar" } });
            fs.unlinkSync(bin); try { fs.unlinkSync(mf); } catch (e) {} try { fs.rmdirSync(ed); } catch (e) {}
            moved++;
          }
        }
      } catch (e) { console.error("avatar move:", u.space_id, e.message); }
      var r = await pfRecord(u.did, "read", { recordId: "avatar" });
      if (r && r.status === 200 && r.body && r.body.data && r.body.data.recordId) pfAvatarVer[u.space_id] = r.body.data.recordId;
    }
    console.log("MILAN avatars in Blob store:", Object.keys(pfAvatarVer).length, "moved now:", moved);
  } catch (e) { console.error("avatar blob init:", e.message); }
}, 9000);
function readAvatarRecord(dir) {
  try {
    var meta = JSON.parse(fs.readFileSync(path.join(dir, "dp", "avatar.meta.json"), "utf8"));
    var bin = fs.readFileSync(path.join(dir, "dp", "avatar.bin"));
    if (!meta.recordId || !bin.length) return null;
    return { recordId: meta.recordId, avatar: "data:" + meta.mime + ";base64," + bin.toString("base64") };
  } catch (e) { return null; }
}
async function profileView(d) {
  var u = {};
  try { var r = await pool.execute("SELECT name, email FROM users WHERE id = ?", [d.id]); u = r[0][0] || {}; } catch (e) {}
  var a = await pfReadAvatar(d);
  var p = { name: u.name || "", email: u.email || d.email || "", did: d.did, spaceId: d.space_id,
    avatar: a ? a.avatar : "", avatarRecordId: a ? a.recordId : "", avatarSync: a ? "synced" : "none" };
  return Object.assign({}, p, { profile: p });
}
function parseMultipart(buf, ctype) {
  var m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ctype || "");
  if (!m) return null;
  var b = Buffer.from("--" + String(m[1] || m[2]).trim());
  var out = { fields: {}, files: {} };
  var pos = buf.indexOf(b);
  while (pos !== -1) {
    var next = buf.indexOf(b, pos + b.length);
    if (next === -1) break;
    var part = buf.slice(pos + b.length + 2, next - 2);
    var sep = part.indexOf("\r\n\r\n");
    if (sep !== -1) {
      var head = part.slice(0, sep).toString("utf8");
      var body = part.slice(sep + 4);
      var nm = /name="([^"]*)"/i.exec(head);
      var fn = /filename="([^"]*)"/i.exec(head);
      var ct = /content-type:\s*([^\r\n]+)/i.exec(head);
      if (nm) {
        if (fn) out.files[nm[1]] = { buf: body, type: ct ? ct[1].trim() : "" };
        else out.fields[nm[1]] = body.toString("utf8");
      }
    }
    pos = next;
  }
  return out;
}
/* MILAN-APK-CDN: update APKs are served from milanlife.in with an immutable cache header,
   so Cloudflare's nearest edge (India for most users) keeps them instead of GitHub/Azure. */
var APK_DIR = path.join(require("os").homedir(), ".milan-apk"), apkJobs = {};
async function apkFetch(name) {
  var rel = await fetch("https://api.github.com/repos/milan-life/MILAN/releases?per_page=30", { headers: { "User-Agent": "milanlife-apk-cdn", "Accept": "application/vnd.github+json" } });
  if (!rel.ok) throw new Error("releases " + rel.status);
  var list = await rel.json(), url = null;
  list.forEach(function (r) { (r.assets || []).forEach(function (a) { if (!url && a.name === name) url = a.browser_download_url; }); });
  if (!url) throw new Error("no asset " + name);
  var r = await fetch(url, { headers: { "User-Agent": "milanlife-apk-cdn" } });
  if (!r.ok) throw new Error("asset " + r.status);
  var buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 1000000 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error("bad apk");
  fs.mkdirSync(APK_DIR, { recursive: true });
  var tmp = path.join(APK_DIR, name + ".part"); fs.writeFileSync(tmp, buf); fs.renameSync(tmp, path.join(APK_DIR, name));
  fs.readdirSync(APK_DIR).filter(function (f) { return /^MILAN-\d+\.apk$/.test(f); })
    .sort(function (x, y) { return parseInt(y.slice(6)) - parseInt(x.slice(6)); }).slice(3)
    .forEach(function (f) { try { fs.unlinkSync(path.join(APK_DIR, f)); } catch (e) {} });
}
/* MILAN-APK-FAST: Cloudflare served APKs at a few hundred KB/s on Indian networks, while GitHub's release servers give about
   2 MB/s. /dl/MILAN-<code>.apk now redirects to that version's GitHub release file (never cached, so Cloudflare cannot pin the
   slow path again); the copy on disk below stays as the fallback when GitHub does not list the file. */
var ghRel = { at: 0, map: {} };
function ghReleases() {
  if (Date.now() - ghRel.at < 300000) return Promise.resolve(ghRel.map);
  return new Promise(function (resolve) {
    var rq = require("https").get({ hostname: "api.github.com", path: "/repos/milan-life/MILAN/releases?per_page=30", timeout: 6000,
      headers: { "User-Agent": "MILAN-server", Accept: "application/vnd.github+json" } }, function (rs) {
      var b = ""; rs.setEncoding("utf8"); rs.on("data", function (c) { if (b.length < 3000000) b += c; });
      rs.on("end", function () {
        try {
          var arr = JSON.parse(b), m = {};
          if (Array.isArray(arr)) { arr.forEach(function (r) { (r.assets || []).forEach(function (a) { if (/^MILAN-\d+\.apk$/.test(a.name)) m[a.name] = a.browser_download_url; }); }); ghRel = { at: Date.now(), map: m }; }
        } catch (e) { }
        resolve(ghRel.map);
      });
      rs.on("error", function () { resolve(ghRel.map); });
    });
    rq.on("timeout", function () { rq.destroy(new Error("timeout")); });
    rq.on("error", function () { resolve(ghRel.map); });
  });
}
app.get(/^\/dl\/(MILAN-\d+\.apk)$/, async function (req, res, next) {
  var url = "";
  try { url = (await ghReleases())[req.params[0]] || ""; } catch (e) { }
  if (!/^https:\/\/github\.com\/milan-life\/MILAN\/releases\/download\/[^\s"<>]+$/.test(url)) return next();
  res.set("Cache-Control", "no-store");
  res.redirect(302, url);
});
app.get(/^\/dl\/(MILAN-\d+\.apk)$/, async function (req, res) {
  var name = req.params[0], file = path.join(APK_DIR, name);
  try {
    if (!fs.existsSync(file)) { if (!apkJobs[name]) apkJobs[name] = apkFetch(name).finally(function () { delete apkJobs[name]; }); await apkJobs[name]; }
    res.type("application/vnd.android.package-archive");
    res.sendFile(file, { maxAge: 31536000000, immutable: true });
  } catch (e) { console.error("apk cdn:", e.message); res.status(404).set("Cache-Control", "no-store").type("text/plain").send("Not found"); }
});
/* MILAN-PROFILE-EXT: Instagram-style profile details - username, pronouns, bio, links, music, gender, AI label, professional account, birthday, grid order */
pool.query("CREATE TABLE IF NOT EXISTS profile_ext (did VARCHAR(255) PRIMARY KEY, username VARCHAR(30) NULL, pronouns VARCHAR(40) NULL, bio VARCHAR(600) NULL, links TEXT NULL, song TEXT NULL, gender VARCHAR(40) NULL, ai_label TINYINT(1) NOT NULL DEFAULT 0, pro_type VARCHAR(12) NULL, pro_category VARCHAR(40) NULL, birthday DATE NULL, grid_order TEXT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY u_username (username)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci").catch(function (e) { console.error("profile_ext table:", e.message); });
var PX_USER = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{3,30}$/;
var PX_RESERVED = ["milan", "milanlife", "admin", "support", "help", "official", "root", "system", "api", "www", "about", "settings"];
function pxJson(s, d) { try { var v = JSON.parse(s || ""); return v == null ? d : v; } catch (e) { return d; } }
function pxOut(r, full) {
  r = r || {};
  var o = { username: r.username || "", pronouns: r.pronouns || "", bio: r.bio || "", links: pxJson(r.links, []), song: pxJson(r.song, null),
    ai: !!r.ai_label, proType: r.pro_type || "", proCategory: r.pro_category || "", gridOrder: pxJson(r.grid_order, []) };
  if (full) { o.gender = r.gender || ""; o.birthday = r.birthday || ""; }
  return o;
}
async function pxGet(did) { var [rows] = await pool.execute("SELECT username, pronouns, bio, links, song, gender, ai_label, pro_type, pro_category, DATE_FORMAT(birthday, '%Y-%m-%d') AS birthday, grid_order FROM profile_ext WHERE did = ? LIMIT 1", [did]); return rows[0] || null; }
async function pxTaken(u, did) { var [rows] = await pool.execute("SELECT did FROM profile_ext WHERE username = ? AND did <> ? LIMIT 1", [u, did]); return rows.length > 0; }
app.get("/api/profile/ext", async function (req, res) {
  var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
  try { res.set("Cache-Control", "no-store"); res.json(pxOut(await pxGet(me.did), true)); } catch (e) { console.error("profile ext:", e.message); res.status(500).json({ error: "Could not load your profile." }); }
});
app.get("/api/profile/ext/:did", async function (req, res) {
  var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
  var did = String(req.params.did || ""); if (!SP_DID.test(did)) return res.status(400).json({ error: "Invalid DID" });
  try { res.set("Cache-Control", "no-store"); /* MILAN-LOCK-PROFILE: a locked profile shows only its username to people who are not friends */ var po = pxOut(await pxGet(did), did === me.did); if (did !== me.did && app.locals.milanLockedOf && (await app.locals.milanLockedOf(did)) && !(await chIsFriend(me.did, did))) po = { username: po.username || "", locked: true }; res.json(po); } catch (e) { console.error("profile ext:", e.message); res.status(500).json({ error: "Could not load the profile." }); }
});
app.get("/api/username/check", async function (req, res) {
  var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
  var u = String(req.query.u || "").trim().toLowerCase();
  if (!PX_USER.test(u)) return res.json({ ok: false, reason: "Use 3-30 letters, numbers, dots or underscores." });
  if (PX_RESERVED.indexOf(u) >= 0) return res.json({ ok: false, reason: "This username is not available." });
  try { res.json((await pxTaken(u, me.did)) ? { ok: false, reason: "This username is taken." } : { ok: true }); } catch (e) { res.status(500).json({ error: "Could not check the username." }); }
});
app.post("/api/profile/ext", async function (req, res) {
  var me = await spMe(req); if (!me) return res.status(401).json({ error: "Please sign in again." });
  var b = req.body || {};
  var s = function (v, n) { return String(v == null ? "" : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, n); };
  var u = s(b.username, 30).toLowerCase();
  if (u && !PX_USER.test(u)) return res.status(400).json({ error: "Username: use 3-30 letters, numbers, dots or underscores." });
  if (u && PX_RESERVED.indexOf(u) >= 0) return res.status(400).json({ error: "This username is not available." });
  var bio = s(b.bio, 600); if (Array.from(bio).length > 150) return res.status(400).json({ error: "Bio can be up to 150 characters." });
  var links = (Array.isArray(b.links) ? b.links : []).slice(0, 5).map(function (l) { return { title: s(l && l.title, 40), url: s(l && l.url, 300) }; }).filter(function (l) { return /^https?:\/\/[^\s]+\.[^\s]+$/i.test(l.url); });
  var song = null; if (b.song && typeof b.song === "object" && /^[\w-]{11}$/.test(String(b.song.id || ""))) song = { id: String(b.song.id), title: s(b.song.title, 120), channel: s(b.song.channel, 80) };
  var pt = s(b.proType, 12); if (["", "creator", "business"].indexOf(pt) < 0) pt = "";
  var bd = s(b.birthday, 10), bt = Date.parse(bd + "T00:00:00Z");
  if (bd && (!/^\d{4}-\d{2}-\d{2}$/.test(bd) || isNaN(bt) || bt > Date.now() || +bd.slice(0, 4) < 1900)) return res.status(400).json({ error: "Birthday is not valid." });
  var go = (Array.isArray(b.gridOrder) ? b.gridOrder : []).map(function (x) { return String(x); }).filter(function (x) { return /^[\w.:\-]{1,140}$/.test(x); }).slice(0, 300);
  try {
    if (u && (await pxTaken(u, me.did))) return res.status(409).json({ error: "This username is taken." });
    await pool.execute("INSERT INTO profile_ext (did, username, pronouns, bio, links, song, gender, ai_label, pro_type, pro_category, birthday, grid_order) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE username=VALUES(username), pronouns=VALUES(pronouns), bio=VALUES(bio), links=VALUES(links), song=VALUES(song), gender=VALUES(gender), ai_label=VALUES(ai_label), pro_type=VALUES(pro_type), pro_category=VALUES(pro_category), birthday=VALUES(birthday), grid_order=VALUES(grid_order)",
      [me.did, u || null, s(b.pronouns, 40) || null, bio || null, JSON.stringify(links), song ? JSON.stringify(song) : null, s(b.gender, 40) || null, b.ai === true ? 1 : 0, pt || null, pt ? (s(b.proCategory, 40) || null) : null, bd || null, JSON.stringify(go)]);
    res.json(Object.assign({ ok: true }, pxOut(await pxGet(me.did), true)));
  } catch (e) {
    if (e && e.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "This username is taken." });
    console.error("profile ext save:", e.message); res.status(500).json({ error: "Could not save your profile." });
  }
});
app.get("/api/profile", async (req, res) => {
  var d = authFromReq(req, res); if (!d) return;
  res.set("Cache-Control", "no-store");
  res.json(await profileView(d));
});
app.put("/api/profile", express.raw({ type: "multipart/form-data", limit: "3mb" }), async (req, res) => {
  var d = authFromReq(req, res); if (!d) return;
  try {
    var dir = dwnSpaceDir(d);
    if (Buffer.isBuffer(req.body)) {
      var mp = parseMultipart(req.body, req.headers["content-type"]);
      var f = mp && mp.files.avatar;
      if (f) {
        if (!/^image\/(jpeg|png|webp|gif)$/i.test(f.type) || !f.buf.length || f.buf.length > 900000) {
          return res.status(400).json({ error: "Invalid image (jpeg/png/webp/gif, max 900KB)" });
        }
        var qerr = checkQuota(dir, f.buf.length, 0); if (qerr) return res.status(qerr.code).json(qerr.body);
        var recordId = "avatar-" + crypto.randomBytes(12).toString("hex");
        if (!(await pfPutBlob(d.did, "avatar", f.buf, f.type.toLowerCase()))) return res.status(502).json({ error: "Your DWN could not store the picture." });
        await pfRecord(d.did, "write", { recordId: "avatar", protocol: "milan-profile", protocolPath: "avatar", data: { recordId: recordId, mime: f.type.toLowerCase(), bytes: f.buf.length, blob: "avatar" } });
        pfAvatarVer[d.space_id] = recordId;
      }
    }
    var view = await profileView(d);
    res.json(Object.assign({ ok: true }, view));
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});
app.post("/api/profile/avatar", express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "2mb" }), async (req, res) => {
  /* MILAN-DP-UPLOAD: raw image bytes from the app camera button, stored exactly like PUT /api/profile */
  var d = authFromReq(req, res); if (!d) return;
  try {
    var dir = dwnSpaceDir(d);
    var buf = req.body, type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (!Buffer.isBuffer(buf) || !buf.length || buf.length > 900000 || !/^image\/(jpeg|png|webp)$/.test(type)) return res.status(400).json({ error: "Invalid image (jpeg/png/webp, max 900KB)" });
    var qerr = checkQuota(dir, buf.length, 0); if (qerr) return res.status(qerr.code).json(qerr.body);
    var recordId = "avatar-" + crypto.randomBytes(12).toString("hex");
        if (!(await pfPutBlob(d.did, "avatar", buf, type))) return res.status(502).json({ error: "Your DWN could not store the picture." });
        await pfRecord(d.did, "write", { recordId: "avatar", protocol: "milan-profile", protocolPath: "avatar", data: { recordId: recordId, mime: type, bytes: buf.length, blob: "avatar" } });
        pfAvatarVer[d.space_id] = recordId;
    var view = await profileView(d);
    res.json(Object.assign({ ok: true }, view));
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});
app.delete("/api/profile/avatar", async (req, res) => {
  var d = authFromReq(req, res); if (!d) return;
  try {
    var dir = dwnSpaceDir(d);
    await pfBlobDelete(d.did, "avatar"); delete pfAvatarVer[d.space_id];
    await pfRecord(d.did, "delete", { recordId: "avatar" });
    var view = await profileView(d);
    res.json(Object.assign({ ok: true }, view));
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

/* MILAN-DWN-QUOTA */
var DWN_QUOTA_BYTES = 1610612736;
var DISK_GUARD_PCT = 90;
function dirSize(dir) {
  var total = 0;
  try {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
      var q = path.join(dir, e.name);
      if (e.isDirectory()) total += dirSize(q);
      else if (e.isFile()) { try { total += fs.statSync(q).size; } catch (x) {} }
    });
  } catch (x) {}
  return total;
}
function fileSize(q) { try { return fs.statSync(q).size; } catch (e) { return 0; } }
function diskUsedPct() {
  try {
    if (typeof fs.statfsSync !== "function") return null;
    var s = fs.statfsSync(__dirname);
    return Math.round((1 - s.bavail / s.blocks) * 100);
  } catch (e) { return null; }
}
/* MILAN-ELASTIC-QUOTA: usage comes from each user's own DWN engine (LevelDB Blob store).
   Every user is guaranteed DWN_QUOTA_BYTES (1.5 GB). Half of the space other users leave unused
   can be lent to a user who needs more, up to the engine's hard cap. */
var DWN_ENGINE_CAP = 4831838208;
var QUOTA_USAGE = {}, QUOTA_USERS = [];
function pfUsage(eng) {
  return new Promise(function (resolve) {
    var rq = chHttp.request({ host: "127.0.0.1", port: eng.port, path: "/internal/usage", method: "POST", timeout: 5000,
      headers: { "Content-Length": 0, Authorization: "Bearer " + eng.token } }, function (rs) {
      var buf = ""; rs.setEncoding("utf8"); rs.on("data", function (c) { buf += c; });
      rs.on("end", function () { try { resolve(Number(JSON.parse(buf).blobBytes)); } catch (e) { resolve(null); } });
    });
    rq.on("timeout", function () { rq.destroy(new Error("timeout")); });
    rq.on("error", function () { resolve(null); });
    rq.end();
  });
}
var quotaLogged = false;
async function quotaRefresh() {
  try {
    var [us] = await pool.execute("SELECT did, space_id FROM users");
    await Promise.all(us.map(async function (u) {
      var eng = chEngine(u.did); if (!eng) return;
      var b = await pfUsage(eng); if (b !== null && isFinite(b)) QUOTA_USAGE[u.space_id] = b;
    }));
    QUOTA_USERS = us.map(function (u) { return u.space_id; });
    if (!quotaLogged) {
      quotaLogged = true;
      var tot = QUOTA_USERS.reduce(function (t, s) { return t + (QUOTA_USAGE[s] || 0); }, 0);
      console.log("MILAN elastic quota: users", QUOTA_USERS.length, "used bytes", tot, "pool bytes", QUOTA_USERS.length * DWN_QUOTA_BYTES);
    }
  } catch (e) { console.error("quota refresh:", e.message); }
}
setTimeout(quotaRefresh, 10000);
setInterval(quotaRefresh, 60000).unref();
function elasticLimit(space) {
  var spare = 0;
  QUOTA_USERS.forEach(function (s) { if (s !== space) spare += Math.max(0, DWN_QUOTA_BYTES - (QUOTA_USAGE[s] || 0)); });
  var base = Math.max(DWN_QUOTA_BYTES, (global.MILAN_PLAN_QUOTA || {})[space] || 0); return Math.min(Math.max(DWN_ENGINE_CAP, base), base + Math.floor(spare * 0.5));
}
function storageSummary(dir) {
  var space = path.basename(String(dir || "")), used = QUOTA_USAGE[space] || 0, limit = elasticLimit(space);
  return { usedBytes: used, quotaBytes: Math.max(DWN_QUOTA_BYTES, (global.MILAN_PLAN_QUOTA || {})[space] || 0), elasticQuotaBytes: limit, freeBytes: Math.max(0, limit - used), percent: Math.round(used * 1000 / Math.max(DWN_QUOTA_BYTES, (global.MILAN_PLAN_QUOTA || {})[space] || 0)) / 10 };
}
function checkQuota(dir, addBytes, replaceBytes) {
  var pct = diskUsedPct();
  if (pct !== null && pct >= DISK_GUARD_PCT) {
    return { code: 507, body: { error: "Server storage is almost full. Uploads are paused.", diskUsedPercent: pct } };
  }
  var space = path.basename(String(dir || "")), used = QUOTA_USAGE[space] || 0, limit = elasticLimit(space);
  if (used - (replaceBytes || 0) + addBytes > limit) {
    return { code: 413, body: { error: "Storage quota exceeded", usedBytes: used, quotaBytes: Math.max(DWN_QUOTA_BYTES, (global.MILAN_PLAN_QUOTA || {})[space] || 0), elasticQuotaBytes: limit, upgrade: "/storage-upgrade.html" } };
  }
  QUOTA_USAGE[space] = used - (replaceBytes || 0) + addBytes;
  return null;
}
function safeFileName(n) {
  n = String(n || "");
  return /^[A-Za-z0-9._-]{1,100}$/.test(n) && n.charAt(0) !== "." ? n : null;
}
app.get("/api/storage", function (req, res) {
  var d = authFromReq(req, res); if (!d) return;
  var dir = dwnSpaceDir(d);
  var files = [];
  try {
    fs.readdirSync(path.join(dir, "posts")).forEach(function (n) {
      try { var st = fs.statSync(path.join(dir, "posts", n)); if (st.isFile()) files.push({ name: n, bytes: st.size, updatedAt: st.mtime.toISOString() }); } catch (x) {}
    });
  } catch (x) {}
  res.set("Cache-Control", "no-store");
  res.json(Object.assign(storageSummary(dir), { components: { dp: { bytes: dirSize(path.join(pfDir(d), "dp")) }, posts: { bytes: dirSize(path.join(dir, "posts")), count: files.length }, payments: { bytes: dirSize(path.join(dir, "payments")) } }, avatarBytes: fileSize(path.join(dir, "dp", "avatar.bin")), files: files }));
});
app.post("/api/dwn/files", express.raw({ type: "application/octet-stream", limit: "100mb" }), function (req, res) {
  var d = authFromReq(req, res); if (!d) return;
  try {
    var name = safeFileName(req.query.name);
    if (!name) return res.status(400).json({ error: "Invalid file name (letters, digits, . _ - only, max 100)" });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: "Send the file as application/octet-stream" });
    var dir = dwnSpaceDir(d);
    var target = path.join(dir, "posts", name);
    var qerr = checkQuota(dir, req.body.length, fileSize(target));
    if (qerr) return res.status(qerr.code).json(qerr.body);
    fs.mkdirSync(path.join(dir, "posts"), { recursive: true });
    fs.writeFileSync(target, req.body);
    res.json(Object.assign({ ok: true, name: name, bytes: req.body.length }, storageSummary(dir)));
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});
app.delete("/api/dwn/files/:name", function (req, res) {
  var d = authFromReq(req, res); if (!d) return;
  try {
    var name = safeFileName(req.params.name);
    if (!name) return res.status(400).json({ error: "Invalid file name" });
    var dir = dwnSpaceDir(d);
    var target = path.join(dir, "posts", name);
    if (!fs.existsSync(target)) return res.status(404).json({ error: "File not found" });
    fs.unlinkSync(target);
    res.json(Object.assign({ ok: true, deleted: name }, storageSummary(dir)));
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

/* MILAN-STORAGE-COMPONENTS */
var STORAGE_COMPONENTS = ["dp", "posts", "payments"];
function ensureComponents(dir) {
  try {
    STORAGE_COMPONENTS.forEach(function (c) { fs.mkdirSync(path.join(dir, c), { recursive: true }); });
    ["avatar.bin", "avatar.meta.json"].forEach(function (n) {
      var o = path.join(dir, n), t = path.join(dir, "dp", n);
      if (fs.existsSync(o) && !fs.existsSync(t)) fs.renameSync(o, t);
    });
    var lf = path.join(dir, "files");
    if (fs.existsSync(lf) && fs.statSync(lf).isDirectory()) {
      fs.readdirSync(lf).forEach(function (n) {
        var o = path.join(lf, n), t = path.join(dir, "posts", n);
        if (!fs.existsSync(t)) fs.renameSync(o, t);
      });
      try { fs.rmdirSync(lf); } catch (x) {}
    }
  } catch (e) { console.error("ensureComponents:", e.message); }
}
(function migrateAllSpaces() {
  try {
    var root = path.join(__dirname, "../../DWN");
    fs.readdirSync(root).forEach(function (n) {
      if (/^space-[0-9a-f]{24}$/.test(n)) ensureComponents(path.join(root, n));
    });
  } catch (e) {}
})();

/* MILAN-ID3-PASSKEY */
var PK_RP_ID = "milanlife.in";
var PK_RP_NAME = "MILAN";
var PK_ORIGINS = ["https://milanlife.in", "https://www.milanlife.in"];
var pkChallenges = new Map();
var pkLibPromise = null;
function pkLib() { if (!pkLibPromise) pkLibPromise = import("@simplewebauthn/server"); return pkLibPromise; }
function pkPut(key) {
  var now = Date.now();
  pkChallenges.forEach(function (v, k) { if (now - v > 300000) pkChallenges.delete(k); });
  pkChallenges.set(key, now);
}
function pkTake(key) {
  var t = pkChallenges.get(key);
  pkChallenges.delete(key);
  return !!t && Date.now() - t <= 300000;
}
function pkUser(req, res) {
  try {
    var t = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!t) { res.status(401).json({ error: "No token" }); return null; }
    return jwt.verify(t, JWT_SECRET);
  } catch (e) { res.status(401).json({ error: "Invalid token" }); return null; }
}
function pkSplit(t) { return t ? String(t).split(",").filter(Boolean) : undefined; }

app.get(["/did/passkey/status", "/api/did/passkey/status"], async function (req, res) {
  var d = pkUser(req, res); if (!d) return;
  try {
    var [rows] = await pool.execute("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?", [d.id]);
    res.set("Cache-Control", "no-store");
    res.json({ registered: rows[0].n > 0, count: Number(rows[0].n) });
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

app.get(["/did/passkey/register/options", "/api/did/passkey/register/options"], async function (req, res) {
  var d = pkUser(req, res); if (!d) return;
  try {
    var lib = await pkLib();
    var [ur] = await pool.execute("SELECT id, name, email, did FROM users WHERE id = ?", [d.id]);
    if (!ur.length) return res.status(404).json({ error: "User not found" });
    var u = ur[0];
    var [cr] = await pool.execute("SELECT credential_id, transports FROM passkeys WHERE user_id = ?", [u.id]);
    var options = await lib.generateRegistrationOptions({
      rpName: PK_RP_NAME, rpID: PK_RP_ID,
      userID: new Uint8Array(Buffer.from(String(u.did || "user-" + u.id))),
      userName: u.email, userDisplayName: u.name || u.email,
      attestationType: "none",
      excludeCredentials: cr.map(function (c) { return { id: c.credential_id, transports: pkSplit(c.transports) }; }),
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" }
    });
    pkPut("reg:" + u.id + ":" + options.challenge);
    res.set("Cache-Control", "no-store");
    res.json(options);
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

app.post(["/did/passkey/register/verify", "/api/did/passkey/register/verify"], async function (req, res) {
  var d = pkUser(req, res); if (!d) return;
  try {
    var lib = await pkLib();
    var body = req.body || {};
    var challenge = null;
    try { challenge = JSON.parse(Buffer.from(body.response.clientDataJSON, "base64url").toString("utf8")).challenge; } catch (x) {}
    if (!challenge || !pkTake("reg:" + d.id + ":" + challenge)) return res.status(400).json({ error: "Registration expired. Try again.", verified: false });
    var v = await lib.verifyRegistrationResponse({ response: body, expectedChallenge: challenge, expectedOrigin: PK_ORIGINS, expectedRPID: PK_RP_ID, requireUserVerification: false });
    if (!v.verified || !v.registrationInfo) return res.status(400).json({ error: "ID3 registration was not verified.", verified: false });
    var ci = v.registrationInfo.credential;
    var tr = (ci.transports || (body.response && body.response.transports) || []).join(",");
    await pool.execute("INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports) VALUES (?,?,?,?,?)", [d.id, ci.id, Buffer.from(ci.publicKey).toString("base64url"), ci.counter || 0, tr]);
    res.json({ verified: true });
  } catch (e) {
    if (e.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "This passkey is already registered.", verified: false });
    console.error(e); res.status(400).json({ error: e.message, verified: false });
  }
});

app.get(["/did/passkey/login/options", "/api/did/passkey/login/options"], async function (req, res) {
  try {
    if (pkChallenges.size > 5000) return res.status(429).json({ error: "Too many requests" });
    var [c] = await pool.execute("SELECT COUNT(*) AS n FROM passkeys");
    if (!Number(c[0].n)) return res.status(409).json({ error: "No ID3 credentials yet" });
    var lib = await pkLib();
    var options = await lib.generateAuthenticationOptions({ rpID: PK_RP_ID, userVerification: "preferred" });
    pkPut("auth:" + options.challenge);
    res.set("Cache-Control", "no-store");
    res.json(options);
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

app.post(["/did/passkey/login/verify", "/api/did/passkey/login/verify"], async function (req, res) {
  try {
    var lib = await pkLib();
    var body = req.body || {};
    var challenge = null;
    try { challenge = JSON.parse(Buffer.from(body.response.clientDataJSON, "base64url").toString("utf8")).challenge; } catch (x) {}
    if (!body.id || !challenge || !pkTake("auth:" + challenge)) return res.status(400).json({ error: "Login expired. Try again." });
    var [rows] = await pool.execute("SELECT p.id AS pid, p.user_id, p.credential_id, p.public_key, p.counter, p.transports, u.name, u.email, u.did, u.space_id FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.credential_id = ?", [body.id]);
    if (!rows.length) return res.status(401).json({ error: "This ID3 credential is not registered with MILAN" });
    var p = rows[0];
    var v = await lib.verifyAuthenticationResponse({
      response: body, expectedChallenge: challenge, expectedOrigin: PK_ORIGINS, expectedRPID: PK_RP_ID,
      credential: { id: p.credential_id, publicKey: new Uint8Array(Buffer.from(p.public_key, "base64url")), counter: Number(p.counter) || 0, transports: pkSplit(p.transports) },
      requireUserVerification: false
    });
    if (!v.verified) return res.status(401).json({ error: "ID3 verification failed" });
    await pool.execute("UPDATE passkeys SET counter = ?, last_used_at = NOW() WHERE id = ?", [v.authenticationInfo.newCounter || 0, p.pid]);
    var token = mintToken({ id: p.user_id, email: p.email, did: p.did, space_id: p.space_id }, typeof req === "undefined" ? null : req, "sign-in");
    res.json({ token: token, id: p.user_id, name: p.name, email: p.email, did: p.did, space_id: p.space_id, dwn: { spaceId: p.space_id, did: p.did } });
  } catch (e) { console.error(e); res.status(401).json({ error: e.message || "ID3 login failed" }); }
});

/* MILAN-DID-DEVICE */
var dvChallenges = new Map();
function dvPut(nonce, did) {
  var n = Date.now();
  dvChallenges.forEach(function (v, k) { if (n - v.t > 120000) dvChallenges.delete(k); });
  dvChallenges.set(nonce, { did: did, t: n });
}
function dvTake(nonce, did) {
  var v = dvChallenges.get(nonce);
  dvChallenges.delete(nonce);
  return !!v && v.did === did && Date.now() - v.t <= 120000;
}
app.post(["/did/device/challenge", "/api/did/device/challenge"], function (req, res) {
  var did = String((req.body || {}).did || "");
  if (!/^did:milan:[0-9a-f]{32}$/.test(did)) return res.status(400).json({ error: "Invalid DID" });
  if (dvChallenges.size > 5000) return res.status(429).json({ error: "Too many requests" });
  var nonce = crypto.randomBytes(24).toString("hex");
  dvPut(nonce, did);
  res.set("Cache-Control", "no-store");
  res.json({ nonce: nonce });
});
app.post(["/did/device/register", "/api/did/device/register"], async function (req, res) {
  try {
    var t = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!t) return res.status(401).json({ error: "No token" });
    var d; try { d = jwt.verify(t, JWT_SECRET); } catch (_e) { d = jwt.verify(t, JWT_SECRET + ":devreg"); }
    var j = (req.body || {}).publicJwk || {};
    if (j.kty !== "EC" || j.crv !== "P-256" || typeof j.x !== "string" || typeof j.y !== "string" || j.x.length > 64 || j.y.length > 64) return res.status(400).json({ error: "Invalid device key" });
    var [ur] = await pool.execute("SELECT id, did FROM users WHERE id = ?", [d.id]);
    if (!ur.length) return res.status(404).json({ error: "User not found" });
    var [cnt] = await pool.execute("SELECT COUNT(*) AS n FROM device_keys WHERE user_id = ?", [d.id]);
    var keyId = crypto.createHash("sha256").update(j.x + "." + j.y).digest("hex").slice(0, 32);
    var [ex] = await pool.execute("SELECT id FROM device_keys WHERE key_id = ?", [keyId]);
    if (!ex.length) {
      if (Number(cnt[0].n) >= 10) await pool.execute("DELETE FROM device_keys WHERE user_id = ? ORDER BY COALESCE(last_used_at, created_at) ASC LIMIT " + Math.max(1, Number(cnt[0].n) - 9), [d.id]);
      await pool.execute("INSERT INTO device_keys (user_id, did, key_id, public_jwk) VALUES (?,?,?,?)", [d.id, ur[0].did, keyId, JSON.stringify({ kty: j.kty, crv: j.crv, x: j.x, y: j.y })]);
    }
    res.json({ ok: true, keyId: keyId });
  } catch (e) { res.status(401).json({ error: "Invalid token" }); }
});
app.post(["/did/device/login", "/api/did/device/login"], async function (req, res) {
  try {
    var b = req.body || {};
    var did = String(b.did || "");
    if (!/^did:milan:[0-9a-f]{32}$/.test(did) || !b.nonce || !b.keyId || !b.signature) return res.status(400).json({ error: "Invalid request" });
    if (!dvTake(String(b.nonce), did)) return res.status(400).json({ error: "Login expired. Try again." });
    var [rows] = await pool.execute("SELECT k.id AS kid, k.public_jwk, u.id, u.name, u.email, u.did, u.space_id FROM device_keys k JOIN users u ON u.id = k.user_id WHERE k.key_id = ? AND u.did = ?", [String(b.keyId), did]);
    if (!rows.length) return res.status(401).json({ error: "This device is not registered for this DID. Sign in with your password once." });
    var u = rows[0];
    var pub = crypto.createPublicKey({ key: JSON.parse(u.public_jwk), format: "jwk" });
    var ok = crypto.verify("sha256", Buffer.from("milan-did-login:" + did + ":" + b.nonce), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(String(b.signature), "base64url"));
    if (!ok) return res.status(401).json({ error: "DID verification failed" });
    await pool.execute("UPDATE device_keys SET last_used_at = NOW() WHERE id = ?", [u.kid]);
    var token = mintToken({ id: u.id, email: u.email, did: u.did, space_id: u.space_id }, typeof req === "undefined" ? null : req, "sign-in");
    res.json({ token: token, id: u.id, name: u.name, email: u.email, did: u.did, space_id: u.space_id, dwn: { spaceId: u.space_id, did: u.did } });
  } catch (e) { console.error(e); res.status(401).json({ error: "DID login failed" }); }
});

/* MILAN-EMAIL-AUTH */
var nodemailer = require("nodemailer");
var mailer = null;
var mailThrottle = new Map();
function mailReady() { return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS); }
function appUrl() { return String(process.env.APP_URL || "https://milanlife.in").replace(/\/+$/, ""); }
function throttled(key, ms) {
  var n = Date.now(), t = mailThrottle.get(key);
  if (t && n - t < ms) return true;
  if (mailThrottle.size > 5000) mailThrottle.clear();
  mailThrottle.set(key, n);
  return false;
}
function sha(s) { return crypto.createHash("sha256").update(String(s)).digest("hex"); }
function safeEq(a, b) { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
/* MILAN-GET-APP: every download button goes through /get-app, which logs the device and page (no IP, nothing personal) and
   sends the browser on to the signed APK. Computer visitors can ask for the link by email; the address is never stored,
   only a short hash is kept in memory for a day to stop repeats. */
var APK_URL = "https://github.com/milan-life/MILAN/releases/latest/download/milanlife.apk";
function appDev(ua) { ua = String(ua || ""); return /iPhone|iPad|iOS/.test(ua) ? "iphone" : /Android/.test(ua) ? "android" : "computer"; }
app.get("/get-app", function (req, res) {
  var ua = String(req.headers["user-agent"] || "");
  if (!/bot|crawl|spider|preview/i.test(ua)) console.log("get-app " + appDev(ua) + " from=" + String(req.query.from || "direct").replace(/[^a-z0-9-]/gi, "").slice(0, 40));
  res.set("Cache-Control", "no-store"); res.set("X-Robots-Tag", "noindex");
  res.redirect(302, APK_URL);
});
var linkByIp = new Map(), linkByMail = new Map();
setInterval(function () { var now = Date.now(); linkByIp.forEach(function (v, k) { if (!v.some(function (t) { return now - t < 3600000; })) linkByIp.delete(k); }); linkByMail.forEach(function (t, k) { if (now - t > 86400000) linkByMail.delete(k); }); }, 600000).unref();
app.post("/api/public/send-app-link", async function (req, res) {
  try {
    res.set("Cache-Control", "no-store");
    var ip = String(req.headers["cf-connecting-ip"] || req.ip || ""), now = Date.now();
    var hits = (linkByIp.get(ip) || []).filter(function (t) { return now - t < 3600000; });
    if (hits.length >= 3) return res.status(429).json({ error: "Please try again in an hour." });
    var email = String((req.body || {}).email || "").trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/.test(email)) return res.status(400).json({ error: "Please enter a valid email address." });
    var key = require("crypto").createHash("sha256").update(email).digest("hex").slice(0, 16);
    if (linkByMail.has(key)) return res.json({ ok: true, already: true });
    hits.push(now); linkByIp.set(ip, hits); linkByMail.set(key, now);
    var link = appUrl() + "/get-app?from=email";
    var html = '<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff;font-family:Roboto,Arial,Helvetica,sans-serif;color:#111827"><div style="max-width:520px;margin:0 auto">'
      + '<h1 style="font-size:22px;margin:0 0 12px">MILAN for your phone</h1>'
      + '<p style="font-size:15px;line-height:1.6;margin:0 0 20px">Open this email on your Android phone and tap the button to download MILAN, the private, ad-free social app.</p>'
      + '<a href="' + link + '" style="display:inline-block;background:#7C3AED;color:#ffffff;text-decoration:none;padding:14px 22px;border-radius:12px;font-weight:600">Download MILAN for Android</a>'
      + '<p style="font-size:13px;line-height:1.6;color:#6b7280;margin:20px 0 0">MILAN works on Android 7.0 and above. If your phone asks, allow installs from this source to finish installing. You got this email because this address was entered on milanlife.in. We do not save it or send anything else.</p></div></body></html>';
    var text = "MILAN for your phone\n\nOpen this email on your Android phone and use this link to download MILAN:\n" + link + "\n\nMILAN works on Android 7.0 and above. You got this email because this address was entered on milanlife.in. We do not save it or send anything else.";
    await sendMail(email, "Your MILAN download link", { text: text, html: html });
    console.log("get-app phone-link sent");
    res.json({ ok: true });
  } catch (e) { console.error("send app link:", e.message); if (!res.headersSent) res.status(500).json({ error: "Could not send the email. Please try again." }); }
});
async function sendMail(to, subject, m) {
  var port = Number(process.env.SMTP_PORT || 587);
  if (!mailer) mailer = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: port, secure: port === 465, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
  await mailer.sendMail({ from: process.env.MAIL_FROM || "MILAN <support@milanlife.in>", to: to, subject: subject, text: m.text, html: m.html });
}
function mailLayout(o) {
  var font = "font-family:Roboto,'Segoe UI',Arial,Helvetica,sans-serif";
  var h = '<!doctype html><html><body style="margin:0;padding:0;background:#ffffff">'
    + '<div style="max-width:520px;margin:0 auto;padding:32px 20px;' + font + ';color:#202124">'
    + '<div style="font-size:20px;font-weight:700;letter-spacing:.18em;color:#5b21b6">MILAN</div>'
    + '<h1 style="margin:28px 0 12px;font-size:22px;font-weight:600;line-height:1.3;color:#202124">' + esc(o.title) + '</h1>'
    + '<p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#3c4043">' + esc(o.intro) + '</p>'
    + '<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 28px"><tr><td style="border-radius:6px;background:#5b21b6">'
    + '<a href="' + esc(o.link) + '" style="display:inline-block;padding:12px 26px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px;' + font + '">' + esc(o.button) + '</a></td></tr></table>'
    + '<p style="margin:0 0 6px;font-size:14px;color:#5f6368">Or enter this 6-digit code:</p>'
    + '<p style="margin:0 0 28px;font-size:30px;font-weight:700;letter-spacing:8px;color:#202124;font-family:\'Courier New\',Courier,monospace">' + esc(o.code) + '</p>'
    + '<p style="margin:0 0 20px;font-size:13px;line-height:1.6;color:#5f6368">' + esc(o.note) + '</p>'
    + '<p style="margin:0 0 28px;font-size:12px;line-height:1.6;color:#80868b;word-break:break-all">If the button does not work, copy and paste this link into your browser:<br><a href="' + esc(o.link) + '" style="color:#5b21b6">' + esc(o.link) + '</a></p>'
    + '<hr style="border:0;border-top:1px solid #e0e0e0;margin:0 0 16px">'
    + '<p style="margin:0;font-size:12px;line-height:1.6;color:#80868b">You received this email because of an action on your MILAN account.<br>MILAN &middot; <a href="https://milanlife.in" style="color:#80868b">milanlife.in</a> &middot; support@milanlife.in</p>'
    + '</div></body></html>';
  var t = "MILAN\n\n" + o.title + "\n\n" + o.intro + "\n\n" + o.button + ":\n" + o.link + "\n\nOr enter this 6-digit code: " + o.code + "\n\n" + o.note + "\n\n--\nMILAN - milanlife.in - support@milanlife.in";
  return { html: h, text: t };
}
async function issueToken(userId, purpose, ttlSec) {
  var token = crypto.randomBytes(32).toString("hex");
  var code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  await pool.execute("UPDATE email_tokens SET used_at = NOW() WHERE user_id = ? AND purpose = ? AND used_at IS NULL", [userId, purpose]);
  await pool.execute("INSERT INTO email_tokens (user_id, purpose, token_hash, code_hash, expires_at) VALUES (?,?,?,?, DATE_ADD(NOW(), INTERVAL " + Number(ttlSec) + " SECOND))", [userId, purpose, sha(token), sha(code + ":" + userId)]);
  return { token: token, code: code };
}
async function consumeToken(email, purpose, token, code) {
  var [ur] = await pool.execute("SELECT id, name, email FROM users WHERE email = ?", [email]);
  if (!ur.length) return null;
  var u = ur[0];
  var [rows] = await pool.execute("SELECT id, token_hash, code_hash, attempts FROM email_tokens WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND expires_at > NOW() ORDER BY id DESC LIMIT 1", [u.id, purpose]);
  if (!rows.length) return null;
  var r = rows[0];
  if (Number(r.attempts) >= 5) return null;
  var ok = token ? safeEq(r.token_hash, sha(token)) : safeEq(r.code_hash, sha(String(code).trim() + ":" + u.id));
  if (!ok) { await pool.execute("UPDATE email_tokens SET attempts = attempts + 1 WHERE id = ?", [r.id]); return null; }
  await pool.execute("UPDATE email_tokens SET used_at = NOW() WHERE id = ?", [r.id]);
  return u;
}
async function sendVerifyMail(u) {
  var t = await issueToken(u.id, "verify", 86400);
  var link = appUrl() + "/account/verify?email=" + encodeURIComponent(u.email) + "&token=" + t.token;
  var m = mailLayout({ title: "Verify your email", intro: "Hi " + (u.name || "there") + ", welcome to MILAN! Tap the button below to confirm your email address and activate your account.", button: "Verify my email", link: link, code: t.code, note: "This link and code expire in 24 hours. If you did not create a MILAN account, you can safely ignore this email." });
  await sendMail(u.email, "Verify your MILAN account", m);
}
async function sendResetMail(u) {
  var t = await issueToken(u.id, "reset", 3600);
  var link = appUrl() + "/account/reset?email=" + encodeURIComponent(u.email) + "&token=" + t.token;
  var m = mailLayout({ title: "Reset your password", intro: "Hi " + (u.name || "there") + ", we received a request to reset your MILAN password. Tap the button below to choose a new one.", button: "Reset my password", link: link, code: t.code, note: "This link and code expire in 1 hour. If you did not request this, you can safely ignore this email; your password will not change." });
  await sendMail(u.email, "Reset your MILAN password", m);
}
app.post(["/auth/verify-email", "/api/auth/verify-email"], async function (req, res) {
  try {
    var b = req.body || {};
    var email = String(b.email || "").toLowerCase().trim();
    if (!email || (!b.token && !b.code)) return res.status(400).json({ error: "Email and code are required." });
    var u = await consumeToken(email, "verify", b.token, b.code);
    if (!u) return res.status(400).json({ error: "This link or code is invalid or has expired. Request a new one." });
    await pool.execute("UPDATE users SET email_verified = 1 WHERE id = ?", [u.id]);
    res.json({ ok: true, verified: true, message: "Email verified. You can now log in." });
  } catch (e) { console.error(e); res.status(500).json({ error: "Verification failed. Try again." }); }
});
app.post(["/auth/resend-verification", "/api/auth/resend-verification"], async function (req, res) {
  try {
    var email = String((req.body || {}).email || "").toLowerCase().trim();
    if (!email || email.length > 255) return res.status(400).json({ error: "Enter your email address." });
    if (throttled("rv:" + email, 60000)) return res.status(429).json({ error: "Please wait a minute before requesting again." });
    if (mailReady()) {
      var [rows] = await pool.execute("SELECT id, name, email, email_verified FROM users WHERE email = ?", [email]);
      if (rows.length && !rows[0].email_verified) sendVerifyMail(rows[0]).catch(function (e) { console.error("verify mail failed:", e.message); });
    }
    res.json({ message: "If that account exists, a verification email has been sent." });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not process the request. Try again." }); }
});
app.post(["/auth/forgot-password", "/api/auth/forgot-password"], async function (req, res) {
  try {
    var email = String((req.body || {}).email || "").toLowerCase().trim();
    if (!email || email.length > 255) return res.status(400).json({ error: "Enter your email address." });
    if (throttled("fp:" + email, 60000)) return res.status(429).json({ error: "Please wait a minute before requesting again." });
    if (mailReady()) {
      var [rows] = await pool.execute("SELECT id, name, email FROM users WHERE email = ?", [email]);
      if (rows.length) sendResetMail(rows[0]).catch(function (e) { console.error("reset mail failed:", e.message); });
    } else { console.error("forgot-password: SMTP not configured"); }
    res.json({ message: "If that account exists, a reset email has been sent. Check your inbox." });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not process the request. Try again." }); }
});
app.post(["/auth/reset-password", "/api/auth/reset-password"], async function (req, res) {
  try {
    var b = req.body || {};
    var email = String(b.email || "").toLowerCase().trim();
    var password = String(b.password || "");
    if (!email || (!b.token && !b.code)) return res.status(400).json({ error: "Email and code are required." });
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
    var u = await consumeToken(email, "reset", b.token, b.code);
    if (!u) return res.status(400).json({ error: "This link or code is invalid or has expired. Request a new one." });
    var hash = await bcrypt.hash(password, 10);
    await pool.execute("UPDATE users SET password_hashed = ?, email_verified = 1 WHERE id = ?", [hash, u.id]);
    await pool.execute("UPDATE email_tokens SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL", [u.id]);
    res.json({ ok: true, message: "Password updated. You can now log in." });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not reset the password. Try again." }); }
});

var milanDwn = require("./milan_posts.js")(app, pool, dwnSpaceDir, path, fs, checkQuota);
try { require("./milan_fedi.js")(app, pool, milanDwn); } catch (e) { console.error("fedi module:", e.message); } /* MILAN-FEDI */
try { require("./milan_ondc.js")(app, function () { return { jwt: jwt, JWT_SECRET: JWT_SECRET }; }); } catch (e) { console.error("ondc module:", e.message); }
require("./milan_travel.js")(app, milanDwn);
var milanPush = require("./milan_push.js")(app, pool, spMe);
/* MILAN-QUIET: during a user's quiet hours (in their own time zone) push notifications are held back; in-app notifications still arrive */
var __quietCache = new Map();
function quietIn(t) {
  if (!t || !t.quietMode) return false;
  var now; try { now = new Intl.DateTimeFormat("en-GB", { timeZone: t.tz || "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()); } catch (e) { return false; }
  var mins = function (x) { var p = String(x).split(":"); return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0); };
  var n = mins(now), f = mins(t.quietFrom), to = mins(t.quietTo);
  return f <= to ? (n >= f && n < to) : (n >= f || n < to);
}
async function quietNow(did) {
  if (!app.locals.milanSettingsByDid || !did) return false;
  var c = __quietCache.get(did);
  if (!c || Date.now() - c.at > 120000) { try { c = { at: Date.now(), t: (await app.locals.milanSettingsByDid(did)).plus.time }; __quietCache.set(did, c); if (__quietCache.size > 50000) __quietCache.clear(); } catch (e) { return false; } }
  return quietIn(c.t);
}
function quietCached(did) {
  var c = __quietCache.get(did);
  if (!c || Date.now() - c.at > 120000) quietNow(did).catch(function () {});
  return c ? quietIn(c.t) : false;
}
function pushNotify(toDid, kind, fromDid, url) { /* MILAN-QUIET */ if (quietCached(toDid)) return;
  if (!milanPush || !toDid || !fromDid) return;
  milanPush.nameOf(fromDid).then(function (n) {
    var b = kind === "follow_request" ? n + " sent you a follow request" : kind === "follow_accepted" ? n + " accepted your follow request" : n + " sent you a message";
    return milanPush.notify(toDid, { title: "MILAN", body: b, url: url, tag: kind + "-" + String(fromDid).slice(-12) });
  }).catch(function (e) { console.error("pushNotify", e && e.message); });
}
require("./milan_billing.js")(app, pool, jwt, JWT_SECRET, fs, path);
/* MILAN-REEL-REPORT: reports on reels/posts for moderation (2026-12-15) */
pool.query("CREATE TABLE IF NOT EXISTS post_reports (id INT AUTO_INCREMENT PRIMARY KEY, post_id VARCHAR(140) NOT NULL, reporter_id INT NOT NULL, reason VARCHAR(40) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_report (post_id, reporter_id))").catch(function (e) { console.error("post_reports table:", e.message); });
app.post("/api/posts/:id/report", async function (req, res) {
  var u = null;
  try { var h = String(req.headers.authorization || ""); if (h.indexOf("Bearer ") === 0) u = jwt.verify(h.slice(7), JWT_SECRET); } catch (e) { u = null; }
  if (!u || !u.id) return res.status(401).json({ error: "Please sign in again." });
  var id = String(req.params.id || "");
  if (!/^[A-Za-z0-9_.:-]{1,140}$/.test(id)) return res.status(400).json({ error: "Invalid reel." });
  var OK = ["spam", "nudity", "hate", "violence", "false_info", "copyright", "other"];
  var reason = String((req.body && req.body.reason) || "");
  if (OK.indexOf(reason) < 0) return res.status(400).json({ error: "Choose a reason." });
  try {
    var [n] = await pool.execute("SELECT COUNT(*) AS n FROM post_reports WHERE reporter_id = ? AND created_at > NOW() - INTERVAL 1 HOUR", [u.id]);
    if (n[0].n >= 30) return res.status(429).json({ error: "Too many reports. Try again later." });
    await pool.execute("INSERT INTO post_reports (post_id, reporter_id, reason) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE reason = VALUES(reason), created_at = NOW()", [id, u.id, reason]);
    res.json({ reported: true });
  } catch (e) { console.error("report:", e.message); res.status(500).json({ error: "Could not send the report. Try again." }); }
});
try { require("./fortloom_api.js")(app, pool, jwt, JWT_SECRET); } catch (e) { console.error("Fortloom API disabled:", e && e.message); }
try { require("./fortloom_predict.js")(app); } catch (e) { console.error("Fortloom predict disabled:", e && e.message); }
try { require("./milan_audius.js")(app);
require("./milan_chameleon.js")(app); /* MILAN-CHAMELEON: browsing history in each user DWN */ } catch (e) { console.error("MILAN music disabled:", e && e.message); }
require("./milan_vitals.js")(app, pool, jwt, JWT_SECRET);
require("./milan_wallet.js")(app, pool, jwt, JWT_SECRET);
/* MILAN-GONE-AUTOPAGES: old auto-generated /live, /city, /country pages and their sitemaps answer 410 Gone, so search engines drop them for good. /api routes are untouched. */
app.use(function (req, res, next) {
  if (/^\/(live|city|country)(\/|$)/.test(req.path) || /^\/sitemap-(live|live-countries|cities)\.xml$/.test(req.path)) {
    res.set("X-Robots-Tag", "noindex");
    res.set("Cache-Control", "public, max-age=86400");
    return res.status(410).type("text/plain").send("Gone");
  }
  next();
});
require("./milan_live.js")(app, pool, jwt, JWT_SECRET);
require("./milan_settings.js")(app, pool, jwt, JWT_SECRET, bcrypt);
try { require("./milan_follow.js")(app, pool, spMe, typeof cnList === "function" ? cnList : null, typeof pushNotify === "function" ? pushNotify : null); } catch (e) { console.error("MILAN follow disabled:", e && e.message); }
require("./milan_rag.js")(app); require("./milan_city.js")(app);
try { require("./milan_seo_live.js")(app); } catch (e) { console.error("MILAN seo live disabled:", e && e.message); }
app.all(/^\/api\//, function (req, res) { res.status(404).json({ error: "Not found" }); });
app.get("*", (req, res) => {
  var f = path.join(__dirname, "../../frontend", req.path === "/" ? "index.html" : req.path);
  if (!fs.existsSync(f) && fs.existsSync(f + ".html")) f = f + ".html";
  if (fs.existsSync(f) && fs.statSync(f).isFile()) return res.sendFile(f);
  res.status(404).type("text").send("Not found");
});
var PORT = Number(process.env.PORT || 5001);
app.listen(PORT, () => console.log("MILAN running at http://localhost:" + PORT));
module.exports = app;

/* WELCOME-MAIL-AUTO (12 Dec 2026): welcome email 5 minutes after signup, once per user (table welcome_mails).
   Off switch: WELCOME_MAIL_AUTO=0 in backend/.env */
(function () {
  if (process.env.WELCOME_MAIL_AUTO === "0") return;
  var wm;
  try { wm = require("./milan_welcome_mail.js"); } catch (e) { console.error("[welcome-mail] module missing: " + e.message); return; }
  var tries = new Map(), busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      var r = await pool.execute(
        "SELECT u.id, u.name, u.email, u.did FROM users u LEFT JOIN welcome_mails w ON w.user_id = CAST(u.id AS CHAR) " +
        "WHERE w.user_id IS NULL AND u.email LIKE '%_@_%._%' AND u.timestamp <= NOW() - INTERVAL 5 MINUTE " +
        "AND u.timestamp >= NOW() - INTERVAL 3 DAY ORDER BY u.id LIMIT 10");
      var rows = r[0] || [];
      for (var i = 0; i < rows.length; i++) {
        var u = rows[i], id = String(u.id), n = tries.get(id) || 0;
        if (n >= 3) continue;
        var ins = await pool.execute("INSERT IGNORE INTO welcome_mails (user_id, status) VALUES (?, 'sending')", [id]);
        if (!ins[0] || ins[0].affectedRows !== 1) continue;
        try {
          await wm.send({ id: id, name: u.name || "", email: String(u.email || "").trim(), did: u.did || "" });
          await pool.execute("UPDATE welcome_mails SET status = 'sent', sent_at = NOW() WHERE user_id = ?", [id]);
          console.log("[welcome-mail] sent to user " + id);
        } catch (e) {
          tries.set(id, n + 1);
          await pool.execute("DELETE FROM welcome_mails WHERE user_id = ? AND status = 'sending'", [id]);
          console.error("[welcome-mail] failed for user " + id + ": " + (e && e.message));
        }
      }
    } catch (e) { console.error("[welcome-mail] tick error: " + (e && e.message)); }
    busy = false;
  }
  setTimeout(tick, 20000);
  setInterval(tick, 30000);
})();
