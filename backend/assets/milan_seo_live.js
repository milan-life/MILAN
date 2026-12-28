/* MILAN-SEO-LIVE: Related guides chosen live by TF-IDF cosine similarity, with softmax swaps at an entropy-matched temperature
   found by safeguarded Newton-Raphson. Recomputed whenever a guide file changes; on any error the page is served exactly as stored. */
var fs = require("fs"), path = require("path");
module.exports = function (app) {
  var DIR = path.join(__dirname, "../../frontend/seo");
  var HEAD = '<!--MILAN-MARKOV--><h2>Related guides</h2><ul class="mux-grid">';
  var SKIP = { about: 1, contact: 1, terms: 1, privacy: 1, "refund-policy": 1, "cookie-policy": 1, disclaimer: 1, "security-policy": 1 };
  var STOP = Object.create(null); "a about after all also am an and any are as at be because been before being but by can could did do does doing for from get had has have how i if in into is it its just like make many may me more most my no not now of on once only or other our out over own same so some such than that the their them then there these they this those through to too under up us very was we were what when where which while who why will with would you your".split(" ").forEach(function (w) { STOP[w] = 1; });
  var state = { sig: "", html: null, T: 0, H: 0, n: 0, at: 0, err: "" }, lastCheck = 0;
  function unesc(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, function (m, e) {
      var l = e.toLowerCase();
      if (l === "amp") return "&"; if (l === "lt") return "<"; if (l === "gt") return ">"; if (l === "quot") return '"'; if (l === "apos") return "'"; if (l === "nbsp") return "\u00a0";
      if (l.charAt(0) === "#") { var c = l.charAt(1) === "x" ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10); try { return String.fromCodePoint(c); } catch (x) { return " "; } }
      return " ";
    });
  }
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function toks(s) { return (s.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || []).filter(function (w) { return !STOP[w]; }); }
  function feats(s) { var w = toks(s), out = w.slice(); for (var i = 0; i < w.length - 1; i++) out.push(w[i] + " " + w[i + 1]); return out; }
  function build() {
    var files = fs.readdirSync(DIR).filter(function (f) { return /^[a-z0-9-]+\.html$/.test(f); }).sort();
    var sig = files.map(function (f) { return f + ":" + fs.statSync(path.join(DIR, f)).mtimeMs; }).join("|");
    if (sig === state.sig) return;
    var SRC = Object.create(null), D = Object.create(null), TITLE = Object.create(null), names = [];
    files.forEach(function (f) {
      var t = fs.readFileSync(path.join(DIR, f), "utf8"), s = f.slice(0, -5), lm = t.match(/<html[^>]*\blang="([^"]+)"/i);
      if (lm && lm[1].toLowerCase().indexOf("en") !== 0) return;
      SRC[s] = t; names.push(s);
      var a = t.indexOf("<main>"), g = t.indexOf("<!--MILAN-GUIDES-->");
      var art = (a >= 0 && a < g) ? t.slice(a, g) : t.slice(a, t.indexOf("</main>"));
      art = art.replace(/<(script|style|nav)\b[\s\S]*?<\/\1\s*>/gi, " ");
      var tm = t.match(/<title>([^<]*)<\/title>/), ti = tm ? unesc(tm[1]).trim() : "";
      TITLE[s] = ti.replace(/\s*\|\s*MILAN( Life| LIFE)?\s*$/, "");
      var c = Object.create(null), add = function (k) { c[k] = (c[k] || 0) + 1; };
      feats(unesc(art.replace(/<[^>]+>/g, " "))).forEach(add);
      var ft = feats(ti); for (var r = 0; r < 3; r++) ft.forEach(add);
      D[s] = c;
    });
    var N = names.length, df = Object.create(null), V = Object.create(null), SZ = Object.create(null);
    names.forEach(function (s) { for (var k in D[s]) df[k] = (df[k] || 0) + 1; });
    names.forEach(function (s) {
      var v = Object.create(null), z = 0, n = 0;
      for (var k in D[s]) if (df[k] < N) { var x = (1 + Math.log(D[s][k])) * Math.log(N / df[k]); v[k] = x; z += x * x; n++; }
      z = Math.sqrt(z) || 1; for (var k2 in v) v[k2] /= z; V[s] = v; SZ[s] = n;
    });
    var CC = Object.create(null);
    function cos(a, b) {
      var key = a < b ? a + "\n" + b : b + "\n" + a; if (key in CC) return CC[key];
      var A = V[a], B = V[b]; if (SZ[b] < SZ[a]) { var t0 = A; A = B; B = t0; }
      var sum = 0; for (var k in A) if (k in B) sum += A[k] * B[k]; return (CC[key] = sum);
    }
    var LI = /<li><a href="\/([a-z0-9-]+)">([^<]*)<\/a><\/li>/g, K = Object.create(null), ANC = Object.create(null), order = [];
    names.forEach(function (s) {
      var t = SRC[s], i = t.indexOf(HEAD); if (i < 0) return;
      var j = t.indexOf("</ul>", i), inner = t.slice(i + HEAD.length, j), m, cnt = 0; LI.lastIndex = 0;
      while ((m = LI.exec(inner))) { cnt++; if (!(m[1] in ANC)) ANC[m[1]] = m[2]; }
      if (cnt) { K[s] = cnt; order.push(s); }
    });
    var LL = Object.create(null);
    order.forEach(function (s) {
      LL[s] = names.filter(function (o) { return o !== s && !SKIP[o]; }).map(function (o) { return [cos(s, o), o]; })
        .sort(function (x, y) { return (y[0] - x[0]) || (x[1] > y[1] ? -1 : x[1] < y[1] ? 1 : 0); }).slice(0, K[s]).map(function (x) { return x[1]; });
    });
    var P = names.slice().sort();
    function Hn(T) {
      var n = P.length, pi = Object.create(null), rows = Object.create(null);
      P.forEach(function (p) { pi[p] = 1 / n; });
      order.forEach(function (s) { var ex = LL[s].map(function (h) { return Math.exp(cos(s, h) / T); }), z = 0; ex.forEach(function (e) { z += e; }); rows[s] = LL[s].map(function (h, i) { return [h, ex[i] / z]; }); });
      for (var it = 0; it < 400; it++) {
        var nw = Object.create(null), dang = 0, d = 0;
        P.forEach(function (p) { if (!rows[p]) dang += pi[p]; });
        P.forEach(function (p) { nw[p] = 0.15 / n + 0.85 * dang / n; });
        order.forEach(function (s) { rows[s].forEach(function (r) { if (r[0] in nw) nw[r[0]] += 0.85 * pi[s] * r[1]; }); });
        P.forEach(function (p) { d += Math.abs(nw[p] - pi[p]); }); pi = nw; if (d < 1e-13) break;
      }
      var H = 0; P.forEach(function (p) { if (pi[p] > 0) H -= pi[p] * Math.log(pi[p]); }); return H / Math.log(n);
    }
    var lo = 0.005, hi = 1.0, T = 0.1;
    if (Hn(lo) < 0.9 && Hn(hi) > 0.9) {
      for (var it = 0; it < 40; it++) {
        var fx = Hn(T) - 0.9; if (Math.abs(fx) < 1e-7) break;
        if (fx < 0) lo = T; else hi = T;
        var h = 1e-4 * T, dv = (Hn(T + h) - Hn(T - h)) / (2 * h), nx = dv > 0 ? T - fx / dv : NaN;
        if (!(nx > lo && nx < hi)) nx = (lo + hi) / 2;
        if (Math.abs(nx - T) < 1e-8) { T = nx; break; }
        T = nx;
      }
    }
    function indeg() { var c = Object.create(null); order.forEach(function (s) { LL[s].forEach(function (x) { c[x] = (c[x] || 0) + 1; }); }); return c; }
    var host = Object.create(null), init = indeg();
    P.filter(function (p) { return !SKIP[p]; }).map(function (p, i) { return [init[p] || 0, i, p]; }).sort(function (a, b) { return (a[0] - b[0]) || (a[1] - b[1]); }).forEach(function (q) {
      var p = q[2], guard = 0;
      while ((indeg()[p] || 0) < 2 && guard++ < 20) {
        var ind = indeg(), best = null;
        order.forEach(function (s) {
          if (s === p || LL[s].indexOf(p) >= 0 || (host[s] || 0) >= 2 || cos(s, p) < 0.02) return;
          var donors = LL[s].filter(function (w) { return (ind[w] || 0) >= 3 && !SKIP[w]; }).concat(LL[s].filter(function (w) { return SKIP[w]; }));
          if (!donors.length) return;
          var w = donors.reduce(function (m, x) { return cos(s, x) < cos(s, m) ? x : m; });
          var z = 0; LL[s].forEach(function (x) { z += Math.exp(cos(s, x) / T); }); z += Math.exp(cos(s, p) / T) - Math.exp(cos(s, w) / T);
          var sh = Math.exp(cos(s, p) / T) / z;
          if (!best || sh > best[0]) best = [sh, s, w];
        });
        if (!best) break;
        LL[best[1]][LL[best[1]].indexOf(best[2])] = p; host[best[1]] = (host[best[1]] || 0) + 1;
      }
    });
    /* MILAN-KIRCHHOFF: Ohm's law pass. Treat every bond as a 1 ohm resistor; a guide whose average resistance distance (Klein-Randic)
       is more than 25% above the mean gets one more bond from its closest page by cosine. A swap is kept only if its resistance falls. */
    var kirch = 0, kstop = "";
    (function () {
      var C2 = P.filter(function (p) { return !SKIP[p]; }), n = C2.length; if (n < 4) return;
      var ixx = Object.create(null); C2.forEach(function (p, i) { ixx[p] = i; });
      var stat = Object.create(null);
      C2.forEach(function (s) {
        var t = SRC[s], a = t.indexOf("<main"), c = t.indexOf("<!--MILAN-CLUSTER-->"), seg = (a >= 0 && c > a) ? t.slice(a, c) : "";
        var i = seg.indexOf(HEAD); if (i >= 0) { var j = seg.indexOf("</ul>", i); if (j > i) seg = seg.slice(0, i) + seg.slice(j); }
        var re = /href="\/([a-z0-9-]+)"/g, mm; stat[s] = Object.create(null);
        while ((mm = re.exec(seg))) if ((mm[1] in ixx) && mm[1] !== s) stat[s][mm[1]] = 1;
      });
      function avgR() {
        var M = [], I = [], i, j, k;
        for (i = 0; i < n; i++) { M.push(new Array(n).fill(1 / n)); I.push(new Array(n).fill(0)); I[i][i] = 1; }
        var adj = C2.map(function () { return Object.create(null); });
        C2.forEach(function (s) {
          var add = function (h) { if ((h in ixx) && h !== s) { adj[ixx[s]][ixx[h]] = 1; adj[ixx[h]][ixx[s]] = 1; } };
          Object.keys(stat[s]).forEach(add); if (LL[s]) LL[s].forEach(add);
        });
        for (i = 0; i < n; i++) Object.keys(adj[i]).forEach(function (jj) { M[i][+jj] -= 1; M[i][i] += 1; });
        for (k = 0; k < n; k++) {
          var piv = k; for (i = k + 1; i < n; i++) if (Math.abs(M[i][k]) > Math.abs(M[piv][k])) piv = i;
          var tmp = M[k]; M[k] = M[piv]; M[piv] = tmp; tmp = I[k]; I[k] = I[piv]; I[piv] = tmp;
          var pv = M[k][k]; if (Math.abs(pv) < 1e-12) return null;
          for (j = 0; j < n; j++) { M[k][j] /= pv; I[k][j] /= pv; }
          for (i = 0; i < n; i++) if (i !== k && M[i][k] !== 0) { var f = M[i][k]; for (j = 0; j < n; j++) { M[i][j] -= f * M[k][j]; I[i][j] -= f * I[k][j]; } }
        }
        var out = Object.create(null);
        for (i = 0; i < n; i++) { var s2 = 0; for (j = 0; j < n; j++) if (j !== i) s2 += I[i][i] + I[j][j] - 2 * I[i][j]; out[C2[i]] = s2 / (n - 1); }
        return out;
      }
      for (var pass = 0; pass < 4; pass++) {
        var r = avgR(); if (!r) { kstop = "singular"; break; }
        var mean = 0; C2.forEach(function (p) { mean += r[p]; }); mean /= n;
        var worst = C2.slice().sort(function (x, y) { return r[y] - r[x]; })[0];
        if (r[worst] <= 1.25 * mean) { kstop = "balanced"; break; }
        var ind = indeg(), best = null, kd = { l: 0, h: 0, c: 0, d: 0 };
        order.forEach(function (s) {
          if (s === worst) return; if (LL[s].indexOf(worst) >= 0 || (LL[worst] && LL[worst].indexOf(s) >= 0) || (stat[s] && stat[s][worst]) || stat[worst][s]) { kd.l++; return; } if ((host[s] || 0) >= 2) { kd.h++; return; } if (cos(s, worst) < 0.02) { kd.c++; return; }
          var donors = LL[s].filter(function (w) { return (ind[w] || 0) >= 3 && !SKIP[w] && w !== worst; }).concat(LL[s].filter(function (w) { return SKIP[w]; }));
          if (!donors.length) { kd.d++; return; }
          var w = donors.reduce(function (mn, x) { return cos(s, x) < cos(s, mn) ? x : mn; });
          if (!best || cos(s, worst) > best[0]) best = [cos(s, worst), s, w];
        });
        if (!best) { kstop = "nohost:" + worst + " linked=" + kd.l + " cap=" + kd.h + " cos=" + kd.c + " donor=" + kd.d; break; }
        var k2 = LL[best[1]].indexOf(best[2]); LL[best[1]][k2] = worst;
        var r2 = avgR();
        if (!r2 || r2[worst] >= r[worst]) { LL[best[1]][k2] = best[2]; kstop = "nogain:" + worst + " via " + best[1]; break; }
        host[best[1]] = (host[best[1]] || 0) + 1; kirch++;
      }
      if (!kstop) kstop = "maxpass";
    })();
    var html = Object.create(null);
    order.forEach(function (s) { html[s] = LL[s].map(function (x) { return '<li><a href="/' + x + '">' + (ANC[x] || esc(TITLE[x] || x)) + "</a></li>"; }).join(""); });
    state = { sig: sig, html: html, T: T, H: Hn(T), n: order.length, K: kirch, KS: kstop, at: Date.now(), err: "" };
  }
  function fresh() {
    var now = Date.now();
    if (!state.sig || now - lastCheck > 60000) { lastCheck = now; try { build(); } catch (e) { state.err = e.message; console.error("seo live:", e.message); } }
  }
  app.locals.milanSeoLive = function (slug, t) {
    fresh(); var h = state.html && state.html[slug]; if (!h) return null;
    var i = t.indexOf(HEAD); if (i < 0) return null; var j = t.indexOf("</ul>", i); if (j < 0) return null;
    return t.slice(0, i + HEAD.length) + h + t.slice(j);
  };
  app.locals.milanSeoLiveInfo = function () { fresh(); return { pages: state.n, T: state.T, H: state.H, K: state.K || 0, KS: state.KS || "", at: state.at, err: state.err }; };
  setTimeout(fresh, 3000);
};
