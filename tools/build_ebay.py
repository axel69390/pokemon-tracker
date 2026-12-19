#!/usr/bin/env python3
"""Builds assets/data/sealed-ebay.json: asking prices of ACTIVE eBay France listings, one value per sealed product.

Reads the Cloudflare Worker that already holds the eBay keys (no secret here). Only fixed-price listings in EUR whose
title carries every word of the product name; lots, empty boxes, proxies and foreign-language versions are dropped.
Listings of another set (name or Méga-Évolution code ME02, ME03…), a card pulled from the product (x/y number), another
language or with an acrylic case are dropped, and the same listing counts once. Cote rule (owner's choice, 12 Dec 2026,
PR #11 / #12, same as assets/js/ebay.js ebayMean): listings outside [0.5, 4] x the Cardmarket average price are dropped,
then those outside [median / 1.5, median x 1.5]; the value is the average of the 5 cheapest listings left; a product needs
at least 3 listings left (else build_market.py uses Cardmarket x 1.25). Tests: tests/py/test_build_ebay.py.
Row: {id: [average of 5 listings, number of listings kept]}.
"""
import json
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'assets/data'
WORKER = 'https://ebay-proxy.axel-ger.workers.dev/'
BAD = re.compile(r'\b(vide|empty|proxy|custom|reproduction|replica|fake|lot|lots|boite seule|carte seule|japon\w*|japan\w*|jap|jpn?|'
                 r'anglais\w*|english|eng|vo|korean|coreen\w*|chinese|chinois\w*|allemand\w*|deutsch|german|italien\w*|italian\w*|'
                 r'italiano|anniversario|espagnol\w*|spanish|portugais\w*|thai\w*|acrylique|sortie de booster|artset|art set|demi\w*|descell\w*|ouvert\w*|ang|'
                 r'grade\w*|graded|psa|pca|cgc|ca \d+)\b'
                 r'|\((it|en|de|es|us|uk|jp|pt|kr|cn)\)'
                 r'|\b\d{1,3} ?/ ?\d{2,3}\b')   # a card number (245/091): a card pulled from the product, not the product
# Names of the series, written in the titles of products of every set of the series: never a sign of another set.
SERIES = {'mega evolution', 'ecarlate et violet', 'epee et bouclier', 'soleil et lune', 'noir blanc', 'diamant perle', 'xy'}
# Sellers often write the Méga-Évolution set code (ME01, ME02.5…) instead of the set name: a title with the code of
# another set of the series is another product (12 Dec 2026, ETB Méga-Évolution priced with Équilibre Parfait ETBs).
ME_CODE = {'mega evolution': '1', 'flammes fantasmagoriques': '2', 'heros transcendants': '2.5', 'equilibre parfait': '3',
           'chaos ascendant': '4', 'nuit noire': '5', '30e anniversaire': '5.5', 'regne delta': '6'}
ME_RE = re.compile(r'\bme ?-?0?(\d{1,2})(?:[.,](5))?\b')


def me_codes(t):
    return {m.group(1).lstrip('0') + ('.5' if m.group(2) else '') for m in ME_RE.finditer(t)}


MULTI = re.compile(r'\bx\s?[2-9]\b|\b[2-9]\s?x\b|\b[2-9] (bundles?|coffrets?|etbs?|displays?|upcs?)\b')
SET_NAMES = []   # every set name of the catalogue, folded (main); a title naming another set is another product
# Other product types a listing must NOT be when we price this category (a "Booster Célébrations" search also returns
# coffrets, ETB and displays that contain the word booster: they pulled the median up).
OTHER = {
    'Booster': r'coffret|etb|display|bundle|blister|tripack|tri pack|duo|pokebox|deck|tin|ultra|premium|collection|classique|classic|\d+ ?boosters?|x ?\d+|36',
    'ETB': r'display|bundle|blister|tripack|tri pack|duo|pokebox|boosters? seuls?',
    'Bundle': r'display|etb|blister|tripack|tri pack|duo|pokebox',
    'Duo Pack': r'display|etb|bundle|tripack|tri pack|pokebox',
    'Display': r'etb|bundle|blister|tripack|tri pack|duo|pokebox|booster seul|18 ?boosters?|kit',
    # An UPC search also returns its promo cards, empty boxes, acrylic cases, playmats and boosters taken out of it.
    'UPC': r'promos?|cartes?|protection|acrylique|playmat|tapis|vide|sans booster|reprint|booster classique|etb|case|x ?\d|\d ?x',
}
# How sellers name the versions of a product (catalogue word -> words found in titles), by category.
ALIAS = {
    'UPC': {'jour': ['jour', 'journee', 'mentali', 'espeon'], 'nuit': ['nuit', 'soiree', 'noctali', 'umbreon']},
}
ANNIV30 = re.compile(r'\b30 ?(e|eme|ans|th)\b|30e')   # 30th anniversary (2026) vs Célébrations = 25th anniversary (2021)
GENERIC = {'pokemon', 'edition', 'promo', 'promos', 'coffret', 'display', 'booster', 'blister'}
# Version words in brackets that French sellers do write; any other bracket word that is not a Pokémon name (English
# TCGplayer words: "Legends of galar", "collector's pin", catalogue numbers) is neither searched nor required.
FR_KEEP = {'mini', 'figurine', 'stickers', 'sticker', 'premium', 'classeur', 'poster', 'classique', 'jour', 'nuit',
           'ultra', 'center', 'edition', '1ere', 'illimitee', 'sous', 'pins', 'pin', 'collection', 'super', 'exclusive'}
MON = {}   # folded single-word Pokémon name (French or English) -> folded French name


def load_mons():
    try:
        rows = json.loads((DATA / 'pokemon-names.json').read_text(encoding='utf-8'))
    except Exception:
        return
    for r in rows:
        fr, en = fold(r[1]).strip(), fold(r[2]).strip()
        for n in (fr, en):
            if re.fullmatch(r'[a-z0-9]{3,}', n):
                MON.setdefault(n, fr if re.fullmatch(r'[a-z0-9]{3,}', fr) else n)


def mon_forms(fr):
    """Folded names (French, then English) of the Pokémon whose French name is fr."""
    return [fr] + [n for n, f in MON.items() if f == fr and n != fr]


def fold(t):
    return unicodedata.normalize('NFKD', str(t or '')).encode('ascii', 'ignore').decode().lower()


def words(t):
    return [w for w in re.split(r'[^a-z0-9]+', fold(re.sub(r'\([^)]*\)', ' ', t))) if len(w) >= 3]


def stem(w):
    return w[:5] if len(w) > 5 else w


def fetch(q):
    url = WORKER + '?q=' + urllib.parse.quote(q)
    for _ in range(2):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'CardVault-index'}), timeout=25) as r:
                return json.load(r).get('items') or []
        except Exception:
            pass
    return None


def paren_words(p):
    return words(' '.join(re.findall(r'\(([^)]*)\)', p['n'])))


# Owner's choice (12 Dec 2026, same rule as the cards, assets/js/ebay.js ebayMean): average of the matching listings,
# big gaps dropped (outside [0.5, 4] x Cardmarket when known, then outside [median / 1.5, median x 1.5]); fewer than
# EST_MIN listings left: no eBay value (build_market.py then uses Cardmarket x 1.25).
EST_MIN = 3
EST_TAKE = 5   # owner's choice (12 Dec 2026): average of the 5 cheapest listings left
OUTLIER = 1.5


def ebay_mean(prices, cm=None):
    v = sorted(x for x in prices if x > 0 and (not cm or cm * 0.5 <= x <= cm * 4))
    if v:
        n = len(v)
        md = v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2
        v = [x for x in v if md / OUTLIER <= x <= md * OUTLIER]
    if len(v) < EST_MIN:
        return None
    low = v[:EST_TAKE]   # v is sorted: the cheapest ones
    return [round(sum(low) / len(low), 2), len(v)]


def phrase(t):
    return ' ' + ' '.join(re.split(r'[^a-z0-9]+', fold(t))).strip() + ' '


def one(p, common=frozenset(), rivals=(), cm=None):
    """common: words in brackets shared by every version of the product ("Premium, Ultra"), not required in a title.
    rivals: words in brackets of the other versions; a title naming one of them is another version."""
    name = p['n']
    nw = words(name)
    alias = ALIAS.get(p.get('c'), {})
    pw = [w for w in paren_words(p) if w not in common]
    if alias:
        own = [[stem(a) for a in alias.get(w, [w])] for w in pw]
        other = [stem(a) for w in rivals if w not in pw for a in alias.get(w, [])]
        mons, other_mons, keep = [], [], []
    else:
        # Owner's choice (6 Dec 2026): products named by their version (Blister Rivalités Destinées (Tritosor)) are
        # searched with it; Pokémon names are searched in French and accepted in French or English, as whole words.
        mons = list(dict.fromkeys(MON[w] for w in pw if w in MON))
        keep = [w for w in pw if w not in MON and w in FR_KEEP]
        own = [[stem(w)] for w in keep]
        other = []
        other_mons = list(dict.fromkeys(MON[w] for w in rivals if w in MON and MON[w] not in mons))
    anniv30 = '30ᵉ' in (p.get('s') or '')
    if anniv30:
        nw = [w for w in nw if not w.startswith('anniv') and w != '30e']   # sellers write "30 ans", "30e", "30th"; ANNIV30 checks it
    if not nw:
        return None
    sw = [w for w in words(p.get('s') or '') if w not in nw and w not in GENERIC]
    q = re.sub(r'\s+', ' ', re.sub(r'\([^)]*\)', ' ', name)).strip() + (' ' + ' '.join(sw[:2]) if sw else '') + ' pokemon'
    if alias:   # sellers write "UPC 30 ans Mentali", not "UPC 30e Anniversaire (Premium, Ultra, Jour)"
        q = re.sub(r'\s+', ' ', re.sub(r'\([^)]*\)', ' ', name)).strip().replace('30ᵉ Anniversaire', '30 ans') + ' pokemon' + ''.join(' ' + alias[w][2] for w in pw if w in alias and len(alias[w]) > 2)
    else:   # "Coffret 30 ans pokemon figurine mewtwo", not "Coffret 30ᵉ Anniversaire" without its version
        q = re.sub(r'\s+', ' ', re.sub(r'\([^)]*\)', ' ', name)).strip().replace('30ᵉ Anniversaire', '30 ans') + \
            (' ' + ' '.join(sw[:2]) if sw and not anniv30 else '') + ' pokemon' + ''.join(' ' + w for w in (keep[:2] + mons[:2]))
    items = fetch(q)
    if not items:
        return None
    prices = []
    seen = set()
    own_txt = phrase(name + ' ' + (p.get('s') or ''))
    rival_sets = [n for n in SET_NAMES if n not in own_txt and n.strip() not in SERIES]
    own_code = ME_CODE.get(phrase(p.get('s') or '').strip())
    for x in items:
        key = (x.get('title'), x.get('price'))   # the same listing (or the same seller's copies) counts once
        if key in seen:
            continue
        seen.add(key)
        t = fold(x.get('title'))
        if any(n in phrase(x.get('title')) for n in rival_sets):
            continue
        codes = me_codes(t)
        if own_code and codes and own_code not in codes:
            continue
        if x.get('currency') != 'EUR' or not x.get('price') or x['price'] <= 0 or x.get('buying') == 'auction':
            continue
        if OTHER.get(p.get('c')) and re.search(r'\b(' + OTHER[p['c']] + r')\b', t):
            continue
        if MULTI.search(t):   # several products in one listing (x2, 2 bundles), same rule as the app (14 Dec 2026)
            continue
        if 'Célébrations' in (p.get('s') or '') and ANNIV30.search(t):
            continue
        if anniv30 and not ANNIV30.search(t):
            continue
        # "Lot de (6) boosters" is how the French bundle box is labelled, not a lot of several products.
        if BAD.search(re.sub(r'\blot de (\d+ )?boosters?\b', 'boosters', t)) or not all(stem(w) in t for w in nw) or not all(any(a in t for a in al) for al in own):
            continue
        if any(a in t for a in other):
            continue
        ph = phrase(x.get('title'))
        if mons and not all(any(' ' + f + ' ' in ph for f in mon_forms(m)) for m in mons):
            continue
        if any(' ' + f + ' ' in ph for m in other_mons for f in mon_forms(m)):
            continue
        prices.append(float(x['price']))
    return ebay_mean(prices, cm)


def main():
    products = json.loads((DATA / 'sealed.json').read_text())['products']
    load_mons()
    SET_NAMES[:] = sorted({phrase(p['s']) for p in products if p.get('s') and len(fold(p['s'])) >= 4})
    try:   # Cardmarket average price ("Prix moyen", row[5]) built just before (build_cm.py)
        cmp = json.loads((DATA / 'sealed-cm.json').read_text()).get('p', {})
    except Exception:
        cmp = {}

    def cm_avg(pid):
        r = cmp.get(str(pid))
        return r[5] if r and len(r) > 5 and r[5] and r[5] > 0 else None
    # Versions of one product: same set, category and name outside the brackets (UPC Jour / UPC Nuit).
    fam = {}
    for p in products:
        fam.setdefault((p.get('g'), p.get('c'), re.sub(r'\s*\([^)]*\)', '', p['n'])), []).append(p)
    args = []
    for p in products:
        sib = fam[(p.get('g'), p.get('c'), re.sub(r'\s*\([^)]*\)', '', p['n']))]
        if len(sib) > 1:
            sets = [set(paren_words(x)) for x in sib]
            common = frozenset(set.intersection(*sets))
            rivals = tuple(sorted(set().union(*sets) - set(paren_words(p))))
        else:
            common, rivals = frozenset(), ()
        args.append((p, common, rivals, cm_avg(p['id'])))
    with ThreadPoolExecutor(6) as ex:
        res = list(ex.map(lambda a: one(*a), args))
    rows = {str(p['id']): r for p, r in zip(products, res) if r}
    if len(rows) < 20:
        sys.exit(f'Only {len(rows)} eBay rows: keeping the previous file')
    (DATA / 'sealed-ebay.json').write_text(json.dumps({'built': date.today().isoformat(), 'v': 1, 'p': rows}, separators=(',', ':')))
    print(f'eBay: {len(rows)} / {len(products)} products with 3+ listings')


if __name__ == '__main__':
    main()
