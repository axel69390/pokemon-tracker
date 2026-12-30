"""Tests of the weekly refresh of the GCC sales (tools/build_gcc.py)."""
import email.message
import sys
import unittest
import urllib.error
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools'))
import build_gcc as g  # noqa: E402

DAY = date(2026, 12, 31)
PRODUCTS = [{'id': i, 'n': f'Display Set{i:03d}', 's': f'Set{i:03d}', 'c': 'Display'} for i in range(70)]


def answer(price):
    return lambda q: [{'title': f'{q} FR', 'price': price, 'soldAt': '2026-12-30T10:00:00Z'}]


def http_429(after=None):
    h = email.message.Message()
    if after:
        h['Retry-After'] = after
    return urllib.error.HTTPError('u', 429, 'Too Many Requests', h, None)


class WeeklyRefresh(unittest.TestCase):
    def test_every_search_is_asked_once_a_week(self):
        data, seen = {}, {}
        for n in range(28):
            day = DAY + timedelta(days=n)

            def ask(q):
                seen.setdefault(q, []).append(day)
                return answer(100)(q)
            data, r = g.update(PRODUCTS, data, day, ask)
            self.assertLessEqual(r['done'], 20)
            self.assertEqual(data['built'], day.isoformat())
        self.assertEqual((len(seen), len(data['p'])), (70, 70))
        for days in seen.values():
            self.assertTrue(all((b - a).days >= 7 for a, b in zip(days, days[1:])))
            self.assertGreaterEqual(len(days), 3)

    def test_second_run_of_the_day_stays_within_the_share(self):
        data, r1 = g.update(PRODUCTS, {}, DAY, answer(100))
        _, r2 = g.update(PRODUCTS, data, DAY, answer(100))
        self.assertEqual((r1['done'], r2['done']), (20, 0))

    def test_refusal_stops_and_keeps_known_sales(self):
        old = {'built': '2026-12-23', 'v': 2, 'p': {str(i): ['old', [['2026-12-22', 50.0]]] for i in range(70)}}
        calls = []

        def ask(q):
            calls.append(q)
            if len(calls) > 3:
                raise g.Refused()
            return answer(100)(q)
        data, r = g.update(PRODUCTS, old, DAY, ask)
        self.assertEqual((len(calls), r['done'], r['refused'], len(data['p'])), (4, 3, True, 70))
        self.assertEqual(sum(row[0] == 'old' for row in data['p'].values()), 67)

    def test_total_refusal_leaves_the_date_behind(self):
        old = {'built': '2026-12-23', 'v': 2, 'p': {'1': ['old', [['2026-12-22', 50.0]]]}}
        data, _ = g.update(PRODUCTS, old, DAY, mock.Mock(side_effect=g.Refused()))
        self.assertEqual((data['built'], data['p']), ('2026-12-23', old['p']))

    def test_answer_without_match_removes_the_row_and_error_keeps_it(self):
        old = {'built': '2026-12-23', 'v': 2, 'p': {'1': ['old', []], '2': ['old', []], '999': ['gone', []]}}
        data, _ = g.update(PRODUCTS, old, DAY, lambda q: [] if q == 'display Set001' else None)
        self.assertEqual(set(data['p']), {'2'})

    def test_late_searches_are_reported(self):
        old = {'v': 2, 'p': {}, 'q': {'display Set001': '2026-12-10', 'display Set002': '2026-12-20'}}
        _, r = g.update(PRODUCTS, old, DAY, mock.Mock(side_effect=g.Refused()))
        self.assertEqual(r['late'], 1)


class Request(unittest.TestCase):
    def test_429_waits_as_told_then_gives_up(self):
        with mock.patch.object(g.urllib.request, 'urlopen', side_effect=[http_429('17'), http_429(), http_429()]), \
                mock.patch.object(g.time, 'sleep') as sleep:
            with self.assertRaises(g.Refused):
                g.get('https://example.invalid')
        self.assertEqual([c.args[0] for c in sleep.call_args_list], [17, 30])

    def test_incomplete_answer_is_not_used(self):
        page1 = {'results': [{'price': 10, 'item': {'title': 't'}}], 'info': {'nextPage': 2}}
        with mock.patch.object(g, 'get', side_effect=[page1, None]), mock.patch.object(g.time, 'sleep'):
            self.assertIsNone(g.sales_for('q'))


if __name__ == '__main__':
    unittest.main()
