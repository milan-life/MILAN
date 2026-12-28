"""MILAN SEO daily: Gauss-Seidel PageRank audit, then IndexNow for pages whose served HTML changed since the last run.
First run records a baseline and submits nothing."""
import os, re, json, hashlib, subprocess, urllib.request, datetime
R = '/home/ec2-user/MILAN'; B = 'http://127.0.0.1:5001'
SD = os.path.expanduser('~/.milan-seo'); ST = os.path.join(SD, 'served-hash.json')
def get(p):
    try: return urllib.request.urlopen(B + p, timeout=20).read().decode('utf-8', 'ignore')
    except Exception: return None
locs = re.findall(r'<loc>([^<]+)</loc>', get('/sitemap-pages.xml') or '')
cur = {}
for u in locs:
    p = re.sub(r'^https?://[^/]+', '', u) or '/'
    if p.startswith('/crypto'): continue
    h = get(p)
    if h is not None: cur[u] = hashlib.sha256(h.encode('utf-8')).hexdigest()
old = json.load(open(ST)) if os.path.exists(ST) else None
changed = [] if old is None else [u for u, h in cur.items() if old.get(u) != h]
audit = subprocess.run(['python3', R + '/deploy/seo/pagerank.py'], capture_output=True, text=True).stdout
print('\n'.join(l for l in audit.splitlines() if re.match(r'(pages:|orphans|not reachable|broken)', l)))
if changed:
    r = subprocess.run(['python3', R + '/backend/tools/indexnow.py'] + changed[:500], capture_output=True, text=True)
    print((r.stdout or r.stderr).strip()[:300])
os.makedirs(SD, exist_ok=True); tmp = ST + '.tmp'
json.dump(cur, open(tmp, 'w')); os.replace(tmp, ST)
print('%s seo daily: %d pages hashed | changed since last run: %d%s' % (datetime.datetime.utcnow().strftime('%Y-%m-%d %H:%MZ'), len(cur), len(changed), ' (first run: baseline recorded, nothing submitted)' if old is None else ''))
