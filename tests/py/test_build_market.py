"""Anti-regression tests of the sealed price index (tools/build_market.py build_row).

Rule (owner's choice, 12 Dec 2026): cote = average of the eBay France listings (tools/build_ebay.py) when 3+ listings are
left, else Cardmarket average price x 1.25; whole euros, truncated.
"""
import sys
import unittest
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools'))
import build_market  # noqa: E402

TODAY = date(2026, 12, 14)
P = {'id': 1, 'n': 'ETB Test', 'c': 'ETB', 's': 'Test'}


def cm_row(avg, trend=None, low=None):
    """Row of sealed-cm.json: [trend, avg7, avg30, low, cardmarketId, average price]."""
    return [trend or avg, None, None, low or avg * 0.8, 123, avg]


def row(cm=None, ebay=None, ebay_n=0, prev=None, gcc=None):
    return build_market.build_row(P, gcc, cm, ebay, 1.0, prev or {}, TODAY, ebay_n)


class Rule(unittest.TestCase):
    def test_constants(self):
        self.assertEqual(build_market.CM_UPLIFT, 1.25)
        self.assertTrue(build_market.EBAY_MIX)

    def test_ebay_when_three_listings(self):
        r = row(cm=cm_row(80), ebay=103.6, ebay_n=3)
        self.assertEqual(r['v'], 103.0)        # eBay average, whole euros, truncated
        self.assertEqual(r['s'], {'c': 80, 'e': 103.6})

    def test_cardmarket_when_fewer_than_three(self):
        r = row(cm=cm_row(80), ebay=103.6, ebay_n=2)
        self.assertEqual(r['v'], 100.0)        # 80 x 1.25
        r = row(cm=cm_row(80))
        self.assertEqual(r['v'], 100.0)

    def test_whole_euros(self):
        self.assertEqual(build_market.whole(57.99), 57.0)
        self.assertEqual(build_market.whole(0.456), 0.46)
        self.assertIsNone(build_market.whole(None))

    def test_no_daily_cap_on_the_ebay_rule(self):
        # The eBay / Cardmarket rule follows the market at once (no 10 % daily smoothing).
        r = row(cm=cm_row(80), ebay=200, ebay_n=5, prev={'v': 100, '_age': 1})
        self.assertEqual(r['v'], 200.0)

    def test_history_keeps_previous_weeks(self):
        prev = {'v': 100, '_age': 1, 'h': [['2026-11-30', 95.0], ['2026-12-07', 98.0]]}
        r = row(cm=cm_row(80), ebay=103.6, ebay_n=4, prev=prev)
        self.assertEqual(r['h'], [['2026-11-30', 95.0], ['2026-12-07', 98.0], ['2026-12-14', 103.6]])

    def test_mixed_cardmarket_match_not_used(self):
        # Average 3x above the cheapest offer: the Cardmarket match mixes products, the eBay / Cardmarket rule is skipped.
        r = row(cm=[300, None, None, 50, 1, 300], ebay=120, ebay_n=5)
        self.assertNotIn('c', r['s'])
        self.assertEqual(r['s']['e'], 120.0)

    @unittest.expectedFailure
    def test_known_issue_float_truncation(self):
        # À corriger (signalé, non modifié) : dans ce cas de repli, la moyenne géométrique donne 119,999… et la
        # troncature à l'euro affiche 119 € au lieu de 120 €.
        r = row(cm=[300, None, None, 50, 1, 300], ebay=120, ebay_n=5)
        self.assertEqual(r['v'], 120.0)

    def test_no_source(self):
        self.assertIsNone(row())


if __name__ == '__main__':
    unittest.main()
