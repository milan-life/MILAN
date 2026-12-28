#!/usr/bin/env python3
"""MILAN crawl clock (time dilation). For every sitemap URL: age = days since Google's crawler (66.249.x) last fetched it,
v = age / L, gamma = 1/sqrt(1 - v^2); gamma = inf when overdue or never seen. Read-only. Run with sudo (nginx logs)."""
import glob, gzip, re, math, time, urllib.request, datetime, sys
L = float(sys.argv[1]) if len(sys.argv) > 1 else 14.0; now = time.time()
locs = []
for sm in ('/sitemap-pages.xml', '/sitemap.xml'):
    try: locs += re.findall(r'<loc>https://milanlife\.in(/[^<]*)</loc>', urllib.request.urlopen('http://127.0.0.1:5001' + sm, timeout=12).read().decode())
    except Exception as e: print('sitemap', sm, e)
paths = sorted(set(p.rstrip('/') or '/' for p in locs))
last = {}; first = None
R = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "(?:GET|HEAD) (\S+)')
for f in sorted(glob.glob('/var/log/nginx/access.log*')):
    op = gzip.open if f.endswith('.gz') else open
    for line in op(f, 'rt', errors='ignore'):
        if 'Googlebot' not in line: continue
        m = R.match(line)
        if not m or not m.group(1).startswith('66.249.'): continue
        p = m.group(3).split('?')[0].rstrip('/') or '/'
        ts = datetime.datetime.strptime(m.group(2), '%d/%b/%Y:%H:%M:%S %z').timestamp()
        first = ts if first is None else min(first, ts)
        if ts > last.get(p, 0): last[p] = ts
rows = []
for p in paths:
    if p in last:
        age = (now - last[p]) / 86400; v = age / L
        g = float('inf') if v >= 1 else 1 / math.sqrt(1 - v * v)
    else: age = None; g = float('inf')
    rows.append((g, age if age is not None else 1e9, p))
rows.sort(reverse=True)
span = (now - first) / 86400 if first else 0
print('== CRAWL CLOCK | %d sitemap URLs | logs cover %.1f days | limit %.0f days' % (len(rows), span, L))
print('   gamma = inf: %d | gamma > 1.5: %d | fresh (gamma < 1.05): %d' % (sum(1 for r in rows if r[0] == float('inf')), sum(1 for r in rows if 1.5 < r[0] < float('inf')), sum(1 for r in rows if r[0] < 1.05)))
for g, a, p in rows[:12]:
    print('   %-8s %-48s %s' % ('inf' if g == float('inf') else '%.3f' % g, p, 'never seen in logs' if a >= 1e9 else 'last crawl %.1f days ago' % a))
