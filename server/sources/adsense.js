// AdSense Management API v2: Tageseinnahmen + offenes Guthaben ("unpaid").
import { parseNumber } from '../csv.js';

export const meta = { id: 'adsense', label: 'AdSense', art: 'Web-Werbung', kind: 'earned',
  needs: ['ADSENSE_ACCOUNT_ID'], google: true, mehrfach: true, entdeckbar: true,
  konsole: { url: 'https://www.google.com/adsense', text: 'AdSense öffnen' },
  help: 'Nur nötig, wenn du AdSense für Webseiten nutzt. Wähle die Google-Verbindung, den Rest suchen wir.',
  felder: [{ key: 'ADSENSE_ACCOUNT_ID', label: 'Publisher-ID', hint: 'Form pub-1234567890123456' }] };

export const vollstaendig = (e) => !!e?.ADSENSE_ACCOUNT_ID;

export async function entdecke({ google }) {
  const r = await google.fetch('https://adsense.googleapis.com/v2/accounts?pageSize=50');
  return (r.accounts || [])
    .map((a) => ({ id: String(a.name || '').replace(/^accounts\//, ''), displayName: a.displayName }))
    .filter((a) => a.id)
    .map((a) => ({ werte: { ADSENSE_ACCOUNT_ID: a.id }, label: a.id, hinweis: a.displayName || null }));
}

export async function fetchData({ eintrag = {}, google } = {}) {
  const googleFetch = google.fetch;
  const acc = String(eintrag.ADSENSE_ACCOUNT_ID || '').replace(/^accounts\//, '');
  const q = new URLSearchParams({ dateRange: 'LAST_30_DAYS', dimensions: 'DATE', metrics: 'ESTIMATED_EARNINGS' });
  // Ein eigener Bericht je Website, getrennt vom Tagesbericht: ohne Umsatz fehlt ein Tag in
  // diesem Bericht ganz, und der Tagesbericht sagt weiter verlässlich, ob AdSense gemeldet hat.
  // Scheitert nur die Aufschlüsselung, zählt die Summe trotzdem.
  const qSeiten = new URLSearchParams({ dateRange: 'LAST_30_DAYS', metrics: 'ESTIMATED_EARNINGS' });
  qSeiten.append('dimensions', 'DATE');
  qSeiten.append('dimensions', 'DOMAIN_NAME');
  const [rep, pay, seiten] = await Promise.all([
    googleFetch(`https://adsense.googleapis.com/v2/accounts/${acc}/reports:generate?${q}`),
    googleFetch(`https://adsense.googleapis.com/v2/accounts/${acc}/payments`).catch(() => ({ payments: [] })),
    googleFetch(`https://adsense.googleapis.com/v2/accounts/${acc}/reports:generate?${qSeiten}`).catch(() => null),
  ]);
  return { ...parse(rep, pay), apps: parseSeiten(seiten) };
}

// Einnahmen je Website und Tag, in derselben Form wie die Apps von AdMob - so stehen Websites
// in denselben Listen, und „Ohne App-Zuordnung" bleibt nur, was AdSense keiner Domain zuordnet
// (etwa AdSense für Suche). `platform: 'web'` hält eine Website getrennt von einer
// gleichnamigen App und hängt „(Web)" an den Namen.
export function parseSeiten(rep) {
  const spalte = (name) => (rep?.headers || []).findIndex((h) => h.name === name);
  const iDatum = spalte('DATE'), iSeite = spalte('DOMAIN_NAME'), iBetrag = spalte('ESTIMATED_EARNINGS');
  if (iDatum < 0 || iSeite < 0 || iBetrag < 0) return [];
  const currency = rep.headers[iBetrag].currencyCode || 'EUR';
  const out = [];
  for (const r of rep.rows || []) {
    const date = r.cells?.[iDatum]?.value;
    const seite = String(r.cells?.[iSeite]?.value || '').trim().toLowerCase();
    const amount = Number(r.cells?.[iBetrag]?.value || 0);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !seite || !amount) continue;
    out.push({ id: `web:${seite}`, name: seite, platform: 'web', date, amount, currency });
  }
  return out;
}

const SYMBOLS = { '€': 'EUR', '$': 'USD', '£': 'GBP', 'CHF': 'CHF' };

export function parse(rep, pay) {
  const hdr = (rep.headers || []).find((h) => h.name === 'ESTIMATED_EARNINGS');
  const currency = hdr?.currencyCode || 'EUR';
  const daily = (rep.rows || []).map((r) => ({ date: r.cells?.[0]?.value, amount: Number(r.cells?.[1]?.value || 0), currency }))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date || ''));
  const unpaid = (pay.payments || []).find((p) => /\/unpaid$/.test(p.name || ''));
  let balance = null;
  if (unpaid?.amount) {
    const sym = Object.keys(SYMBOLS).find((s) => unpaid.amount.includes(s));
    balance = { amount: parseNumber(unpaid.amount), currency: sym ? SYMBOLS[sym] : currency, label: 'Offenes AdSense-Guthaben' };
  }
  return { currency, asOf: new Date().toISOString(), daily, balance, extra: {}, note: null };
}
