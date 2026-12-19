"""Tests of the nightly quality check (tools/check_prices.py)."""
import sys
import unittest
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools'))
import check_prices as cp  # noqa: E402

TODAY = date(2026, 12, 14)


def files(n=100, built='2026-12-14', v=lambda i: 100.0, market_built=None):
    market = {'built': market_built or built, 'p': {str(i): {'v': v(i)} for i in range(n)}}
    return {
        'sealed.json': {'built': built, 'products': [{'id': i, 'n': f'Produit {i}'} for i in range(200)]},
        'sealed-cm.json': {'built': built, 'p': {str(i): [] for i in range(150)}},
        'sealed-gcc.json': {'built': built, 'p': {str(i): [] for i in range(50)}},
        'sealed-ebay.json': {'built': built, 'p': {str(i): [] for i in range(80)}},
        'sealed-market.json': market,
    }


def run(new, prev, accept=False):
    return cp.analyse(new, prev, {}, TODAY, accept)


class Check(unittest.TestCase):
    def test_all_normal(self):
        r = run(files(), files(built='2026-12-13'))
        self.assertEqual((r['status'], r['restore']), ('ok', False))

    def test_coverage_drop_blocks(self):
        r = run(files(n=94), files(n=100, built='2026-12-13'))
        self.assertEqual((r['status'], r['restore']), ('critical', True))

    def test_small_coverage_drop_passes(self):
        r = run(files(n=96), files(n=100, built='2026-12-13'))
        self.assertEqual((r['status'], r['restore']), ('ok', False))

    def test_accept_reports_without_blocking(self):
        r = run(files(n=50), files(n=100, built='2026-12-13'), accept=True)
        self.assertEqual((r['status'], r['restore']), ('warning', False))

    def test_a_few_big_moves_are_listed(self):
        r = run(files(v=lambda i: 200.0 if i < 3 else 100.0), files(built='2026-12-13'))
        self.assertEqual((r['status'], r['restore']), ('warning', False))
        self.assertTrue(any('+100' in line for line in r['md']))

    def test_mass_moves_block(self):
        r = run(files(v=lambda i: 50.0 if i < 20 else 100.0), files(built='2026-12-13'))
        self.assertEqual((r['status'], r['restore']), ('critical', True))

    def test_stale_source_is_an_alert(self):
        new = files()
        new['sealed-gcc.json']['built'] = '2026-12-12'   # GCC failed two nights: its file was not rebuilt
        r = run(new, files(built='2026-12-13'))
        self.assertEqual((r['status'], r['restore']), ('alert', False))

    def test_source_one_day_old_is_fine(self):
        new = files()
        new['sealed-ebay.json']['built'] = '2026-12-13'
        self.assertEqual(run(new, files(built='2026-12-13'))['status'], 'ok')

    def test_source_rows_drop_is_listed(self):
        new = files()
        new['sealed-ebay.json']['p'] = {str(i): [] for i in range(40)}
        self.assertEqual(run(new, files(built='2026-12-13'))['status'], 'warning')

    def test_first_run_without_previous_files(self):
        r = run(files(), {f: None for f in cp.SOURCES})
        self.assertEqual((r['status'], r['restore']), ('ok', False))


if __name__ == '__main__':
    unittest.main()
