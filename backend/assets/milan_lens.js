/* MILAN-LENS: exact object recognition via Amazon Rekognition (EC2 role, SigV4, no SDK). Photos are never stored or logged. */
"use strict";
var https = require("https"), http = require("http"), crypto = require("crypto");
var REGION = "ap-southeast-2", HOST = "rekognition." + REGION + ".amazonaws.com";
var PER_USER_HOUR = 30, GLOBAL_DAY = 2000;
var cred = null, users = new Map(), day = { key: "", n: 0 };

function imds(method, p, headers) {
  return new Promise(function (resolve, reject) {
    var rq = http.request({ host: "169.254.169.254", path: p, method: method, timeout: 2000, headers: headers || {} }, function (rs) {
      var b = ""; rs.on("data", function (c) { b += c; });
      rs.on("end", function () { rs.statusCode === 200 ? resolve(b) : reject(new Error("imds " + rs.statusCode)); });
    });
    rq.on("timeout", function () { rq.destroy(new Error("imds timeout")); });
    rq.on("error", reject); rq.end();
  });
}
async function creds() {
  if (cred && cred.exp - Date.now() > 5 * 60 * 1000) return cred;
  var tok = await imds("PUT", "/latest/api/token", { "X-aws-ec2-metadata-token-ttl-seconds": "21600" });
  var h = { "X-aws-ec2-metadata-token": tok };
  var role = (await imds("GET", "/latest/meta-data/iam/security-credentials/", h)).split("\n")[0].trim();
  var j = JSON.parse(await imds("GET", "/latest/meta-data/iam/security-credentials/" + role, h));
  cred = { id: j.AccessKeyId, key: j.SecretAccessKey, token: j.Token, exp: Date.parse(j.Expiration) };
  return cred;
}
function sha(s) { return crypto.createHash("sha256").update(s).digest("hex"); }
function hmac(k, s) { return crypto.createHmac("sha256", k).update(s).digest(); }

async function detect(buf) {
  var c = await creds();
  var body = JSON.stringify({ Image: { Bytes: buf.toString("base64") }, MaxLabels: 10, MinConfidence: 55 });
  var amz = new Date().toISOString().replace(/[:-]|\.\d{3}/g, ""), ds = amz.slice(0, 8);
  var target = "RekognitionService.DetectLabels", ctype = "application/x-amz-json-1.1";
  var sh = "content-type;host;x-amz-date;x-amz-security-token;x-amz-target";
  var ch = "content-type:" + ctype + "\nhost:" + HOST + "\nx-amz-date:" + amz + "\nx-amz-security-token:" + c.token + "\nx-amz-target:" + target + "\n";
  var creq = ["POST", "/", "", ch, sh, sha(body)].join("\n");
  var scope = ds + "/" + REGION + "/rekognition/aws4_request";
  var sts = ["AWS4-HMAC-SHA256", amz, scope, sha(creq)].join("\n");
  var k = hmac(hmac(hmac(hmac("AWS4" + c.key, ds), REGION), "rekognition"), "aws4_request");
  var sig = crypto.createHmac("sha256", k).update(sts).digest("hex");
  var auth = "AWS4-HMAC-SHA256 Credential=" + c.id + "/" + scope + ", SignedHeaders=" + sh + ", Signature=" + sig;
  return new Promise(function (resolve, reject) {
    var rq = https.request({ host: HOST, path: "/", method: "POST", timeout: 10000, headers: {
      "Content-Type": ctype, "X-Amz-Date": amz, "X-Amz-Security-Token": c.token, "X-Amz-Target": target,
      Authorization: auth, "Content-Length": Buffer.byteLength(body) } }, function (rs) {
      var b = ""; rs.on("data", function (x) { b += x; });
      rs.on("end", function () {
        if (rs.statusCode !== 200) { if (rs.statusCode === 403) cred = null; return reject(new Error("rekognition " + rs.statusCode + " " + b.slice(0, 160))); }
        try { resolve(JSON.parse(b)); } catch (e) { reject(e); }
      });
    });
    rq.on("timeout", function () { rq.destroy(new Error("rekognition timeout")); });
    rq.on("error", reject); rq.end(body);
  });
}
function shape(r) {
  var L = (r.Labels || []).map(function (l) {
    return { name: l.Name, confidence: Math.round(l.Confidence * 10) / 10, parents: (l.Parents || []).map(function (p) { return p.Name; }) };
  });
  var par = new Set(); L.forEach(function (l) { l.parents.forEach(function (p) { par.add(p); }); });
  var best = L.filter(function (l) { return !par.has(l.name); })[0] || L[0] || null;
  return { best: best ? best.name : null, confidence: best ? best.confidence : 0,
    labels: L.slice(0, 6).map(function (l) { return { name: l.name, confidence: l.confidence }; }) };
}

module.exports = function (app, C) {
  function user(req) {
    var m = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
    if (!m) return null;
    try { var c = C(), d = c.jwt.verify(m[1], c.secret); return String(d.space_id || d.did || d.sub || d.id || "") || null; } catch (e) { return null; }
  }
  app.post("/api/lens/identify", async function (req, res) {
    res.set("Cache-Control", "no-store");
    var u = user(req);
    if (!u) return res.status(401).json({ error: "Please sign in to use MILAN Lens." });
    var s = String((req.body && req.body.image) || "").replace(/^data:image\/\w+;base64,/, "");
    if (!s || s.length > 1500000) return res.status(400).json({ error: "Photo is missing or too large." });
    var buf = Buffer.from(s, "base64");
    var jpg = buf[0] === 0xff && buf[1] === 0xd8, png = buf[0] === 0x89 && buf[1] === 0x50;
    if (buf.length < 100 || !(jpg || png)) return res.status(400).json({ error: "Only JPEG or PNG photos." });
    var now = Date.now(), dk = new Date(now + 19800000).toISOString().slice(0, 10);
    if (day.key !== dk) { day.key = dk; day.n = 0; }
    if (day.n >= GLOBAL_DAY) return res.status(429).json({ error: "MILAN Lens is busy today. Please try tomorrow." });
    var h = (users.get(u) || []).filter(function (t) { return now - t < 3600000; });
    if (h.length >= PER_USER_HOUR) return res.status(429).json({ error: "Too many checks. Please try again in a while." });
    h.push(now); users.set(u, h); day.n++;
    var t0 = Date.now();
    try {
      var out = shape(await detect(buf));
      console.log("[lens] ok", out.best || "-", (Date.now() - t0) + "ms");
      res.json(out);
    } catch (e) {
      console.error("[lens] fail", String(e.message).slice(0, 160));
      res.status(502).json({ error: "Could not identify right now." });
    }
  });
  setInterval(function () {
    var now = Date.now();
    users.forEach(function (v, k) { if (!v.some(function (t) { return now - t < 3600000; })) users.delete(k); });
  }, 3600000).unref();
};
module.exports.detect = detect;
module.exports.shape = shape;
