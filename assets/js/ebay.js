// Active eBay France listings of a card or a product (through the proxy, tools/ebay-proxy/worker.js) and the French
// market estimate drawn from them. Shared by the detail sheet and the Monday / Thursday price update.
import { loadSealed } from './sealed.js?v=2.4.10-202612170611';
import { EBAY_API } from './edition.js?v=2.4.10-202612170611';

/* ---------- Classic-collection reprints ----------
   A 30th anniversary or Celebrations reprint carries the number of the original card (Metalosse 11/113 exists in
   2006 and in 2026): a sale or a listing counts for the reprint only when it says so, and never for the original. */
export const markText = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
export const REPRINT_MARK = /\b(30|25)\s?(e|eme|th|ans)\b|\b30c\b|anniv|celebration|collection classique|classic collection|reprint/;
const GRADED = /\b(psa|pca|cgc|bgs|sgs|ccc|pgc|pgs|sfg|pgcard|pg card|mga|ags|beckett|collect ?aura)\s?\d*\b|\bgrad(e|ee|ed|ing)\b|\bslab\b|\bnote \d/;
// Listings of another language version (same idea as tools/build_ebay.py).
const FOREIGN = /\b(japon\w*|japan\w*|jap|jpn?|anglais\w*|english|eng|ang|vo|korean|kor|coreen\w*|chinese|chinois\w*|allemand\w*|deutsch|german|italien\w*|italian\w*|italiano|ita|anniversario|espagnol\w*|spanish|espanol|portugais\w*|portugues\w*|thai\w*|indonesi\w*)\b|\((it|en|de|es|us|uk|jp|pt|kr|cn)\)/;
export const reprintOf = (a) => (/^30th-c-/.test(a.tcgdexId || '') ? '30' : /^cel25cc-/.test(a.tcgdexId || '') ? '25' : '');
// Black-star promos (MEP, SVP…) are sold in 30th-anniversary or event boxes: "30 ans" in the title is not a reprint.
const PROMO = /^(mep|svp|swshp|smp|xyp|bwp|dpp|np)-/;
// Base Set era (Wizards): a 1st-edition copy is another card than the unlimited one, worth several times more
// (owner's approval, 14 Dec 2026). The card's own edition is read like store.js isBase1First.
const FIRST_ED_SETS = /^(base\d|gym\d|neo\d)-/;
const FIRST_ED = /\b1\s?(re|ere|er|st)?\s?ed|\bedition ?1\b|\b1st\b|\bfirst ed|\bpremiere ed/;
const isFirstEd = (a) => /1(re|ère|st)?\s*[ée]d|edition ?1|1st|first/i.test(`${a.variant || ''} ${a.tcgdexVariant || ''}`);
export function sameEdition(a, text) {
  if (FIRST_ED_SETS.test(a.tcgdexId || '') && FIRST_ED.test(markText(text)) !== isFirstEd(a)) return false;
  const t = markText(text);
  const r = reprintOf(a);
  if (!r && PROMO.test(a.tcgdexId || '')) return true;
  if (!r) return !REPRINT_MARK.test(t) || /^(30th|cel25)/.test(a.tcgdexId || '') || /celebration|anniv/.test(markText(a.set));
  if (!REPRINT_MARK.test(t)) return false;
  return r === '30' ? !/\b25\s?(e|eme|th|ans)\b/.test(t) : !/\b30\s?(e|eme|th|ans)\b|\b30c\b/.test(t);
}

// Cote rule (owner's choice, 12 Dec 2026, replaces the 3 Dec mix with Cardmarket): cote = average of the French
// eBay listings of the exact product shown in the detail sheet (same name, number, edition, French, raw, fixed price;
// graded slabs, other languages, lots and accessories are already dropped by ebayListings). Big gaps are dropped:
// first anything far from Cardmarket when it is known (under half or over 4 times: another card, a joke price), then
// anything under median / OUTLIER or over median x OUTLIER. The cote is the average of the CHEAPEST listings left (at most
// EST_TAKE, owner's choice 12 Dec 2026). Fewer than EST_MIN_VALUE listings left: Cardmarket x CM_FALLBACK.
export const EST_MIN_VALUE = 3;
export const EST_TAKE = 5;
export const CM_FALLBACK = 1.25;
const BAND = [0.5, 4];
const OUTLIER = 1.5;
const median = (v) => { const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
// prices: fixed prices of the matching listings; cm: Cardmarket base (30-day average), optional.
// Returns { mean, n (listings kept), total (listings before the gap filter) }.
export function ebayMean(prices, cm) {
  let v = prices.filter((p) => p > 0 && (!(cm > 0) || (p >= cm * BAND[0] && p <= cm * BAND[1]))).sort((a, b) => a - b);
  const total = v.length;
  if (v.length) { const md = median(v); v = v.filter((p) => p >= md / OUTLIER && p <= md * OUTLIER); }
  if (v.length < EST_MIN_VALUE) return { mean: null, n: v.length, total };
  const low = v.slice(0, EST_TAKE);   // v is sorted: the cheapest ones
  return { mean: Math.round((low.reduce((a, b) => a + b, 0) / low.length) * 100) / 100, n: v.length, total };
}
// The cote of a French raw card: { v, n, src } ('ebay' = average of the listings, 'cm' = Cardmarket x CM_FALLBACK), or null.
export function frCote(prices, cm) {
  const e = ebayMean(prices || [], cm);
  if (e.mean != null) return { v: e.mean, n: e.n, src: 'ebay', ebay: e.mean };
  return cm > 0 ? { v: cm * CM_FALLBACK, n: e.n, src: 'cm' } : null;
}

// Sealed products: a title naming another set of the catalogue, or the code of another Méga-Évolution set (ME02,
// ME02.5…), is another product (same rule as tools/build_ebay.py). Series names are not sets.
const SERIES = new Set(['mega evolution', 'ecarlate et violet', 'epee et bouclier', 'soleil et lune', 'noir blanc', 'diamant perle', 'xy']);
const ME_CODE = { 'mega evolution': '1', 'flammes fantasmagoriques': '2', 'heros transcendants': '2.5', 'equilibre parfait': '3',
  'chaos ascendant': '4', 'nuit noire': '5', '30e anniversaire': '5.5', 'regne delta': '6' };
const phrase = (t) => ' ' + fold(t).split(/[^a-z0-9]+/).filter(Boolean).join(' ') + ' ';
const meCodes = (t) => new Set([...fold(t).matchAll(/\bme ?-?0?(\d{1,2})(?:[.,](5))?\b/g)].map((m) => m[1].replace(/^0+/, '') + (m[2] ? '.5' : '')));
let setNames = null;
const loadSetNames = () => (setNames ||= loadSealed().then((l) => [...new Set(l.filter((p) => p.s).map((p) => phrase(p.s)))]
  .filter((n) => n.trim().length >= 4)).catch(() => { setNames = null; return []; }));

const fold = (t) => String(t || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Same sorting as the nightly cote (tools/build_ebay.py, owner's approval 14 Dec 2026), so that the sheet of a sealed
// product shows the listings that count: other product types of the category, versions of the same product
// (UPC Jour / Nuit, ETB Gardevoir / Lucario), a card pulled from the product, Célébrations listings saying 30 ans.
const OTHER = {
  Booster: /\b(coffret|etb|display|bundle|blister|tripack|tri pack|duo|pokebox|deck|tin|ultra|premium|collection|classique|classic|\d+ ?boosters?|x ?\d+|36)\b/,
  ETB: /\b(display|bundle|blister|tripack|tri pack|duo|pokebox|boosters? seuls?)\b/,
  Bundle: /\b(display|etb|blister|tripack|tri pack|duo|pokebox)\b/,
  'Duo Pack': /\b(display|etb|bundle|tripack|tri pack|pokebox)\b/,
  Display: /\b(etb|bundle|blister|tripack|tri pack|duo|pokebox|booster seul|18 ?boosters?|kit)\b/,
  UPC: /\b(promos?|cartes?|protection|acrylique|playmat|tapis|vide|sans booster|reprint|booster classique|etb|case|x ?\d|\d ?x)\b/,
};
const ALIAS = { jour: ['jour', 'journee', 'mentali', 'espeon'], nuit: ['nuit', 'soiree', 'noctali', 'umbreon'] };
// Words in brackets that do not tell a version apart.
const NOT_VERSION = new Set(['pokemon', 'center', 'premium', 'ultra', 'mega', 'edition', 'collection', 'exclusive', 'half', 'enhanced']);
const parenWords = (n) => fold((String(n || '').match(/\(([^)]*)\)/g) || []).join(' ')).split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
const baseName = (n) => String(n || '').replace(/\s*\([^)]*\)/g, '').trim();
// Catalogue product of a sealed item (by its id, else by its exact name) and the words naming its other versions.
async function sealedContext(a) {
  let list = [];
  try { list = await loadSealed(); } catch { return { cat: a.category || '', rivals: [] }; }
  const p = list.find((x) => a.tcgplayerId && String(x.id) === String(a.tcgplayerId)) || list.find((x) => x.n === a.name && (!a.category || x.c === a.category));
  if (!p) return { cat: a.category || '', rivals: [] };
  const own = new Set(parenWords(p.n));
  const sib = list.filter((x) => x.g === p.g && x.c === p.c && baseName(x.n) === baseName(p.n) && x.id !== p.id);
  const rivals = [...new Set(sib.flatMap((x) => parenWords(x.n)))].filter((w) => !own.has(w) && !NOT_VERSION.has(w) && w.length >= 4)
    .flatMap((w) => ALIAS[w] ? ALIAS[w].filter((al) => ![...own].some((o) => (ALIAS[o] || []).includes(al))) : [w]);
  return { cat: p.c, rivals };
}

// kind: 'card' | 'item'. Returns { items, fixed, est, estCount }: fixed = sorted fixed prices of the matching listings;
// est = average of the listings without the big gaps (ebayMean, without the Cardmarket band) for a French card.
export async function ebayListings(a, kind = 'card') {
  if (!EBAY_API) return { items: [], est: null, estCount: 0 };
  const isCard = kind === 'card';
  // Sealed product of the 30th anniversary: sellers write "Bundle 30 ans", "30th", "30e", rarely "30ᵉ Anniversaire"
  // (same idea as tools/build_ebay.py): search "30 ans", require a 30th mark instead of the words of the set name.
  const anniv30 = !isCard && /30\s*(ᵉ|e|eme|th)?\s*anniv/.test(fold(a.name + ' ' + (a.set || '')));
  const name = anniv30 ? String(a.name || '').replace(/30\s*(ᵉ|e|ème|eme|th)?\s*anniversaire/i, ' ') : String(a.name || '');
  const base = (name.replace(/\([^)]*\)/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + (anniv30 ? ' 30 ans' : '')).trim();
  const words = fold(base).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !(anniv30 && w === 'ans')).map((w) => (w.length > 5 ? w.slice(0, 5) : w));
  const q = base + ' pokemon' + (isCard && a.num ? ' ' + String(a.num).split('/')[0] : '');
  // A classic-collection reprint is often listed as "… 30 ans" without its number: ask for those too.
  const r = isCard ? reprintOf(a) : '';
  const queries = [q, ...(r ? [base + ' pokemon ' + (r === '30' ? '30 ans' : 'celebrations')] : [])];
  const own = phrase(`${a.name || ''} ${a.set || ''}`);
  const rivalSets = isCard ? [] : (await loadSetNames()).filter((n) => !own.includes(n) && !SERIES.has(n.trim()));
  const ownCode = isCard ? null : ME_CODE[phrase(a.set || '').trim()];
  const ctx = isCard ? null : await sealedContext(a);
  const celebrations = !isCard && /celebrations/.test(fold(a.set || ''));
  const answers = await Promise.all(queries.map(async (s) => {
    const res = await fetch(`${EBAY_API}?q=${encodeURIComponent(s)}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return (await res.json()).items || [];
  }));
  const seen = new Set();
  // Keep only real matches: every word of the name, EUR prices, no empty boxes / proxies / lots.
  const bad = /\b(vide|empty|proxy|custom|reproduction|replica|fake|lot|boite seule|carte seule)\b/i;
  // A card listing that is really a bundle or a choice between cards would skew the estimate.
  const notSingle = /\+|&|\bau choix\b|\btableau|\bcrimp|\bmisprint|\bmiscut|\berreur d.?impression|\bporte.?cle|\bacrylique|\bsticker|\bautocollant|\bpins?\b|\bfigurine|\bpeluche|\bmagnet|\bplaymat|\btapis|\bclasseur|\bjumbo|\bgeante?\b|\boversize|\bcarte metal|\bmetal card|\ben metal|\bart ?card|\bfan ?art|\bstamp|\btampon|\bset complet|\bcomplet\b|\bpas de double|\bcoffret|\bpokebox|\bbooster|\bdisplay\b|\betb\b|\bkit\b|\bcadre\b|\blots?\b|\bx\s?[2-9]\b|\b[2-9]\s?x\b/;
  // Same card only: the full number (11/113, not 11/107), the same edition (original vs 30th reprint) and,
  // for a raw card, no graded slab.
  const [n0, total0] = isCard && a.num ? String(a.num).split('/').map((x) => x.trim().replace(/^0+(?=\d)/, '')) : [];
  const total = PROMO.test(a.tcgdexId || '') ? undefined : total0;   // a promo is printed without a set total
  const n = n0 && !total ? (n0.match(/\d+/) || [])[0] : n0;   // "MEP 110" / "SVP 085" -> 110 / 85
  const numRe = n && total ? new RegExp(`(^|\\D)0*${n}\\s*/\\s*0*${total}(\\D|$)`) : null;
  // A number without total (promos): the title must carry it, and an x/y number is another card.
  const soloRe = n && !total ? new RegExp(`(^|\\D)0*${n}(\\D|$)`) : null;
  const raw = !a.grader || a.grader === 'raw';
  const items = answers.flat().filter((x) => {
    const key = x && x.title + '|' + x.price;    // the same listing comes back from both searches
    if (!x || seen.has(key)) return false;
    seen.add(key);
    // "Lot de (6) boosters" is how the French bundle box is labelled, not a lot of several products.
    const t = isCard ? fold(x.title) : fold(x.title).replace(/\blot de (\d+ )?boosters?\b/g, 'boosters');
    if (x.currency !== 'EUR' || !(x.price > 0) || !words.every((w) => t.includes(w)) || bad.test(t)) return false;
    if (!isCard) {
      // Same exclusions as tools/build_ebay.py: opened or partial products, displays for an acrylic case, other languages.
      if (/\b(ouvert\w*|descell\w*|demi\w*|art ?set|acrylique|sortie de booster|gradee?|psa)\b/.test(t)) return false;
      if (/\bx\s?[2-9]\b|\b[2-9]\s?x\b|\b[2-9] (bundles?|coffrets?|etbs?|displays?)\b/.test(t)) return false;   // several products
      if ((a.lang || 'fr') === 'fr' && FOREIGN.test(t)) return false;
      const ph = phrase(x.title);
      if (rivalSets.some((n) => ph.includes(n))) return false;
      const codes = meCodes(x.title);
      if (ownCode && codes.size && !codes.has(ownCode)) return false;
      if (ctx.cat && OTHER[ctx.cat] && OTHER[ctx.cat].test(t)) return false;
      if (ctx.rivals.some((w) => ph.includes(' ' + w + ' '))) return false;
      if (/\b\d{1,3} ?\/ ?\d{2,3}\b/.test(t)) return false;   // a card pulled from the product
      if (celebrations && /\b30 ?(e|eme|ans|th)\b|30e/.test(t)) return false;
      return !anniv30 || /\b30 ?(e|eme|ans|th)\b|30e|\b30 ?anniv/.test(t);
    }
    // Another number in the title (11/107, 11/128) is another card; no number at all is only accepted for a
    // reprint listed by its collection ("Metalosse 30 ans").
    if (numRe && !numRe.test(t) && (/\d+\s*\/\s*\d+/.test(t) || !(r && REPRINT_MARK.test(markText(x.title))))) return false;
    // A second x/y number in the title ("Lugia 149/147 … 29/30") is another card listed next to this one.
    if (numRe && (t.match(/\d+\s*\/\s*\d+/g) || []).length > 1) return false;
    if (soloRe && (!soloRe.test(t) || /\d+\s*\/\s*\d+/.test(t))) return false;
    if (notSingle.test(t)) return false;
    if (raw && GRADED.test(t)) return false;
    if (a.lang === 'fr' && FOREIGN.test(t)) return false;   // a French card is priced on French copies only
    return sameEdition(a, x.title);
  });
  const fixed = items.filter((x) => x.buying !== 'auction').map((x) => x.price).sort((p, q2) => p - q2);
  const e = isCard && a.lang === 'fr' ? ebayMean(fixed) : null;
  return { items, fixed, est: e ? e.mean : null, estCount: e ? e.n : fixed.length };
}
