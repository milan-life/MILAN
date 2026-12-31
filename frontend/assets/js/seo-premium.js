/* MILAN SEO premium layout: rearranges presentation only, never changes page text. */
(function () {
  if (window.__milanSp) return; window.__milanSp = 1;
  var sec = document.querySelector(".ms-sec"), grid = sec && sec.querySelector(".ms-grid");
  if (!grid) return;
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.documentElement.classList.add("sp");
  var lay = document.createElement("div"); lay.className = "sp-layout";
  var toc = document.createElement("nav"); toc.className = "sp-toc"; toc.setAttribute("aria-label", "On this page");
  var tt = document.createElement("p"); tt.className = "t"; tt.textContent = "On this page"; toc.appendChild(tt);
  grid.parentNode.insertBefore(lay, grid); lay.appendChild(toc); lay.appendChild(grid); grid.classList.add("sp-flow");
  var faq = sec.querySelector(".ms-faq"); if (faq) grid.appendChild(faq);
  var cta = sec.querySelector(".ms-cta-row"); if (cta) grid.appendChild(cta);
  function slug(t) { return t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60); }
  function hue(t) { var h = 0; for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 360; return h; }
  var links = [], heads = [];
  [].slice.call(grid.children).forEach(function (card) {
    if (!card.classList.contains("ms-card")) return;
    [].forEach.call(card.querySelectorAll("h2"), function (h) {
      var txt = h.textContent.trim(); if (!txt) return;
      if (card.classList.contains("ms-faq") && !/question|related/i.test(txt)) return;
      if (!h.id) h.id = slug(txt) || ("s" + links.length);
      var a = document.createElement("a"); a.href = "#" + h.id; a.textContent = txt; toc.appendChild(a); links.push(a); heads.push(h);
    });
    if (card.classList.contains("ms-faq")) return;
    var h2 = card.querySelector("h2"), tb = card.querySelector("table:not(.pv-cmp)");
    if (h2 && tb && /quick/i.test(h2.textContent)) {
      var g = document.createElement("div"); g.className = "sp-picks";
      [].forEach.call(tb.querySelectorAll("tr"), function (tr) {
        var td = tr.querySelectorAll("td"); if (td.length < 2) return;
        var d = document.createElement("div"); d.className = "sp-pick sp-rv";
        var sm = document.createElement("small"); sm.textContent = td[0].textContent.trim();
        var b = document.createElement("b"); b.textContent = td[1].textContent.trim();
        d.appendChild(sm); d.appendChild(b); g.appendChild(d);
      });
      if (g.children.length) { tb.parentNode.insertBefore(g, tb); tb.classList.add("sp-hide"); }
    }
    var groups = [], cur = null;
    [].slice.call(card.children).forEach(function (el) {
      if (el.tagName === "H3") {
        cur = document.createElement("div"); cur.className = "sp-app sp-rv";
        el.parentNode.insertBefore(cur, el); groups.push(cur);
        var hd = document.createElement("div"); hd.className = "sp-hd"; cur.appendChild(hd);
        var t = el.textContent.trim(), mark = document.createElement("span"); mark.setAttribute("aria-hidden", "true");
        if (t.split(/\s+/).length > 3) { cur.classList.add("sp-topic"); mark.className = "sp-ic"; mark.textContent = "\u2726"; }
        else { mark.className = "sp-av"; mark.style.setProperty("--h", hue(t)); mark.textContent = t.charAt(0).toUpperCase(); }
        hd.appendChild(mark); hd.appendChild(el); return;
      }
      if (el.tagName === "H2" || el.classList.contains("sp-picks")) { cur = null; return; }
      if (cur) { cur.appendChild(el); if (el.tagName === "P" && /^where it(?: i|['\u2019])s weaker/i.test(el.textContent.trim())) el.classList.add("sp-weak"); }
    });
    if (groups.length) { var box = document.createElement("div"); box.className = "sp-apps"; groups[0].parentNode.insertBefore(box, groups[0]); groups.forEach(function (x) { box.appendChild(x); }); }
  });
  var rv = document.querySelectorAll(".sp-rv");
  if (!("IntersectionObserver" in window)) { [].forEach.call(rv, function (el) { el.classList.add("sp-in"); }); return; }
  if (reduce) [].forEach.call(rv, function (el) { el.classList.add("sp-in"); });
  else {
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("sp-in"); io.unobserve(e.target); } }); }, { rootMargin: "0px 0px -8% 0px" });
    [].forEach.call(rv, function (el) { var i = [].indexOf.call(el.parentNode.children, el); el.style.setProperty("--d", Math.min(i, 6) * 70 + "ms"); io.observe(el); });
  }
  var spy = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      if (!e.isIntersecting) return;
      var i = heads.indexOf(e.target);
      links.forEach(function (a, j) { a.classList.toggle("on", j === i); });
      var a = links[i]; if (a && toc.scrollWidth > toc.clientWidth + 4) toc.scrollTo({ left: Math.max(0, a.offsetLeft - 24), behavior: reduce ? "auto" : "smooth" });
    });
  }, { rootMargin: "-18% 0px -72% 0px" });
  heads.forEach(function (h) { spy.observe(h); });
  toc.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a"); if (!a) return;
    var t = document.getElementById(a.getAttribute("href").slice(1)); if (!t) return;
    e.preventDefault(); t.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    if (history.replaceState) history.replaceState(null, "", "#" + t.id);
  });
})();
