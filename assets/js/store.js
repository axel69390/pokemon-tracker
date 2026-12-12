// Collection state, persistence (device or personal server) and portfolio maths.
import { settings } from './settings.js?v=2.4.10-202612120257';
import { IS_STORE, asset } from './edition.js?v=2.4.10-202612120257';
import { server, ServerError, getCard, priceVariants, classicImage, promoImage, cmCote, CM_SRC } from './api.js?v=2.4.10-202612120257';
import { today, uid, toast, debounce } from './ui.js?v=2.4.10-202612120257';
import { hasAccess } from './billing.js?v=2.4.10-202612120257';
import { ebayListings, frCote } from './ebay.js?v=2.4.10-202612120257';
import { take, put } from './db.js?v=2.4.10-202612120257';

// Each edition keeps its own data, even in the same browser.
const NS = IS_STORE ? 'cv' : 'pdx';
const CACHE_KEY = NS + '.cache';
const LOCAL_KEY = NS + '.local';
const EMPTY = () => ({ rev: 0, cards: [], items: [], sales: [], sets: [], history: [] });

let state = EMPTY();
let status = { loading: true, online: false, saving: false, error: null };
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn(state, status));

export const store = {
  get: () => state,
  status: () => status,
  on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
};

/* ---------- Maths ---------- */
const n = (v) => (v == null || v === '' || !isFinite(+v) ? 0 : +v);
export const qtyOf = (a) => Math.max(1, n(a.qty) || 1);
export const costOf = (a) => n(a.buyPrice) * qtyOf(a) + n(a.gradingCost);
export const unitCost = (a) => costOf(a) / qtyOf(a);
export const hasValue = (a) => a.value != null && a.value !== '' && isFinite(+a.value);
export const unitValue = (a) => (hasValue(a) ? +a.value : unitCost(a));
export const worthOf = (a) => unitValue(a) * qtyOf(a);
export const gainOf = (a) => worthOf(a) - costOf(a);
export const gainPct = (a) => (costOf(a) > 0 ? (gainOf(a) / costOf(a)) * 100 : null);

export function totals(list) {
  const t = { value: 0, cost: 0, count: 0, lines: list.length };
  list.forEach((a) => { t.value += worthOf(a); t.cost += costOf(a); t.count += qtyOf(a); });
  t.gain = t.value - t.cost;
  t.pct = t.cost > 0 ? (t.gain / t.cost) * 100 : null;
  return t;
}

export function portfolio() {
  const cards = totals(state.cards);
  const items = totals(state.items);
  const value = cards.value + items.value;
  const cost = cards.cost + items.cost;
  return { cards, items, value, cost, gain: value - cost, pct: cost > 0 ? ((value - cost) / cost) * 100 : null };
}

export function salesSummary(kind) {
  const list = state.sales.filter((s) => s.kind === kind);
  const revenue = list.reduce((s, x) => s + saleRevenue(x), 0);
  const pnl = list.reduce((s, x) => s + salePnl(x), 0);
  return { list, count: list.length, revenue, pnl };
}
export const saleRevenue = (s) => n(s.sellPrice) * n(s.qty) - n(s.fees);
export const salePnl = (s) => saleRevenue(s) - n(s.cost);

// Value of an asset at a given date, from its price log (falls back to purchase cost).
function unitValueAt(a, date) {
  const log = (a.priceLog || []).filter((p) => p.d <= date && p.v != null);
  return log.length ? +log[log.length - 1].v : null;
}

export function monthPerformers() {
  const d = new Date();
  const monthStart = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  const out = [];
  [...state.cards.map((a) => ['card', a]), ...state.items.map((a) => ['item', a])].forEach(([kind, a]) => {
    if (!hasValue(a)) return;
    const acquired = a.buyDate || a.addedAt || '0000';
    // Reference = value just before the 1st of the month; purchase cost if bought this month.
    const ref = acquired >= monthStart ? unitCost(a) : (unitValueAt(a, monthStart.slice(0, 8) + '00') ?? firstLogged(a));
    if (ref == null) return;
    const delta = (unitValue(a) - ref) * qtyOf(a);
    const pctv = ref > 0 ? ((unitValue(a) - ref) / ref) * 100 : null;
    if (Math.abs(delta) < 0.005) return;
    out.push({ kind, a, delta, pct: pctv });
  });
  return out;
}
function firstLogged(a) {
  const log = (a.priceLog || []).filter((p) => p.v != null);
  return log.length ? +log[0].v : unitCost(a);
}

// Chart series: recorded portfolio value by day + invested amount rebuilt from purchase dates.
export function series() {
  const hist = (state.history || []).map((h) => ({ d: h.d, value: h.value, invested: h.invested }));
  const buys = [...state.cards, ...state.items]
    .map((a) => ({ d: (a.buyDate || a.addedAt || today()).slice(0, 10), c: costOf(a) }))
    .sort((x, y) => (x.d < y.d ? -1 : 1));
  const investedAt = (date) => buys.reduce((s, b) => (b.d <= date ? s + b.c : s), 0);
  const days = new Set([...hist.map((h) => h.d), ...buys.map((b) => b.d), today()]);
  const byDay = new Map(hist.map((h) => [h.d, h]));
  const p = portfolio();
  return [...days].sort().map((d) => ({
    d,
    invested: d === today() ? p.cost : investedAt(d),
    value: d === today() ? p.value : byDay.has(d) ? byDay.get(d).value : null,
  }));
}

/* ---------- Persistence ---------- */
// Saved in IndexedDB (db.js). Nothing is written before the data of the current mode has been read: a save made
// while the collection is still loading would overwrite it with an empty one.
let loadedKey = null;
function writeCache() {
  const key = settings.isServer() ? CACHE_KEY : LOCAL_KEY;
  if (loadedKey !== key) return;
  const local = !settings.isServer();
  put(key, state).catch(() => {
    if (local) toast('Stockage de l’appareil plein : passez en mode serveur ou exportez vos données', { error: true, ms: 5000 });
  });
}
async function readLocal(key) {
  try { return (await take(key)).value; } catch { return null; }
}

// Local mode keeps its own daily history (the server does this itself).
function localSnapshot() {
  const p = portfolio();
  const point = { d: today(), value: +p.value.toFixed(2), invested: +p.cost.toFixed(2),
    cardsValue: +p.cards.value.toFixed(2), itemsValue: +p.items.value.toFixed(2) };
  const h = state.history || (state.history = []);
  if (h.length && h[h.length - 1].d === point.d) h[h.length - 1] = point; else h.push(point);
}

// The app's own price run is not saved on the personal server (which no longer runs its night job): kept on the
// device and shown when it is newer, otherwise every reload from the server brought back "jamais" or an old date.
const RUN_KEY = NS + '.lastPriceRun';
function setPriceRun(run) {
  state.priceRun = run;
  try { localStorage.setItem(RUN_KEY, JSON.stringify(run)); } catch { /* private mode */ }
}
function keepLocalRun() {
  let mine = null;
  try { mine = JSON.parse(localStorage.getItem(RUN_KEY) || 'null'); } catch { /* private mode */ }
  if (mine && mine.at && (!state.priceRun || !state.priceRun.at || mine.at > state.priceRun.at)) state.priceRun = mine;
}

export async function load() {
  status = { ...status, loading: true, error: null };
  if (!settings.isServer()) {
    // Already read: the copy in memory is the latest (a save may still be on its way to IndexedDB).
    if (loadedKey === LOCAL_KEY) { status = { ...status, loading: false }; emit(); return; }
    state = { ...EMPTY(), ...((await readLocal(LOCAL_KEY)) || {}) };
    loadedKey = LOCAL_KEY;
    status = { loading: false, online: false, saving: false, error: null, local: true };
    emit();
    return;
  }
  const cached = await readLocal(CACHE_KEY);
  loadedKey = CACHE_KEY;
  if (cached) { state = { ...EMPTY(), ...cached }; emit(); }
  try {
    state = { ...EMPTY(), ...(await server.load()) };
    keepLocalRun();
    status = { loading: false, online: true, saving: false, error: null };
    writeCache();
  } catch (e) {
    status = { loading: false, online: false, saving: false, error: e.message };
    if (!cached) toast(e.message, { error: true });
  }
  emit();
}

let saving = null;
let dirty = false;
async function pushToServer() {
  if (saving) { dirty = true; return saving; }
  saving = (async () => {
    status = { ...status, saving: true }; emit();
    try {
      const res = await server.save({ rev: state.rev, cards: state.cards, items: state.items, sales: state.sales, sets: state.sets });
      state.rev = res.rev;
      state.history = res.history || state.history;
      status = { ...status, online: true, error: null };
      writeCache();
    } catch (e) {
      if (e instanceof ServerError && e.status === 409 && e.data && e.data.data) {
        state = { ...EMPTY(), ...e.data.data };
        writeCache();
        toast('Collection modifiée depuis un autre appareil : données rechargées', { error: true, ms: 4500 });
      } else {
        status = { ...status, online: false, error: e.message };
        toast('Enregistrement impossible : ' + e.message, { error: true, ms: 4500 });
      }
    } finally {
      status = { ...status, saving: false };
      saving = null;
      emit();
      if (dirty) { dirty = false; pushToServer(); }
    }
  })();
  return saving;
}
const pushSoon = debounce(pushToServer, 350);

function commit() {
  if (settings.isServer()) { writeCache(); pushSoon(); } else { localSnapshot(); writeCache(); }
  emit();
}

/* ---------- Photos ---------- */
export async function savePhoto(dataUrl) {
  if (!settings.isServer()) return dataUrl;           // stored inline on this device
  const id = uid('p');
  await server.uploadPhoto(id, dataUrl);
  return id;
}
export const photoUrl = (p) => (!p ? null : p.startsWith('data:') || p.startsWith('http') ? p : server.photoUrl(p));
// Items added before hand-made products had their own picture point at a TCGplayer image that does not exist.
const handMade = (u) => {
  // Half display added before it had a picture of its own: its stored image points to a file that never existed.
  if (/assets\/img\/sealed\/9000010\.jpg/.test(u || '')) return 'https://tcgplayer-cdn.tcgplayer.com/product/712095_400w.jpg';
  const m = /tcgplayer-cdn\.tcgplayer\.com\/product\/(9\d{6})_\d+w\.jpg$/.exec(u || '');
  return m ? asset(`assets/img/sealed/${m[1]}.jpg`) : u;
};
const thumbUrl = (u) => (u && u.includes('assets.tcgdex.net') ? u.replace(/\/high\.webp$/, '/low.webp') : u);
export const imageOf = (a, { thumb = false } = {}) => photoUrl(a.photo) || handMade(thumb ? thumbUrl(a.image || classicImage(a.tcgdexId) || promoImage(a.tcgdexId)) : a.image || classicImage(a.tcgdexId) || promoImage(a.tcgdexId)) || null;
export const officialImage = (a, { thumb = false } = {}) => handMade(thumb ? thumbUrl(a.image || classicImage(a.tcgdexId) || promoImage(a.tcgdexId)) : a.image || classicImage(a.tcgdexId) || promoImage(a.tcgdexId)) || null;

/* ---------- Mutations ---------- */
const listOf = (kind) => (kind === 'card' ? state.cards : state.items);
export const find = (kind, id) => listOf(kind).find((a) => a.id === id);

function logValue(a, v) {
  if (v == null || v === '' || !isFinite(+v)) return;
  a.priceLog = (a.priceLog || []).filter((p) => p.d !== today());
  a.priceLog.push({ d: today(), v: +v });
  a.valueUpdatedAt = today();
}

export function addAsset(kind, data) {
  const a = { ...data, id: uid(kind === 'card' ? 'c' : 'i'), addedAt: today(), priceLog: [] };
  if (hasValue(a)) logValue(a, a.value);
  listOf(kind).unshift(a);
  commit();
  return a;
}

export function updateAsset(kind, id, patch) {
  const a = find(kind, id);
  if (!a) return null;
  const valueChanged = 'value' in patch && String(patch.value ?? '') !== String(a.value ?? '');
  const oldPhoto = a.photo;
  Object.assign(a, patch);
  if (valueChanged) logValue(a, a.value);
  if (oldPhoto && oldPhoto !== a.photo && settings.isServer() && !oldPhoto.startsWith('data:')) server.deletePhoto(oldPhoto);
  commit();
  return a;
}

export function removeAsset(kind, id) {
  const list = listOf(kind);
  const i = list.findIndex((a) => a.id === id);
  if (i < 0) return;
  const [a] = list.splice(i, 1);
  if (a.photo && settings.isServer() && !a.photo.startsWith('data:') && !state.sales.some((s) => s.photo === a.photo)) server.deletePhoto(a.photo);
  commit();
}

export function sellAsset(kind, id, { qty, sellPrice, fees, date, platform }) {
  const a = find(kind, id);
  if (!a) return;
  const q = Math.min(qtyOf(a), Math.max(1, n(qty)));
  const cost = unitCost(a) * q;
  state.sales.unshift({
    id: uid('s'), kind, assetId: a.id, qty: q, sellPrice: n(sellPrice), fees: n(fees), cost: +cost.toFixed(2),
    date: date || today(), platform: platform || '',
    name: a.name, set: a.set || '', num: a.num || '', lang: a.lang, category: a.category || '',
    grader: a.grader || '', grade: a.grade || '', image: a.image || null, photo: a.photo || null,
  });
  if (q >= qtyOf(a)) {
    listOf(kind).splice(listOf(kind).indexOf(a), 1);
  } else {
    // Grading cost follows the remaining copies proportionally.
    a.gradingCost = +(n(a.gradingCost) * (1 - q / qtyOf(a))).toFixed(2);
    a.qty = qtyOf(a) - q;
  }
  commit();
}

export function deleteSale(id) {
  state.sales = state.sales.filter((s) => s.id !== id);
  commit();
}

/* ---------- Automatic prices ----------
   Stored modes: 'fr' (Cote France: French copies listed on eBay France), 'cm' (Cardmarket cote), 'auto', 'manual'.
   priceModeOf() returns 'fr', 'auto' (Cardmarket, or GCC for a graded card) or 'manual'.
   A French raw card linked to the catalogue follows the Cote France: by default for recent sets, on request for
   vintage ones, unless the user picked Cardmarket ('cm') or manual. Cardmarket's price guide mixes every language
   and French copies sell higher (Noctali-ex MEP 110: 89 € on the guide, French offers from 110 €). */
const MODERN = /^(me\d|me0|mep|30th|sv|swsh|sm\d|sm1|smp|xy|bw|svp)/i;
// Owner's rule (12 Dec 2026): the values of the Base Set 1st edition cards are never touched by the app (no
// automatic cote, not switched by « Tout remettre en cote automatique »); everything else follows the automatic cote.
export const isBase1First = (a) => !!a && (/^base1-/.test(a.tcgdexId || '') || /^(set de base|base set|base)$/i.test(String(a.set || '').trim()))
  && /1(re|ère|st)?\s*[ée]d|edition ?1|1st|first/i.test(`${a.variant || ''} ${a.tcgdexVariant || ''}`);
export const isFrRaw = (a) => (!a.grader || a.grader === 'raw') && a.lang === 'fr' && !!a.tcgdexId;
export function priceModeOf(kind, a) {
  if (kind !== 'card') return a.priceMode === 'cm' ? 'auto' : a.priceMode || 'manual';
  const modern = !!a.tcgdexId && MODERN.test(a.tcgdexId);
  const graded = a.grader && a.grader !== 'raw';
  if (a.priceMode === 'manual') return 'manual';
  if (a.priceMode === 'cm') return 'auto';
  if (isFrRaw(a)) {
    if (a.priceMode === 'fr' || modern) return 'fr';
    return a.priceMode === 'auto' ? 'auto' : 'manual';
  }
  if (a.priceMode === 'fr') return graded ? 'auto' : modern ? 'auto' : 'manual';
  if (a.priceMode) return a.priceMode;
  if (graded) return 'auto';
  return a.tcgdexId && (!a.tcgLang || a.tcgLang === 'fr') && modern ? 'auto' : 'manual';
}
export const pendingPrices = () => state.cards.filter((c) => c.pendingValue);

// Cote of the French raw cards (owner's choice, 12 Dec 2026, ebay.js frCote): average of the French eBay listings of
// the exact card, big gaps dropped, the 5 cheapest ones; fewer than 3 listings: Cardmarket x 1.25. Whole euros, truncated.
const FR_SRC = (count) => `Moyenne eBay France · ${count} annonces`;
const isFrSrc = (s) => /eBay France/.test(String(s || ''));
const isCurrentFrSrc = (s) => /^Moyenne eBay France/.test(String(s || ''));
// Every French raw card in an automatic mode follows this rule.
const ebayPriced = (c) => !!c && !isBase1First(c) && isFrRaw(c) && ['fr', 'auto'].includes(priceModeOf('card', c));
// Cardmarket base of a card, kept by the daily Cardmarket update (30-day average, the median cote when it is missing).
const cmBaseOf = (c) => (c.market && c.market.src === 'Cardmarket' ? (c.market.base > 0 ? c.market.base : c.market.d30 > 0 ? c.market.d30 : null) : null);
function applyFr(c, fixed) {
  if (!ebayPriced(c) || !Array.isArray(fixed)) return false;
  const r = frCote(fixed, cmBaseOf(c));
  if (!r) return false;
  const v = r.v >= 1 ? Math.floor(r.v) : Math.round(r.v * 100) / 100;
  const src = r.src === 'cm' ? CM_SRC : FR_SRC(r.n);
  if (+c.value === v && c.valueSource === src) return false;
  delete c.pendingValue;
  if (+c.value !== v) logValue(c, v);
  c.value = v;
  c.valueSource = src;
  return true;
}
export function setFrValue(id, fixed) {
  if (!FR_FROM_EBAY) return;
  const c = find('card', id);
  // Detail sheet: wait for the Cardmarket base (a card just added may not have it yet), otherwise the cote would be
  // eBay alone, without the Cardmarket average nor the band; the daily run covers cards Cardmarket does not price.
  if (!c || cmBaseOf(c) == null) return;
  if (applyFr(c, fixed)) commit();
}

// Every card in Cote France mode, once a day (at the first opening of the app that day).
const FR_RUN_KEY = NS + '.frPriceRun.low5';   // renamed with each change of rule (12 Dec 2026) so it applies at once
const FR_FROM_EBAY = true;   // false: every card on Cardmarket x CM_UPLIFT only
let frRunning = null;
export async function refreshFrPrices({ force = false, only = null } = {}) {
  if (!FR_FROM_EBAY) return null;
  if (frRunning || !hasAccess()) return frRunning;
  const day = today();
  if (!force && !only) { try { if (localStorage.getItem(FR_RUN_KEY) === day) return null; } catch { /* private mode */ } }
  frRunning = (async () => {
    const cards = state.cards.filter((c) => ebayPriced(c) && (!only || only.includes(c.id)));
    let updated = 0, errors = 0;
    for (let i = 0; i < cards.length; i += 3) {
      await Promise.all(cards.slice(i, i + 3).map(async (c) => {
        try {
          const r = await ebayListings(c, 'card');
          if (applyFr(find('card', c.id), r.fixed)) updated++;
        } catch {
          errors++;
          // eBay unavailable (proxy down, daily quota reached): a cote left by an older rule (« Cardmarket + eBay
          // France », before 12 Dec 2026) must not stay; it falls back to Cardmarket x 1.25 until eBay answers again.
          const cc = find('card', c.id);
          if (cc && isFrSrc(cc.valueSource) && !isCurrentFrSrc(cc.valueSource) && applyFr(cc, [])) updated++;
        }
      }));
    }
    // A run that mostly failed (proxy down, quota reached) is tried again at the next opening.
    if (!only && (!cards.length || errors < cards.length / 2)) { try { localStorage.setItem(FR_RUN_KEY, day); } catch { /* private mode */ } }
    if (updated) commit();
    return { updated, errors };
  })();
  try { return await frRunning; } finally { frRunning = null; }
}

export async function refreshPrices() {
  const before = state.priceRun && state.priceRun.at;
  await server.refreshPrices();
  // The server needs about a minute; poll until its run is recorded.
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 10000));
    try {
      const fresh = await server.load();
      if (fresh.priceRun && fresh.priceRun.at !== before) { state = { ...EMPTY(), ...fresh }; writeCache(); emit(); return fresh.priceRun; }
    } catch { /* retry */ }
  }
  throw new Error('La mise à jour prend plus de temps que prévu');
}

/* ---------- Invest watchlist ---------- */
export const watched = () => [...state.cards.map((a) => ['card', a]), ...state.items.map((a) => ['item', a])].filter(([, a]) => a.watch && a.watch.on);
export function setWatch(kind, id, patch) {
  const a = find(kind, id);
  if (!a) return;
  a.watch = { on: true, since: today(), target: null, ...(a.watch || {}), ...patch };
  commit();
}

/* ---------- Tracked sets (master sets, collections) ---------- */
export function setProgress(set) {
  const owned = new Map();
  state.cards.forEach((c) => { if (c.tcgdexId && set.cards.includes(c.tcgdexId)) owned.set(c.tcgdexId, [...(owned.get(c.tcgdexId) || []), c]); });
  const list = [...owned.values()].flat();
  return { owned, count: owned.size, total: set.cards.length, cost: list.reduce((s, c) => s + costOf(c), 0), value: list.reduce((s, c) => s + worthOf(c), 0) };
}
export function addSet(data) {
  const s = { ...data, id: uid('m'), addedAt: today() };
  state.sets.push(s);
  commit();
  return s;
}
export function removeSet(id) {
  state.sets = state.sets.filter((s) => s.id !== id);
  commit();
}

/* ---------- On-device price updates (no personal server) ----------
   Same rules as the server's nightly job, Cardmarket only (GCC and TCGplayer are not reachable from a
   browser): once a day, every card linked to the catalogue gets its day / 30-day average and trend; cards in
   automatic mode take the trend as their value (swings > 40 % are proposed for review instead). */
// Cardmarket cote x 1.25 (test asked by the owner, Dec 2026). 1 = off.
const CM_UPLIFT = 1.25;   // fallback of the French cards (ebay.js CM_FALLBACK) and rule of the other raw cards
const LOCAL_RUN_KEY = NS + '.localPriceRun.mix5';   // renamed with CM_UPLIFT (Dec 2026) so the test applies at once
export async function refreshLocalPrices({ force = false, only = null, holdFr = false } = {}) {
  if (!hasAccess()) return null;
  let vm = null;
  try { vm = localStorage.getItem(NS + '.vintageManual'); } catch { /* private mode */ }
  if (!vm && state.cards.length) {
    // One-off: vintage cards switched to the average price on 24 Oct 2026 (end of Cote France) go back to manual.
    state.cards.forEach((c) => {
      if (c.tcgdexId && !MODERN.test(c.tcgdexId) && (!c.grader || c.grader === 'raw') && c.priceMode === 'auto'
        && c.valueSource === 'Cardmarket · prix moyen') c.priceMode = 'manual';
    });
    try { localStorage.setItem(NS + '.vintageManual', '1'); } catch { /* private mode */ }
    commit();
  }
  const day = today();
  let last = null;
  try { last = localStorage.getItem(LOCAL_RUN_KEY); } catch { /* private mode */ }
  if (!only && !force && last === day) return null;
  // Raw cards only: Cardmarket prices are for ungraded cards (graded cards keep their GCC price).
  const cards = state.cards.filter((c) => c.tcgdexId && !isBase1First(c) && (!c.grader || c.grader === 'raw') && (!only || only.includes(c.id)));
  if (!cards.length) {
    if (only) return null;
    // No card for Cardmarket (sealed products or graded cards only): still record the run, otherwise the home
    // screen says "Cotes mises à jour : jamais" for ever although the sealed cotes do update.
    setPriceRun({ at: new Date().toISOString(), updated: 0, pending: 0, skipped: 0, errors: 0, local: true });
    try { localStorage.setItem(LOCAL_RUN_KEY, day); } catch { /* private mode */ }
    commit();
    return state.priceRun;
  }
  const res = {};
  let errors = 0;
  for (let i = 0; i < cards.length; i += 4) {
    await Promise.all(cards.slice(i, i + 4).map(async (c) => {
      try {
        const card = await getCard(c.tcgLang || 'fr', c.tcgdexId);
        const vars = card.variants_detailed || [];
        let v = c.tcgdexVariant ? vars.find((x) => x.variantId === c.tcgdexVariant) : null;
        if (!v && /1(re|ère|st)?\s*[ée]d/i.test(c.variant || '')) v = vars.find((x) => (x.stamp || []).some((st) => /1re|1st|1ère/i.test(st)));
        const cm = (v && v.pricing && v.pricing.cardmarket) || (card.pricing && card.pricing.cardmarket);
        if (cm) res[c.id] = cm;
      } catch { errors++; }
    }));
  }
  const r2 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100);
  const whole = (v) => (v == null ? null : v >= 1 ? Math.floor(v) : v);   // cote in whole euros, truncated (never overstated)
  const minus = (n) => { const d = new Date(Date.now() - n * 864e5); return d.toISOString().slice(0, 10); };
  let updated = 0, pending = 0;
  state.cards.forEach((c) => {
    const cm = res[c.id];
    if (!cm || (only && !only.includes(c.id))) return;
    const trend = r2(cmCote(cm)), d30 = r2(cm.avg30);   // chart follows the value (the cote)
    const base = cm.avg30 > 0 ? cm.avg30 : cmCote(cm);
    c.market = { src: 'Cardmarket', d1: r2(cm.avg1 != null ? cm.avg1 : cm.avg), d1At: day, d30, base: r2(base), at: day };
    if (trend != null) {
      let h = (c.hist || []).filter((x) => x.d !== day);
      if (!h.length) h = [d30 != null && { d: minus(15), p: d30, est: true }, cm.avg7 != null && { d: minus(4), p: r2(cm.avg7), est: true }].filter(Boolean);
      h.push({ d: day, p: trend, a30: d30 });
      c.hist = h.slice(-400);
    }
    // Value = Cardmarket cote (api.js cmCote: median of the 7-day and 30-day averages and the trend); manual cards
    // are never touched, except when no value was ever entered (nothing of the user's to overwrite).
    // Test (Dec 2026): Cardmarket cote raised by CM_UPLIFT (French market above EU prices). The app is the only one
    // to set the cotes, in server mode too (owner's choice, Dec 2026: the server's own night price job is turned off).
    // Base (owner's choice, Dec 2026): Cardmarket 30-day average, stable; the median cote when it is missing.
    const avg = base > 0 ? whole(r2(base * CM_UPLIFT)) : null;
    // Cote France cards keep the Cardmarket cote until eBay France has enough listings to price them.
    const mode = priceModeOf('card', c);
    // French cards: average of the eBay France listings (refreshFrPrices, right after this run); Cardmarket x CM_UPLIFT until then.
    if (FR_FROM_EBAY && ebayPriced(c) && isFrSrc(c.valueSource)) return;
    // holdFr (card just added): the Cote France is set right after by refreshFrPrices, in one step (no interim value).
    if (FR_FROM_EBAY && holdFr && ebayPriced(c)) return;
    const frWaiting = mode === 'fr';
    if (avg == null || (mode !== 'auto' && !frWaiting && hasValue(c))) return;
    const SRC = cm.srcLabel || CM_SRC;
    const old = hasValue(c) ? whole(+c.value) : null;   // compare with the old cote truncated like the new one
    if (old && c.valueSource === SRC && Math.abs(avg - old) / old > 0.4) { c.pendingValue = { v: avg, src: SRC, d: day }; pending++; return; }
    delete c.pendingValue;
    c.value = avg; c.valueSource = SRC; logValue(c, avg);
    updated++;
  });
  if (only) { commit(); return { updated, pending, errors }; }   // single-card refresh: keep the daily run untouched
  setPriceRun({ at: new Date().toISOString(), updated, pending, skipped: 0, errors, local: true });
  try { localStorage.setItem(LOCAL_RUN_KEY, day); } catch { /* private mode */ }
  commit();
  return state.priceRun;
}

/* ---------- Sealed products: market index (no server needed) ----------
   assets/data/sealed-market.json is rebuilt every night by a GitHub Action (tools/build_market.py). A sealed item
   linked to the catalogue gets its value from it the moment it is added, then once a day. Items whose value was
   typed by hand are never overwritten; items left in automatic mode follow the market. */
const SEALED_RUN_KEY = NS + '.sealedPriceRun';
// Price index (GCC French sales + Cardmarket + TCGplayer, see tools/build_market.py), rebuilt every night.
let sealedMarket = null;
async function loadSealedMarket() {
  if (!sealedMarket) {
    sealedMarket = fetch(asset('assets/data/sealed-market.json?t=' + today()))
      .then((r) => { if (!r.ok) throw new Error('cotes indisponibles'); return r.json(); })
      .catch((e) => { sealedMarket = null; throw e; });
  }
  return sealedMarket;
}
// Index row of one sealed product ({v, c, ...}) or null; used by the add form to suggest the market price.
export async function sealedMarketRow(id) {
  const mk = await loadSealedMarket();
  return (mk && mk.p && mk.p[id]) || null;
}
// Every index row, keyed by TCGplayer id ({} when the index is not built yet); used by the sealed catalogue.
export async function sealedMarketMap() {
  try { const mk = await loadSealedMarket(); return (mk && mk.p) || {}; } catch { return {}; }
}
export async function refreshSealedPrices({ only = null, force = false } = {}) {
  if (!hasAccess()) return null;
  const day = today();
  if (!only && !force) { try { if (localStorage.getItem(SEALED_RUN_KEY) === day) return null; } catch { /* ignore */ } }
  const items = state.items.filter((i) => i.tcgplayerId && (!only || only.includes(i.id)));
  if (!items.length) return null;
  let mk = null;
  try { mk = await loadSealedMarket(); } catch { /* index not built yet: TCGplayer only */ }
  if (!mk) return { updated: 0, error: true };
  let updated = 0;
  items.forEach((i) => {
    const r = mk && mk.p && mk.p[i.tcgplayerId];
    let eur, src;
    if (r) {
      // Price index: French sales (GCC) + Cardmarket + TCGplayer, outliers dropped, smoothed, with a confidence level.
      eur = r.v >= 1 ? Math.floor(r.v) : r.v; src = 'Index';
      i.market = { src: 'Index', conf: r.c, srcs: r.s || {}, drop: r.x || [], n30: r.n || 0, d1: r.v, d1At: day, last: r.l || null,
        t30: r.t != null ? r.t : null, h: r.h || [], at: day };
      if ((r.h || []).length > 1) i.hist = r.h.map(([d, p]) => ({ d, p }));
    } else {
      // No reliable French/European source: no cote rather than a US TCGplayer price (it overstated French products).
      if (i.valueSource === 'TCGplayer' && (i.priceMode || 'manual') === 'auto') { i.value = null; i.valueSource = null; i.market = null; updated++; }
      return;
    }
    if (hasValue(i) && (i.priceMode || 'manual') !== 'auto' && !['TCGplayer', 'GCC', 'Index'].includes(i.valueSource)) return;   // typed by hand: keep
    i.value = eur; i.valueSource = src; i.priceMode = 'auto'; logValue(i, eur);
    updated++;
  });
  if (!only) { try { localStorage.setItem(SEALED_RUN_KEY, day); } catch { /* ignore */ } }
  commit();
  return { updated };
}

// Owner's request (12 Dec 2026): put every card and sealed product that has a market source back on the automatic
// cote (values typed by hand or fixed with « Utiliser » included), then price them at once. Returns how many switched.
export async function resetAutoPrices() {
  let n = 0;
  state.cards.forEach((c) => {
    if (isBase1First(c)) return;   // never touched (owner's rule)
    if (!c.tcgdexId && !(c.grader && c.grader !== 'raw')) return;   // no catalogue link: no market source
    const mode = isFrRaw(c) ? 'fr' : 'auto';
    if (priceModeOf('card', c) !== (mode === 'fr' ? 'fr' : 'auto')) { c.priceMode = mode; n++; }
    delete c.pendingValue;
  });
  state.items.forEach((i) => {
    if (i.tcgplayerId && (i.priceMode || 'manual') !== 'auto') { i.priceMode = 'auto'; n++; }
  });
  commit();
  await Promise.allSettled([refreshSealedPrices({ force: true }), refreshLocalPrices({ force: true })]);
  await refreshFrPrices({ force: true }).catch(() => {});
  return n;
}

export function replaceAll(data) {
  state = { ...EMPTY(), ...data, rev: state.rev };
  commit();
}

let sig = '';
const connSig = (c) => [c.mode, c.server, c.key].join('|');
sig = connSig(settings.get());
settings.on((c) => { if (connSig(c) !== sig) { sig = connSig(c); load(); } });


/* ---------- Watchlist: cards / products I do NOT own, followed over the years ----------
   Kept on this device (own storage key, never mixed with the portfolio or its totals). One price point per day
   (Cardmarket average price for cards, the market index for sealed products), up to ~10 years of history. */
const WL_KEY = NS + '.watchlist';
const WL_RUN = NS + '.watchlistRun.low5';   // renamed with each change of rule (12 Dec 2026) so it runs at once
// Stored in IndexedDB like the collection (up to ~10 years of daily prices per entry does not fit in localStorage).
let wl = [];
const wlReady = take(WL_KEY).then((r) => { if (Array.isArray(r.value)) wl = r.value; }).catch(() => {}).then(() => emit());
const saveWl = () => { emit(); wlReady.then(() => put(WL_KEY, wl)).catch(() => toast('Stockage de l’appareil plein', { error: true })); };
export const watchlist = () => wl;
export const inWatchlist = (key) => wl.some((w) => w.key === key);

const wholeEur = (v) => (v == null || !isFinite(v) ? null : v >= 1 ? Math.floor(v) : v);
export function addToWatchlist(entry) {
  if (!entry || !entry.key || inWatchlist(entry.key)) return null;
  const w = { id: uid('w'), added: today(), target: null, hist: [], ...entry };
  wl.unshift(w);
  saveWl();
  refreshWatchlist({ only: w.id, force: true });
  return w;
}
export function removeFromWatchlist(id) { wl = wl.filter((w) => w.id !== id); saveWl(); }
// Restore from a backup file (settings.js): the watchlist is kept apart from the collection but travels with it.
export function replaceWatchlist(list) {
  if (!Array.isArray(list)) return;
  wl = list.filter((w) => w && w.key && w.id);
  saveWl();
}
// Full backup payload: the collection plus the watchlist (which lives only on this device).
export const backupData = () => ({ ...state, watchlist: wl });
export function setWatchlistTarget(id, target) {
  const w = wl.find((x) => x.id === id);
  if (!w) return;
  w.target = target == null || target === '' || !(+target > 0) ? null : +(+target).toFixed(2);
  saveWl();
}
// Same rule as the collection (owner's choice, Dec 2026): Cardmarket 30-day average x CM_UPLIFT for every card
// (the median cote when the 30-day average is missing); sealed products follow the GitHub index.
const cmBase = (cm) => (cm && cm.avg30 > 0 ? cm.avg30 : cmCote(cm));
async function priceOfWatch(w) {
  if (w.kind === 'card') {
    const card = await getCard(w.tcgLang || 'fr', w.tcgdexId);
    const vs = priceVariants(card).filter((v) => cmBase(v.cm) > 0);
    const base = vs.length ? cmBase(vs.reduce((a, b) => (cmBase(b.cm) < cmBase(a.cm) ? b : a)).cm) : null;
    // French card: same rule as the collection (ebay.js frCote), one source label so the curve is not reset daily.
    if (FR_FROM_EBAY && (!w.tcgLang || w.tcgLang === 'fr')) {
      let fixed = [];
      try { fixed = (await ebayListings({ name: w.name, num: w.num, tcgdexId: w.tcgdexId, lang: 'fr' }, 'card')).fixed || []; } catch { /* eBay unavailable: Cardmarket x 1.25 */ }
      const r = frCote(fixed, base);
      // Source label kept as 'mix5' on purpose: a new label would wipe the curve already recorded.
      return r ? { p: wholeEur(r.v), src: 'mix5' } : null;
    }
    return base ? { p: wholeEur(base * CM_UPLIFT), src: 'cm125' } : null;
  }
  const mk = await loadSealedMarket();
  const r = mk && mk.p && mk.p[w.tcgplayerId];
  if (!r || r.v == null) return null;
  return { p: wholeEur(r.v), h: (r.h || []).map(([d, p]) => ({ d, p })) };
}
export async function refreshWatchlist({ force = false, only = null } = {}) {
  await wlReady;
  if (!wl.length || !hasAccess()) return;
  const day = today();
  if (!force && !only) { try { if (localStorage.getItem(WL_RUN) === day) return; } catch { /* ignore */ } }
  const list = wl.filter((w) => !only || w.id === only);
  for (let i = 0; i < list.length; i += 4) {
    await Promise.all(list.slice(i, i + 4).map(async (w) => {
      try {
        const r = await priceOfWatch(w);
        if (!r || r.p == null) return;
        // Another source (Cardmarket -> eBay France) is another scale: start the curve and the "since" again.
        const src = r.src || 'cm';
        if (w.kind === 'card' && (w.src || 'cm') !== src) { w.hist = []; w.start = null; }
        w.src = src;
        const have = new Map((w.hist || []).map((x) => [x.d, x.p]));
        (r.h || []).forEach((x) => { if (!have.has(x.d)) have.set(x.d, x.p); });   // market history of sealed products
        have.set(day, r.p);
        w.hist = [...have.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-3700).map(([d, p]) => ({ d, p }));
        w.price = r.p; w.priceAt = day;
        if (w.start == null) { w.start = r.p; w.startAt = day; }
      } catch { /* offline: try again next time */ }
    }));
  }
  if (!only) { try { localStorage.setItem(WL_RUN, day); } catch { /* ignore */ } }
  saveWl();
}
