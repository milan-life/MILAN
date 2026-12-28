import urllib.request, re, collections
from urllib.parse import urljoin
B = 'http://127.0.0.1:5001'
def get(p):
    try:
        return urllib.request.urlopen(urllib.request.Request(B + p, headers={'User-Agent': 'MILAN-SEO-Audit/1.1'}), timeout=12).read().decode('utf-8', 'ignore')
    except Exception:
        return ""
def norm(p):
    p = p.split('#')[0].split('?')[0]
    p = re.sub(r'^/seo/', '/', p); p = re.sub(r'\.html$', '', p)
    p = p.rstrip('/') or '/'
    return '/' if p in ('/index', '/home') else p
nodes = []
for u in re.findall(r'<loc>([^<]+)</loc>', get('/sitemap-pages.xml')):
    p = norm(re.sub(r'^https?://[^/]+', '', u.strip()) or '/')
    if p not in nodes: nodes.append(p)
if '/' not in nodes: nodes.insert(0, '/')
S = set(nodes); out = {}; broken = collections.Counter()
for p in nodes:
    links = set()
    for href in re.findall(r'<a\b[^>]*?href=["\']([^"\'#][^"\']*)', get(p), re.I):
        href = href.strip()
        if re.match(r'^https?://', href, re.I):
            if not re.match(r'^https?://(www\.)?milanlife\.in', href, re.I): continue
            href = re.sub(r'^https?://(www\.)?milanlife\.in', '', href, flags=re.I) or '/'
        elif re.match(r'^[a-z][a-z0-9+.-]*:', href, re.I): continue
        else: href = urljoin(p, href)
        q = norm(href)
        if q == '/get-app' or q.startswith(('/api', '/search')) or re.search(r'\.(png|jpe?g|webp|svg|css|js|apk|xml|txt|ico)$', q): continue
        if q in S:
            if q != p: links.add(q)
        else: broken[q] += 1
    out[p] = links
N = len(nodes); d = 0.85; pr = {p: 1.0 / N for p in nodes}; it = 0
inl = collections.defaultdict(list)
for p in nodes:
    for q in out[p]: inl[q].append(p)
for it in range(1, 201):
    prev = dict(pr); dang = sum(pr[p] for p in nodes if not out[p])
    for q in nodes: pr[q] = (1 - d) / N + d * (dang / N + sum(pr[p] / len(out[p]) for p in inl[q]))
    z = sum(pr.values()); pr = {p: v / z for p, v in pr.items()}
    if sum(abs(pr[p] - prev[p]) for p in nodes) < 1e-12: break
indeg = collections.Counter(q for p in nodes for q in out[p])
dep = {'/': 0}; dq = collections.deque(['/'])
while dq:
    u = dq.popleft()
    for v in out.get(u, ()):
        if v not in dep: dep[v] = dep[u] + 1; dq.append(v)
rank = sorted(nodes, key=lambda p: -pr[p]); pos = {p: i + 1 for i, p in enumerate(rank)}
sc = lambda p: '%.2f' % (pr[p] * N)
coin = [p for p in nodes if p.startswith('/crypto/')]
lang = [p for p in nodes if re.match(r'^/[a-z]{2}-', p)]
edges = sum(len(v) for v in out.values())
row = lambda p: '  %5s in:%-3d depth:%-2s %s' % (sc(p), indeg[p], dep.get(p, '-'), p)
print('pages: %d (crypto %d, languages %d) | internal links: %d | Gauss-Seidel converged in %d steps' % (N, len(coin), len(lang), edges, it))
print('== TOP 5')
for p in rank[:5]: print(row(p))
print('== WEAKEST 6 (crypto coins not counted)')
for p in [p for p in rank if p not in coin][-6:]: print(row(p))
hist = collections.Counter(dep.get(p, 'unreachable') for p in nodes)
print('click depth: ' + ' | '.join('%s: %d' % (k, hist[k]) for k in sorted(hist, key=lambda x: (isinstance(x, str), x))))
orph = [p for p in nodes if p != '/' and indeg[p] == 0]; unreach = [p for p in nodes if p not in dep]
print('orphans: %d %s' % (len(orph), ' '.join(orph[:6])))
print('not reachable from Home: %d %s' % (len(unreach), ' '.join(unreach[:6])))
print('deeper than 3 clicks: %d' % sum(1 for p in nodes if dep.get(p, 0) > 3))
print('broken internal links: %d %s' % (sum(broken.values()), ' '.join('%s(x%d)' % (k, v) for k, v in broken.most_common(5))))
if lang: print('language pages: score %.2f to %.2f' % (min(pr[p] for p in lang) * N, max(pr[p] for p in lang) * N))
if coin: print('crypto coin pages: %d, reachable from Home: %d' % (len(coin), sum(1 for p in coin if p in dep)))
print('== key pages')
for k in ['/', '/milan-guides', '/chameleon-private-browser', '/web5', '/about', '/crypto', '/hindi-ai-chatbot', '/best-social-media-apps']:
    if k in S: print('  rank %3d/%d  score %s  in:%-3d depth:%-2s %s' % (pos[k], N, sc(k), indeg[k], dep.get(k, '-'), k))
