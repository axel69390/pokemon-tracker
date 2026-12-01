"""Builds assets/data/sealed-market.json: the price index of every sealed product, read by the store edition.

Sources (all optional per product):
  c  Cardmarket average sale price, EU, every language                  (assets/data/sealed-cm.json)
  g  GCC        real sales on Graded Card Center, French market         (assets/data/sealed-gcc.json)
  e  eBay France asking prices of active listings                       (assets/data/sealed-ebay.json)

Method:
  1. Values under a floor per category (a code card, sleeves, an empty box) are ignored.
  2. The French market comes first: weighted geometric mean of GCC (recency-weighted median of the sales of the last
     120 days, 3+ sales, weight growing with their number) and eBay France asking prices x 0.9 (5+ listings).
     It is used when it stays within [CM / 1.5, CM x 2.5] of Cardmarket "Prix moyen" (the lower of it and the trend
     when they disagree by more than 50 %); otherwise, or without French data, Cardmarket is the cote.
  3. Without Cardmarket the index is the same French blend, with looser rules (fewer sales or listings).
  4. Smoothing: the published cote is the median of the last 5 daily raw values (r), so one odd day cannot move it.
  5. Confidence: 3 high (Cardmarket confirmed by the French market), 2 good, 1 medium (few sales); a product known
     only by one or two GCC sales gets no cote.

Row: {v: index, c: confidence, s: {c, g, e}: each source value, x: dropped sources, n: GCC sales (last 30 days),
      t: 30-day change, l: [date, price] of the last GCC sale, r: last raw values, rd: date of the last one,
      h: [[date, price], ...] weekly history of the index}.
"""
import json
import math
import sys
import urllib.request
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'assets/data'
HALF_LIFE = 10.0
SMOOTH_DAYS = 5
FILE_VERSION = 4      # v4 (Dec 2026): French market first; history and smoothing restarted
# eBay France asking prices -> sale price: sold / asked on eBay.fr (ETB Méga-Évolution, Héros Transcendants, Dec 2026).
EBAY_TO_SALE = 0.9
# Below these prices a value is not the sealed product (a code card, sleeves, an empty box, a single booster...).
FLOOR = {'Booster': 2, 'Blister': 4, 'Duo Pack': 8, 'Tripack': 10, 'Deck': 6, 'Pokébox': 8, 'Coffret': 10, 'Bundle': 15,
         'Valisette': 15, 'ETB': 30, 'Display': 60, 'UPC': 60}


def load(name):
    f = DATA / name
    try:
        return json.loads(f.read_text()) if f.exists() else None
    except Exception:
        return None


def get_fx():
    for url, pick in (('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR', lambda j: j['rates']['EUR']),
                      ('https://open.er-api.com/v6/latest/USD', lambda j: j['rates']['EUR'])):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'CardVault'}), timeout=20) as r:
                v = float(pick(json.load(r)))
                if 0.3 < v < 2:
                    return v
        except Exception as e:
            print('  fx error', url, e, file=sys.stderr)
    return 0.86


def wmedian(vals, weights):
    pairs = sorted(zip(vals, weights))
    half = sum(weights) / 2
    acc = 0.0
    for v, w in pairs:
        acc += w
        if acc >= half:
            return v
    return pairs[-1][0]


def median(vals):
    return wmedian(vals, [1.0] * len(vals))


def r2(v):
    return None if v is None else round(v * 100) / 100


def whole(v):
    """Cote in whole euros (no cents): truncated, never rounded up; under 1 EUR keep cents."""
    if v is None:
        return None
    return float(int(v)) if v >= 1 else round(v * 100) / 100


def gcc_estimate(sales, today):
    """sales: [[date, price], ...]. Returns None or a dict with the weighted value, counts and kept sales."""
    pts = []
    for d, p in sales:
        try:
            age = (today - date.fromisoformat(d)).days
        except Exception:
            continue
        if 0 <= age <= 120 and p and p > 0:
            pts.append((age, d, float(p)))
    if not pts:
        return None
    w = lambda age: 0.5 ** (age / HALF_LIFE)
    m = wmedian([p for _, _, p in pts], [w(a) for a, _, _ in pts])
    kept = [(a, d, p) for a, d, p in pts if m / 3 <= p <= m * 3]
    v = wmedian([p for _, _, p in kept], [w(a) for a, _, _ in kept])
    recent = [p for _, _, p in sorted(kept, key=lambda x: x[1], reverse=True)[:5]]
    if len(recent) >= 3:
        v = min(v, median(recent))   # prices of new products fall after launch: never above the latest sales
    kept_desc = sorted(kept, key=lambda x: x[1], reverse=True)
    return {'v': v, 'n': len(kept), 'n30': sum(1 for a, _, _ in kept if a <= 30),
            'last': [kept_desc[0][1], r2(kept_desc[0][2])], 'kept': kept}


def change30(est, h, today):
    """30-day change: the index 4-5 weeks ago (history) vs today, else recent GCC sales vs the 30-90 days before."""
    if h and len(h) >= 2:
        cut = (today - timedelta(days=28)).isoformat()
        old = [p for d, p in h[:-1] if d <= cut and p]
        if old and h[-1][1]:
            return h[-1][1] / old[-1] - 1
    if est:
        recent = [p for a, _, p in est['kept'] if a <= 30]
        before = [p for a, _, p in est['kept'] if 30 < a <= 90]
        if len(recent) >= 2 and len(before) >= 2:
            return median(recent) / median(before) - 1
    return None


def history(today_str, index, prev_h=None):
    """Weekly points (oldest first): the previous points of the index, then today's (last value of each week)."""
    weeks = {}
    wk = lambda d: date.fromisoformat(d) - timedelta(days=date.fromisoformat(d).weekday())
    for d, v in (prev_h or []):
        try:
            weeks[wk(d)] = [d, v]
        except Exception:
            pass
    weeks[wk(today_str)] = [today_str, r2(index)]
    return [weeks[k] for k in sorted(weeks)][-60:]


def cm_value(cm, floor):
    """Cardmarket value of a product, or None when its prices cannot be trusted.
    Average sale price ("Prix moyen"), the reference chosen for the app; when it and the trend disagree by more than
    50 % (a single odd sale), the lower one. None when the match is a mix of products (3x above the cheapest offer)."""
    if not cm:
        return None
    avg = cm[5] if len(cm) > 5 and cm[5] and cm[5] >= floor else None
    trend = cm[0] if cm[0] and cm[0] >= floor else None
    low = cm[3] if len(cm) > 3 and cm[3] and cm[3] >= floor else None
    if avg and trend and max(avg, trend) / min(avg, trend) > 1.5:
        v = min(avg, trend)     # one odd sale moved one of them
    else:
        v = avg or trend
    if v and low and v > 3 * low:
        return None
    return float(v) if v else None


def french_value(est, ebay, floor):
    """French market: (value, sources) or (None, {}) when absent or contradictory. GCC sales (3+, weight growing with
    their number) and eBay France asking prices (5+ listings) brought down to a sale price (x EBAY_TO_SALE)."""
    fr = {}
    if est and est['n'] >= 3 and est['v'] >= floor:
        fr['g'] = (est['v'], min(1.0, est['n'] / 8))
    if ebay and ebay[0] and ebay[0] * EBAY_TO_SALE >= floor and (len(ebay) < 2 or (ebay[1] or 0) >= 5):
        fr['e'] = (float(ebay[0]) * EBAY_TO_SALE, 0.5)
    if not fr:
        return None, {}
    vals = [v for v, _ in fr.values()]
    if len(vals) == 2 and max(vals) / min(vals) > 2:
        return None, fr      # the two French sources disagree: neither can be trusted
    tw = sum(w for _, w in fr.values())
    return math.exp(sum(w * math.log(v) for v, w in fr.values()) / tw), fr


def build_row(p, g_sales, cm, ebay, prev, today):
    today_str = today.isoformat()
    floor = FLOOR.get(p.get('c'), 0)
    if g_sales:
        g_sales = [[d, v] for d, v in g_sales if v and v >= floor]
    est = gcc_estimate(g_sales, today) if g_sales else None
    cmv = cm_value(cm, floor)
    frv, fr = french_value(est, ebay, floor)
    dropped = []
    # French market first: Cardmarket mixes every language and sits 10-30 % below French sales of French products
    # (eBay.fr sold listings, Dec 2026). Cardmarket, matched on the exact product, only guards against a loose French
    # match (a case, a graded box, a single booster): outside [CM / 1.5, CM x 2.5] the French value is set aside.
    srcs = {}
    # eBay asking prices alone (no French sale) may be another variant's listings: allowed only up to CM x 1.5.
    if cmv and frv and cmv / 1.5 <= frv <= cmv * (2.5 if 'g' in fr else 1.5):
        raw = frv
        conf = 3 if len(fr) == 2 or frv / cmv <= 1.5 else 2
    elif cmv:
        raw = cmv
        conf = 2
        if frv:
            dropped += list(fr)
    else:
        if est and est['v'] >= floor:
            n = est['n']
            n14 = sum(1 for a, _, _ in est['kept'] if a <= 14)
            srcs['g'] = (est['v'], 0.0 if n < 1 else (min(1.0, n / 8) if n >= 3 else 0.15) * (1.0 if n14 >= 3 else 0.5))
        if ebay and ebay[0] and ebay[0] >= floor:
            srcs['e'] = (float(ebay[0]) * EBAY_TO_SALE, 0.5)
        if 'g' in srcs and 'e' in srcs:
            # Launch-hype sales: GCC may sit at most 25 % above eBay France asking prices.
            srcs['g'] = (min(srcs['g'][0], srcs['e'][0] * 1.25), srcs['g'][1])
        srcs = {k: v for k, v in srcs.items() if v[0] > 0 and v[1] > 0}
        if not srcs:
            return None
        vals = sorted(v[0] for v in srcs.values())
        if len(vals) == 2 and vals[1] > vals[0] * 2:
            if est and est['n'] >= 5:
                dropped.append('e')
                del srcs['e']
            else:
                return None   # two sources far apart and no solid French sales: no cote is better than a wrong one
        tw = sum(w for _, w in srcs.values())
        raw = math.exp(sum(w * math.log(v) for v, w in srcs.values()) / tw)
        n_g = est['n'] if est else 0
        if 'g' in srcs and 'e' in srcs and n_g >= 5:
            conf = 2
        elif 'e' in srcs or ('g' in srcs and n_g >= 8):
            conf = 2 if n_g >= 3 or ('e' in srcs and (len(ebay) < 2 or (ebay[1] or 0) >= 5)) else 1
        elif 'g' in srcs and n_g >= 3:
            conf = 1
        else:
            return None   # one or two GCC sales only (often another product's listing): no cote rather than a wrong one
    # Smoothing: the cote is the median of the last raw values (one per day), so that one odd day (a single strange sale
    # on Cardmarket, an eBay listing gone) does not move it; a real change shows after 2-3 days.
    raws = list(prev.get('r') or []) if prev and prev.get('_ok') else []
    if raws and prev.get('rd') == today_str:
        raws = raws[:-1]              # same-day rerun: replace today's value
    raws = (raws + [r2(raw)])[-SMOOTH_DAYS:]
    index = median(raws)
    row = {'v': whole(index), 'c': conf, 's': {}, 'r': raws, 'rd': today_str}
    if est:
        row['s']['g'] = r2(est['v'])
    if cmv:
        row['s']['c'] = r2(cmv)
    if ebay and ebay[0]:
        row['s']['e'] = r2(float(ebay[0]))
    if dropped:
        row['x'] = dropped
    if est:
        row['n'] = est['n30']
        row['l'] = est['last']
    row['h'] = history(today_str, index, prev.get('h') if prev and prev.get('_ok') else None)
    ch = change30(est, row['h'], today)
    if ch is not None and abs(ch) < 5:
        row['t'] = round(ch, 4)
    return row


def main():
    today = date.today()
    products = load('sealed.json')['products']
    gcc_file = load('sealed-gcc.json') or {}
    gcc = gcc_file.get('p', {}) if gcc_file.get('v') == 2 else {}      # v1 rows (older layout) are ignored
    cm = (load('sealed-cm.json') or {}).get('p', {})
    ebay = (load('sealed-ebay.json') or {}).get('p', {})               # eBay France asking prices: [price, listings]
    old = load('sealed-market.json') or {}
    old_age = 99
    try:
        old_age = (today - date.fromisoformat(old.get('built'))).days
    except Exception:
        pass
    # Previous rows are reused (smoothing, history) only when recent and built by this version of the method.
    ok = old.get('v') == FILE_VERSION and old_age <= 10
    rows = {}
    for p in products:
        pid = str(p['id'])
        g = gcc.get(pid)
        prev = dict(old.get('p', {}).get(pid) or {})
        prev['_ok'] = ok
        row = build_row(p, g[1] if g else None, cm.get(pid), ebay.get(pid), prev, today)
        if not row and ok and prev.get('v') and prev.get('rd'):
            # No usable value today (a source down, an odd price set aside): keep the last cote for up to a week
            # rather than letting the product lose it for a day.
            try:
                if (today - date.fromisoformat(prev['rd'])).days <= 7:
                    row = {k: v for k, v in prev.items() if k != '_ok'}
            except ValueError:
                pass
        if row:
            rows[pid] = row
    if not rows:
        raise SystemExit('Aucune cote, on garde le fichier précédent')
    conf = defaultdict(int)
    for r in rows.values():
        conf[r['c']] += 1
    print(f'{len(rows)} produits cotés / {len(products)}; confiance {dict(sorted(conf.items()))}; '
          f'GCC {sum(1 for r in rows.values() if "g" in r["s"])}, Cardmarket {sum(1 for r in rows.values() if "c" in r["s"])}, '
          f'eBay {sum(1 for r in rows.values() if "e" in r["s"])}; Cardmarket écarté {sum(1 for r in rows.values() if "c" in r.get("x", []))}')
    (DATA / 'sealed-market.json').write_text(json.dumps(
        {'built': today.isoformat(), 'cur': 'EUR', 'v': FILE_VERSION, 'p': rows}, separators=(',', ':'), ensure_ascii=False))


if __name__ == '__main__':
    main()
