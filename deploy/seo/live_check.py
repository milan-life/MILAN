import os, re, urllib.request, collections
S = '/home/ec2-user/MILAN/frontend/seo/'; B = 'http://127.0.0.1:5001'
HEAD = '<!--MILAN-MARKOV--><h2>Related guides</h2><ul class="mux-grid">'
SKIP = {'about', 'contact', 'terms', 'privacy', 'refund-policy', 'cookie-policy', 'disclaimer', 'security-policy'}
def lst(t):
    i = t.find(HEAD)
    return re.findall(r'href="/([a-z0-9-]+)"', t[i:t.find('</ul>', i)]) if i >= 0 else None
same = diff = 0; ind = collections.Counter(); eng = []
for f in sorted(os.listdir(S)):
    if not f.endswith('.html'): continue
    t = open(S + f, encoding='utf-8').read(); s = f[:-5]
    if not (re.search(r'<html[^>]*\blang="([^"]+)"', t) or [0, 'en'])[1].lower().startswith('en'): continue
    eng.append(s); a = lst(t)
    if a is None: continue
    l = lst(urllib.request.urlopen(B + '/' + s, timeout=15).read().decode('utf-8', 'ignore')) or []
    same += (l == a); diff += (l != a); ind.update(l)
low = [p for p in eng if p not in SKIP and ind[p] < 2]
print('live related lists: %d pages | same as stored file: %d | recomputed differently: %d | content pages under 2 inbound: %d %s' % (same + diff, same, diff, len(low), ' '.join(low)))
