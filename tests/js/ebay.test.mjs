// Anti-regression tests of the eBay listing filter and cote of the app (assets/js/ebay.js).
// Run: node --test tests/js/   (no dependency). Cases live in tests/fixtures/*.json, shared with the Python tests.
// Network is never used: fetch is replaced by the listings of each case and the local sealed catalogue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ROOT = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const json = (p) => JSON.parse(read(p));

const sealedFile = json('assets/data/sealed.json');
let listings = [];   // what the fake eBay proxy answers to every search of the current case
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('assets/data/sealed.json')) return { ok: true, json: async () => sealedFile };
  if (u.includes('ebay-proxy')) return { ok: true, json: async () => ({ items: listings }) };
  throw new Error('Unexpected fetch in a test: ' + u);
};

const ebay = await import(new URL('assets/js/ebay.js', ROOT).href);
const item = (l) => ({ title: l.title, price: l.price, currency: l.currency || 'EUR', buying: l.buying || 'fixed' });
const known = (l, side) => l.known_issue && (!l.known_issue.side || l.known_issue.side === side);
// One test per listing, so that a failure names the exact title. A known issue is a "todo" test: reported, not blocking.
async function checkCase(t, c, a, kind, side) {
  listings = c.listings.map(item);
  const res = await ebay.ebayListings(a, kind);
  const kept = new Set(res.items.map((x) => x.title + '|' + x.price + '|' + x.currency));
  const seen = new Map();
  for (const l of c.listings) {
    const key = l.title + '|' + l.price + '|' + (l.currency || 'EUR');
    const first = !seen.has(key);
    seen.set(key, true);
    const want = (side === 'js' && 'js_keep' in l) ? l.js_keep : l.keep;
    // A duplicated listing is kept once: its second copy is the one expected to be dropped.
    const got = first ? kept.has(key) : res.items.filter((x) => x.title + '|' + x.price + '|' + x.currency === key).length > 1;
    const name = `${want ? 'garde' : 'écarte'} « ${l.title} »${l.why ? ' (' + l.why + ')' : ''}`;
    const opts = known(l, side) ? { todo: l.known_issue.note } : {};
    await t.test(name, opts, () => assert.equal(got, want));
    if (want && got && 'fixed' in l) {
      await t.test(`« ${l.title} » ${l.fixed ? 'compte' : 'ne compte pas'} dans la cote`, () => assert.equal(res.fixed.includes(l.price), l.fixed));
    }
  }
}

test('Cartes : tri des annonces eBay (app)', async (t) => {
  for (const c of json('tests/fixtures/card-listings.json').cases) {
    await t.test(c.label, (tt) => checkCase(tt, c, c.card, 'card', 'js'));
  }
});

test('Scellés : tri des annonces eBay (app)', async (t) => {
  const byId = new Map(sealedFile.products.map((p) => [p.id, p]));
  for (const c of json('tests/fixtures/sealed-listings.json').cases) {
    const p = byId.get(c.id);
    // A product removed from the catalogue skips its case instead of blocking the nightly prices.
    if (!p) { await t.test(c.label, { skip: `produit ${c.id} absent du catalogue` }, () => {}); continue; }
    await t.test(c.label, (tt) => checkCase(tt, c, { name: p.n, set: p.s, category: p.c, tcgplayerId: p.id, lang: 'fr' }, 'item', 'js'));
  }
});

test('Cote : moyenne des 5 annonces les moins chères (ebayMean)', async (t) => {
  for (const c of json('tests/fixtures/ebay-mean.json').cases) {
    await t.test(c.label, () => {
      const r = ebay.ebayMean(c.prices, c.cm ?? undefined);
      assert.equal(r.mean, c.mean);
      assert.equal(r.n, c.n);
    });
  }
});

test('Cote : constantes de la règle du 12/12', () => {
  assert.equal(ebay.EST_MIN_VALUE, 3);
  assert.equal(ebay.EST_TAKE, 5);
  assert.equal(ebay.CM_FALLBACK, 1.25);
});

test('Cote carte FR (frCote) : eBay, sinon Cardmarket x 1,25', () => {
  assert.deepEqual(ebay.frCote([100, 102, 98, 105, 95], 90), { v: 100, n: 5, src: 'ebay', ebay: 100 });
  assert.deepEqual(ebay.frCote([100, 102], 80), { v: 100, n: 2, src: 'cm' });
  assert.equal(ebay.frCote([], null), null);
  assert.equal(ebay.frCote(undefined, 0), null);
});

test('Éditions : réimpressions 30 ans / Célébrations (sameEdition)', () => {
  const orig = { name: 'Metalosse', tcgdexId: 'ex14-11', set: 'EX Gardiens de Cristal' };
  const r30 = { name: 'Metalosse', tcgdexId: '30th-c-11' };
  const r25 = { name: 'Metalosse', tcgdexId: 'cel25cc-11' };
  const promo = { name: 'Mentali-ex', tcgdexId: 'mep-108' };
  assert.equal(ebay.sameEdition(orig, 'Metalosse 11/113 holo'), true);
  assert.equal(ebay.sameEdition(orig, 'Metalosse 11/113 30 ans'), false);
  assert.equal(ebay.sameEdition(orig, 'Metalosse 11/113 Celebrations'), false);
  assert.equal(ebay.sameEdition(r30, 'Metalosse 30ème anniversaire'), true);
  assert.equal(ebay.sameEdition(r30, 'Metalosse 25 ans'), false);
  assert.equal(ebay.sameEdition(r30, 'Metalosse 11/113'), false);
  assert.equal(ebay.sameEdition(r25, 'Metalosse Célébrations 25 ans'), true);
  assert.equal(ebay.sameEdition(r25, 'Metalosse 30 ans'), false);
  assert.equal(ebay.sameEdition(promo, 'Mentali ex 108 coffret 30 ans'), true);
});

// Owner's rule (12 Dec 2026): the values of the Base Set 1st edition cards are NEVER touched by the app. store.js needs a
// browser to load, so its isBase1First is read from the source and checked alone.
test('Set de base 1re édition : reconnu, donc jamais touché (isBase1First)', () => {
  const src = read('assets/js/store.js');
  const m = src.match(/export const isBase1First = ([\s\S]*?\n[^\n]*?);\n/);
  assert.ok(m, 'isBase1First introuvable dans store.js');
  const isBase1First = new Function(`return ${m[1]}`)();
  assert.equal(isBase1First({ tcgdexId: 'base1-4', variant: '1re édition' }), true);
  assert.equal(isBase1First({ tcgdexId: 'base1-4', variant: '1ère édition' }), true);
  assert.equal(isBase1First({ tcgdexId: 'base1-4', tcgdexVariant: 'firstEdition' }), true);
  assert.equal(isBase1First({ set: 'Set de base', variant: '1st edition' }), true);
  assert.equal(isBase1First({ tcgdexId: 'base1-4', variant: 'normal' }), false);
  assert.equal(isBase1First({ tcgdexId: 'base2-4', variant: '1re édition' }), false);
  assert.equal(isBase1First(null), false);
  // Every update path of the cotes must skip these cards.
  for (const guard of ['!isBase1First(c) && isFrRaw(c)', "c.tcgdexId && !isBase1First(c)", 'if (isBase1First(c)) return;']) {
    assert.ok(src.includes(guard), `store.js ne contient plus la protection « ${guard} »`);
  }
});

