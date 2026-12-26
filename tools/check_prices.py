#!/usr/bin/env python3
"""Quality check of the nightly sealed prices, run by .github/workflows/sealed-prices.yml before the commit.

Compares the files just built with the ones committed (git HEAD) and writes a readable summary in the run:
  - coverage: products with a cote in sealed-market.json; a fall of more than COVERAGE_DROP (5 %) is critical;
  - day-to-day moves: every cote that moved more than BIG_MOVE (40 %) is listed; more than MASS_MOVE (10 %) of the
    products moving that much at once is critical (a source or a filter went wrong, not the market);
  - freshness: a source (catalogue, Cardmarket, GCC, eBay) not rebuilt for STALE_DAYS (2) days or more is an alert;
  - size of each source file: a fall of more than SOURCE_DROP (20 %) of its rows is listed.
Critical: yesterday's sealed-market.json is put back, so that the commit keeps the previous cotes (the other files are
committed as built), and the run fails (GitHub e-mail). Alert: the run fails, nothing is put back. Moves alone: listed,
the run stays green. --accept (manual run with "accept_changes") reports without putting anything back.

The cote rule itself is not touched here (tools/build_ebay.py, tools/build_market.py).
Writes status=ok|warning|alert|critical to $GITHUB_OUTPUT; never fails itself.
"""
import json
import os
import subprocess
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'assets/data'
COVERAGE_DROP = 0.05
BIG_MOVE = 0.40
MASS_MOVE = 0.10
STALE_DAYS = 2
SOURCE_DROP = 0.20
MAX_LISTED = 15
# File -> label in the summary. sealed.json is the catalogue: its rows are its products.
SOURCES = {'sealed.json': 'Catalogue scellé', 'sealed-cm.json': 'Cardmarket', 'sealed-gcc.json': 'GCC (ventes FR)',
           'sealed-ebay.json': 'Annonces eBay FR', 'sealed-market.json': 'Index des cotes'}
LEVELS = ['ok', 'warning', 'alert', 'critical']


def rows_of(d):
    if not d:
        return 0
    return len(d.get('products') or d.get('p') or {})


def age_days(d, today):
    try:
        return (today - date.fromisoformat(d.get('built'))).days
    except Exception:
        return None


def num(n):
    return f"{n:,}".replace(',', '\u202f')


def pct(x, digits=0, sign=False):
    return (f"{x * 100:+.{digits}f}" if sign else f"{x * 100:.{digits}f}").replace('.', ',') + '\u00a0%'


def euros(v):
    return f"{v:,.0f}\u00a0€".replace(',', '\u202f') if v >= 10 else f"{v:.2f}\u00a0€".replace('.', ',')


def analyse(new, prev, names, today, accept=False):
    """new / prev: {file name: parsed JSON or None}. Returns {status, restore, md (summary lines), notes (annotations)}."""
    status = 'ok'
    notes = []   # (level, text)

    def flag(level, text):
        nonlocal status
        notes.append((level, text))
        if LEVELS.index(level) > LEVELS.index(status):
            status = level

    md = ['## Contrôle qualité des cotes scellées', '']
    nm, pm = new.get('sealed-market.json') or {}, prev.get('sealed-market.json') or {}
    n_new, n_prev, n_cat = rows_of(nm), rows_of(pm), rows_of(new.get('sealed.json'))
    critical = []

    # 1. Coverage
    line = f"**Couverture** : {num(n_new)} produits cotés sur {num(n_cat)} au catalogue"
    if n_prev:
        line += f" (hier {num(n_prev)}, {pct(n_new / n_prev - 1, 1, True)})"
        if n_new < n_prev * (1 - COVERAGE_DROP):
            critical.append(f"la couverture chute de {n_prev - n_new} produits (plus de {pct(COVERAGE_DROP)})")
    md += [line, '']

    # 2. Day-to-day moves
    pp, np_ = pm.get('p') or {}, nm.get('p') or {}
    common = [k for k in np_ if k in pp and (pp[k] or {}).get('v') and (np_[k] or {}).get('v')]
    moves = sorted(((np_[k]['v'] / pp[k]['v'] - 1, k) for k in common), key=lambda x: -abs(x[0]))
    big = [(m, k) for m, k in moves if abs(m) > BIG_MOVE]
    if common:
        md.append(f"**Variations** : {len(big)} cote(s) ont bougé de plus de {pct(BIG_MOVE)} depuis hier "
                  f"(sur {len(common)} comparables).")
        if len(big) > len(common) * MASS_MOVE:
            critical.append(f"{len(big)} cotes ({pct(len(big) / len(common))}) bougent de plus de {pct(BIG_MOVE)} en un jour")
        elif big:
            flag('warning', f"{len(big)} cote(s) ont bougé de plus de {pct(BIG_MOVE)} : à vérifier dans le résumé du run")
        if big:
            md += ['', '| Produit | Hier | Aujourd\'hui | Variation |', '|---|---:|---:|---:|']
            for m, k in big[:MAX_LISTED]:
                md.append(f"| {names.get(k, k)} | {euros(pp[k]['v'])} | {euros(np_[k]['v'])} | {pct(m, 0, True)} |")
            if len(big) > MAX_LISTED:
                md.append(f"| … et {len(big) - MAX_LISTED} autre(s) | | | |")
        md.append('')

    # 3. Freshness and size of each source
    md += ['| Source | Lignes | Hier | Construit le | État |', '|---|---:|---:|---|---|']
    for f, label in SOURCES.items():
        d, dp = new.get(f), prev.get(f)
        n, npv, age = rows_of(d), rows_of(dp), age_days(d or {}, today)
        state = 'OK'
        if d is None:
            state = 'fichier absent'
            flag('alert', f"{label} : fichier absent")
        elif age is None or age >= STALE_DAYS:
            state = f"pas reconstruit depuis {age} jours" if age is not None else 'date inconnue'
            flag('alert', f"{label} : {state} (source en panne ?)")
        elif npv and n < npv * (1 - SOURCE_DROP):
            state = f"{npv - n} lignes en moins"
            flag('warning', f"{label} : {npv - n} lignes en moins depuis hier ({n} contre {npv})")
        md.append(f"| {label} | {n} | {npv or '-'} | {(d or {}).get('built', '-')} | {state} |")
    md.append('')

    restore = False
    if critical:
        for c in critical:
            if accept:
                flag('warning', f"Accepté à la main : {c}")
            else:
                flag('critical', c)
        restore = not accept and bool(pm)
    if restore:
        md.append("**Bloqué** : l'index d'hier (sealed-market.json) est gardé, les cotes de ce soir ne sont pas publiées. "
                  "Si le changement est voulu (nouvelle règle), relancer le workflow à la main avec « accept_changes ».")
    md.insert(2, {'ok': '✅ Tout est normal.', 'warning': '⚠️ À vérifier (non bloquant).',
                  'alert': '❌ Alerte : une source ne se met plus à jour.',
                  'critical': '⛔ Bloqué : cotes de ce soir non publiées.'}[status])
    md.insert(3, '')
    return {'status': status, 'restore': restore, 'md': md, 'notes': notes}


def load_json(text):
    try:
        return json.loads(text)
    except Exception:
        return None


def committed(name, ref):
    r = subprocess.run(['git', 'show', f'{ref}:assets/data/{name}'], cwd=ROOT, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def main(argv):
    accept = '--accept' in argv
    ref = 'HEAD'
    prev_text = {f: committed(f, ref) for f in SOURCES}
    prev = {f: load_json(t) if t else None for f, t in prev_text.items()}
    new = {f: load_json((DATA / f).read_text(encoding='utf-8')) if (DATA / f).exists() else None for f in SOURCES}
    names = {str(p['id']): p['n'] for p in ((new.get('sealed.json') or {}).get('products') or [])}
    res = analyse(new, prev, names, date.today(), accept)
    if res['restore']:
        (DATA / 'sealed-market.json').write_text(prev_text['sealed-market.json'], encoding='utf-8')
    text = '\n'.join(res['md']) + '\n'
    print(text)
    for level, msg in res['notes']:
        print(f"::{'error' if level in ('alert', 'critical') else 'warning'}::{msg}")
    for var, val in (('GITHUB_STEP_SUMMARY', text), ('GITHUB_OUTPUT', f"status={res['status']}\n")):
        if os.environ.get(var):
            with open(os.environ[var], 'a', encoding='utf-8') as f:
                f.write(val)


if __name__ == '__main__':
    main(sys.argv[1:])
