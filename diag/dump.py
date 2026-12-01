import json, sys, time, urllib.request, re, random
from pathlib import Path
sys.path.insert(0, 'tools')
import build_ebay as be
UA = {'User-Agent': 'Mozilla/5.0 (CardVault diag)'}
def get(u):
    with urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=60) as r:
        return json.load(r)
B = 'https://downloads.s3.cardmarket.com/productCatalog'
cat = get(f'{B}/productList/products_nonsingles_6.json')
guide = get(f'{B}/priceGuide/price_guide_6.json')
ids = {c['idProduct'] for c in cat['products']}
Path('diag/cm_products.json').write_text(json.dumps(cat['products'], ensure_ascii=False))
Path('diag/cm_prices.json').write_text(json.dumps([p for p in guide['priceGuides'] if p['idProduct'] in ids]))
products = json.loads(Path('assets/data/sealed.json').read_text())['products']
en = {}
for g in sorted({p['g'] for p in products if p.get('g')}):
    try:
        for r in get(f'https://tcgcsv.com/tcgplayer/3/{g}/products').get('results', []):
            en[r['productId']] = r['name']
    except Exception as e:
        print('tcg', g, e)
    time.sleep(0.1)
Path('diag/tcg_names.json').write_text(json.dumps({str(p['id']): en.get(p['id']) for p in products}, ensure_ascii=False))
mk = json.loads(Path('assets/data/sealed-market.json').read_text())['p']
want = [p for p in products if str(p['id']) not in mk]
random.seed(1)
pick = [p for p in want if 'igurine' in p['n']] + random.sample(want, 60)
out = {}
for p in pick:
    q = re.sub(r'\s+', ' ', re.sub(r'\([^)]*\)', ' ', p['n'])).strip() + ' pokemon'
    items = be.fetch(q) or []
    out[str(p['id'])] = {'n': p['n'], 'q': q, 'items': [[x.get('title'), x.get('price'), x.get('currency'), x.get('buying')] for x in items]}
Path('diag/ebay_sample.json').write_text(json.dumps(out, ensure_ascii=False))
print('ok', len(cat['products']), len(en), len(out))
