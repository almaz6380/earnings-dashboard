// Google Play: monatliche Earnings-Berichte (echte Auszahlungsbeträge) aus dem Cloud-Storage-Bucket.
// Datei: earnings/earnings_YYYYMM-<id>.zip -> CSV mit "Amount (Merchant Currency)".
// Den gibt es erst um den Fünften des Folgemonats. Bis dahin füllt der Verkaufsbericht
// (sales/salesreport_YYYYMM.zip) die Lücke: was Käufer zahlten, in ihrer Währung, ohne
// Steuer, aber vor Googles Gebühr. Je Monat zählt genau einer der beiden Berichte.
import { getJSON, getBuffer } from '../http.js';
import { unzip } from '../zip.js';
import { parseDelimited, toObjects, parseNumber } from '../csv.js';

export const meta = { id: 'play', schwer: true, label: 'Google Play', art: 'Verkäufe (vorläufig) + Auszahlung (tatsächlich)', kind: 'payout',
  needs: ['PLAY_GCS_BUCKET'], google: true, mehrfach: true,
  konsole: { url: 'https://play.google.com/console', text: 'Play Console öffnen' },
  // Den Bucket-Namen gibt keine Programmierschnittstelle heraus - der muss aus der Konsole kommen.
  help: 'Play Console → Berichte herunterladen → Finanzberichte → „Cloud Storage-URI kopieren". Dein Google-Konto braucht dort „Finanzdaten ansehen".',
  felder: [{ key: 'PLAY_GCS_BUCKET', label: 'Cloud-Storage-Bucket', hint: 'nur der Name: pubsite_prod_rev_0123456789' }] };

export const vollstaendig = (e) => !!e?.PLAY_GCS_BUCKET;

// fetchJSON/fetchBuffer/holeToken sind einspeisbar, damit Tests ohne Netz laufen (wie in revenuecat.js).
export async function fetchData({ eintrag = {}, google, months = 3, now = new Date(), fetchJSON = getJSON, fetchBuffer = getBuffer, holeToken = google?.token } = {}) {
  const bucket = String(eintrag.PLAY_GCS_BUCKET || '').replace(/^gs:\/\//, '').replace(/\/.*$/, '');
  const token = await holeToken();
  const auth = { headers: { authorization: `Bearer ${token}` } };
  const leer = (note) => ({ currency: null, asOf: new Date().toISOString(), daily: [], payouts: [], apps: [], balance: null, extra: {}, note });

  const liste = (prefix) => fetchJSON(`https://storage.googleapis.com/storage/v1/b/${bucket}/o?prefix=${prefix}/&fields=items(name,updated)`, auth);
  const lade = async (f) => unzip(await fetchBuffer(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(f.name)}?alt=media`, auth))
    .filter((e) => /\.csv$/i.test(e.name)).map((e) => alsText(e.data));

  let list;
  try {
    list = await liste('earnings');
  } catch (e) {
    // Solange es keinen einzigen Finanzbericht gab, legt Google den Bucket gar nicht erst an.
    // Das ist kein Fehler, sondern ein "noch nichts da" - sonst stünde die Quelle dauerhaft auf Rot.
    // Ein 404 hat zwei mögliche Ursachen, die von außen nicht zu unterscheiden sind:
    // der Bucket existiert noch nicht (kein Play-Umsatz), oder der Name stimmt nicht.
    // Beides ist kein Grund, die Quelle dauerhaft auf Rot zu stellen - aber im Hinweis stehen beide.
    if (/ -> 404:/.test(e.message)) return leer(`Kein Earnings-Bericht abrufbar: den Bucket "${bucket}" gibt es nicht. Entweder hat Google ihn noch nicht angelegt (er entsteht erst mit dem ersten Play-Umsatz aus bezahlten Apps, In-App-Käufen oder Abos - Werbeeinnahmen laufen über AdMob), oder der Name in PLAY_GCS_BUCKET stimmt nicht.`);
    throw e;
  }

  // Die jüngsten Kalendermonate: Sie werden bei jedem Lauf vollständig neu gelesen und
  // ersetzen den gespeicherten Stand. Dazu die letzten zwei Finanzberichte, auch ältere.
  const fenster = Array.from({ length: months }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  const earnings = jeMonat(list.items, /earnings_(\d{4})(\d{2})/);
  const abgerechnet = Object.keys(earnings).sort();
  const lesen = abgerechnet.filter((m, i) => fenster.includes(m) || i >= abgerechnet.length - Math.min(months, 2));

  const daily = [], payouts = [], apps = [], staende = [];
  const gebucht = { kauf: new Set(), erstattung: new Set() };
  let currency = null;
  for (const month of lesen) {
    // Google legt für Korrekturen eine zweite Datei desselben Monats an: beide ergeben die Auszahlung.
    const summe = {};
    for (const f of earnings[month]) {
      staende.push(f.updated);
      for (const text of await lade(f)) {
        const r = parseEarningsCsv(text);
        currency = r.currency || currency;
        daily.push(...r.daily);
        apps.push(...r.apps);
        for (const art of ['kauf', 'erstattung']) for (const nr of r.gebucht[art]) gebucht[art].add(nr);
        if (r.currency) summe[r.currency] = (summe[r.currency] || 0) + r.total;
      }
    }
    for (const [cur, amount] of Object.entries(summe)) payouts.push({ month, amount: Math.round(amount * 100) / 100, currency: cur, label: `Play-Auszahlung ${month}` });
  }

  // Scheitert der Verkaufsbericht, gelten die Auszahlungen trotzdem - und die schon
  // gespeicherten vorläufigen Tage bleiben stehen, weil ihr Monat nicht in `ersetzt` landet.
  const ersetzt = fenster.filter((m) => earnings[m]);
  const vorlaeufig = [];
  let problem = null;
  try {
    // Der Probeabruf (months 1) läuft im Worker mit 10 ms CPU: ein Bericht genügt ihm als Beweis.
    const offen = months > 1 || !abgerechnet.length ? fenster.filter((m) => !earnings[m]) : [];
    const sales = offen.length ? jeMonat((await liste('sales')).items, /salesreport_(\d{4})(\d{2})/) : {};
    for (const month of offen) {
      const teile = [];
      for (const f of sales[month] || []) {
        for (const text of await lade(f)) teile.push(parseSalesCsv(text, gebucht));
        staende.push(f.updated);
      }
      for (const t of teile) { daily.push(...t.daily); apps.push(...t.apps); }
      if (teile.some((t) => t.daily.length)) vorlaeufig.push(month);
      ersetzt.push(month);
    }
  } catch (e) {
    problem = `Verkaufsbericht nicht abrufbar, der laufende Monat fehlt oder ist veraltet: ${e.message.slice(0, 200)}`;
  }

  const hinweise = [];
  if (problem) hinweise.push(problem);
  if (vorlaeufig.length) hinweise.push(`Vorläufig (${vorlaeufig.sort().join(', ')}): Verkäufe ohne Steuer, vor Googles Gebühr. Google liefert sie mit einigen Tagen Verzug.`);
  if (!abgerechnet.length) hinweise.push('Noch kein Earnings-Bericht im Bucket. Google erstellt ihn Anfang des Folgemonats, sobald über Google Play Geld eingenommen wurde.');
  else hinweise.push('Der Earnings-Bericht entsteht Anfang des Folgemonats, entspricht der Auszahlung und ersetzt die vorläufigen Werte.');
  return { currency: vorlaeufig.length ? null : currency, asOf: staende.filter(Boolean).sort().at(-1) || new Date().toISOString(),
    daily, payouts, apps, ersetzt, balance: null, extra: {}, note: hinweise.join(' ') };
}

function jeMonat(items, muster) {
  const out = {};
  for (const f of [...(items || [])].sort((a, b) => a.name.localeCompare(b.name))) {
    const m = f.name.match(muster);
    if (m) (out[`${m[1]}-${m[2]}`] ||= []).push(f);
  }
  return out;
}

// Google liefert Play-Berichte teils in UTF-16; als UTF-8 gelesen fände sich keine einzige Spalte.
const alsText = (buf) => buf.toString(buf[0] === 0xff && buf[1] === 0xfe ? 'utf16le' : 'utf8');

// Google hat Spalten umbenannt ("Product id" heißt inzwischen "Package ID") und schreibt sie je
// Bericht verschieden groß. Darum ohne Rücksicht auf Groß- und Kleinschreibung suchen.
const spalten = (r) => {
  const klein = Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v]));
  return (...namen) => { for (const n of namen) if (klein[n]) return klein[n]; return ''; };
};

// Tageswerte je Produkt und Währung sammeln; beide Berichte bilden dieselben App-Kennungen,
// damit eine App beim Wechsel von vorläufig auf abgerechnet dieselbe Zeile behält.
function sammler() {
  const proTag = new Map(), proApp = new Map();
  return {
    dazu(date, currency, amount, id, name) {
      const t = `${date}|${currency}`;
      proTag.set(t, (proTag.get(t) || 0) + amount);
      if (!name) return;
      const key = `${id}|${t}`;
      // Die Produkt-Kennung ist der Paketname (com.beispiel.app) - damit findet man das Icon.
      const app = proApp.get(key) || { id, name, date, amount: 0, currency, ...(/^[a-z][\w.]*\.\w+$/i.test(id) ? { platform: 'android', storeId: id } : {}) };
      app.amount += amount;
      proApp.set(key, app);
    },
    ergebnis() {
      const rund = (x) => Math.round(x * 100) / 100;
      return {
        daily: [...proTag].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => { const [date, currency] = k.split('|'); return { date, amount: rund(v), currency }; }),
        apps: [...proApp.values()].map((a) => ({ ...a, amount: rund(a.amount) })),
      };
    },
  };
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

export function parseEarningsCsv(text) {
  const s = sammler();
  const gebucht = { kauf: new Set(), erstattung: new Set() };
  let currency = null, total = 0;
  for (const r of toObjects(parseDelimited(text))) {
    const f = spalten(r);
    const amt = parseNumber(f('amount (merchant currency)'));
    if (Number.isNaN(amt)) continue;
    currency = f('merchant currency') || currency;
    total += amt;
    const nr = f('description').trim();
    if (nr) gebucht[/refund/i.test(f('transaction type')) ? 'erstattung' : 'kauf'].add(nr);
    const date = parseDate(f('transaction date'));
    const name = f('product title').trim();
    if (date) s.dazu(date, currency, amt, (f('package id', 'product id') || name).trim(), name);
  }
  return { currency, total: Math.round(total * 100) / 100, ...s.ergebnis(), gebucht };
}

// Verkaufsbericht. `gebucht`: Bestellnummern aus den Finanzberichten. Die rechnen in
// kalifornischer Zeit, dieser in UTC - eine Bestellung am Monatswechsel steht darum im
// abgerechneten Vormonat und hier noch einmal, und zählte ohne den Abgleich doppelt.
export function parseSalesCsv(text, gebucht = { kauf: new Set(), erstattung: new Set() }) {
  const s = sammler();
  for (const r of toObjects(parseDelimited(text))) {
    const f = spalten(r);
    const preis = parseNumber(f('item price'));
    const date = parseDate(f('order charged date'));
    const currency = f('currency of sale').trim().toUpperCase();
    if (Number.isNaN(preis) || !date || !currency) continue;
    const erstattet = /refund/i.test(f('financial status'));
    if (gebucht[erstattet ? 'erstattung' : 'kauf'].has(f('order number').trim())) continue;
    const name = f('product title').trim();
    // Google sagt nicht, ob Erstattungen mit Minus kommen. Abziehen, egal wie sie dastehen.
    s.dazu(date, currency, erstattet ? -Math.abs(preis) : preis, (f('package id', 'product id') || name).trim(), name);
  }
  return s.ergebnis();
}

// "Jul 1, 2026" oder "2026-07-01" -> "2026-07-01"
export function parseDate(s) {
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = String(s).match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return null;
  const mo = MONTHS[m[1].toLowerCase()];
  if (mo === undefined) return null;
  return `${m[3]}-${String(mo + 1).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
}
