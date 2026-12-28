#!/usr/bin/env python3
"""MILAN laser coherence: a page is strong when title, H1, description, URL and inbound anchor texts point the same way.
Score = mean pairwise TF-IDF cosine of those signals. Out-of-phase anchors: cosine < 0.10 with title+H1. Read-only."""
import os, re, math, collections, urllib.request, html as H
B = 'http://127.0.0.1:5001'; S = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../frontend/seo/')
SKIP = {'about', 'contact', 'terms', 'privacy', 'refund-policy', 'cookie-policy', 'disclaimer', 'security-policy', 'milan-guides'}
EN = [f[:-5] for f in sorted(os.listdir(S)) if f.endswith('.html') and (re.search(r'<html[^>]*\blang="([^"]+)"', open(S + f, encoding='utf-8').read()) or [0, 'en'])[1].lower().startswith('en')]
G = [s for s in EN if s not in SKIP]
SW = set('a an the and or of to in on for with is are be by at as it this that your you our we from how what why can do does not no vs milan'.split())
def tok(x):
    out = []
    for w in re.findall(r'[a-z0-9]+', H.unescape(x).lower()):
        if w in SW or len(w) < 2: continue
        if len(w) > 3 and w.endswith('s') and not w.endswith('ss'): w = w[:-1]
        out.append(w)
    return out
get = lambda p: urllib.request.urlopen(B + p, timeout=12).read().decode('utf-8', 'ignore')
txt = lambda h: re.sub(r'<[^>]+>', ' ', h)
def body(h):
    a = h.find('<main'); c = h.find('<!--MILAN-CLUSTER-->'); return h[a:c] if 0 <= a < c else h
PG = {s: get('/' + s) for s in EN}; PG[''] = get('/')
DF = collections.Counter()
for s in EN: DF.update(set(tok(txt(body(PG[s])))))
N = len(EN); idf = lambda w: math.log((N + 1) / (DF.get(w, 0) + 1)) + 1
def vec(ws): c = collections.Counter(ws); return {w: (1 + math.log(n)) * idf(w) for w, n in c.items()}
def cos(a, b):
    d = sum(v * b.get(w, 0) for w, v in a.items()); na = math.sqrt(sum(v * v for v in a.values())); nb = math.sqrt(sum(v * v for v in b.values()))
    return d / (na * nb) if na and nb else 0.0
AN = collections.defaultdict(list)
for src, h in PG.items():
    for m in re.finditer(r'<a\b[^>]*href="/([a-z0-9-]+)/?"[^>]*>(.*?)</a>', h, re.S):
        q = m.group(1); t = re.sub(r'\s+', ' ', txt(m.group(2))).strip()
        if q in G and q != src and t: AN[q].append((src or 'home', t))
def first(rx, h):
    m = re.search(rx, h, re.S | re.I); return re.sub(r'\s+', ' ', H.unescape(txt(m.group(1)))).strip() if m else ''
rows = []; bad = []
for s in G:
    h = PG[s]
    sig = {'title': first(r'<title[^>]*>(.*?)</title>', h), 'h1': first(r'<h1[^>]*>(.*?)</h1>', h),
           'desc': first(r'<meta[^>]*name="description"[^>]*content="([^"]*)"', h), 'url': s.replace('-', ' ')}
    V = {k: vec(tok(v)) for k, v in sig.items() if tok(v)}
    uniq = sorted(set(t for _, t in AN[s]))
    if uniq: V['anchors'] = vec([w for t in uniq for w in tok(t)])
    ks = list(V); pairs = [(cos(V[a], V[b]), a, b) for i, a in enumerate(ks) for b in ks[i + 1:]]
    C = sum(p[0] for p in pairs) / len(pairs) if pairs else 0
    core = vec(tok(sig['title'] + ' ' + sig['h1']))
    for t in uniq:
        if tok(t) and cos(vec(tok(t)), core) < 0.10: bad.append((s, t))
    rows.append((C, s, min(pairs) if pairs else (0, '-', '-')))
rows.sort(); m = sum(r[0] for r in rows) / len(rows)
print('== LASER COHERENCE | %d guides | mean %.3f | min %.3f | max %.3f' % (len(rows), m, rows[0][0], rows[-1][0]))
for C, s, p in rows[:6]: print('  %.3f %-38s weakest %s~%s %.2f' % (C, s, p[1], p[2], p[0]))
print('== OUT-OF-PHASE ANCHORS (cos < 0.10 with title+H1): %d' % len(bad))
for s, t in bad[:10]: print('  -> /%s : "%s"' % (s, t[:70]))
