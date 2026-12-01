import json, time, urllib.request, urllib.parse
from pathlib import Path
UA = {'User-Agent': 'Mozilla/5.0 (CardVault diag)'}
def get(u, h=UA):
    for i in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers=h), timeout=40) as r:
                return json.load(r)
        except Exception as e:
            err = e; time.sleep(2)
    print('ERR', u, err); return None
sets = get('https://api.tcgdex.net/v2/fr/sets')
cand = [s for s in sets if '30' in s['name'] or s['id'].startswith('30') or s['id'].startswith('me')]
print([ (s['id'], s['name'], s.get('cardCount')) for s in cand])
Path('diag/sets.json').write_text(json.dumps(cand, ensure_ascii=False))
out = {}
target = [s for s in cand if 'nniversaire' in s['name']]
for s in target:
    full = get(f"https://api.tcgdex.net/v2/fr/sets/{s['id']}")
    for c in (full or {}).get('cards', []):
        d = get(f"https://api.tcgdex.net/v2/fr/cards/{c['id']}") or {}
        total = (full.get('cardCount') or {}).get('official')
        base = c['name']
        q = f"{base} pokemon {c['localId'].lstrip('0')}"
        eb = get('https://ebay-proxy.axel-ger.workers.dev/?q=' + urllib.parse.quote(q), {'User-Agent': 'CardVault-index'}) or {}
        gq = f"{base} {c['localId'].lstrip('0')}"
        gc = get('https://api.gradedcardcenter.com/on-sale-items?status=SOLD&searchText=' + urllib.parse.quote(gq),
                 {'x-device-platform': 'web', 'user-agent': 'PokedexInvest/2', 'accept': 'application/json'}) or {}
        out[c['id']] = {'name': base, 'localId': c['localId'], 'total': total, 'set': s['name'], 'rarity': d.get('rarity'),
                        'pricing': d.get('pricing'), 'variants': [v.get('pricing') for v in d.get('variants_detailed') or []],
                        'ebay': [[x.get('title'), x.get('price'), x.get('currency'), x.get('buying')] for x in eb.get('items') or []],
                        'gcc': [[(r.get('item') or {}).get('title'), r.get('price'), r.get('soldAt'), ((r.get('item') or {}).get('collectible') or {}).get('type')] for r in gc.get('results') or []]}
        time.sleep(0.2)
Path('diag/cards.json').write_text(json.dumps(out, ensure_ascii=False))
print('ok', len(out))
