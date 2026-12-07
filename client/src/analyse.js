// Zeiträume, Vergleiche und Kennzahlen für „Analyse" und die App-Detailseite.
//
// Alles wird hier im Client aus Tageswerten gerechnet (Datum → Betrag). Der Server
// schickt die Tageswerte einmal mit; jeder frei gewählte Zeitraum wäre dort sonst ein
// eigener Aufruf, und der Worker hat nur 10 ms CPU je Aufruf.
//
// Tage sind YYYY-MM-DD in UTC, wie der Server sie schreibt - sonst verschöbe die
// Zeitzone des Telefons jeden Zeitraum um einen Tag.
import { runde, anteil } from './kennzahlen.js';

const TAG = 86400000;
export const tagPlus = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * TAG).toISOString().slice(0, 10);
export const tageZwischen = (von, bis) => Math.round((Date.parse(`${bis}T00:00:00Z`) - Date.parse(`${von}T00:00:00Z`)) / TAG) + 1;
const monatsEnde = (ym) => { const [j, m] = ym.split('-').map(Number); return new Date(Date.UTC(j, m, 0)).toISOString().slice(0, 10); };
const monatPlus = (ym, n) => { const [j, m] = ym.split('-').map(Number); return new Date(Date.UTC(j, m - 1 + n, 1)).toISOString().slice(0, 7); };

// Der Server liefert die Tageswerte einer App-Quelle nur, wenn die App mehr als eine Quelle
// hat - bei einer sind sie dieselben wie die der App, und doppelt verdoppelten sie die Antwort.
export function vervollstaendige(s) {
  for (const a of s?.apps || []) for (const q of a.sources || []) if (!q.tage) q.tage = a.tage || {};
  return s;
}

// Ältere Tage aus /api/archiv (server/archiv.js) vor die jungen der Zusammenfassung setzen.
// Bis `archiv.bis` zählt nur das Archiv, danach nur die Zusammenfassung - so zählt kein Tag
// doppelt, auch wenn ein Lauf zwischen den beiden Teilen abbrach. Erst nach
// `vervollstaendige`, weil die Quellenzeilen dann eigene Tageswerte haben.
export function mitArchiv(s, archiv) {
  if (!s || !archiv?.bis || (archiv.base && archiv.base !== s.baseCurrency)) return s;
  const bis = archiv.bis;
  const verbinde = (alt, jung) => {
    const t = {};
    for (const d in alt || {}) if (d <= bis) t[d] = alt[d];
    for (const d in jung || {}) if (d > bis) t[d] = jung[d];
    return t;
  };
  for (const [id, q] of Object.entries(s.bySource || {})) {
    if (archiv.quellen?.[id]) q.tage = verbinde(archiv.quellen[id], q.tage);
  }
  for (const a of s.apps || []) {
    const z = archiv.apps?.[a.key];
    if (!z) continue;
    // Die App zählt nur die Quellen, die die Zusammenfassung ihr zuordnet (die, die in die
    // Gesamtsumme gehen); das Archiv führt alle.
    const altGesamt = {};
    for (const q of a.sources || []) {
      const alt = z.quellen?.[q.id];
      if (!alt) continue;
      q.tage = verbinde(alt, q.tage);
      for (const d in alt) if (d <= bis) altGesamt[d] = Math.round(((altGesamt[d] || 0) + alt[d]) * 100) / 100;
    }
    a.tage = verbinde(altGesamt, a.tage);
    if (z.kz) a.kz = verbinde(z.kz, a.kz);
  }
  return s;
}

export const VOREINSTELLUNGEN = [
  { id: 'd7', t: '7 Tage' },
  { id: 'd30', t: '30 Tage' },
  { id: 'd90', t: '90 Tage' },
  { id: 'monat', t: 'Monat' },
  { id: 'vormonat', t: 'Vormonat' },
  { id: 'jahr', t: 'Jahr' },
  { id: 'd365', t: '12 Monate' },
  { id: 'individuell', t: 'Individuell' },
];

export const VERGLEICHE = [
  { id: 'vorperiode', t: 'Zeitraum davor' },
  { id: 'vorjahr', t: 'Vorjahr' },
  { id: 'eigen', t: 'Eigener' },
  { id: 'keiner', t: 'Keiner' },
];

// Voreinstellungen enden am letzten abgeschlossenen Tag, nicht heute: Die Quellen melden
// mit 1-2 Tagen Verzug, und ein halber Tag am Ende sähe aus wie ein Einbruch.
export function zeitraum(id, { letzterTag, von, bis }) {
  const e = letzterTag;
  switch (id) {
    case 'd7': return { von: tagPlus(e, -6), bis: e };
    case 'd30': return { von: tagPlus(e, -29), bis: e };
    case 'd90': return { von: tagPlus(e, -89), bis: e };
    case 'd365': return { von: tagPlus(e, -364), bis: e };
    case 'monat': return { von: `${e.slice(0, 7)}-01`, bis: e };
    case 'vormonat': { const m = monatPlus(e.slice(0, 7), -1); return { von: `${m}-01`, bis: monatsEnde(m) }; }
    case 'jahr': return { von: `${e.slice(0, 4)}-01-01`, bis: e };
    default: return von <= bis ? { von, bis } : { von: bis, bis: von };
  }
}

// Ein Jahr zurück; den 29. Februar gibt es im Vorjahr nicht, dann der 28.
const vorjahrTag = (ymd) => {
  const [j, m, t] = ymd.split('-').map(Number);
  const letzter = new Date(Date.UTC(j - 1, m, 0)).getUTCDate();
  return `${j - 1}-${String(m).padStart(2, '0')}-${String(Math.min(t, letzter)).padStart(2, '0')}`;
};

// Womit verglichen wird. „Zeitraum davor" folgt dem Kalender, wo der Zeitraum ihm folgt:
// ganze Monate gegen ebenso viele ganze Monate davor, ein laufender Monat gegen denselben
// Abschnitt des Vormonats (wie die Kachel „Monat" der Übersicht) - sonst gleich viele Tage davor.
export function vergleich(art, b, eigen) {
  if (!b || art === 'keiner') return null;
  if (art === 'vorjahr') return { von: vorjahrTag(b.von), bis: vorjahrTag(b.bis) };
  if (art === 'eigen') return eigen?.von && eigen?.bis ? zeitraum('individuell', eigen) : null;
  if (b.von.endsWith('-01')) {
    const vm = b.von.slice(0, 7), bm = b.bis.slice(0, 7);
    if (b.bis === monatsEnde(bm)) {
      const n = (Number(bm.slice(0, 4)) - Number(vm.slice(0, 4))) * 12 + Number(bm.slice(5)) - Number(vm.slice(5)) + 1;
      return { von: `${monatPlus(vm, -n)}-01`, bis: monatsEnde(monatPlus(bm, -n)) };
    }
    if (vm === bm) {
      const m = monatPlus(vm, -1);
      const ende = monatsEnde(m);
      const tag = `${m}-${b.bis.slice(8)}`;
      return { von: `${m}-01`, bis: tag > ende ? ende : tag };
    }
  }
  const n = tageZwischen(b.von, b.bis);
  return { von: tagPlus(b.von, -n), bis: tagPlus(b.von, -1) };
}

// Frühester Tag, für den überhaupt eine Zahl vorliegt. Davor ist „0" kein Wert, sondern
// keine Aufzeichnung - ein Vergleich damit wäre erfunden.
export function datenAb(maps) {
  let erster = null;
  for (const m of maps) for (const d in m || {}) if (!erster || d < erster) erster = d;
  return erster;
}
export const abgedeckt = (b, ab) => !!(b && ab && ab <= b.von);

export function summe(tage, b) {
  let s = 0;
  for (const d in tage || {}) if (d >= b.von && d <= b.bis) s += tage[d];
  return runde(s);
}

// Feinheit der Darstellung: Tage bis anderthalb Monate, dann Wochen, ab einem halben Jahr Monate.
export function stufeFuer(b) {
  const n = tageZwischen(b.von, b.bis);
  return n <= 45 ? 'tag' : n <= 180 ? 'woche' : 'monat';
}

// Woche beginnt am Montag; Schlüssel ist ihr Montag.
export function schluessel(d, stufe) {
  if (stufe === 'monat') return d.slice(0, 7);
  if (stufe === 'woche') { const wt = (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7; return tagPlus(d, -wt); }
  return d;
}

// Zeilen je Tag/Woche/Monat mit einem Feld je Reihe und `total`. Auch leere Fächer stehen
// da, sonst rückten die Säulen zusammen und eine Lücke sähe aus wie gar nichts.
export function gruppiere(reihen, b, stufe) {
  const ids = Object.keys(reihen);
  const zeilen = new Map();
  for (let d = b.von; d <= b.bis; d = tagPlus(d, 1)) {
    const k = schluessel(d, stufe);
    if (!zeilen.has(k)) zeilen.set(k, Object.fromEntries([['x', k], ...ids.map((id) => [id, 0]), ['total', 0]]));
  }
  for (const id of ids) {
    const tage = reihen[id] || {};
    for (const d in tage) {
      if (d < b.von || d > b.bis) continue;
      const z = zeilen.get(schluessel(d, stufe));
      z[id] += tage[d];
      z.total += tage[d];
    }
  }
  return [...zeilen.values()].map((z) => { for (const k of [...ids, 'total']) z[k] = runde(z[k]); return z; });
}

export function kennzahlen(tage, b) {
  const n = tageZwischen(b.von, b.bis);
  let s = 0, bester = null, mitBetrag = 0;
  for (const d in tage || {}) {
    if (d < b.von || d > b.bis) continue;
    const v = tage[d];
    s += v;
    if (v > 0) mitBetrag++;
    if (!bester || v > bester.wert) bester = { date: d, wert: v };
  }
  return { summe: runde(s), schnitt: runde(s / n), besterTag: bester, tageMitBetrag: mitBetrag, tage: n };
}

// Impressionen, Klicks und eCPM aus AdMob. Der Euro-Betrag zählt nur an Tagen, für die es
// auch Impressionen gibt - sonst stiege der eCPM, nur weil ältere Tage keine haben.
export function admobWerte(apps, b) {
  let i = 0, k = 0, e = 0, tage = 0;
  for (const a of apps) {
    if (!a.kz) continue;
    const euro = a.sources?.find((q) => q.id === 'admob')?.tage || a.tage || {};
    for (const d in a.kz) {
      if (d < b.von || d > b.bis) continue;
      i += a.kz[d][0]; k += a.kz[d][1]; e += euro[d] || 0; tage++;
    }
  }
  if (!tage) return null;
  return {
    impressionen: i, klicks: k, euro: runde(e),
    ecpm: i ? runde((e / i) * 1000) : null,
    ctr: i ? k / i : null,
  };
}

// Woher eine Veränderung kommt: mehr (oder weniger) Anzeigen zum alten Preis, plus der
// geänderte Preis auf die neue Menge. Beide Teile ergeben zusammen genau die Veränderung.
export function zerlegung({ e0, i0, e1, i1 }) {
  if (!(i0 > 0) || !(i1 > 0)) return null;
  const p0 = e0 / i0, p1 = e1 / i1;
  return { menge: runde((i1 - i0) * p0), preis: runde((p1 - p0) * i1) };
}

const WOCHENTAGE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
// Durchschnitt je Wochentag. Geteilt wird durch die Zahl der Kalendertage, nicht der Tage
// mit Betrag: ein Sonntag ohne Einnahmen gehört zum Sonntagsschnitt dazu.
export function wochentage(tage, b) {
  const summen = Array(7).fill(0), anzahl = Array(7).fill(0);
  for (let d = b.von; d <= b.bis; d = tagPlus(d, 1)) {
    const wt = (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;
    anzahl[wt]++;
    summen[wt] += tage?.[d] || 0;
  }
  return WOCHENTAGE.map((tag, i) => ({ tag, wert: anzahl[i] ? runde(summen[i] / anzahl[i]) : 0 }));
}

// Veränderung, aber nur wenn der Vergleich vollständig aufgezeichnet ist.
export const veraenderung = (jetzt, davor, gilt) => (gilt ? anteil(jetzt, davor) : null);
