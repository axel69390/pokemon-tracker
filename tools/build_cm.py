#!/usr/bin/env python3
"""Builds assets/data/sealed-cm.json: Cardmarket prices (EUR) of the sealed products of the catalogue.

Cardmarket publishes its price guide and product catalogue for download (public, no key, refreshed daily):
  https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json            (game 6 = Pokémon)
  https://downloads.s3.cardmarket.com/productCatalog/productList/products_nonsingles_6.json   (sealed products)
Products there carry English names only, so our catalogue (TCGplayer ids, English names on tcgcsv.com) is matched by
normalised name. A product is only matched when exactly one Cardmarket product has that name: a wrong match is worse
than no match. Row: [trend, avg7, avg30, low, cardmarketId, average price]. The prices cover every language (the public guide has no
language split), which the app says.

Run daily by .github/workflows/sealed-prices.yml (after build_gcc.py). Never fails the workflow: no file, no Cardmarket.
"""
import json
import re
import sys
import time
import unicodedata
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = 'https://downloads.s3.cardmarket.com/productCatalog'
GAME = 6
UA = {'User-Agent': 'Mozilla/5.0 (CardVault price builder)'}


def get(url, tries=3):
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return json.load(r)
        except Exception as e:
            if attempt == tries - 1:
                print('  error', url, e, file=sys.stderr)
                return None
            time.sleep(2 + attempt * 2)


def norm(name):
    """Comparable form of a product name (English, Cardmarket or TCGplayer flavour)."""
    s = unicodedata.normalize('NFD', str(name or ''))
    s = ''.join(c for c in s if not unicodedata.combining(c)).lower()
    if '—' in s:                      # TCGplayer: "Scarlet & Violet—Prismatic Evolutions Elite Trainer Box"
        s = s.split('—', 1)[1]
    s = s.replace('&', ' and ').replace("'", '').replace('’', '')
    s = re.sub(r'pok[eé]mon center( exclusive)?', 'pkmncenter', s)
    s = re.sub(r'\bpok[eé]mon\b|\btcg\b', ' ', s)
    s = re.sub(r'\b(sleeved )?booster pack\b', lambda m: (m.group(1) or '') + 'booster', s)
    s = re.sub(r'[^a-z0-9]+', ' ', s).strip()
    return re.sub(r'\bthe\b', '', s).replace('  ', ' ').strip()


def first_list(d, keys):
    for k in keys:
        if isinstance(d.get(k), list):
            return d[k]
    for v in d.values():
        if isinstance(v, list) and v and isinstance(v[0], dict):
            return v
    return []


# Fallback matching (no exact name): Cardmarket writes "Vivid Voltage: Scorbunny 1-Pack Blister" where TCGplayer writes
# "Vivid Voltage Single Pack Blister [Scorbunny]". Both names are reduced to their significant words (set, Pokémon,
# product kind) and must have exactly the same ones: no extra word on either side ("Empty", "Pokémon Center",
# "US Version", "1st Edition", another Pokémon), the same kind of product, and a single Cardmarket product left.
SYN = [
    (r'\b(single pack blister|single blister pack|single pack blisters|1 pack blister|1 pack blisters)\b', ' blister1 '),
    (r'\b(3 pack blister|3 pack blisters|three pack blister|three pack blisters|3 pack pin blister|three pack pin blisters)\b', ' blister3 '),
    (r'\b(2 pack blister|2 pack blisters|two pack blister)\b', ' blister2 '),
    (r'\b(elite trainer box)\b', ' etb '),
    (r'\bultra premium collection\b', ' upc '),
    (r'\bbooster (box|display)\b', ' boosterbox '),
    (r'\bbooster bundle\b', ' boosterbundle '),
    (r'\bpremium checklane blister\b', ' checklane '),
    (r'\bmini tin\b', ' minitin '),
    (r'\bmini tins\b', ' minitin '),
    (r'\bbuild and battle\b', ' buildbattle '),
]
GENERIC = {'collection', 'box', 'pack', 'blister', 'booster', 'set', 'tin', 'theme', 'deck', 'special', 'of',
           'and', 'a', 'with'}
# Our category -> Cardmarket categories it may be found in.
CATS = {
    'Booster': {'Pokémon Booster'}, 'Display': {'Pokémon Display'}, 'ETB': {'Pokémon Elite Trainer Boxes'},
    'Bundle': {'Pokémon Display', 'Pokémon Box Set'}, 'Tripack': {'Pokémon Blisters'}, 'Blister': {'Pokémon Blisters'},
    'Duo Pack': {'Pokémon Blisters'}, 'Pokébox': {'Pokémon Tins'}, 'Deck': {'Pokémon Theme Decks', 'Pokémon Box Set'},
    'Coffret': {'Pokémon Box Set', 'Pokémon Blisters'}, 'UPC': {'Pokémon Box Set'}, 'Valisette': {'Pokémon Box Set'},
}


def sig(name):
    """Significant words of a product name, as a frozenset."""
    s = re.sub(r'[\[\]()":\-–]', ' ', str(name or ''))
    s = norm(s)
    for pat, rep in SYN:
        s = re.sub(pat, rep, s)
    out = set()
    for w in s.split():
        if len(w) > 3 and w.endswith('s') and not w.endswith('ss'):
            w = w[:-1]
        if w not in GENERIC:
            out.add(w)
    return frozenset(out)


def match(products, en_name, cm_products, price_of):
    """{our id: [trend, avg7, avg30, low, cardmarketId, avg]}, plus counters."""
    by_name, by_sig = {}, {}
    for c in cm_products:
        by_name.setdefault(norm(c.get('name')), []).append(c)
        by_sig.setdefault(sig(c.get('name')), []).append(c)
    rows, unmatched, ambiguous, fuzzy, by_key = {}, [], 0, set(), {}
    our_sigs = {sig(en_name.get(p['id']) or p.get('cm')) for p in products if en_name.get(p['id']) or p.get('cm')}
    for p in products:
        name = en_name.get(p['id']) or p.get('cm')   # 'cm' = exact Cardmarket English name for FR-only products
        if not name:
            continue
        cands = by_name.get(norm(name), [])
        if len(cands) > 1:
            ambiguous += 1
            continue
        if not cands:
            k = sig(name)
            ok = CATS.get(p.get('c'))
            cands = [c for c in by_sig.get(k, []) if len(k) >= 2 and (not ok or c.get('categoryName') in ok)]
            if not cands and 'figure' in k and (k - {'figure'}) not in our_sigs:
                # Older figure boxes are listed without the word ("Marshadow Collection" = "Marshadow Figure Collection").
                k2 = k - {'figure'}
                cands = [c for c in by_sig.get(k2, []) if len(k2) >= 2 and (not ok or c.get('categoryName') in ok)]
            if len(cands) != 1:
                ambiguous += len(cands) > 1
                if not cands and len(unmatched) < 60:
                    unmatched.append(name)
                continue
            fuzzy.add(str(p['id']))
        pr = price_of.get(cands[0].get('idProduct'))
        if not pr:
            continue
        trend, avg7, avg30, low = (pr.get(k) for k in ('trend', 'avg7', 'avg30', 'low'))
        if not (trend or avg30 or pr.get('avg')):
            continue
        rows[str(p['id'])] = [trend or pr.get('avg'), avg7, avg30, low, cands[0].get('idProduct'), pr.get('avg')]
        by_key.setdefault(cands[0].get('idProduct'), []).append(str(p['id']))
    # One Cardmarket product claimed by two of ours through the fallback: we cannot tell which one it is.
    for ids in by_key.values():
        if len(ids) > 1:
            for i in ids:
                if i in fuzzy:
                    rows.pop(i, None)
                    fuzzy.discard(i)
                    ambiguous += 1
    return rows, {'ambiguous': ambiguous, 'fuzzy': len(fuzzy), 'unmatched': unmatched}


def main():
    products = json.loads((ROOT / 'assets/data/sealed.json').read_text())['products']
    cat = get(f'{BASE}/productList/products_nonsingles_{GAME}.json')
    guide = get(f'{BASE}/priceGuide/price_guide_{GAME}.json')
    if not cat or not guide:
        raise SystemExit('Cardmarket indisponible, on garde le fichier précédent')
    cm_products = first_list(cat, ['products'])
    cm_prices = first_list(guide, ['priceGuides', 'products'])
    print(f'Cardmarket : {len(cm_products)} produits non-singles, {len(cm_prices)} prix')
    price_of = {p.get('idProduct'): p for p in cm_prices}

    groups = sorted({p['g'] for p in products if p.get('g')})
    en_name = {}
    for g in groups:
        data = get(f'https://tcgcsv.com/tcgplayer/3/{g}/products')
        time.sleep(0.12)
        for r in (data or {}).get('results', []):
            en_name[r.get('productId')] = r.get('name')

    rows, info = match(products, en_name, cm_products, price_of)
    print(f'{len(rows)} produits cotés Cardmarket / {len(products)} (dont {info["fuzzy"]} par mots-clés), {info["ambiguous"]} ambigus')
    if not rows:
        raise SystemExit('Aucun produit apparié, on garde le fichier précédent')
    out = {'built': time.strftime('%Y-%m-%d'), 'cur': 'EUR', 'p': rows,
           'dbg': {'matched': len(rows), 'total': len(products), **info}}
    (ROOT / 'assets/data/sealed-cm.json').write_text(json.dumps(out, separators=(',', ':'), ensure_ascii=False))


if __name__ == '__main__':
    main()
