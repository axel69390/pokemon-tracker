// Invest: watchlist of cards/items to resell, trend curves and sell signals.
import { store, watched, setWatch, unitValue, unitCost, qtyOf, imageOf, priceModeOf, watchlist, inWatchlist, addToWatchlist, removeFromWatchlist, setWatchlistTarget, refreshWatchlist } from '../store.js?v=2.4.10-202612170611';
import { money, signed, pct, pill, icon, esc, dateFr, openSheet, toast, trend } from '../ui.js?v=2.4.10-202612170611';
import { renderChart, sparkline, filterPeriod, PERIODS } from '../chart.js?v=2.4.10-202612170611';
import { openDetail, openSell } from '../sheets.js?v=2.4.10-202612170611';
import { hasAccess, openPaywall } from '../billing.js?v=2.4.10-202612170611';
import { searchCards, cardImage, links } from '../api.js?v=2.4.10-202612170611';
import { ebayListings } from '../ebay.js?v=2.4.10-202612170611';
import { EBAY_API } from '../edition.js?v=2.4.10-202612170611';
import { searchSealed, sealedImage } from '../sealed.js?v=2.4.10-202612170611';
import { settings } from '../settings.js?v=2.4.10-202612170611';

const DAY = 864e5;
const STATUS = {
  sell: { label: 'Vendre', cls: 'up', icon: '💰', hint: 'Bon moment pour vendre' },
  buy: { label: 'Acheter', cls: 'gold', icon: '🛒', hint: 'Prix bas : bon moment pour acheter' },
  hold: { label: 'Garder', cls: 'flat', icon: '✋', hint: 'Rien à faire pour l’instant' },
};
const STATUS_RANK = { sell: 0, buy: 1, hold: 2 };
// Simple trend: rising / falling / stable (±3 % over 7 days, else 30 days).
const TREND = {
  up: { label: 'Monte', arrow: '↗', cls: 'up' },
  down: { label: 'Baisse', arrow: '↘', cls: 'down' },
  flat: { label: 'Stable', arrow: '→', cls: 'flat' },
};
const TREND_RANK = { up: 0, flat: 1, down: 2 };
let trendFilter = 'all';   // 'all' | 'up' | 'flat' | 'down'
const trendOf = (ch7, ch30) => {
  const c = ch7 != null ? ch7 : ch30;
  return c == null ? 'flat' : c >= 0.03 ? 'up' : c <= -0.03 ? 'down' : 'flat';
};

/* ---------- Analysis ---------- */
// Price points for the curve: GCC real sales for graded cards, nightly history otherwise.
function pointsOf(a) {
  const m = a.market || {};
  if (m.src === 'GCC' && (m.sales || []).length) {
    return [...m.sales].reverse().map((s) => ({ d: s.d, p: s.v }));
  }
  return (a.hist || []).map((h) => ({ d: h.d, p: h.p, a30: h.a30, est: h.est }));
}
// Price about `days` ago: last point on/before that day, else the earliest point available
// (strict: no point old enough → null, so a short history never passes for a 7- or 30-day move).
const valueAgo = (pts, days, strict = false) => {
  if (!pts.length) return null;
  const limit = new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  const before = pts.filter((x) => x.d <= limit);
  return before.length ? before[before.length - 1].p : strict ? null : pts[0].p;
};
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const isoAgo = (days) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
const hasGccSales = (a) => !!(a.market && a.market.src === 'GCC' && (a.market.sales || []).length);
// GCC prices are individual sales: one 85 € and one 140 € sale of the same product are both real, so
// comparing "last sale vs an older sale" invents huge moves. Prices and moves use medians instead.
function gccSmooth(a) {
  const sales = a.market.sales;
  const inWin = (from, to) => sales.filter((x) => x.d >= isoAgo(from) && (to == null || x.d < isoAgo(to))).map((x) => x.v);
  const w90 = inWin(90), w30 = inWin(30), before = inWin(90, 30);
  return {
    price: w90.length >= 3 ? median(w90) : null,
    ch30: w30.length >= 2 && before.length >= 2 ? median(w30) / median(before) - 1 : null,
  };
}
// Real daily readings of the market price (median for GCC), without estimated seed points.
const dailyPts = (a) => (a.hist || []).filter((x) => !x.est && x.p > 0).map((x) => ({ d: x.d, p: x.p }));
// Market signals only make sense where the market price is reliable (auto-priced cards, sealed items).
// Only things actually owned and paid for, worth at least 1 € (cent-level cards give meaningless percentages).
const MIN_PRICE = 1;
const COMMON = /^(commune|peu commune|common|uncommon)$/i;
export const isCommon = (kind, a) => kind === 'card' && COMMON.test(String(a.rarity || '').trim());
const tracked = (kind, a) => !isCommon(kind, a) && (kind === 'item' || ['auto', 'fr'].includes(priceModeOf(kind, a))) && Number(a.buyPrice) > 0 && unitValue(a) >= MIN_PRICE;

export function analyse(kind, a) {
  const pts = pointsOf(a);
  const m = a.market || {};
  const gcc = hasGccSales(a);
  const sm = gcc ? gccSmooth(a) : null;
  const daily = gcc ? dailyPts(a) : null;
  const price = gcc ? (sm.price != null ? sm.price : unitValue(a) || pts[pts.length - 1].p) : pts.length ? pts[pts.length - 1].p : unitValue(a);
  const a30 = m.d30 != null ? m.d30 : null;
  const buy = unitCost(a);
  const target = a.watch && a.watch.target ? +a.watch.target : null;
  const since30 = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);
  const last30 = pts.filter((x) => x.d >= since30).map((x) => x.p);
  const hi30 = last30.length ? Math.max(...last30) : null;
  const lo30 = last30.length ? Math.min(...last30) : null;
  const prev = pts.slice(0, -1);
  const p7 = gcc ? valueAgo(daily, 7, true) : valueAgo(prev, 7);
  const p30 = gcc ? valueAgo(daily, 30, true) : valueAgo(prev, 30);
  const ch7 = p7 ? (price - p7) / p7 : null;
  const ch30 = gcc && sm.ch30 != null ? sm.ch30 : p30 ? (price - p30) / p30 : null;
  const reasons = [];
  let score = 0;
  if (target && price >= target) { score += 3; reasons.push(['up', `Objectif atteint (${money(target)})`]); }
  if (a30 && price >= a30 * 1.15) { score += 2; reasons.push(['up', `Au-dessus de sa moyenne 30 j (${pct(((price - a30) / a30) * 100)})`]); }
  if (a30 && price <= a30 * 0.9) { score -= 1; reasons.push(['down', `Sous sa moyenne 30 j (${pct(((price - a30) / a30) * 100)})`]); }
  if (last30.length >= 4 && hi30 != null && price >= hi30) { score += 1; reasons.push(['up', 'Plus haut des 30 derniers jours']); }
  if (buy > 0 && price >= buy * 1.5) { score += 1; reasons.push(['up', `Plus-value de ${pct(((price - buy) / buy) * 100)} sur l’achat`]); }
  if (ch7 != null && ch7 <= -0.1) { score -= 1; reasons.push(['down', `En baisse sur 7 jours (${pct(ch7 * 100)})`]); }
  if (ch7 != null && ch7 >= 0.1) { score += 1; reasons.push(['up', `En hausse sur 7 jours (${pct(ch7 * 100)})`]); }
  const dir = trendOf(ch7, ch30);
  // Low price: clearly under its 30-day average, or sitting at its 30-day low after a real range.
  const low = (a30 && price <= a30 * 0.92) || (last30.length >= 4 && lo30 != null && hi30 > lo30 * 1.1 && price <= lo30 * 1.02);
  const status = score >= 3 ? 'sell' : low ? 'buy' : 'hold';
  if (status === 'buy' && !reasons.some((r) => r[0] === 'down' && /moyenne/.test(r[1]))) reasons.push(['up', 'Prix bas sur 30 jours']);
  return { kind, a, pts, price, a30, buy, target, hi30, lo30, ch7, ch30, score, status, dir, reasons,
    gain: (price - buy) * qtyOf(a), gainPct: buy > 0 ? ((price - buy) / buy) * 100 : null };
}

/* ---------- Rise alerts (badge on the Invest tab) ---------- */
const RISE = 0.10;
const SEEN_KEY = 'pdx.seenRises';
const allAssets = () => [...store.get().cards.map((a) => ['card', a]), ...store.get().items.map((a) => ['item', a])];
// Real readings only (estimated seed points never trigger an alert): latest vs ~7 days earlier.
export function riseAlerts() {
  const out = [];
  allAssets().forEach(([kind, a]) => {
    if (!(a.watch && a.watch.on) || !tracked(kind, a)) return;   // only what I chose to follow
    const gcc = hasGccSales(a);
    const pts = (gcc ? dailyPts(a) : pointsOf(a).filter((p) => !p.est && p.p > 0));
    if (pts.length < 2) return;
    const last = pts[pts.length - 1];
    const ref = gcc ? valueAgo(pts.slice(0, -1), 7, true) : valueAgo(pts.slice(0, -1), 7);
    if (!ref || last.p < MIN_PRICE) return;
    const ch = (last.p - ref) / ref;
    if (ch >= RISE) out.push({ kind, a, ch, from: ref, to: last.p, key: `${a.id}:${last.d}` });
  });
  return out.sort((x, y) => y.ch - x.ch);
}
const seenKeys = () => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]')); } catch { return new Set(); } };
export const unseenRises = () => { const seen = seenKeys(); return riseAlerts().filter((x) => !seen.has(x.key)); };
function markRisesSeen(alerts) {
  const seen = seenKeys();
  alerts.forEach((x) => seen.add(x.key));
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-500))); } catch { /* private mode */ }
}

/* ---------- View ---------- */
export function render(main) {
  if (!hasAccess()) {
    main.innerHTML = `<div class="section empty"><div class="ico">${icon('tag', 'lg')}</div><h3>Invest</h3><p>Le suivi des prix et les alertes de revente sont inclus dans CardVault Premium.</p><button class="btn primary" data-paywall>CardVault Premium</button></div>`;
    main.onclick = (e) => { if (e.target.closest('[data-paywall]')) openPaywall(); };
    return;
  }
  // Rising first, stable in the middle, falling last (biggest move first inside each group).
  const chg = (x) => (x.ch7 != null ? x.ch7 : x.ch30 != null ? x.ch30 : 0);
  const all = watched().map(([k, a]) => analyse(k, a)).sort((x, y) => TREND_RANK[x.dir] - TREND_RANK[y.dir] || chg(y) - chg(x) || y.gain - x.gain);
  const tcount = { up: 0, flat: 0, down: 0 };
  all.forEach((x) => { tcount[x.dir]++; });
  const list = trendFilter === 'all' ? all : all.filter((x) => x.dir === trendFilter);
  const total = all.reduce((s, x) => s + x.price * qtyOf(x.a), 0);
  const gain = all.reduce((s, x) => s + x.gain, 0);
  const counts = { sell: 0, buy: 0, hold: 0 };
  all.forEach((x) => { counts[x.status]++; });
  const rises = riseAlerts();
  const fresh = new Set(unseenRises().map((x) => x.key));

  main.innerHTML = `
    <section class="section panel hero" style="margin-top:6px">
      <div class="label">Valeur en veille</div>
      <div class="big num">${money(total)}</div>
      <div class="kpis">
        <span class="kpi"><span class="k">Plus-value potentielle</span><b class="num ${trend(gain)}">${signed(gain)}</b></span>
        <span class="kpi"><span class="k">En veille</span><b class="num">${all.length}</b></span>
      </div>
      <div class="status-row">
        ${Object.entries(STATUS).map(([k, s]) => `<div class="status-tile ${s.cls}"><b class="num">${counts[k]}</b><span><i class="st-ic">${s.icon}</i>${s.label}</span></div>`).join('')}
      </div>
    </section>

    ${rises.length ? `<section class="section">
      <div class="section-head"><h2>Hausses ≥ 10 %</h2><span class="pill up">${rises.length}</span></div>
      <div class="list">${rises.slice(0, 10).map((r) => {
        const img = imageOf(r.a, { thumb: true });
        return `<button class="row" data-inv="${r.kind}:${r.a.id}">
          ${img ? `<img class="thumb ${r.kind === 'item' ? 'sq' : ''}" src="${esc(img)}" alt="" decoding="async">` : `<span class="thumb"></span>`}
          <span class="main"><b>${esc(r.a.name)}${fresh.has(r.key) ? ' <span class="pill gold" style="margin-left:4px">Nouveau</span>' : ''}</b><small>${money(r.from)} → ${money(r.to)} en 7 jours${r.a.watch && r.a.watch.on ? ' · en veille' : ''}</small></span>
          <span class="end">${pill(r.ch, pct(r.ch * 100))}</span></button>`;
      }).join('')}</div>
    </section>` : ''}

    <section class="section">
      <div class="section-head"><h2>Mes cartes en veille</h2><button class="btn sm primary" data-add>${icon('plus', 'sm')}Ajouter</button></div>
      ${all.length ? `<div class="chips scroll" style="margin-bottom:12px">${[['all', 'Toutes', all.length], ['up', '↗ Monte', tcount.up], ['flat', '→ Stable', tcount.flat], ['down', '↘ Baisse', tcount.down]]
        .map(([k, l, n]) => `<button data-tf="${k}" class="${trendFilter === k ? 'on' : ''}">${l} · ${n}</button>`).join('')}</div>` : ''}
      ${list.length ? `<div class="list">${list.map(rowHtml).join('')}</div>`
        : all.length ? '<div class="empty"><p>Aucune carte dans cette catégorie.</p></div>'
        : `<div class="empty"><div class="ico">${icon('up', 'lg')}</div><h3>Aucune carte en veille</h3>
          <p>Mettez en veille les cartes et items que vous envisagez de revendre : l’appli suit leur prix chaque nuit et vous signale le bon moment.</p>
          <button class="btn primary" data-add>${icon('plus')}Choisir dans ma collection</button></div>`}
    </section>

    ${watchlistHtml()}

    <p class="note" style="text-align:center;margin-top:18px">Une pastille apparaît sur l’onglet Invest dès qu’une carte ou un item que vous avez mis en veille prend au moins 10 % en 7 jours.<br>Signaux calculés chaque nuit à partir du prix du marché (Cardmarket, GCC, TCGplayer) et de votre prix d’achat. Ce ne sont pas des conseils financiers.</p>`;

  refreshWatchlist().catch(() => {});   // one price point per day for the cards I follow without owning them
  // Opening the tab acknowledges the current rises (the badge clears).
  markRisesSeen(rises);
  window.dispatchEvent(new Event('pdx:badge'));

  main.onclick = (e) => {
    const t = e.target.closest('[data-add],[data-inv],[data-tf],[data-wadd],[data-wopen]');
    if (!t) return;
    if (t.dataset.tf) { trendFilter = t.dataset.tf; render(main); return; }
    if ('add' in t.dataset) openPicker();
    if ('wadd' in t.dataset) openWatchAdd();
    else if (t.dataset.wopen) openWatchDetail(t.dataset.wopen);
    else if (t.dataset.inv) { const [k, id] = t.dataset.inv.split(':'); openInvest(k, id); }
  };
}

function rowHtml(x) {
  const img = imageOf(x.a, { thumb: true });
  const st = STATUS[x.status];
  const tr = TREND[x.dir];
  const color = x.ch30 == null ? '#e9b949' : x.ch30 >= 0 ? '#34d399' : '#f87171';
  return `<button class="row inv-row" data-inv="${x.kind}:${x.a.id}">
    ${img ? `<img class="thumb ${x.kind === 'item' ? 'sq' : ''}" src="${esc(img)}" alt="" decoding="async">` : `<span class="thumb ${x.kind === 'item' ? 'sq' : ''}"></span>`}
    <span class="main"><b>${esc(x.a.name)}</b><small>${esc(x.reasons[0] ? x.reasons[0][1] : x.a.set || x.a.category || '')}</small></span>
    <span class="spark-wrap">${sparkline(x.pts.map((p) => p.p), { color })}</span>
    <span class="end"><b class="num">${money(x.price)}</b><span class="pill ${st.cls}"><i class="st-ic">${st.icon}</i>${st.label}</span><span class="trend-tag ${tr.cls}"><i class="st-ic">${tr.arrow}</i>${tr.label}</span></span>
  </button>`;
}

/* ---------- Watch detail ---------- */
let period = 'max';
export function openInvest(kind, id) {
  const sheet = openSheet({ title: 'Invest', full: true, onClose: () => off() });
  const off = store.on(() => draw());
  function draw() {
    const a = (kind === 'card' ? store.get().cards : store.get().items).find((x) => x.id === id);
    if (!a) { sheet.close(); return; }
    const x = analyse(kind, a);
    const st = STATUS[x.status];
    const tr = TREND[x.dir];
    const on = a.watch && a.watch.on;
    const gcc = a.market && a.market.src === 'GCC';
    sheet.setTitle(a.name);
    sheet.render(`
      <div class="inv-head">
        <div><div class="faint" style="font-size:12px;font-weight:800">${gcc ? 'COTE GCC (MÉDIANE DES VENTES)' : 'PRIX DU MARCHÉ'}</div>
          <div class="v num">${money(x.price)}</div>
          <div class="kpis">${x.ch7 != null ? pill(x.ch7, '7 j ' + pct(x.ch7 * 100)) : ''}${x.ch30 != null ? pill(x.ch30, '30 j ' + pct(x.ch30 * 100)) : ''}</div></div>
        <div class="verdict ${st.cls}"><b><i class="st-ic">${st.icon}</i>${st.label}</b><small>${st.hint}</small><span class="trend-tag ${tr.cls}"><i class="st-ic">${tr.arrow}</i>${tr.label}</span></div>
      </div>

      <div class="panel" style="padding:10px 12px;margin-top:14px">
        <div class="chart" id="inv-chart" style="height:220px"></div>
        <div class="chart-legend"><span>${gcc ? 'Ventes GCC' : 'Prix'}</span>${x.a30 ? '<span class="inv">Moyenne 30 j</span>' : ''}${x.target ? '<span class="tgt">Objectif</span>' : ''}<span class="buy">Achat</span></div>
        <div class="periods">${PERIODS.map((p) => `<button data-period="${p.id}" class="${p.id === period ? 'on' : ''}">${p.label}</button>`).join('')}</div>
      </div>
      ${x.pts.some((p) => p.est) ? '<p class="note">Les premiers points sont estimés à partir des moyennes Cardmarket ; la courbe se précise chaque nuit.</p>' : ''}

      <div class="section" style="margin-top:16px"><div class="kv">
        <div><small>Achat unitaire</small><b class="num">${money(x.buy)}</b></div>
        <div><small>Plus-value</small><b class="num ${trend(x.gain)}">${signed(x.gain)}${x.gainPct != null ? ` · ${pct(x.gainPct)}` : ''}</b></div>
        <div><small>Moyenne 30 j</small><b class="num">${money(x.a30)}</b></div>
        <div><small>Plus haut / bas 30 j</small><b class="num">${x.hi30 != null ? `${money(x.hi30)} / ${money(x.lo30)}` : '—'}</b></div>
      </div></div>

      ${x.reasons.length ? `<div class="section"><div class="section-head"><h2>Signaux</h2></div>
        <div class="list">${x.reasons.map(([t, r]) => `<div class="row"><span class="${t === 'up' ? 'up' : 'down'}">${icon(t === 'up' ? 'up' : 'down')}</span><span class="main"><b style="font-weight:600;white-space:normal">${esc(r)}</b></span></div>`).join('')}</div></div>` : ''}

      <div class="section">
        <div class="section-head"><h2>Objectif de revente</h2></div>
        <form class="quick-value" data-target>
          <label class="field"><div class="suffix" data-suffix="€"><input name="target" type="number" inputmode="decimal" step="0.01" min="0" placeholder="Prix unitaire visé" value="${x.target != null ? x.target : ''}"></div></label>
          <button class="btn primary" type="submit">${icon('check')}${on ? 'Enregistrer' : 'Mettre en veille'}</button>
        </form>
        <p class="note">Quand le prix du marché atteint l’objectif, la carte passe en « Vendre ».</p>
      </div>

      <div class="sticky-actions"><div class="btn-row">
        <button class="btn" data-full>${icon('cards')}Fiche</button>
        <button class="btn primary" data-sell>${icon('tag')}Vendre</button>
        <button class="btn ${on ? 'danger' : ''}" data-toggle>${on ? 'Retirer' : '+ Veille'}</button>
      </div></div>`);

    const el = sheet.body.querySelector('#inv-chart');
    const pts = filterPeriod(x.pts.map((p) => ({ d: p.d, price: p.p, avg: p.a30 != null ? p.a30 : null, target: x.target, buy: x.buy || null })), period);
    renderChart(el, pts, [
      { key: 'buy', label: 'Achat', color: '#6e6d7a', dashed: true, width: 1.2 },
      ...(x.target ? [{ key: 'target', label: 'Objectif', color: '#34d399', dashed: true, width: 1.4 }] : []),
      ...(x.a30 ? [{ key: 'avg', label: 'Moy. 30 j', color: '#a9a8b3', dashed: true, width: 1.4 }] : []),
      { key: 'price', label: gcc ? 'Vente' : 'Prix', color: '#e9b949', area: true, dot: true },
    ], { height: 220 });
  }
  sheet.body.addEventListener('click', (e) => {
    const t = e.target.closest('[data-period],[data-full],[data-sell],[data-toggle]');
    if (!t) return;
    const a = (kind === 'card' ? store.get().cards : store.get().items).find((x) => x.id === id);
    if (t.dataset.period) { period = t.dataset.period; draw(); }
    if ('full' in t.dataset) openDetail(kind, id);
    if ('sell' in t.dataset) openSell(kind, a);
    if ('toggle' in t.dataset) {
      const on = a.watch && a.watch.on;
      setWatch(kind, id, { on: !on });
      toast(on ? 'Retiré de la veille' : 'Mis en veille');
    }
  });
  sheet.body.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = e.target.target.value;
    setWatch(kind, id, { on: true, target: v === '' ? null : +(+v).toFixed(2) });
    toast('Objectif enregistré');
  });
  draw();
}

/* ---------- Picker: choose assets to watch ---------- */
export function openPicker() {
  const sheet = openSheet({ title: 'Mettre en veille', full: true, onClose: () => off() });
  let q = '';
  const off = store.on(() => draw());
  sheet.render(`<label class="search" style="margin-bottom:12px">${icon('search', 'sm')}<input id="wq" type="search" placeholder="Rechercher dans ma collection" autocomplete="off"></label><div id="wl"></div>`);
  const out = sheet.body.querySelector('#wl');
  function draw() {
    const f = q.trim().toLowerCase();
    const all = [...store.get().cards.map((a) => ['card', a]), ...store.get().items.map((a) => ['item', a])]
      .filter(([k, a]) => !isCommon(k, a) || (a.watch && a.watch.on))
      .filter(([, a]) => !f || [a.name, a.set, a.num, a.category].join(' ').toLowerCase().includes(f))
      .map(([k, a]) => analyse(k, a))
      .sort((x, y) => (y.price * qtyOf(y.a)) - (x.price * qtyOf(x.a)));
    out.innerHTML = `<div class="list">${all.slice(0, 120).map((x) => {
      const on = x.a.watch && x.a.watch.on;
      const img = imageOf(x.a, { thumb: true });
      return `<button class="row" data-w="${x.kind}:${x.a.id}">
        ${img ? `<img class="thumb ${x.kind === 'item' ? 'sq' : ''}" src="${esc(img)}" alt="" decoding="async">` : `<span class="thumb"></span>`}
        <span class="main"><b>${esc(x.a.name)}</b><small>${esc([x.a.set || x.a.category, x.a.num].filter(Boolean).join(' · '))} · ${money(x.price)}</small></span>
        <span class="end"><span class="pill ${on ? 'up' : 'flat'}">${on ? '✓ En veille' : '+ Veille'}</span></span></button>`;
    }).join('')}</div>`;
  }
  sheet.body.querySelector('#wq').addEventListener('input', (e) => { q = e.target.value; draw(); });
  out.addEventListener('click', (e) => {
    const b = e.target.closest('[data-w]');
    if (!b) return;
    const [k, id] = b.dataset.w.split(':');
    const a = (k === 'card' ? store.get().cards : store.get().items).find((x) => x.id === id);
    setWatch(k, id, { on: !(a.watch && a.watch.on) });
  });
  draw();
}


/* ---------- Watchlist: cards / products I do not own ---------- */
const sinceOf = (w) => (w.start != null && w.price != null && w.start > 0 ? (w.price - w.start) / w.start : null);
function wTrend(w) {
  const pts = w.hist || [];
  if (pts.length < 2 || w.price == null) return 'flat';
  const lim = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);
  const before = pts.filter((x) => x.d <= lim);
  const ref = before.length ? before[before.length - 1].p : pts[0].p;
  return ref > 0 ? trendOf(null, (w.price - ref) / ref) : 'flat';
}
function watchlistHtml() {
  const list = watchlist();
  const rows = list.map((w) => {
    const ch = sinceOf(w);
    const tr = TREND[wTrend(w)];
    const hit = w.target && w.price != null && w.price <= w.target;
    const img = w.image ? (w.kind === 'card' ? cardImage(w.image) : w.image) : null;
    return `<button class="row inv-row" data-wopen="${esc(w.id)}">
      ${img ? `<img class="thumb ${w.kind === 'item' ? 'sq' : ''}" src="${esc(img)}" alt="" decoding="async" ${w.kind === 'item' ? 'style="background:#fff;object-fit:contain"' : ''}>` : `<span class="thumb ${w.kind === 'item' ? 'sq' : ''}"></span>`}
      <span class="main"><b>${esc(w.name)}</b><small>${esc([w.set, w.num].filter(Boolean).join(' · '))}${ch != null ? ` · ${pct(ch * 100)} depuis le ${dateFr(w.startAt || w.added)}` : ''}</small></span>
      <span class="spark-wrap">${sparkline((w.hist || []).map((p) => p.p), { color: ch == null ? '#e9b949' : ch >= 0 ? '#34d399' : '#f87171' })}</span>
      <span class="end"><b class="num">${w.price != null ? money(w.price) : '…'}</b>${hit ? '<span class="pill up">Objectif atteint</span>' : ''}<span class="trend-tag ${tr.cls}"><i class="st-ic">${tr.arrow}</i>${tr.label}</span></span>
    </button>`;
  }).join('');
  return `<section class="section">
    <div class="section-head"><h2>Cartes et produits que je surveille</h2><button class="btn sm primary" data-wadd>${icon('plus', 'sm')}Ajouter</button></div>
    ${list.length ? `<div class="list">${rows}</div>`
      : `<div class="empty"><div class="ico">${icon('search', 'lg')}</div><h3>Rien à surveiller</h3>
        <p>Ajoutez une carte ou un produit scellé que vous ne possédez pas : l’appli garde son prix chaque jour pour voir comment il évolue avant d’acheter. Il n’entre pas dans votre portefeuille.</p>
        <button class="btn primary" data-wadd>${icon('plus')}Ajouter une carte</button></div>`}
    ${list.length ? '<p class="note">Ces cartes ne comptent pas dans votre portefeuille. Suivi enregistré sur cet appareil, un prix par jour (cote France eBay pour les cartes françaises, sinon cote Cardmarket).</p>' : ''}
  </section>`;
}

function openWatchAdd() {
  const sheet = openSheet({ title: 'Surveiller une carte', full: true });
  let q = '', mode = 'cards', seq = 0, t;
  const lang = settings.get().catalogLang === 'en' || settings.get().catalogLang === 'ja' ? settings.get().catalogLang : 'fr';
  sheet.render(`<div class="seg" style="margin:4px 0 10px"><button data-wm="cards" class="on">Cartes</button><button data-wm="sealed">Produits scellés</button></div>
    <label class="search" style="margin-bottom:12px">${icon('search', 'sm')}<input id="wq" type="search" placeholder="Dracaufeu 4/102, ETB Règne Delta…" autocomplete="off"></label><div id="wr"></div>`);
  const out = sheet.body.querySelector('#wr');
  const input = sheet.body.querySelector('#wq');
  const hint = '<div class="empty"><p>Tapez le nom de la carte ou du produit à surveiller.</p></div>';
  out.innerHTML = hint;
  const cardKey = (c) => 'card:' + lang + ':' + c.id;
  const sealKey = (p) => 'item:' + p.id;
  async function run() {
    const my = ++seq;
    if (q.trim().length < 2) { out.innerHTML = hint; return; }
    out.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
    try {
      if (mode === 'cards') {
        const res = (await searchCards(q, { lang })).slice(0, 40);
        if (my !== seq) return;
        out.innerHTML = res.length ? `<div class="list">${res.map((c) => `<button class="row" data-wc="${esc(c.id)}">
          ${c.image ? `<img class="thumb" src="${esc(cardImage(c.image))}" alt="" decoding="async">` : '<span class="thumb"></span>'}
          <span class="main"><b>${esc(c.name)}</b><small>${esc(c.setName)} · ${esc(c.printed || c.localId)}</small></span>
          <span class="end"><span class="pill ${inWatchlist(cardKey(c)) ? 'up' : 'flat'}">${inWatchlist(cardKey(c)) ? '✓ Surveillée' : '+ Surveiller'}</span></span></button>`).join('')}</div>` : '<div class="empty"><p>Aucune carte trouvée.</p></div>';
        out._cards = res;
      } else {
        const res = (await searchSealed(q)).slice(0, 40);
        if (my !== seq) return;
        out.innerHTML = res.length ? `<div class="list">${res.map((p) => `<button class="row" data-ws="${esc(p.id)}">
          <img class="thumb sq" src="${esc(sealedImage(p.id, 200))}" alt="" style="background:#fff;object-fit:contain" decoding="async">
          <span class="main"><b>${esc(p.n)}</b><small>${esc(p.s || p.c)}</small></span>
          <span class="end"><span class="pill ${inWatchlist(sealKey(p)) ? 'up' : 'flat'}">${inWatchlist(sealKey(p)) ? '✓ Surveillé' : '+ Surveiller'}</span></span></button>`).join('')}</div>` : '<div class="empty"><p>Aucun produit trouvé.</p></div>';
        out._sealed = res;
      }
    } catch (e) { if (my === seq) out.innerHTML = `<div class="empty"><p>${esc(e.message)}</p></div>`; }
  }
  input.addEventListener('input', () => { q = input.value; clearTimeout(t); t = setTimeout(run, 350); });
  sheet.body.addEventListener('click', (e) => {
    const m = e.target.closest('[data-wm]');
    if (m) { mode = m.dataset.wm; sheet.body.querySelectorAll('[data-wm]').forEach((b) => b.classList.toggle('on', b === m)); run(); return; }
    const c = e.target.closest('[data-wc]');
    if (c) {
      const card = (out._cards || []).find((x) => x.id === c.dataset.wc);
      if (!card) return;
      if (inWatchlist(cardKey(card))) { toast('Déjà surveillée'); return; }
      addToWatchlist({ key: cardKey(card), kind: 'card', name: card.name, set: card.setName, num: card.printed || card.localId, image: card.image || null, tcgdexId: card.id, tcgLang: lang });
      toast('Ajoutée à la surveillance'); run(); return;
    }
    const s = e.target.closest('[data-ws]');
    if (s) {
      const p = (out._sealed || []).find((x) => String(x.id) === s.dataset.ws);
      if (!p) return;
      if (inWatchlist(sealKey(p))) { toast('Déjà surveillé'); return; }
      addToWatchlist({ key: sealKey(p), kind: 'item', name: p.n, set: p.s || '', num: '', image: sealedImage(p.id, 400), tcgplayerId: p.id, category: p.c });
      toast('Ajouté à la surveillance'); run();
    }
  });
  input.focus();
}

/* ---------- Listings available now (eBay France), cheapest first ----------
   Display only: the cote rule is not touched (store.js priceOfWatch). Same matching as the cote
   (ebay.js ebayListings: exact card, number and edition, French, raw; sealed: every word of the name). */
const OFFERS_SHOWN = 8;
const offersCache = new Map();   // watch id -> { at, items } | { at, error }, kept 15 min (same as the proxy cache)
async function offersOf(w) {
  const c = offersCache.get(w.id);
  if (c && Date.now() - c.at < 15 * 60e3) return c;
  const a = w.kind === 'card' ? { name: w.name, num: w.num, tcgdexId: w.tcgdexId, lang: w.tcgLang || 'fr' } : { name: w.name, set: w.set, category: w.category, tcgplayerId: w.tcgplayerId, lang: 'fr' };
  let r;
  try {
    const { items } = await ebayListings(a, w.kind === 'card' ? 'card' : 'item');
    r = { at: Date.now(), items: [...items].sort((x, y) => x.price - y.price) };
  } catch (e) { r = { at: Date.now(), error: e.message }; }
  offersCache.set(w.id, r);
  return r;
}
function offersHtml(w, offers) {
  if (!EBAY_API) return '';
  const all = links.ebayLive({ name: w.name, num: w.num, kind: w.kind, set: w.kind === 'card' ? '' : w.set });
  let inner;
  if (!offers) inner = '<div class="loading"><div class="spinner"></div></div>';
  else if (offers.error) inner = '<div class="empty" style="padding:18px"><p style="margin:0">Annonces indisponibles pour le moment.</p></div>';
  else if (!offers.items.length) inner = '<div class="empty" style="padding:18px"><p style="margin:0">Aucune annonce correspondante en vente en ce moment.</p></div>';
  else {
    inner = `<div class="list">${offers.items.slice(0, OFFERS_SHOWN).map((x) => {
      const tags = [x.buying === 'auction' ? 'Enchère' : 'Achat immédiat', x.condition].filter(Boolean);
      const good = w.target && x.price <= w.target ? '<span class="pill up">Sous le prix visé</span>'
        : w.price != null && x.price < w.price ? '<span class="pill gold">Sous la cote</span>' : '';
      return `<a class="row" href="${esc(x.url)}" target="_blank" rel="noopener">
        ${x.image ? `<img class="thumb ${w.kind === 'item' ? 'sq' : ''}" src="${esc(x.image)}" alt="" decoding="async">` : `<span class="thumb ${w.kind === 'item' ? 'sq' : ''}"></span>`}
        <span class="main"><b>${esc(x.title)}</b><small>${esc(tags.join(' · '))}</small></span>
        <span class="end"><b class="num">${money(x.price)}</b>${good}</span></a>`;
    }).join('')}</div>
      <p class="note">${offers.items.length} annonce${offers.items.length > 1 ? 's' : ''} eBay France du même produit${w.kind === 'card' && (w.tcgLang || 'fr') === 'fr' ? ' (carte française, non gradée)' : ''}, les moins chères d’abord. Prix hors frais de port ; une enchère peut encore monter.</p>`;
  }
  return `<div class="section"><div class="section-head"><h2>Annonces disponibles</h2><span class="pill">eBay France</span></div>${inner}
    <div class="links" style="margin-top:10px"><a class="link-card" href="${esc(all)}" target="_blank" rel="noopener"><span class="lg" style="background:#fff;color:#0064d2">eB</span><span>Toutes les annonces<small>Sur eBay, prix croissants</small></span></a></div></div>`;
}

function openWatchDetail(id) {
  const sheet = openSheet({ title: 'Surveillance', full: true, onClose: () => off() });
  let per = 'max';
  let offers = null;
  const off = store.on(() => draw());
  const w0 = watchlist().find((x) => x.id === id);
  if (w0 && EBAY_API) offersOf(w0).then((r) => { offers = r; if (!sheet.closed) draw(); });
  function draw() {
    const w = watchlist().find((x) => x.id === id);
    if (!w) { sheet.close(); return; }
    const ch = sinceOf(w);
    const pts = (w.hist || []).map((p) => ({ d: p.d, price: p.p, target: w.target || null }));
    const lo = pts.length ? Math.min(...pts.map((p) => p.price)) : null;
    const hi = pts.length ? Math.max(...pts.map((p) => p.price)) : null;
    sheet.setTitle(w.name);
    sheet.render(`
      <div class="inv-head"><div><div class="faint" style="font-size:12px;font-weight:800">PRIX ACTUEL · ${w.kind === 'card' && (w.tcgLang || 'fr') === 'fr' ? 'MOYENNE DES ANNONCES EBAY FRANCE' : w.kind === 'card' ? 'CARDMARKET + 25 %' : 'COTE DU MARCHÉ'}</div>
        <div class="v num">${w.price != null ? money(w.price) : '—'}</div>
        <div class="kpis">${ch != null ? pill(ch, pct(ch * 100) + ' depuis le ' + dateFr(w.startAt || w.added)) : ''}</div></div></div>
      <div class="panel" style="padding:10px 12px;margin-top:14px">
        <div class="chart" id="w-chart" style="height:220px"></div>
        <div class="chart-legend"><span>Prix</span>${w.target ? '<span class="tgt">Prix visé</span>' : ''}</div>
        <div class="periods">${PERIODS.map((p) => `<button data-period="${p.id}" class="${p.id === per ? 'on' : ''}">${p.label}</button>`).join('')}</div>
      </div>
      ${pts.length < 2 ? '<p class="note">La courbe se construit jour après jour : un point par jour à partir d’aujourd’hui.</p>' : ''}
      <div class="section" style="margin-top:16px"><div class="kv">
        <div><small>Suivi depuis le</small><b class="num">${dateFr(w.added)}</b></div>
        <div><small>Prix au départ</small><b class="num">${w.start != null ? money(w.start) : '—'}</b></div>
        <div><small>Plus bas / haut suivi</small><b class="num">${lo != null ? `${money(lo)} / ${money(hi)}` : '—'}</b></div>
        <div><small>Points de prix</small><b class="num">${pts.length}</b></div>
      </div></div>
      <div class="section"><div class="section-head"><h2>Prix d’achat visé</h2></div>
        <form class="quick-value" data-wt>
          <label class="field"><div class="suffix" data-suffix="€"><input name="target" type="number" inputmode="decimal" step="0.01" min="0" placeholder="Je l’achète à partir de…" value="${w.target != null ? w.target : ''}"></div></label>
          <button class="btn primary" type="submit">${icon('check')}Enregistrer</button></form>
        <p class="note">Quand le prix passe sous ce montant, la carte affiche « Objectif atteint » dans la liste.</p></div>
      ${offersHtml(w, offers)}
      <div class="sticky-actions"><div class="btn-row"><button class="btn danger" data-wdel>Ne plus surveiller</button></div></div>`);
    renderChart(sheet.body.querySelector('#w-chart'), filterPeriod(pts, per), [
      ...(w.target ? [{ key: 'target', label: 'Prix visé', color: '#34d399', dashed: true, width: 1.4 }] : []),
      { key: 'price', label: 'Prix', color: '#e9b949', area: true, dot: true },
    ], { height: 220 });
  }
  sheet.body.addEventListener('click', (e) => {
    const p = e.target.closest('[data-period]');
    if (p) { per = p.dataset.period; draw(); return; }
    if (e.target.closest('[data-wdel]')) { removeFromWatchlist(id); toast('Retirée de la surveillance'); sheet.close(); }
  });
  sheet.body.addEventListener('submit', (e) => {
    e.preventDefault();
    setWatchlistTarget(id, e.target.target.value);
    toast('Prix visé enregistré');
  });
  draw();
}
