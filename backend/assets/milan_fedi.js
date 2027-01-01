/* MILAN-FEDI: opt-in ActivityPub (Fediverse) bridge.
   Only public, ready, text/YouTube posts made after opting in, by adult, unsupervised, unlocked users with a username.
   Never logs visitor IPs. Private keys never leave the database. */
"use strict";
var crypto = require("crypto");
var https = require("https");
var dns = require("dns");
var express = require("express");

module.exports = function (app, pool, dwn) {
  var HOST = "milanlife.in", BASE = "https://" + HOST;
  var AS = "https://www.w3.org/ns/activitystreams";
  var CTX = [AS, "https://w3id.org/security/v1"];
  var AP = "application/activity+json";
  var PX_USER = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{3,30}$/;
  var AID = /^[a-f0-9]{24}$/;

  var ready = (async function () {
    await pool.query("CREATE TABLE IF NOT EXISTS fedi_users (did VARCHAR(255) PRIMARY KEY, aid CHAR(24) NOT NULL UNIQUE, enabled TINYINT NOT NULL DEFAULT 0, enabled_ms BIGINT NOT NULL DEFAULT 0, pub TEXT NOT NULL, priv TEXT NOT NULL)");
    await pool.query("CREATE TABLE IF NOT EXISTS fedi_followers (did VARCHAR(255) NOT NULL, actor VARCHAR(400) CHARACTER SET ascii NOT NULL, inbox VARCHAR(500) CHARACTER SET ascii NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (did, actor))");
    await pool.query("CREATE TABLE IF NOT EXISTS fedi_sent (did VARCHAR(255) NOT NULL, rid VARCHAR(200) CHARACTER SET ascii NOT NULL, created_ms BIGINT NOT NULL, PRIMARY KEY (did, rid))");
  })().catch(function (e) { console.error("[fedi] tables:", e.message); });

  function aidOf(did) { return crypto.createHash("sha256").update("milan-fedi:" + did).digest("hex").slice(0, 24); }
  function actorUrl(aid) { return BASE + "/ap/a/" + aid; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function ms(it) { return Number(it.createdMs || (it.data && it.data.createdMs)) || 0; }
  function send(res, code, obj, type) {
    res.status(code); res.set("Content-Type", (type || AP) + "; charset=utf-8");
    res.set("Cache-Control", "no-store"); res.set("Access-Control-Allow-Origin", "*");
    res.send(JSON.stringify(obj));
  }
  var rl = { at: 0, n: 0 };
  function rateOk() { var now = Date.now(); if (now - rl.at > 60000) { rl.at = now; rl.n = 0; } return ++rl.n <= 300; }

  /* ---------- who may use the bridge ---------- */
  async function profileOf(did) {
    var [r] = await pool.execute("SELECT username, bio, DATE_FORMAT(birthday, '%Y-%m-%d') AS birthday FROM profile_ext WHERE did = ? LIMIT 1", [did]);
    return r[0] || null;
  }
  async function nameOf(did) { try { var [r] = await pool.execute("SELECT name FROM users WHERE did = ? LIMIT 1", [did]); return (r[0] && r[0].name) || ""; } catch (e) { return ""; } }
  function adult(bd) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(bd || "")) return false;
    var b = new Date(bd + "T00:00:00Z"), n = new Date(), age = n.getUTCFullYear() - b.getUTCFullYear();
    if (n.getUTCMonth() < b.getUTCMonth() || (n.getUTCMonth() === b.getUTCMonth() && n.getUTCDate() < b.getUTCDate())) age--;
    return age >= 18;
  }
  async function blockReason(did) {
    var p = await profileOf(did);
    if (!p || !p.username || !PX_USER.test(p.username)) return "Set a username in your profile first.";
    if (!adult(p.birthday)) return "Add your birthday in your profile first. The bridge is for adults only.";
    var [t] = await pool.execute("SELECT 1 FROM supervision WHERE teen_did = ? LIMIT 1", [did]);
    if (t.length) return "Supervised accounts cannot use the bridge.";
    if (app.locals.milanLockedOf && (await app.locals.milanLockedOf(did))) return "Locked profiles cannot use the bridge.";
    return null;
  }
  async function userRow(col, val) {
    await ready;
    var [r] = await pool.execute("SELECT did, aid, enabled, enabled_ms, pub, priv FROM fedi_users WHERE " + (col === "aid" ? "aid" : "did") + " = ? LIMIT 1", [val]);
    return r[0] || null;
  }
  async function live(row) {
    if (!row || !row.enabled) return null;
    if (await blockReason(row.did)) return null;
    var p = await profileOf(row.did);
    row.username = p.username; row.bio = p.bio || ""; row.name = (await nameOf(row.did)) || p.username;
    row.enabled_ms = Number(row.enabled_ms) || 0;
    return row;
  }
  async function liveByAid(aid) { if (!AID.test(String(aid || ""))) return null; return live(await userRow("aid", aid)); }
  async function liveByName(name) {
    await ready;
    var [r] = await pool.execute("SELECT did FROM profile_ext WHERE username = ? LIMIT 1", [name]);
    if (!r.length) return null;
    return live(await userRow("did", r[0].did));
  }

  /* ---------- reading public posts from the user's DWN ---------- */
  function okPost(it) {
    var p = (it && it.data) || {};
    return !!it.recordId && p.status === "ready" && p.accessMode === "public" && !p.story && !p.parent && !p.archived && !p.media && !!(p.text || p.youtube);
  }
  async function scanPublic(did, pages) {
    var eng = dwn.engineByDid(did), out = [], before = 0, oldest = Infinity;
    if (!eng) return { list: out, oldest: oldest };
    for (var pg = 0; pg < pages; pg++) {
      var r = await dwn.call(eng, "query", { protocol: "milan-post", beforeMs: before, limit: 100 });
      var items = (r && r.body && r.body.items) || [];
      items.forEach(function (it) { var m = ms(it); if (m && m < oldest) oldest = m; if (okPost(it)) out.push(it); });
      if (items.length < 100 || !items[items.length - 1].createdMs) { oldest = 0; break; }
      before = items[items.length - 1].createdMs;
    }
    return { list: out, oldest: oldest };
  }
  function ytUrl(y) { var id = y && (typeof y === "string" ? y : y.id); return /^[\w-]{11}$/.test(String(id || "")) ? "https://www.youtube.com/watch?v=" + id : ""; }
  function noteOf(u, it) {
    var p = it.data, a = actorUrl(u.aid), id = a + "/notes/" + encodeURIComponent(it.recordId);
    var html = esc(p.text || "").replace(/\r?\n/g, "<br>"), yt = ytUrl(p.youtube);
    if (yt) html += (html ? "<br>" : "") + '<a href="' + esc(yt) + '">' + esc(yt) + "</a>";
    return { id: id, type: "Note", attributedTo: a, content: "<p>" + html + "</p>", published: new Date(ms(it) || Date.now()).toISOString(),
      to: [AS + "#Public"], cc: [a + "/followers"], url: id, sensitive: false };
  }
  function createOf(note) { return { "@context": AS, id: note.id + "/activity", type: "Create", actor: note.attributedTo, published: note.published, to: note.to, cc: note.cc, object: note }; }

  /* ---------- safe outbound HTTPS ---------- */
  function privIp(a) {
    a = String(a || "");
    return /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(a) || a === "::1" || a === "::" || /^f[cd]/i.test(a) || /^fe80/i.test(a) || /^::ffff:/i.test(a);
  }
  function safeLookup(host, opts, cb) {
    dns.lookup(host, opts, function (err, addr, fam) {
      if (err) return cb(err);
      var list = Array.isArray(addr) ? addr.map(function (x) { return x.address; }) : [addr];
      if (list.some(privIp)) return cb(new Error("private address"));
      cb(null, addr, fam);
    });
  }
  function safeUrl(s) {
    try {
      var t = new URL(String(s || ""));
      if (t.protocol !== "https:" || t.username || t.password) return null;
      var h = t.hostname.toLowerCase();
      if (h === "localhost" || h.endsWith(".localhost") || h === HOST || h === "www." + HOST || /^[\d.]+$/.test(h) || h.indexOf(":") > -1 || h.charAt(0) === "[") return null;
      return t.toString();
    } catch (e) { return null; }
  }
  function hreq(url, method, headers, body) {
    return new Promise(function (resolve) {
      var done = false; function fin(v) { if (!done) { done = true; resolve(v); } }
      var t = new URL(url);
      var rq = https.request({ hostname: t.hostname, port: t.port || 443, path: t.pathname + t.search, method: method, lookup: safeLookup, timeout: 10000,
        headers: Object.assign({ "user-agent": "MILAN-Fedi/1.0 (+https://milanlife.in)" }, headers) }, function (rs) {
        var chunks = [], n = 0;
        rs.on("data", function (c) { n += c.length; if (n > 1048576) { rq.destroy(); fin({ status: 0, text: "" }); return; } chunks.push(c); });
        rs.on("end", function () { fin({ status: rs.statusCode, text: Buffer.concat(chunks).toString("utf8") }); });
        rs.on("error", function () { fin({ status: 0, text: "" }); });
      });
      rq.on("timeout", function () { rq.destroy(); fin({ status: 0, text: "" }); });
      rq.on("error", function () { fin({ status: 0, text: "" }); });
      if (body != null) rq.write(body);
      rq.end();
    });
  }

  /* ---------- HTTP signatures ---------- */
  function signHeaders(u, method, url, body) {
    var t = new URL(url), h = { host: t.host, date: new Date().toUTCString() }, names = ["(request-target)", "host", "date"];
    if (body != null) { h.digest = "SHA-256=" + crypto.createHash("sha256").update(body).digest("base64"); h["content-type"] = AP; names.push("digest", "content-type"); }
    var str = names.map(function (n) { return n === "(request-target)" ? "(request-target): " + method.toLowerCase() + " " + t.pathname + t.search : n + ": " + h[n]; }).join("\n");
    var sig = crypto.createSign("RSA-SHA256").update(str).sign(u.priv, "base64");
    h.signature = 'keyId="' + actorUrl(u.aid) + '#main-key",algorithm="rsa-sha256",headers="' + names.join(" ") + '",signature="' + sig + '"';
    return h;
  }
  var actorCache = new Map();
  async function remoteDoc(url, u) {
    var su = safeUrl(String(url || "").split("#")[0]); if (!su) return null;
    var c = actorCache.get(su); if (c && Date.now() - c.at < 3600000) return c.v;
    var h = signHeaders(u, "GET", su, null);
    h.accept = AP + ', application/ld+json; profile="https://www.w3.org/ns/activitystreams"';
    var r = await hreq(su, "GET", h, null); if (r.status !== 200) return null;
    var v; try { v = JSON.parse(r.text); } catch (e) { return null; }
    if (!v || typeof v !== "object") return null;
    if (actorCache.size > 2000) actorCache.clear();
    actorCache.set(su, { at: Date.now(), v: v });
    return v;
  }
  function parseSig(s) { var o = {}; String(s || "").replace(/(\w+)="([^"]*)"/g, function (_, k, v) { o[k] = v; return ""; }); return o; }
  async function verify(req, raw, u) {
    try {
      var sp = parseSig(req.headers.signature); if (!sp.keyId || !sp.signature) return null;
      var names = String(sp.headers || "date").toLowerCase().trim().split(/\s+/);
      if (names.indexOf("(request-target)") < 0 || names.indexOf("digest") < 0 || names.indexOf("date") < 0) return null;
      var dt = Date.parse(req.headers.date || ""); if (!(Math.abs(Date.now() - dt) < 12 * 3600000)) return null;
      var want = "SHA-256=" + crypto.createHash("sha256").update(raw).digest("base64");
      if (!String(req.headers.digest || "").split(",").some(function (x) { return x.trim().replace(/^sha-256=/i, "SHA-256=") === want; })) return null;
      var str = names.map(function (n) {
        if (n === "(request-target)") return "(request-target): " + req.method.toLowerCase() + " " + req.originalUrl;
        if (n === "host") return "host: " + HOST;
        if (req.headers[n] == null) throw new Error("missing header");
        return n + ": " + req.headers[n];
      }).join("\n");
      var kd = await remoteDoc(sp.keyId, u); if (!kd) return null;
      var pem = (kd.publicKey && kd.publicKey.publicKeyPem) || kd.publicKeyPem;
      var owner = kd.publicKey ? kd.id : kd.owner;
      if (!pem || !owner) return null;
      return crypto.createVerify("RSA-SHA256").update(str).verify(pem, sp.signature, "base64") ? String(owner) : null;
    } catch (e) { return null; }
  }
  async function deliver(u, inbox, activity) {
    if (!safeUrl(inbox)) return false;
    var body = JSON.stringify(activity), h = signHeaders(u, "POST", inbox, body);
    h["content-length"] = Buffer.byteLength(body);
    var r = await hreq(inbox, "POST", h, body);
    return r.status >= 200 && r.status < 300;
  }
  async function inboxesOf(did) { var [fl] = await pool.execute("SELECT DISTINCT inbox FROM fedi_followers WHERE did = ?", [did]); return fl.map(function (r) { return r.inbox; }).filter(safeUrl); }

  /* ---------- public endpoints ---------- */
  app.get("/.well-known/webfinger", async function (req, res) {
    try {
      var q = String(req.query.resource || "").trim(), u = null;
      var m = /^(?:acct:)?@?([a-z0-9._]{3,30})@(?:www\.)?milanlife\.in$/i.exec(q);
      if (m) u = await liveByName(m[1].toLowerCase());
      else { var m2 = /^https:\/\/milanlife\.in\/ap\/a\/([a-f0-9]{24})$/.exec(q); if (m2) u = await liveByAid(m2[1]); }
      if (!u) return send(res, 404, { error: "not found" }, "application/jrd+json");
      send(res, 200, { subject: "acct:" + u.username + "@" + HOST, aliases: [actorUrl(u.aid)], links: [{ rel: "self", type: AP, href: actorUrl(u.aid) }] }, "application/jrd+json");
    } catch (e) { console.error("[fedi] webfinger:", e.message); res.status(500).end(); }
  });
  app.get("/ap/a/:aid", async function (req, res) {
    try {
      var u = await liveByAid(req.params.aid); if (!u) return send(res, 404, { error: "not found" });
      var a = actorUrl(u.aid);
      send(res, 200, { "@context": CTX, id: a, type: "Person", preferredUsername: u.username, name: u.name, summary: u.bio ? "<p>" + esc(u.bio) + "</p>" : "",
        url: BASE, inbox: a + "/inbox", outbox: a + "/outbox", followers: a + "/followers", manuallyApprovesFollowers: false, discoverable: false, indexable: false,
        publicKey: { id: a + "#main-key", owner: a, publicKeyPem: u.pub } });
    } catch (e) { console.error("[fedi] actor:", e.message); res.status(500).end(); }
  });
  app.get("/ap/a/:aid/outbox", async function (req, res) {
    try {
      var u = await liveByAid(req.params.aid); if (!u) return send(res, 404, { error: "not found" });
      var s = await scanPublic(u.did, 1), a = actorUrl(u.aid);
      var items = s.list.filter(function (it) { return ms(it) >= u.enabled_ms; }).slice(0, 20).map(function (it) { return createOf(noteOf(u, it)); });
      send(res, 200, { "@context": AS, id: a + "/outbox", type: "OrderedCollection", totalItems: items.length, orderedItems: items });
    } catch (e) { console.error("[fedi] outbox:", e.message); res.status(500).end(); }
  });
  app.get("/ap/a/:aid/followers", async function (req, res) {
    try {
      var u = await liveByAid(req.params.aid); if (!u) return send(res, 404, { error: "not found" });
      var [n] = await pool.execute("SELECT COUNT(*) AS n FROM fedi_followers WHERE did = ?", [u.did]);
      send(res, 200, { "@context": AS, id: actorUrl(u.aid) + "/followers", type: "OrderedCollection", totalItems: Number(n[0].n) || 0 });
    } catch (e) { console.error("[fedi] followers:", e.message); res.status(500).end(); }
  });
  app.get("/ap/a/:aid/notes/:rid", async function (req, res) {
    try {
      var rid = String(req.params.rid || ""); if (!/^[\w.:-]{1,200}$/.test(rid)) return send(res, 404, { error: "not found" });
      var u = await liveByAid(req.params.aid); if (!u) return send(res, 404, { error: "not found" });
      var it = (await scanPublic(u.did, 2)).list.find(function (x) { return x.recordId === rid && ms(x) >= u.enabled_ms; });
      if (!it) return send(res, 404, { error: "not found" });
      send(res, 200, Object.assign({ "@context": AS }, noteOf(u, it)));
    } catch (e) { console.error("[fedi] note:", e.message); res.status(500).end(); }
  });
  app.post("/ap/a/:aid/inbox", express.raw({ type: "*/*", limit: "256kb" }), async function (req, res) {
    try {
      if (!rateOk()) return res.status(429).end();
      var u = await liveByAid(req.params.aid); if (!u) return res.status(404).end();
      if (!Buffer.isBuffer(req.body)) { console.error("[fedi] inbox: body was already parsed"); return res.status(400).end(); }
      var raw = req.body, act;
      try { act = JSON.parse(raw.toString("utf8")); } catch (e) { return res.status(400).end(); }
      var actorId = typeof act.actor === "string" ? act.actor : (act.actor && act.actor.id);
      if (!actorId || actorId.length > 400 || !safeUrl(actorId)) return res.status(400).end();
      var owner = await verify(req, raw, u);
      if (!owner || owner !== actorId) return res.status(401).end();
      var me = actorUrl(u.aid), host = new URL(actorId).host;
      var objId = typeof act.object === "string" ? act.object : (act.object && act.object.id);
      if (act.type === "Follow") {
        if (objId !== me) return res.status(202).end();
        var ra = await remoteDoc(actorId, u), inbox = ra && safeUrl(ra.inbox);
        if (!inbox) return res.status(202).end();
        var store = safeUrl(ra.endpoints && ra.endpoints.sharedInbox) || inbox;
        if (store.length > 500) return res.status(202).end();
        var [cnt] = await pool.execute("SELECT COUNT(*) AS n FROM fedi_followers WHERE did = ?", [u.did]);
        if (Number(cnt[0].n) >= 5000) return res.status(202).end();
        await pool.execute("INSERT INTO fedi_followers (did, actor, inbox) VALUES (?,?,?) ON DUPLICATE KEY UPDATE inbox = VALUES(inbox)", [u.did, actorId, store]);
        res.status(202).end();
        var acc = { "@context": AS, id: me + "#accept-" + crypto.randomBytes(8).toString("hex"), type: "Accept", actor: me, object: act };
        var ok = await deliver(u, inbox, acc);
        console.log("[fedi] follow", u.username, "from", host, ok ? "accepted" : "accept failed");
        return;
      }
      if ((act.type === "Undo" && act.object && act.object.type === "Follow") || (act.type === "Delete" && objId === actorId)) {
        await pool.execute("DELETE FROM fedi_followers WHERE did = ? AND actor = ?", [u.did, actorId]);
        console.log("[fedi] unfollow", u.username, "from", host);
      }
      return res.status(202).end();
    } catch (e) { console.error("[fedi] inbox:", e.message); if (!res.headersSent) res.status(500).end(); }
  });

  /* ---------- the user's own switch ---------- */
  app.get("/api/fedi", async function (req, res) {
    var d = dwn.userFrom(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
    try {
      var row = await userRow("did", d.did), p = await profileOf(d.did), why = await blockReason(d.did);
      var [n] = await pool.execute("SELECT COUNT(*) AS n FROM fedi_followers WHERE did = ?", [d.did]);
      res.set("Cache-Control", "no-store");
      res.json({ on: !!(row && row.enabled), address: p && p.username ? "@" + p.username + "@" + HOST : "", blocked: why || "", followers: Number(n[0].n) || 0 });
    } catch (e) { console.error("[fedi] status:", e.message); res.status(500).json({ error: "Could not load the bridge." }); }
  });
  app.post("/api/fedi", express.json({ limit: "4kb" }), async function (req, res) {
    var d = dwn.userFrom(req); if (!d) return res.status(401).json({ error: "Please sign in again." });
    try {
      var on = !!(req.body && req.body.on === true), row = await userRow("did", d.did);
      if (on) {
        var why = await blockReason(d.did); if (why) return res.status(400).json({ error: why });
        if (!row) {
          var kp = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
          await pool.execute("INSERT INTO fedi_users (did, aid, enabled, enabled_ms, pub, priv) VALUES (?,?,1,?,?,?)", [d.did, aidOf(d.did), Date.now(), kp.publicKey, kp.privateKey]);
        } else if (!row.enabled) {
          await pool.execute("UPDATE fedi_users SET enabled = 1, enabled_ms = ? WHERE did = ?", [Date.now(), d.did]);
        }
        var p = await profileOf(d.did);
        console.log("[fedi] bridge on");
        return res.json({ ok: true, on: true, address: "@" + p.username + "@" + HOST });
      }
      if (row && row.enabled) {
        var inboxes = await inboxesOf(d.did), me = actorUrl(row.aid);
        var del = { "@context": AS, id: me + "#delete-" + Date.now(), type: "Delete", actor: me, to: [AS + "#Public"], object: me };
        await Promise.all(inboxes.slice(0, 500).map(function (ib) { return deliver(row, ib, del); }));
        await pool.execute("UPDATE fedi_users SET enabled = 0 WHERE did = ?", [d.did]);
        await pool.execute("DELETE FROM fedi_followers WHERE did = ?", [d.did]);
        await pool.execute("DELETE FROM fedi_sent WHERE did = ?", [d.did]);
        console.log("[fedi] bridge off, told", inboxes.length, "servers");
      }
      res.json({ ok: true, on: false });
    } catch (e) { console.error("[fedi] switch:", e.message); res.status(500).json({ error: "Could not change the bridge." }); }
  });

  /* ---------- delivery: new public posts out, removed posts deleted ---------- */
  var busy = false;
  async function tick() {
    if (busy) return; busy = true;
    try {
      await ready;
      var [users] = await pool.execute("SELECT DISTINCT u.did FROM fedi_users u JOIN fedi_followers f ON f.did = u.did WHERE u.enabled = 1 LIMIT 500");
      var budget = 40;
      for (var i = 0; i < users.length && budget > 0; i++) {
        var u = await live(await userRow("did", users[i].did)); if (!u) continue;
        var inboxes = await inboxesOf(u.did); if (!inboxes.length) continue;
        var s = await scanPublic(u.did, 2);
        var pub = s.list.filter(function (it) { return ms(it) >= u.enabled_ms; });
        var [sent] = await pool.execute("SELECT rid, created_ms FROM fedi_sent WHERE did = ?", [u.did]);
        var sentSet = {}, liveSet = {};
        sent.forEach(function (r) { sentSet[r.rid] = 1; });
        pub.forEach(function (it) { liveSet[it.recordId] = 1; });
        var fresh = pub.filter(function (it) { return !sentSet[it.recordId]; }).sort(function (a, b) { return ms(a) - ms(b); }).slice(0, 5);
        for (var j = 0; j < fresh.length && budget > 0; j++) {
          var act = createOf(noteOf(u, fresh[j])), ok = 0;
          for (var k = 0; k < inboxes.length; k++) { if (await deliver(u, inboxes[k], act)) ok++; budget--; }
          await pool.execute("INSERT IGNORE INTO fedi_sent (did, rid, created_ms) VALUES (?,?,?)", [u.did, fresh[j].recordId, ms(fresh[j])]);
          console.log("[fedi] sent post", u.username, ok + "/" + inboxes.length);
        }
        for (var x = 0; x < sent.length && budget > 0; x++) {
          var r = sent[x];
          if (liveSet[r.rid] || Number(r.created_ms) < s.oldest) continue;
          var nid = actorUrl(u.aid) + "/notes/" + encodeURIComponent(r.rid);
          var del = { "@context": AS, id: nid + "#delete", type: "Delete", actor: actorUrl(u.aid), to: [AS + "#Public"], object: { id: nid, type: "Tombstone" } };
          for (var y = 0; y < inboxes.length; y++) { await deliver(u, inboxes[y], del); budget--; }
          await pool.execute("DELETE FROM fedi_sent WHERE did = ? AND rid = ?", [u.did, r.rid]);
          console.log("[fedi] removed post", u.username);
        }
      }
    } catch (e) { console.error("[fedi] tick:", e.message); }
    busy = false;
  }
  setInterval(tick, 60000).unref();
  console.log("[fedi] loaded");
};
