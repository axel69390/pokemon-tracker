import { settings, parseConnect } from '../settings.js?v=2.4.10-202612120257';
import { server } from '../api.js?v=2.4.10-202612120257';
import { store, replaceAll, replaceWatchlist, backupData, qtyOf, unitValue, costOf, worthOf, resetAutoPrices } from '../store.js?v=2.4.10-202612120257';
import { esc, icon, toast, download, confirmSheet, today, LANGS, GRADERS } from '../ui.js?v=2.4.10-202612120257';
import { IS_STORE, APP_NAME, ICON } from '../edition.js?v=2.4.10-202612120257';
import { langSetting, setLang } from '../i18n.js?v=2.4.10-202612120257';
import { profileSection, bindProfile } from '../profile.js?v=2.4.10-202612120257';
import { statusLabel, openPaywall, isPremium, isVip } from '../billing.js?v=2.4.10-202612120257';

// VERSION is the one shown to users; BUILD changes with every release (tools/release.py) and drives the reload.
export const VERSION = '2.4.10';
export const BUILD = '2.4.10-202612120257';

// Drops the service worker and its cached files, then reloads under a new URL: the latest published version is
// downloaded again. The collection (local storage / server) is not touched.
async function forceUpdate() {
  toast('Mise à jour…');
  try { for (const r of (await navigator.serviceWorker?.getRegistrations?.()) || []) await r.unregister(); } catch { /* unsupported */ }
  try { for (const k of (await caches?.keys?.()) || []) await caches.delete(k); } catch { /* unsupported */ }
  location.replace(location.pathname + '?v=' + Date.now() + location.hash);
}

export function render(main) {
  const s = settings.get();
  const st = store.status();
  const d = store.get();
  const ls = langSetting();
  main.innerHTML = `
    ${profileSection()}
    <section class="section">
      <div class="section-head"><h2>Langue</h2></div>
      <div class="seg" data-no-tr>
        <button data-lang="auto" class="${ls === 'auto' ? 'on' : ''}">Auto</button>
        <button data-lang="fr" class="${ls === 'fr' ? 'on' : ''}">Français</button>
        <button data-lang="en" class="${ls === 'en' ? 'on' : ''}">English</button>
      </div>
    </section>
    ${IS_STORE ? `<section class="section"><div class="section-head"><h2>CardVault Premium</h2></div>
      <button class="panel set-track" data-paywall style="width:100%"><div class="top"><b>${esc(statusLabel())}</b>${icon('chev', 'sm faint')}</div>
      <span class="muted" style="font-size:13px">${isVip() ? 'Aucun abonnement requis' : isPremium() ? 'Gérer dans Google Play › Abonnements' : '2,99 € / mois ou 24,99 € / an'}</span></button></section>` : ''}
    ${IS_STORE ? '' : `<section class="section">
      <div class="section-head"><h2>Stockage des données</h2>
        <span style="display:flex;align-items:center;gap:8px;font-size:12px" class="muted">
          <span class="status-dot ${s.mode === 'server' ? (st.online ? 'ok' : 'ko') : ''}"></span>
          ${s.mode === 'server' ? (st.online ? 'Connecté' : 'Hors ligne') : 'Sur cet appareil'}</span></div>
      <div class="seg" style="margin-bottom:12px">
        <button data-mode="local" class="${s.mode !== 'server' ? 'on' : ''}">${icon('phone', 'sm')}Appareil</button>
        <button data-mode="server" class="${s.mode === 'server' ? 'on' : ''}">${icon('server', 'sm')}Serveur</button>
      </div>
      <form class="panel form" data-link style="margin-bottom:12px">
        <label class="field"><span>Lien de connexion</span><input name="link" autocomplete="off" placeholder="Collez ici le lien de connexion reçu"></label>
        <button class="btn primary" type="submit">${icon('link')}Connecter</button>
      </form>
      ${s.mode === 'server' ? `<form class="panel form" data-server>
        <label class="field"><span>Adresse du serveur</span><input name="server" type="url" inputmode="url" placeholder="https://mondomaine.fr/pokemon" value="${esc(s.server)}"></label>
        <label class="field"><span>Clé d’accès</span><input name="key" type="password" autocomplete="off" placeholder="Clé fournie par votre serveur" value="${esc(s.key)}"></label>
        <button class="btn primary" type="submit">${icon('check')}Enregistrer et tester</button>
        <p class="note" style="margin:0">Le serveur synchronise la collection entre vos appareils, conserve l’historique quotidien de la valeur et active le scanner.</p>
      </form>` : `<div class="panel muted" style="font-size:13px">Les données sont enregistrées dans ce navigateur uniquement. Exportez-les régulièrement ou connectez un serveur personnel pour les synchroniser.</div>`}
    </section>`}

    <section class="section">
      <div class="section-head"><h2>Mes données</h2></div>
      <div class="list">
        <button class="row" data-export="json"><span class="stat" style="padding:0;border:0;background:none"><span class="ico">${icon('download')}</span></span><span class="main"><b>Sauvegarde complète</b><small>Fichier JSON (cartes, items, ventes, sets, historique, surveillance)</small></span>${icon('chev', 'sm faint')}</button>
        <button class="row" data-export="csv"><span class="stat" style="padding:0;border:0;background:none"><span class="ico">${icon('download')}</span></span><span class="main"><b>Export tableur</b><small>Fichier CSV compatible Excel</small></span>${icon('chev', 'sm faint')}</button>
        <button class="row" data-import><span class="stat" style="padding:0;border:0;background:none"><span class="ico">${icon('upload')}</span></span><span class="main"><b>Restaurer une sauvegarde</b><small>Remplace la collection actuelle</small></span>${icon('chev', 'sm faint')}</button>
      </div>
      <div class="list" style="margin-top:10px"><button class="row" data-autoall><span class="stat" style="padding:0;border:0;background:none"><span class="ico">${icon('up')}</span></span><span class="main"><b>Tout remettre en cote automatique</b><small>Cartes et scellés reliés au catalogue, y compris les valeurs saisies à la main (sauf Set de base 1re édition)</small></span>${icon('chev', 'sm faint')}</button></div>
      <p class="note">${d.cards.length} cartes · ${d.items.length} items · ${d.sales.length} ventes · ${d.history.length} jours d’historique</p>
    </section>

    <section class="section">
      <div class="section-head"><h2>À propos</h2></div>
      <div class="panel" style="display:flex;gap:14px;align-items:center">
        <img src="${ICON}" alt="" width="48" height="48" style="border-radius:14px">
        <div><b>${APP_NAME}</b> <span class="pill gold">v${VERSION}</span> <small class="muted" data-no-tr>· version du ${BUILD.slice(-6, -4)}/${BUILD.slice(-8, -6)} ${BUILD.slice(-4, -2)}h${BUILD.slice(-2)} UTC</small>
        <button class="btn sm" data-forceupdate style="margin-left:6px">Forcer la mise à jour</button><br>
        <small class="muted" data-no-tr>${IS_STORE
          ? (document.documentElement.lang === 'en' ? 'Market prices: Cardmarket via TCGdex. Pokémon and card images are trademarks of Nintendo / Creatures / GAME FREAK / The Pokémon Company — CardVault is not affiliated with or endorsed by them.' : 'Cotes : Cardmarket via TCGdex. Pokémon et les visuels des cartes sont des marques de Nintendo / Creatures / GAME FREAK / The Pokémon Company — CardVault n’est ni affilié ni approuvé par eux.')
          : 'Cotes : Cardmarket &amp; TCGplayer via TCGdex. Pokémon est une marque de Nintendo / Creatures / GAME FREAK — application non affiliée.'}</small>
        ${IS_STORE ? `<br><a href="privacy.html" target="_blank" rel="noopener" style="font-size:12px">${document.documentElement.lang === 'en' ? 'Privacy policy' : 'Politique de confidentialité'}</a>` : ''}</div>
      </div>
    </section>`;

  if (!main._profileBound) { main._profileBound = true; bindProfile(main, () => render(main)); }
  main.onclick = async (e) => {
    const t = e.target.closest('[data-mode],[data-export],[data-import],[data-lang],[data-paywall],[data-forceupdate],[data-autoall]');
    if (!t) return;
    if ('autoall' in t.dataset) {
      if (!await confirmSheet('Remettre toutes les cartes et tous les scellés reliés au catalogue en cote automatique (sauf le Set de base 1re édition) ? Les valeurs saisies à la main seront remplacées par la cote du marché.', { ok: 'Tout remettre en auto' })) return;
      toast('Mise à jour des cotes…');
      const n = await resetAutoPrices();
      toast(n ? `${n} cote${n > 1 ? 's' : ''} remise${n > 1 ? 's' : ''} en automatique` : 'Tout suivait déjà la cote automatique');
      return;
    }
    if ('forceupdate' in t.dataset) { forceUpdate(); return; }
    if ('paywall' in t.dataset) { openPaywall(); return; }
    if (t.dataset.lang) { setLang(t.dataset.lang); location.reload(); return; }
    if (t.dataset.mode) {
      if (t.dataset.mode === s.mode) return;
      settings.set({ mode: t.dataset.mode });
      render(main);
    }
    if (t.dataset.export === 'json') {
      download(`${IS_STORE ? 'cardvault' : 'pokedex-invest'}-${today()}.json`, JSON.stringify({ app: IS_STORE ? 'cardvault' : 'pokedex-invest', version: VERSION, exportedAt: new Date().toISOString(), ...backupData() }, null, 2));
    }
    if (t.dataset.export === 'csv') download(`${IS_STORE ? 'cardvault' : 'pokedex-invest'}-${today()}.csv`, toCsv(), 'text/csv;charset=utf-8');
    if ('import' in t.dataset) importBackup();
  };
  main.onsubmit = async (e) => {
    if (e.target.closest('[data-nick]')) return;   // profile form (profile.js)
    e.preventDefault();
    const f = e.target;
    if ('link' in f.dataset) {
      const c = parseConnect(f.link.value);
      if (!c) { toast('Lien de connexion invalide', { error: true }); return; }
      settings.set({ mode: 'server', ...c });
    } else settings.set({ mode: 'server', server: f.server.value.trim().replace(/\/+$/, ''), key: f.key.value.trim() });
    try { await server.ping(); toast('Serveur connecté'); }
    catch (err) { toast(err.status === 401 ? 'Clé d’accès refusée' : err.message, { error: true }); }
    render(main);
  };
}

function toCsv() {
  const { cards, items } = store.get();
  const head = ['Type', 'Nom', 'Extension', 'Numéro', 'Catégorie', 'Langue', 'Gradation', 'Quantité', 'Achat unitaire', 'Frais gradation', 'Coût total', 'Valeur unitaire', 'Valeur totale', 'Plus-value', 'Date achat', 'Remarque'];
  const row = (kind, a) => [kind, a.name, a.set, a.num || '', a.category || '', LANGS[a.lang]?.label || a.lang,
    a.grader && a.grader !== 'raw' ? `${GRADERS[a.grader] || a.grader} ${a.grade || ''}` : '', qtyOf(a), a.buyPrice || 0, a.gradingCost || 0,
    costOf(a).toFixed(2), unitValue(a).toFixed(2), worthOf(a).toFixed(2), (worthOf(a) - costOf(a)).toFixed(2), a.buyDate || '', a.note || ''];
  const cell = (v) => { const s = String(v ?? '').replace(/"/g, '""'); return /[;"\n]/.test(s) ? `"${s}"` : s; };
  const lines = [head, ...cards.map((a) => row('Carte', a)), ...items.map((a) => row('Item', a))].map((r) => r.map(cell).join(';'));
  return '﻿' + lines.join('\r\n');
}

function importBackup() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.cards) || !Array.isArray(data.items)) throw new Error('Ce fichier n’est pas une sauvegarde valide');
      if (!(await confirmSheet(`Remplacer la collection actuelle par cette sauvegarde (${data.cards.length} cartes, ${data.items.length} items) ?`, { ok: 'Restaurer', danger: true }))) return;
      replaceAll({ cards: data.cards, items: data.items, sales: data.sales || [], sets: data.sets || [], history: data.history || [] });
      if (Array.isArray(data.watchlist)) replaceWatchlist(data.watchlist);   // older backups have none: keep the current one
      toast('Sauvegarde restaurée');
    } catch (e) { toast(e.message, { error: true }); }
  };
  input.click();
}
