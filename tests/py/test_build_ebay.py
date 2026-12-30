"""Anti-regression tests of the nightly eBay filter and cote of the sealed products (tools/build_ebay.py).

Run: python3 -m unittest discover -s tests/py   (no dependency). Cases live in tests/fixtures/*.json, shared with the
app tests (tests/js/ebay.test.mjs). Network is never used: fetch is replaced by the listings of each case.
"""
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools'))
import build_ebay  # noqa: E402

FIX = ROOT / 'tests/fixtures'
PRODUCTS = json.loads((ROOT / 'assets/data/sealed.json').read_text(encoding='utf-8'))['products']


def fixture(name):
    return json.loads((FIX / name).read_text(encoding='utf-8'))


def setUpModule():
    build_ebay.load_mons()
    build_ebay.SET_NAMES[:] = sorted({build_ebay.phrase(p['s']) for p in PRODUCTS if p.get('s') and len(build_ebay.fold(p['s'])) >= 4})


def family_args(p):
    """common / rivals words of the product, computed as build_ebay.main() does."""
    key = lambda x: (x.get('g'), x.get('c'), re.sub(r'\s*\([^)]*\)', '', x['n']))
    sib = [x for x in PRODUCTS if key(x) == key(p)]
    if len(sib) < 2:
        return frozenset(), ()
    sets = [set(build_ebay.paren_words(x)) for x in sib]
    common = frozenset(set.intersection(*sets))
    rivals = tuple(sorted(set().union(*sets) - set(build_ebay.paren_words(p))))
    return common, rivals


def kept_prices(p, listings):
    """Prices kept by build_ebay.one() for these listings (fetch and ebay_mean replaced)."""
    items = [{'title': l['title'], 'price': l['price'], 'currency': l.get('currency', 'EUR'),
              'buying': l.get('buying', 'fixed')} for l in listings]
    seen = {}
    real_fetch, real_mean = build_ebay.fetch, build_ebay.ebay_mean
    build_ebay.fetch = lambda q: items
    build_ebay.ebay_mean = lambda prices, cm=None: seen.setdefault('prices', list(prices))
    try:
        build_ebay.one(p, *family_args(p))
    finally:
        build_ebay.fetch, build_ebay.ebay_mean = real_fetch, real_mean
    return seen.get('prices', [])


class SealedListings(unittest.TestCase):
    """Each listing alone, so that a failure names the exact title."""

    def test_listings(self):
        by_id = {p['id']: p for p in PRODUCTS}
        for case in fixture('sealed-listings.json')['cases']:
            p = by_id.get(case['id'])
            if p is None:   # product removed from the catalogue: skipped, never blocks the nightly prices
                print(f"\n  ignoré : produit {case['id']} absent du catalogue", file=sys.stderr)
                continue
            for l in case['listings']:
                want = l.get('py_keep', l.get('keep'))
                got = bool(kept_prices(p, [l]))
                known = l.get('known_issue') and l['known_issue'].get('side') in (None, 'py')
                with self.subTest(produit=p['n'], annonce=l['title']):
                    if known:
                        if got == want:
                            self.fail(f"Problème connu résolu, retirer known_issue : {l['title']}")
                        print(f"\n  à corriger (non bloquant) : {p['n']} / « {l['title']} » : {l['known_issue']['note']}", file=sys.stderr)
                        continue   # documented issue: reported in the fixture, not blocking
                    self.assertEqual(got, want, f"{'garder' if want else 'écarter'} « {l['title']} » ({l.get('why', '')})")

    def test_same_listing_counts_once(self):
        p = next((x for x in PRODUCTS if x['id'] == 704171), None)
        if p is None:
            self.skipTest('produit 704171 absent du catalogue')
        l = {'title': 'Bundle 30 ans Pokémon FR scellé', 'price': 59.9}
        self.assertEqual(kept_prices(p, [l, l, l]), [59.9])


class EbayMean(unittest.TestCase):
    def test_cases(self):
        for c in fixture('ebay-mean.json')['cases']:
            with self.subTest(c['label']):
                r = build_ebay.ebay_mean(c['prices'], c['cm'])
                if c['mean'] is None:
                    self.assertIsNone(r)
                else:
                    self.assertEqual(r, [c['mean'], c['n']])

    def test_rule_constants(self):
        # Owner's rule (12 Dec 2026): 3 listings at least, average of the 5 cheapest, gaps over 1.5x the median dropped.
        self.assertEqual((build_ebay.EST_MIN, build_ebay.EST_TAKE, build_ebay.OUTLIER), (3, 5, 1.5))


class MeCodes(unittest.TestCase):
    def test_codes(self):
        f = build_ebay.fold
        self.assertEqual(build_ebay.me_codes(f('ETB ME01 Méga')), {'1'})
        self.assertEqual(build_ebay.me_codes(f('Display ME-03')), {'3'})
        self.assertEqual(build_ebay.me_codes(f('ETB ME02.5 Héros')), {'2.5'})
        self.assertEqual(build_ebay.me_codes(f('ETB me 2,5')), {'2.5'})
        self.assertEqual(build_ebay.me_codes(f('ETB Méga-Évolution')), set())


if __name__ == '__main__':
    unittest.main()
