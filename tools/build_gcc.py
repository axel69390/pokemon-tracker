#!/usr/bin/env python3
"""Builds assets/data/sealed-gcc.json: the real sales (French market) of every sealed product on Graded Card Center
(same title matching as the personal server's gccItemInfo, ported from Node-RED).

Run daily by .github/workflows/sealed-prices.yml. GCC has no CORS, hence this static file.

GCC refuses too many requests (HTTP 429, since 24 Dec 2026), so each search is asked once a week only: a run asks about
one seventh of them, the oldest first, slowly, and stops as soon as GCC refuses. Products not asked, or refused, keep
the sales already in the file. Row:
[matchedTitle, [[date, price], ...]] (most recent first). tools/build_market.py turns these sales (plus Cardmarket and
TCGplayer) into the price index the app reads.
"""
import json
import math
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOST = 'https://api.gradedcardcenter.com'
HEADERS = {'x-device-platform': 'web', 'user-agent': 'PokedexInvest/2', 'accept': 'application/json'}
REFRESH_DAYS = 7        # a search is asked again after a week
LATE_DAYS = 14          # a search without an answer for longer than this fails the run (GitHub e-mail)
SPARE = 10              # searches a run may ask above one seventh, to catch up after a refusal
PAUSE = 2.0             # seconds between two requests
MAX_ERRORS = 5          # errors in a row (other than a refusal) that stop the run
CAT_WORD = {'Blister': 'blister', 'Booster': 'booster', 'Bundle': 'bundle', 'ETB': 'etb', 'Display': 'display',
            'Coffret': 'coffret', 'Duo Pack': 'duo', 'Tripack': 'tripack', 'UPC': 'ultra', 'Pokébox': 'pokebox',
            'Valisette': 'valisette', 'Deck': 'deck'}
STOP_SET = {'et', 'de', 'des', 'la', 'le'}
PACKAGING = {'coffret', 'bundle', 'booster', 'blister', 'anniversaire'}
CODE_RE = re.compile(r'^(ev|eb|me|xy|sl|swsh|sv|bw|dp|sm|mep|svp)\d*(\.\d+)?$')
NUM_RE = re.compile(r'^\d+(\.\d+)?e?$')


def fold(s):
    return ''.join(c for c in unicodedata.normalize('NFD', str(s or '')) if not unicodedata.combining(c)).lower()


def words(s):
    return [w for w in re.sub(r'[^a-z0-9. ]+', ' ', fold(s)).split() if w]


class Refused(Exception):
    """GCC keeps answering 429 (too many requests): stop asking for this run."""


def get(url):
    for attempt in range(3):
        wait = 2 + attempt * 2
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=25) as r:
                return json.load(r)
        except Exception as e:
            refused = isinstance(e, urllib.error.HTTPError) and e.code == 429
            if attempt == 2:
                print('  GCC error:', e, file=sys.stderr)
                if refused:
                    raise Refused() from e
                return None
            if refused:
                after = (e.headers.get('Retry-After') if e.headers else None) or ''
                wait = min(120, max(5, int(after))) if after.isdigit() else 30
        time.sleep(wait)


def sales_for(q):
    """Sales of a search, or None when a page is missing (an incomplete answer never replaces the known sales)."""
    out, page = [], 1
    while page and page <= 3:
        d = get(f'{HOST}/on-sale-items?status=SOLD&searchText={urllib.parse.quote(q)}&page={page}')
        time.sleep(PAUSE)
        if d is None:
            return None
        for s in d.get('results') or []:
            it = s.get('item') or {}
            if (it.get('collectible') or {}).get('type') != 'CARDS':
                try:
                    price = float(s.get('price'))
                except (TypeError, ValueError):
                    continue
                out.append({'title': it.get('title') or '', 'price': price, 'soldAt': s.get('soldAt') or ''})
        page = (d.get('info') or {}).get('nextPage')
    return out


def r2(v):
    return None if v is None else round(v * 100) / 100


def product_sales(p, sales):
    """Sales of the GCC listing that matches the product: (title, [[date, price], ...] most recent first) or None."""
    if p.get('gcc'):
        # Hand-added product pinned to a GCC listing (tools/sealed-extra.json): GCC does not name the illustration of
        # a blister ("Booster Blister XY Evolutions"), so every illustration shares that listing's sales.
        pin = fold(p['gcc']).strip()
        lst = sorted((s for s in sales if fold(s['title']).strip() == pin), key=lambda s: s['soldAt'], reverse=True)
        return (lst[0]['title'], [[x['soldAt'][:10], r2(x['price'])] for x in lst[:60]]) if lst else None
    cw = CAT_WORD.get(p.get('c'), '')
    set_w = [w for w in words(p.get('s')) if len(w) >= 3 and w not in STOP_SET]
    extra = [w for w in words(p.get('n')) if len(w) >= 4 and w not in set_w and w != cw and w not in PACKAGING]
    counts = {}
    for s in sales:
        tt = ' '.join(words(s['title']))
        if cw and cw not in tt:
            continue
        if cw == 'booster' and re.search(r'blister|display|bundle|duo|tripack', tt):
            continue
        if not all(w in tt for w in set_w):
            continue
        if not all(re.sub(r'-ex$', '', w) in tt for w in extra):
            continue
        counts[s['title']] = counts.get(s['title'], 0) + 1
    if not counts:
        return None
    known = set(words(p.get('n')) + set_w + [cw, 'booster', 'blister', 'collection', 'coffret', 'bundle', 'etb',
                                              'pokemon', 'ex', 'a', 'et', 'de', 'la', 'le', 'du'])

    def foreign(t):
        return len([w for w in words(t) if w not in known and not CODE_RE.match(w) and not NUM_RE.match(w)])

    title = sorted(counts, key=lambda t: (foreign(t), -counts[t]))[0]
    lst = sorted((s for s in sales if s['title'] == title), key=lambda s: s['soldAt'], reverse=True)
    if not lst:
        return None
    return title, [[x['soldAt'][:10], r2(x['price'])] for x in lst[:60]]


def query_of(p):
    cw = CAT_WORD.get(p.get('c'), '')
    return p.get('gcc') or ' '.join(x for x in ['ETB' if cw == 'etb' else cw, p.get('s')] if x)


def plan(queries, asked, today, known=()):
    """Searches to ask now: never asked or asked a week ago or more, oldest first (those with known sales first among
    equals), within the daily share. asked: {search: date of its last complete answer}."""
    limit = (today - timedelta(days=REFRESH_DAYS)).isoformat()
    due = sorted((q for q in queries if asked.get(q, '') <= limit), key=lambda q: (asked.get(q, ''), q not in known))
    done_today = sum(1 for q in queries if asked.get(q) == today.isoformat())
    return due[:max(0, math.ceil(len(queries) / REFRESH_DAYS) + SPARE - done_today)]


def update(products, old, today, ask):
    """New content of the file and a report. old: current file, ask(search) -> sales, None, or raises Refused."""
    by_query = {}
    for p in products:
        q = query_of(p)
        if q:
            by_query.setdefault(q, []).append(p)
    old_rows = old.get('p', {}) if old.get('v') == 2 else {}
    ids = {str(p['id']) for ps in by_query.values() for p in ps}
    rows = {i: r for i, r in old_rows.items() if i in ids}
    asked = {q: d for q, d in (old.get('q') or {}).items() if q in by_query}
    known = {q for q, ps in by_query.items() if any(str(p['id']) in rows for p in ps)}
    todo = plan(list(by_query), asked, today, known)
    done, errors, in_a_row, refused = 0, 0, 0, False
    for q in todo:
        try:
            sales = ask(q)
        except Refused:
            refused = True
            break
        if sales is None:
            errors += 1
            in_a_row += 1
            if in_a_row >= MAX_ERRORS:
                break
            continue
        in_a_row = 0
        done += 1
        asked[q] = today.isoformat()
        for p in by_query[q]:
            row = product_sales(p, sales)
            if row:
                rows[str(p['id'])] = list(row)
            else:
                rows.pop(str(p['id']), None)
    late_limit = (today - timedelta(days=LATE_DAYS)).isoformat()
    report = {'queries': len(by_query), 'todo': len(todo), 'done': done, 'errors': errors, 'refused': refused,
              'late': sum(1 for d in asked.values() if d < late_limit)}
    # "built" only moves when GCC answered (or nothing was due): check_prices.py alerts when it stays behind.
    built = today.isoformat() if done or not todo else old.get('built')
    return {'built': built, 'cur': 'EUR', 'v': 2, 'q': asked, 'p': rows}, report


def main():
    products = json.loads((ROOT / 'assets/data/sealed.json').read_text())['products']
    out_file = ROOT / 'assets/data/sealed-gcc.json'
    old = json.loads(out_file.read_text()) if out_file.exists() else {}
    new, r = update(products, old, date.today(), sales_for)
    print(f"{len(new['p'])} produits avec ventes / {len(products)} ; {r['done']} recherches faites sur {r['todo']} prévues "
          f"aujourd'hui ({r['queries']} au total, une fois par semaine), {r['errors']} en erreur")
    if r['refused']:
        print('::warning::GCC refuse les demandes (429) : arrêt pour aujourd\'hui, ventes déjà connues gardées')
    if not new['p']:
        raise SystemExit('Aucune vente GCC, on garde le fichier précédent')
    out_file.write_text(json.dumps(new, separators=(',', ':'), ensure_ascii=False))
    if r['late']:
        raise SystemExit(f"{r['late']} recherches GCC sans réponse depuis plus de {LATE_DAYS} jours")


if __name__ == '__main__':
    main()
