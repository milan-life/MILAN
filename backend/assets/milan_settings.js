/* MILAN settings API: settings live in user_settings (one JSON row per user) */
module.exports = function (app, pool, jwt, JWT_SECRET, bcrypt) {
  var PRIV = { profileVisibility: ["public", "connections", "private"], defaultPostAudience: ["private", "connections", "public"], whoCanFriendRequest: ["everyone", "connections_of_connections", "noone"], whoCanMessage: ["everyone", "connections", "noone"] };
  var DEF = { profile: { display_name: "", bio: "", website: "" }, account: { username: "", language: "en-US" }, privacy: { showPostsOnGoogle: false, profileVisibility: "public", defaultPostAudience: "private", whoCanFriendRequest: "everyone", whoCanMessage: "everyone", searchableByEmail: false, showActivityStatus: true, showInPeopleDiscovery: true }, notifications: {}, blocked: [] };
  pool.query("CREATE TABLE IF NOT EXISTS user_settings (user_id INT PRIMARY KEY, data LONGTEXT NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)").catch(function (e) { console.error("user_settings table:", e.message); });
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function wrap(fn) { return function (req, res) { Promise.resolve(fn(req, res)).catch(function (e) { console.error("settings:", req.method, req.originalUrl, e.message); if (!res.headersSent) res.status(500).json({ error: "Something went wrong. Please try again." }); }); }; }
  async function me(req, res) {
    var t = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!t) { res.status(401).json({ error: "Please log in again." }); return null; }
    var d; try { d = jwt.verify(t, JWT_SECRET); } catch (e) { res.status(401).json({ error: "Please log in again." }); return null; }
    var [r] = await pool.execute("SELECT id, name, email, did, space_id, password_hashed, timestamp FROM users WHERE id = ?", [d.id]);
    if (!r.length) { res.status(401).json({ error: "Account not found." }); return null; }
    return r[0];
  }
  async function load(u) {
    var [r] = await pool.execute("SELECT data FROM user_settings WHERE user_id = ?", [u.id]);
    var s = clone(DEF);
    if (r.length) { try { var x = JSON.parse(r[0].data); if (x.plus && typeof x.plus === "object") s.plus = x.plus; ["profile", "account", "privacy", "notifications"].forEach(function (k) { if (x[k] && typeof x[k] === "object") Object.assign(s[k], x[k]); }); if (Array.isArray(x.blocked)) s.blocked = x.blocked; } catch (e) {} }
    if (!s.profile.display_name) s.profile.display_name = u.name || "";
    return s;
  }
  async function save(u, s) { await pool.execute("INSERT INTO user_settings (user_id, data) VALUES (?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data)", [u.id, JSON.stringify(s)]); }
  function view(u, s) { return { profile: s.profile, account: { username: s.account.username, language: s.account.language, email: u.email, did: u.did }, privacy: s.privacy, notifications: s.notifications, security: { twoFactorEnabled: false } }; }
  function soon(msg, status) { return wrap(async function (req, res) { var u = await me(req, res); if (!u) return; res.status(status || 501).json(status === 200 ? { message: msg } : { error: msg }); }); }

  app.get("/api/settings", wrap(async function (req, res) { var u = await me(req, res); if (!u) return; res.json({ settings: view(u, await load(u)) }); }));

  app.put("/api/settings/account", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var b = req.body || {}; var s = await load(u);
    var name = String(b.display_name || "").trim(); if (!name || name.length > 80) return res.status(400).json({ error: "Display name must be 1 to 80 characters." });
    var un = String(b.username || "").trim().toLowerCase(); if (un && !/^[a-z0-9._]{3,30}$/.test(un)) return res.status(400).json({ error: "Username must be 3 to 30 characters: letters, numbers, dot or underscore." });
    if (un) { var [d] = await pool.execute("SELECT user_id FROM user_settings WHERE user_id <> ? AND data LIKE ?", [u.id, '%"username":' + JSON.stringify(un).replace(/_/g, "\\_") + '%']); if (d.length) return res.status(409).json({ error: "That username is already taken." }); }
    var bio = String(b.bio || "").trim(); if (bio.length > 300) return res.status(400).json({ error: "Bio can be at most 300 characters." });
    var web = String(b.website || "").trim(); if (web && (!/^https?:\/\/\S+$/i.test(web) || web.length > 200)) return res.status(400).json({ error: "Website must start with http:// or https://" });
    var lang = String(b.language || "en-US"); if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(lang)) lang = "en-US";
    s.profile.display_name = name; s.profile.bio = bio; s.profile.website = web; s.account.username = un; s.account.language = lang;
    await save(u, s); if (name !== u.name) await pool.execute("UPDATE users SET name = ? WHERE id = ?", [name, u.id]);
    res.json({ ok: true, message: "Saved." });
  }));

  app.put("/api/settings/privacy", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var b = req.body || {}; var s = await load(u);
    for (var k in PRIV) { if (b[k] !== undefined) { if (PRIV[k].indexOf(b[k]) < 0) return res.status(400).json({ error: "Invalid value for " + k + "." }); s.privacy[k] = b[k]; } }
    ["searchableByEmail", "showActivityStatus", "showInPeopleDiscovery", "profileLocked", "showPostsOnGoogle"].forEach(function (k) { if (b[k] !== undefined) s.privacy[k] = !!b[k]; });
    await save(u, s); res.json({ ok: true, message: "Privacy saved." });
  }));

  app.put("/api/settings/notifications", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var b = req.body || {}; var s = await load(u); var n = {};
    Object.keys(b).slice(0, 40).forEach(function (k) { if (/^[A-Za-z0-9_]{1,40}$/.test(k)) n[k] = !!b[k]; });
    s.notifications = n; await save(u, s); res.json({ ok: true, message: "Notification preferences saved." });
  }));

  app.post("/api/settings/security/password", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var b = req.body || {};
    var cur = String(b.currentPassword || ""), nw = String(b.newPassword || "");
    if (nw.length < 8) return res.status(400).json({ error: "New password must be at least 8 characters." });
    if (!(await bcrypt.compare(cur, u.password_hashed))) return res.status(400).json({ error: "Current password is incorrect." });
    await pool.execute("UPDATE users SET password_hashed = ? WHERE id = ?", [await bcrypt.hash(nw, 10), u.id]);
    res.json({ ok: true, message: "Password changed." });
  }));

  app.post("/api/settings/security/2fa/init", soon("Two-factor authentication is coming soon."));
  app.post("/api/settings/security/2fa/enable", soon("Two-factor authentication is coming soon."));
  app.post("/api/settings/security/2fa/disable", soon("Two-factor authentication is coming soon."));
  app.get("/api/settings/security/sessions", wrap(async function (req, res) { var u = await me(req, res); if (!u) return; res.json({ recentLogins: [] }); }));
  app.post("/api/settings/security/logout-all", soon("Signing out of other devices is coming soon.", 200));

  app.get("/api/settings/blocking", wrap(async function (req, res) { var u = await me(req, res); if (!u) return; var s = await load(u); res.json({ blocked: s.blocked }); }));
  app.post("/api/settings/blocking", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var b = req.body || {}; var s = await load(u); var item;
    if (b.did) { var did = String(b.did).trim(); if (!/^did:[a-z0-9]+:[A-Za-z0-9._:-]{4,200}$/.test(did)) return res.status(400).json({ error: "That does not look like a valid DID." }); if (did === u.did) return res.status(400).json({ error: "You cannot block yourself." }); item = { did: did }; }
    else if (b.email) { var em = String(b.email).trim().toLowerCase(); if (em.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return res.status(400).json({ error: "That does not look like a valid email." }); if (em === String(u.email).toLowerCase()) return res.status(400).json({ error: "You cannot block yourself." }); item = { email: em }; }
    else return res.status(400).json({ error: "Enter a DID or email." });
    var key = item.did || item.email; if (s.blocked.some(function (x) { return (x.did || x.email) === key; })) return res.json({ ok: true, blocked: s.blocked });
    if (s.blocked.length >= 500) return res.status(400).json({ error: "Your block list is full." });
    item.at = new Date().toISOString(); s.blocked.push(item); await save(u, s); res.json({ ok: true, blocked: s.blocked });
  }));
  app.delete("/api/settings/blocking/:id", wrap(async function (req, res) { var u = await me(req, res); if (!u) return; var s = await load(u); var id = String(req.params.id); s.blocked = s.blocked.filter(function (x) { return (x.did || x.email) !== id; }); await save(u, s); res.json({ ok: true, blocked: s.blocked }); }));

  app.get("/api/settings/data/export", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var s = await load(u);
    res.setHeader("Content-Disposition", 'attachment; filename="milan-data.json"');
    res.json({ exported_at: new Date().toISOString(), account: { id: u.id, name: u.name, email: u.email, did: u.did, space_id: u.space_id, created_at: u.timestamp }, settings: view(u, s), blocked: s.blocked });
  }));
  app.post("/api/settings/account/deactivate", soon("Account deactivation is coming soon. You have been signed out on this device.", 200));
  app.post("/api/settings/account/delete", soon("Account deletion is coming soon. To delete your account now, email support@milanlife.in."));
  /* MILAN-SETTINGS-PLUS: Instagram-style settings (story, interactions, what you see, time, media, hidden words,
     restricted / muted / favorites). Stored in the same user_settings row under "plus"; every value is validated. */
  var PLUS = {
    story: { replies: ["everyone", "following", "off"], allowLocation: false, allowResharing: true },
    interactions: { tags: ["everyone", "following", "noone"], mentions: ["everyone", "following", "noone"], comments: ["everyone", "following", "off"], allowDownloads: false },
    content: { hideLikeCounts: false, sensitive: ["standard", "less"] },
    time: { dailyLimitMin: [0, 600], quietMode: false, quietFrom: "22:00", quietTo: "07:00", tz: "Asia/Kolkata" },
    media: { dataSaver: false, highQualityUploads: true, autoplay: ["always", "wifi", "never"], captions: false, reduceMotion: false, textSize: ["default", "small", "large"] },
    hiddenWords: { filterOffensive: true, applyToMessages: true, words: [] }
  };
  var PLUS_LISTS = ["restricted", "muted", "favorites"];
  function plusField(spec, v) {
    if (Array.isArray(spec)) {
      if (!spec.length) { if (!Array.isArray(v)) return undefined; var out = []; v.slice(0, 200).forEach(function (w) { w = String(w || "").trim().toLowerCase().slice(0, 40); if (w && out.indexOf(w) < 0) out.push(w); }); return out; }
      if (typeof spec[0] === "number") { var n = parseInt(v, 10); return isNaN(n) ? undefined : Math.max(spec[0], Math.min(spec[1], n)); }
      return spec.indexOf(v) >= 0 ? v : undefined;
    }
    if (typeof spec === "boolean") return typeof v === "boolean" ? v : undefined;
    if (typeof spec === "string") {
      if (/^\d\d:\d\d$/.test(spec)) return (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) ? v : undefined;
      if (typeof v !== "string" || v.length > 64 || !/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+){0,2}$/.test(v)) return undefined;
      try { new Intl.DateTimeFormat("en-US", { timeZone: v }); return v; } catch (e) { return undefined; }
    }
    return undefined;
  }
  function plusDefault(spec) { if (Array.isArray(spec)) return spec.length ? spec[0] : []; return spec; }
  function plusMerge(x) {
    x = (x && typeof x === "object") ? x : {};
    var p = {};
    Object.keys(PLUS).forEach(function (sec) {
      p[sec] = {}; var src = (x[sec] && typeof x[sec] === "object") ? x[sec] : {};
      Object.keys(PLUS[sec]).forEach(function (k) { var v = plusField(PLUS[sec][k], src[k]); p[sec][k] = v === undefined ? plusDefault(PLUS[sec][k]) : v; });
    });
    var L = (x.lists && typeof x.lists === "object") ? x.lists : {};
    p.lists = {}; PLUS_LISTS.forEach(function (n) { p.lists[n] = Array.isArray(L[n]) ? L[n].filter(function (it) { return it && (it.did || it.email); }).slice(0, 500) : []; });
    return p;
  }
  app.get("/api/settings/plus", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var s = await load(u);
    res.set("Cache-Control", "no-store");
    res.json({ plus: plusMerge(s.plus), privacy: s.privacy, blockedCount: (s.blocked || []).length, accountStatus: { standing: "good", message: "There are no restrictions on your account." } });
  }));
  app.put("/api/settings/plus/:section", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var sec = String(req.params.section || "");
    if (!Object.prototype.hasOwnProperty.call(PLUS, sec)) return res.status(404).json({ error: "Unknown settings section." });
    var b = req.body || {}, s = await load(u), p = plusMerge(s.plus);
    for (var k in b) {
      if (!Object.prototype.hasOwnProperty.call(PLUS[sec], k)) continue;
      var v = plusField(PLUS[sec][k], b[k]); if (v === undefined) return res.status(400).json({ error: "Invalid value for " + k + "." });
      p[sec][k] = v;
    }
    s.plus = p; await save(u, s); res.json({ ok: true, plus: p });
  }));
  app.post("/api/settings/plus/list/:name", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var name = String(req.params.name || "");
    if (PLUS_LISTS.indexOf(name) < 0) return res.status(404).json({ error: "Unknown list." });
    var b = req.body || {}, item;
    if (b.did) { var did = String(b.did).trim(); if (!/^did:[a-z0-9]+:[A-Za-z0-9._:-]{4,200}$/.test(did)) return res.status(400).json({ error: "That does not look like a DID." }); item = { did: did }; }
    else if (b.email) { var em = String(b.email).trim().toLowerCase(); if (em.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return res.status(400).json({ error: "That does not look like an email." }); item = { email: em }; }
    else return res.status(400).json({ error: "Enter a DID or email." });
    if (item.email && !item.did) { var [ux] = await pool.execute("SELECT did FROM users WHERE email = ?", [item.email]); if (ux.length && ux[0].did) item.did = ux[0].did; }
    if ((item.did && item.did === u.did) || (item.email && item.email === String(u.email || "").toLowerCase())) return res.status(400).json({ error: "You cannot add yourself." });
    var s = await load(u), p = plusMerge(s.plus), key = item.did || item.email;
    if (!p.lists[name].some(function (x) { return (x.did || x.email) === key; })) {
      if (p.lists[name].length >= 500) return res.status(400).json({ error: "This list is full." });
      item.at = new Date().toISOString(); p.lists[name].push(item);
    }
    s.plus = p; await save(u, s); res.json({ ok: true, list: p.lists[name] });
  }));
  app.delete("/api/settings/plus/list/:name/:id", wrap(async function (req, res) {
    var u = await me(req, res); if (!u) return; var name = String(req.params.name || "");
    if (PLUS_LISTS.indexOf(name) < 0) return res.status(404).json({ error: "Unknown list." });
    var id = String(req.params.id || ""), s = await load(u), p = plusMerge(s.plus);
    p.lists[name] = p.lists[name].filter(function (x) { return (x.did || x.email) !== id; });
    s.plus = p; await save(u, s); res.json({ ok: true, list: p.lists[name] });
  }));
  /* MILAN-PRIVATE-PROFILE: profile visibility for many DIDs at once (missing settings mean public) */
  app.locals.milanVisibilityOf = async function (dids) {
    var out = {}; dids = (dids || []).filter(function (x) { return typeof x === "string"; }).slice(0, 5000);
    if (!dids.length) return out;
    var [r] = await pool.query("SELECT u.did, s.data FROM users u JOIN user_settings s ON s.user_id = u.id WHERE u.did IN (?)", [dids]);
    r.forEach(function (row) { try { var x = JSON.parse(row.data) || {}; out[row.did] = (x.privacy && x.privacy.profileLocked) ? "private" : ((x.privacy && x.privacy.profileVisibility) || "public"); } catch (e) {} });
    return out;
  };
  /* MILAN-LOCK-PROFILE: is this profile locked? (a locked profile counts as private for everyone who is not a friend) */
  app.locals.milanLockedOf = async function (did) {
    var [r] = await pool.query("SELECT s.data FROM users u JOIN user_settings s ON s.user_id = u.id WHERE u.did = ? LIMIT 1", [String(did)]);
    if (!r.length) return false;
    try { var x = JSON.parse(r[0].data) || {}; return !!(x.privacy && x.privacy.profileLocked); } catch (e) { return false; }
  };
  /* MILAN-INTERACT: a post owner's settings by DID, for comment / reshare checks */
  app.locals.milanSettingsByDid = async function (did) {
    var [r] = await pool.execute("SELECT s.data FROM users u JOIN user_settings s ON s.user_id = u.id WHERE u.did = ? LIMIT 1", [String(did || "")]);
    var x = {}; if (r.length) { try { x = JSON.parse(r[0].data) || {}; } catch (e) { x = {}; } }
    return { privacy: Object.assign({}, DEF.privacy, x.privacy || {}), blocked: Array.isArray(x.blocked) ? x.blocked : [], plus: plusMerge(x.plus) };
  };
  /* Feed, posts and chat read a user's settings through this to enforce them. */
  app.locals.milanSettingsOf = async function (userId) {
    var [r] = await pool.execute("SELECT data FROM user_settings WHERE user_id = ?", [userId]);
    var x = {}; if (r.length) { try { x = JSON.parse(r[0].data) || {}; } catch (e) { x = {}; } }
    return { privacy: Object.assign({}, DEF.privacy, x.privacy || {}), blocked: Array.isArray(x.blocked) ? x.blocked : [], plus: plusMerge(x.plus) };
  };
};
